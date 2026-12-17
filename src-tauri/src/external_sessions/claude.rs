use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    cap_text, cwd_exists_on_disk, file_mtime_ms, parse_timestamp_ms, summarize_json_preview,
    summarize_title, ExternalSessionMessage, ExternalSessionSummary, ExternalSessionToolCall,
    ExternalSessionTranscript, ScanRoots,
};

pub(crate) fn list_sessions(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    let Some(claude_home) = &roots.claude_home else {
        return Vec::new();
    };
    let projects_dir = claude_home.join("projects");
    let Ok(projects) = std::fs::read_dir(&projects_dir) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for project in projects.flatten() {
        let project_path = project.path();
        if !project_path.is_dir() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&project_path) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !is_main_claude_transcript(&path) {
                continue;
            }
            if let Some(summary) = scan_claude_file(&path) {
                out.push(summary);
            }
        }
    }
    out
}

pub(crate) fn read_session(
    roots: &ScanRoots,
    provider_session_id: &str,
) -> Result<ExternalSessionTranscript, String> {
    let claude_home = roots
        .claude_home
        .as_ref()
        .ok_or("Claude home directory is unavailable")?;
    let path = find_claude_file(&claude_home.join("projects"), provider_session_id)
        .ok_or_else(|| format!("Claude session '{provider_session_id}' was not found on disk"))?;
    parse_claude_transcript(&path)
}

fn is_main_claude_transcript(path: &Path) -> bool {
    if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
        return false;
    }
    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
        return false;
    };
    // Subagent sidecars live in agent-*.jsonl.
    !stem.starts_with("agent-") && !stem.is_empty()
}

fn find_claude_file(projects_dir: &Path, session_id: &str) -> Option<PathBuf> {
    let target = format!("{session_id}.jsonl");
    let projects = std::fs::read_dir(projects_dir).ok()?;
    for project in projects.flatten() {
        let candidate = project.path().join(&target);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn scan_claude_file(path: &Path) -> Option<ExternalSessionSummary> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mtime = file_mtime_ms(path);
    let fallback_id = path.file_stem()?.to_str()?.to_owned();

    let mut session_id = fallback_id;
    let mut initial_cwd = String::new();
    let mut first_prompt = String::new();
    let mut model: Option<String> = None;
    let mut created_at: Option<i64> = None;
    let mut updated_at = mtime;
    let mut message_count = 0usize;
    let mut sidechain_only = true;

    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if record.get("isSidechain").and_then(Value::as_bool) != Some(true) {
            sidechain_only = false;
        }
        if let Some(id) = record.get("sessionId").and_then(Value::as_str) {
            if !id.trim().is_empty() {
                session_id = id.trim().to_owned();
            }
        }
        // Preserve the earliest cwd so mid-session `cd` never corrupts resume.
        if initial_cwd.is_empty() {
            if let Some(cwd) = record.get("cwd").and_then(Value::as_str) {
                if !cwd.trim().is_empty() {
                    initial_cwd = cwd.trim().to_owned();
                }
            }
        }
        let ts = parse_timestamp_ms(record.get("timestamp"), mtime);
        if ts > 0 {
            created_at = Some(created_at.map_or(ts, |prev| prev.min(ts)));
            updated_at = updated_at.max(ts);
        }

        let record_type = record.get("type").and_then(Value::as_str);
        if !matches!(record_type, Some("user" | "assistant")) {
            continue;
        }
        if record.get("isMeta").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if record_type == Some("assistant") {
            if let Some(m) = record.pointer("/message/model").and_then(Value::as_str) {
                if !m.trim().is_empty() {
                    model = Some(m.trim().to_owned());
                }
            }
        }

        let text = extract_claude_text(record.pointer("/message/content"));
        if !text.is_empty() {
            message_count += 1;
            if record_type == Some("user") && first_prompt.is_empty() {
                first_prompt = text;
            }
        }
    }

    if sidechain_only || (message_count == 0 && initial_cwd.is_empty()) {
        return None;
    }

    let title = summarize_title(&first_prompt, "Claude Code session");
    let preview = summarize_title(&first_prompt, "");
    Some(ExternalSessionSummary {
        provider_session_id: session_id,
        harness: "claude".into(),
        cwd_exists: cwd_exists_on_disk(&initial_cwd),
        cwd: initial_cwd,
        title,
        preview,
        model,
        message_count,
        created_at: created_at.unwrap_or(updated_at),
        updated_at,
        source_kind: "disk".into(),
    })
}

fn parse_claude_transcript(path: &Path) -> Result<ExternalSessionTranscript, String> {
    let summary = scan_claude_file(path).ok_or("Could not parse Claude session summary")?;
    let file = File::open(path).map_err(|e| e.to_string())?;
    let reader = BufReader::new(file);
    let mut messages: Vec<ExternalSessionMessage> = Vec::new();
    let mut tool_index: HashMap<String, (usize, usize)> = HashMap::new();

    for (idx, line) in reader.lines().map_while(Result::ok).enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if record.get("isMeta").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let role = match record.get("type").and_then(Value::as_str) {
            Some("user") => "user",
            Some("assistant") => "assistant",
            _ => continue,
        };
        let ts = record
            .get("timestamp")
            .map(|t| parse_timestamp_ms(Some(t), summary.updated_at));
        let model = record
            .pointer("/message/model")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());

        let content = record.pointer("/message/content");
        let mut text_parts = Vec::new();
        let mut reasoning_parts = Vec::new();
        let mut tool_calls = Vec::new();

        match content {
            Some(Value::String(s)) => {
                if !s.trim().is_empty() {
                    text_parts.push(s.trim().to_owned());
                }
            }
            Some(Value::Array(blocks)) => {
                for block in blocks {
                    match block.get("type").and_then(Value::as_str) {
                        Some("text") => {
                            if let Some(t) = block.get("text").and_then(Value::as_str) {
                                if !t.trim().is_empty() {
                                    text_parts.push(t.trim().to_owned());
                                }
                            }
                        }
                        Some("thinking") => {
                            if let Some(t) = block.get("thinking").and_then(Value::as_str) {
                                if !t.trim().is_empty() {
                                    reasoning_parts.push(t.trim().to_owned());
                                }
                            }
                        }
                        Some("tool_use") if role == "assistant" => {
                            let id = block
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            let name = block
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .to_owned();
                            let args_preview = block
                                .get("input")
                                .and_then(|v| summarize_json_preview(v, 400));
                            tool_calls.push(ExternalSessionToolCall {
                                id: if id.is_empty() {
                                    format!("claude-tool-{idx}-{}", tool_calls.len())
                                } else {
                                    id
                                },
                                name,
                                args_preview,
                                output_preview: None,
                                status: Some("completed".into()),
                            });
                        }
                        Some("tool_result") if role == "user" => {
                            if let Some(use_id) = block.get("tool_use_id").and_then(Value::as_str) {
                                if let Some(&(msg_idx, tc_idx)) = tool_index.get(use_id) {
                                    let is_err = block.get("is_error").and_then(Value::as_bool)
                                        == Some(true);
                                    let out = extract_claude_text(block.get("content"));
                                    if let Some(tc) = messages
                                        .get_mut(msg_idx)
                                        .and_then(|m| m.tool_calls.get_mut(tc_idx))
                                    {
                                        tc.status = Some(if is_err {
                                            "failed".into()
                                        } else {
                                            "completed".into()
                                        });
                                        if !out.is_empty() {
                                            tc.output_preview = Some(cap_text(&out, 1200));
                                        }
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }

        let joined_text = text_parts.join("\n\n");
        let joined_reasoning = if reasoning_parts.is_empty() {
            None
        } else {
            Some(cap_text(&reasoning_parts.join("\n\n"), 4000))
        };
        if joined_text.is_empty() && joined_reasoning.is_none() && tool_calls.is_empty() {
            continue;
        }
        let msg_idx = messages.len();
        for (tc_idx, tc) in tool_calls.iter().enumerate() {
            tool_index.insert(tc.id.clone(), (msg_idx, tc_idx));
        }
        let msg_id = record
            .get("uuid")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("claude-msg-{idx}"));
        messages.push(ExternalSessionMessage {
            id: msg_id,
            role: role.into(),
            text: cap_text(&joined_text, 24_000),
            reasoning: joined_reasoning,
            model,
            timestamp: ts,
            tool_calls,
        });
    }

    Ok(ExternalSessionTranscript { summary, messages })
}

fn extract_claude_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(s)) => s.trim().to_owned(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| {
                if item.get("type").and_then(Value::as_str) == Some("text") {
                    item.get("text")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_owned())
                } else {
                    None
                }
            })
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n"),
        _ => String::new(),
    }
}
