use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    cap_text, cwd_exists_on_disk, file_mtime_ms, parse_timestamp_ms, summarize_json_preview,
    summarize_title, ExternalSessionMessage, ExternalSessionSummary, ExternalSessionToolCall,
    ExternalSessionTranscript,
};

pub(crate) fn list_sessions(harness: &str, root: Option<&Path>) -> Vec<ExternalSessionSummary> {
    let Some(dir) = root else {
        return Vec::new();
    };
    let mut files = Vec::new();
    collect_jsonl(dir, &mut files);
    files
        .into_iter()
        .filter_map(|path| scan_pi_file(harness, &path))
        .collect()
}

pub(crate) fn read_session(
    harness: &str,
    root: Option<&Path>,
    provider_session_id: &str,
) -> Result<ExternalSessionTranscript, String> {
    let dir = root.ok_or_else(|| format!("{harness} sessions directory is unavailable"))?;
    let mut files = Vec::new();
    collect_jsonl(dir, &mut files);
    for path in files {
        if let Some(summary) = scan_pi_file(harness, &path) {
            if summary.provider_session_id == provider_session_id {
                return parse_pi_transcript(harness, &path, summary);
            }
        }
    }
    Err(format!(
        "{harness} session '{provider_session_id}' was not found on disk"
    ))
}

fn collect_jsonl(dir: &Path, out: &mut Vec<PathBuf>) {
    // Pi/omp store main session logs at `<root>/<project-slug>/<session>.jsonl`
    // (or `<root>/<session>.jsonl`). Deeper `<session-id>/` subfolders hold
    // companion logs and subagent transcripts and must not be scanned as sessions.
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("jsonl") && path.is_file() {
            out.push(path);
        } else if path.is_dir() {
            let Ok(proj_entries) = std::fs::read_dir(&path) else {
                continue;
            };
            for sub in proj_entries.flatten() {
                let sub_path = sub.path();
                if sub_path.extension().and_then(|e| e.to_str()) == Some("jsonl")
                    && sub_path.is_file()
                {
                    out.push(sub_path);
                }
            }
        }
    }
}

fn id_from_filename(path: &Path) -> String {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    if let Some((_, suffix)) = stem.rsplit_once('_') {
        if !suffix.is_empty() {
            return suffix.to_owned();
        }
    }
    stem.to_owned()
}

fn scan_pi_file(harness: &str, path: &Path) -> Option<ExternalSessionSummary> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mtime = file_mtime_ms(path);

    let mut session_id = String::new();
    let mut cwd = String::new();
    let mut first_prompt = String::new();
    let mut model: Option<String> = None;
    let mut created_at: Option<i64> = None;
    let mut updated_at = mtime;
    let mut message_count = 0usize;

    for (line_idx, line) in reader.lines().map_while(Result::ok).enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Skip expensive JSON DOM allocation for oversized blob lines once core
        // summary metadata has already been captured, or for non-session/message records.
        let looks_session =
            trimmed.contains("\"type\":\"session\"") || trimmed.contains("\"type\": \"session\"");
        let looks_message =
            trimmed.contains("\"type\":\"message\"") || trimmed.contains("\"type\": \"message\"");
        if !looks_session && !looks_message {
            continue;
        }
        if line_idx > 120
            && !first_prompt.is_empty()
            && !cwd.is_empty()
            && (model.is_some() || line_idx > 300)
        {
            break;
        }
        if !first_prompt.is_empty() && !cwd.is_empty() && trimmed.len() > 32_768 {
            if looks_message
                && (trimmed.contains("\"role\":\"user\"")
                    || trimmed.contains("\"role\": \"user\"")
                    || trimmed.contains("\"role\":\"assistant\"")
                    || trimmed.contains("\"role\": \"assistant\""))
            {
                message_count += 1;
            }
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let ts = parse_timestamp_ms(record.get("timestamp"), mtime);
        if ts > 0 {
            created_at = Some(created_at.map_or(ts, |prev| prev.min(ts)));
            updated_at = updated_at.max(ts);
        }
        match record.get("type").and_then(Value::as_str) {
            Some("session") => {
                if session_id.is_empty() {
                    if let Some(id) = record.get("id").and_then(Value::as_str) {
                        session_id = id.trim().to_owned();
                    }
                }
                if cwd.is_empty() {
                    if let Some(dir) = record.get("cwd").and_then(Value::as_str) {
                        cwd = dir.trim().to_owned();
                    }
                }
            }
            Some("message") => {
                let role = record.pointer("/message/role").and_then(Value::as_str);
                if !matches!(role, Some("user" | "assistant")) {
                    continue;
                }
                if role == Some("assistant") {
                    if let Some(m) = extract_pi_model(&record) {
                        model = Some(m);
                    }
                }
                let text = extract_pi_text(record.pointer("/message/content"));
                if !text.is_empty() {
                    message_count += 1;
                    if role == Some("user") && first_prompt.is_empty() {
                        first_prompt = text;
                    }
                }
            }
            _ => {}
        }
    }

    if session_id.is_empty() {
        session_id = id_from_filename(path);
    }
    if session_id.is_empty() || (message_count == 0 && cwd.is_empty()) {
        return None;
    }

    let label = if harness == "omp" { "omp" } else { "Pi" };
    let title = summarize_title(&first_prompt, &format!("{label} session"));
    let preview = summarize_title(&first_prompt, "");
    Some(ExternalSessionSummary {
        provider_session_id: session_id,
        harness: harness.to_owned(),
        cwd_exists: cwd_exists_on_disk(&cwd),
        cwd,
        title,
        preview,
        model,
        message_count,
        created_at: created_at.unwrap_or(updated_at),
        updated_at,
        source_kind: "disk".into(),
    })
}

fn parse_pi_transcript(
    harness: &str,
    path: &Path,
    summary: ExternalSessionSummary,
) -> Result<ExternalSessionTranscript, String> {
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
        if record.get("type").and_then(Value::as_str) != Some("message") {
            continue;
        }
        let Some(msg) = record.get("message") else {
            continue;
        };
        let role = msg.get("role").and_then(Value::as_str).unwrap_or("");
        if role == "toolResult" {
            if let Some(call_id) = msg.get("toolCallId").and_then(Value::as_str) {
                if let Some(&(msg_idx, tc_idx)) = tool_index.get(call_id) {
                    let is_err = msg.get("isError").and_then(Value::as_bool) == Some(true);
                    let out = extract_pi_text(msg.get("content"));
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
            continue;
        }
        if !matches!(role, "user" | "assistant") {
            continue;
        }

        let mut text_parts = Vec::new();
        let mut reasoning_parts = Vec::new();
        let mut tool_calls = Vec::new();

        match msg.get("content") {
            Some(Value::String(s)) => {
                if !s.trim().is_empty() {
                    text_parts.push(s.trim().to_owned());
                }
            }
            Some(Value::Array(blocks)) => {
                for (b_idx, block) in blocks.iter().enumerate() {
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
                        Some("toolCall" | "tool_use") if role == "assistant" => {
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
                                .get("arguments")
                                .or_else(|| block.get("input"))
                                .and_then(|v| summarize_json_preview(v, 400));
                            tool_calls.push(ExternalSessionToolCall {
                                id: if id.is_empty() {
                                    format!("{harness}-tool-{idx}-{b_idx}")
                                } else {
                                    id
                                },
                                name,
                                args_preview,
                                output_preview: None,
                                status: Some("completed".into()),
                            });
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }

        let text = text_parts.join("\n\n");
        let reasoning = if reasoning_parts.is_empty() {
            None
        } else {
            Some(cap_text(&reasoning_parts.join("\n\n"), 4000))
        };
        if text.is_empty() && reasoning.is_none() && tool_calls.is_empty() {
            continue;
        }
        let msg_idx = messages.len();
        for (tc_idx, tc) in tool_calls.iter().enumerate() {
            tool_index.insert(tc.id.clone(), (msg_idx, tc_idx));
        }
        messages.push(ExternalSessionMessage {
            id: record
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{harness}-msg-{idx}")),
            role: role.into(),
            text: cap_text(&text, 24_000),
            reasoning,
            model: extract_pi_model(&record),
            timestamp: record
                .get("timestamp")
                .map(|t| parse_timestamp_ms(Some(t), summary.updated_at)),
            tool_calls,
        });
    }

    Ok(ExternalSessionTranscript { summary, messages })
}

fn extract_pi_model(record: &Value) -> Option<String> {
    let provider = record
        .pointer("/message/provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let model = record
        .pointer("/message/model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match (provider, model) {
        (Some(p), Some(m)) if !m.contains('/') => Some(format!("{p}/{m}")),
        (_, Some(m)) => Some(m.to_owned()),
        _ => None,
    }
}

fn extract_pi_text(value: Option<&Value>) -> String {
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
