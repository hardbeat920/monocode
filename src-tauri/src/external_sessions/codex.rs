use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde_json::Value;

use crate::codex_pulse_store::state_db;

use super::{
    cap_text, cwd_exists_on_disk, file_mtime_ms, parse_timestamp_ms, summarize_json_preview,
    summarize_title, ExternalSessionMessage, ExternalSessionSummary, ExternalSessionToolCall,
    ExternalSessionTranscript, ScanRoots,
};

pub(crate) fn list_sessions(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    let Some(codex_home) = &roots.codex_home else {
        return Vec::new();
    };
    let child_threads = spawned_child_threads(codex_home);
    let mut files = Vec::new();
    collect_rollouts(&codex_home.join("sessions"), &mut files);
    collect_rollouts(&codex_home.join("archived_sessions"), &mut files);

    files
        .into_iter()
        .filter_map(|path| scan_rollout(&path, &child_threads))
        .collect()
}

pub(crate) fn read_session(
    roots: &ScanRoots,
    provider_session_id: &str,
) -> Result<ExternalSessionTranscript, String> {
    let codex_home = roots
        .codex_home
        .as_ref()
        .ok_or("Codex home directory is unavailable")?;
    let path =
        crate::codex_pulse_store::find_thread(&codex_home.join("sessions"), provider_session_id)
            .ok()
            .flatten()
            .or_else(|| {
                crate::codex_pulse_store::find_thread(
                    &codex_home.join("archived_sessions"),
                    provider_session_id,
                )
                .ok()
                .flatten()
            })
            .ok_or_else(|| {
                format!("Codex session '{provider_session_id}' was not found on disk")
            })?;

    parse_rollout_transcript(&path)
}

fn spawned_child_threads(codex_home: &Path) -> HashSet<String> {
    let Ok(Some(path)) = state_db(codex_home) else {
        return HashSet::new();
    };
    let Ok(db) = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return HashSet::new();
    };
    let Ok(mut stmt) = db.prepare("SELECT child_thread_id FROM thread_spawn_edges") else {
        return HashSet::new();
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else {
        return HashSet::new();
    };
    rows.filter_map(Result::ok).collect()
}

fn collect_rollouts(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_rollouts(&path, out);
        } else if is_rollout_file(&path) {
            out.push(path);
        }
    }
}

fn is_rollout_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    name.ends_with(".jsonl") || name.ends_with(".jsonl.zst")
}

fn open_rollout_reader(path: &Path) -> Result<BufReader<Box<dyn std::io::Read>>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let reader: Box<dyn std::io::Read> = if path.extension().is_some_and(|ext| ext == "zst") {
        Box::new(zstd::stream::read::Decoder::new(file).map_err(|e| e.to_string())?)
    } else {
        Box::new(file)
    };
    Ok(BufReader::new(reader))
}

fn id_from_rollout_filename(path: &Path) -> String {
    let raw = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .trim_end_matches(".zst")
        .trim_end_matches(".jsonl");
    raw.strip_prefix("rollout-").unwrap_or(raw).to_owned()
}

fn scan_rollout(path: &Path, child_threads: &HashSet<String>) -> Option<ExternalSessionSummary> {
    let reader = open_rollout_reader(path).ok()?;
    let mtime = file_mtime_ms(path);

    let mut session_id = String::new();
    let mut initial_cwd = String::new();
    let mut first_prompt = String::new();
    let mut model: Option<String> = None;
    let mut created_at: Option<i64> = None;
    let mut updated_at = mtime;
    let mut message_count = 0usize;

    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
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

        let record_type = record.get("type").and_then(Value::as_str);
        let payload = record.get("payload");
        if record_type == Some("session_meta") {
            if session_id.is_empty() {
                if let Some(id) = payload.and_then(|p| p.get("id")).and_then(Value::as_str) {
                    session_id = id.trim().to_owned();
                }
            }
            if initial_cwd.is_empty() {
                if let Some(cwd) = payload.and_then(|p| p.get("cwd")).and_then(Value::as_str) {
                    initial_cwd = cwd.trim().to_owned();
                }
            }
            if payload
                .and_then(|p| p.pointer("/source/subagent"))
                .is_some()
            {
                return None;
            }
        } else if record_type == Some("turn_context") {
            if initial_cwd.is_empty() {
                if let Some(cwd) = payload.and_then(|p| p.get("cwd")).and_then(Value::as_str) {
                    initial_cwd = cwd.trim().to_owned();
                }
            }
            if let Some(m) = payload.and_then(|p| p.get("model")).and_then(Value::as_str) {
                if !m.trim().is_empty() {
                    model = Some(m.trim().to_owned());
                }
            }
        } else if record_type == Some("event_msg") {
            let kind = payload.and_then(|p| p.get("type")).and_then(Value::as_str);
            if kind == Some("user_message") {
                message_count += 1;
                if first_prompt.is_empty() {
                    if let Some(msg) = payload
                        .and_then(|p| p.get("message"))
                        .and_then(Value::as_str)
                    {
                        let cleaned = super::clean_prompt_text(msg);
                        if !cleaned.is_empty() {
                            first_prompt = cleaned;
                        }
                    }
                }
            } else if kind == Some("agent_message") {
                message_count += 1;
            }
        } else if record_type == Some("response_item") {
            let kind = payload.and_then(|p| p.get("type")).and_then(Value::as_str);
            if kind == Some("message") {
                let role = payload.and_then(|p| p.get("role")).and_then(Value::as_str);
                if matches!(role, Some("user" | "assistant")) {
                    let text = extract_codex_response_text(payload);
                    if !text.is_empty() {
                        message_count += 1;
                        if role == Some("user") && first_prompt.is_empty() {
                            let cleaned = super::clean_prompt_text(&text);
                            if !cleaned.is_empty() {
                                first_prompt = cleaned;
                            }
                        }
                    }
                }
            }
        }
    }

    if session_id.is_empty() {
        session_id = id_from_rollout_filename(path);
    }
    if session_id.is_empty() || child_threads.contains(&session_id) {
        return None;
    }

    let title = summarize_title(&first_prompt, "Codex session");
    let preview = summarize_title(&first_prompt, "");
    Some(ExternalSessionSummary {
        provider_session_id: session_id,
        harness: "codex".into(),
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

fn parse_rollout_transcript(path: &Path) -> Result<ExternalSessionTranscript, String> {
    let summary = scan_rollout(path, &HashSet::new()).ok_or("Could not parse Codex rollout")?;
    let reader = open_rollout_reader(path)?;

    let mut messages: Vec<ExternalSessionMessage> = Vec::new();
    let mut tool_index: HashMap<String, (usize, usize)> = HashMap::new();
    let mut current_model: Option<String> = None;
    let mut saw_event_user_or_agent = false;

    // Rollout files often emit BOTH `event_msg` (`user_message`/`agent_message`) and
    // `response_item` (`message`). Prefer `event_msg` for conversation turns when
    // present, and merge tool calls from `response_item`.
    let lines: Vec<Value> = reader
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
        .collect();

    for record in &lines {
        if record.get("type").and_then(Value::as_str) == Some("event_msg") {
            let kind = record.pointer("/payload/type").and_then(Value::as_str);
            if matches!(kind, Some("user_message" | "agent_message")) {
                saw_event_user_or_agent = true;
                break;
            }
        }
    }

    let mut pending_reasoning: Vec<String> = Vec::new();
    let mut pending_tools: Vec<ExternalSessionToolCall> = Vec::new();

    for (idx, record) in lines.iter().enumerate() {
        let ts = record
            .get("timestamp")
            .map(|t| parse_timestamp_ms(Some(t), summary.updated_at));
        let record_type = record.get("type").and_then(Value::as_str);
        let payload = record.get("payload");

        if record_type == Some("turn_context") {
            if let Some(m) = payload.and_then(|p| p.get("model")).and_then(Value::as_str) {
                if !m.trim().is_empty() {
                    current_model = Some(m.trim().to_owned());
                }
            }
            continue;
        }

        if record_type == Some("event_msg") {
            let kind = payload.and_then(|p| p.get("type")).and_then(Value::as_str);
            match kind {
                Some("user_message") => {
                    let text = payload
                        .and_then(|p| p.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    if !text.is_empty() {
                        messages.push(ExternalSessionMessage {
                            id: format!("codex-u-{idx}"),
                            role: "user".into(),
                            text: cap_text(text, 24_000),
                            reasoning: None,
                            model: None,
                            timestamp: ts,
                            tool_calls: Vec::new(),
                        });
                    }
                }
                Some("agent_reasoning") => {
                    if let Some(text) = payload.and_then(|p| p.get("text")).and_then(Value::as_str)
                    {
                        if !text.trim().is_empty() {
                            pending_reasoning.push(text.trim().to_owned());
                        }
                    }
                }
                Some("agent_message") => {
                    let text = payload
                        .and_then(|p| p.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let reasoning = if pending_reasoning.is_empty() {
                        None
                    } else {
                        Some(cap_text(&pending_reasoning.join("\n\n"), 4000))
                    };
                    pending_reasoning.clear();
                    let tools = std::mem::take(&mut pending_tools);
                    if !text.is_empty() || reasoning.is_some() || !tools.is_empty() {
                        let msg_idx = messages.len();
                        for (tc_idx, tc) in tools.iter().enumerate() {
                            tool_index.insert(tc.id.clone(), (msg_idx, tc_idx));
                        }
                        messages.push(ExternalSessionMessage {
                            id: format!("codex-a-{idx}"),
                            role: "assistant".into(),
                            text: cap_text(text, 24_000),
                            reasoning,
                            model: current_model.clone(),
                            timestamp: ts,
                            tool_calls: tools,
                        });
                    }
                }
                _ => {}
            }
            continue;
        }

        if record_type == Some("response_item") {
            let kind = payload.and_then(|p| p.get("type")).and_then(Value::as_str);
            match kind {
                Some("message") if !saw_event_user_or_agent => {
                    let role = payload.and_then(|p| p.get("role")).and_then(Value::as_str);
                    if !matches!(role, Some("user" | "assistant")) {
                        continue;
                    }
                    let text = extract_codex_response_text(payload);
                    if text.is_empty() {
                        continue;
                    }
                    let tools = if role == Some("assistant") {
                        std::mem::take(&mut pending_tools)
                    } else {
                        Vec::new()
                    };
                    let msg_idx = messages.len();
                    for (tc_idx, tc) in tools.iter().enumerate() {
                        tool_index.insert(tc.id.clone(), (msg_idx, tc_idx));
                    }
                    messages.push(ExternalSessionMessage {
                        id: format!("codex-r-{idx}"),
                        role: role.unwrap_or("assistant").into(),
                        text: cap_text(&text, 24_000),
                        reasoning: None,
                        model: if role == Some("assistant") {
                            current_model.clone()
                        } else {
                            None
                        },
                        timestamp: ts,
                        tool_calls: tools,
                    });
                }
                Some("function_call" | "custom_tool_call" | "local_shell_call") => {
                    let call_id = payload
                        .and_then(|p| p.get("call_id"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    let name = payload
                        .and_then(|p| p.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(if kind == Some("local_shell_call") {
                            "shell"
                        } else {
                            "tool"
                        })
                        .to_owned();
                    let args_preview = payload
                        .and_then(|p| p.get("arguments").or_else(|| p.get("input")))
                        .and_then(|v| summarize_json_preview(v, 400));
                    pending_tools.push(ExternalSessionToolCall {
                        id: if call_id.is_empty() {
                            format!("codex-tool-{idx}")
                        } else {
                            call_id
                        },
                        name,
                        args_preview,
                        output_preview: None,
                        status: Some("completed".into()),
                    });
                }
                Some("function_call_output" | "custom_tool_call_output") => {
                    let call_id = payload
                        .and_then(|p| p.get("call_id"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let out = payload
                        .and_then(|p| p.get("output"))
                        .and_then(|v| summarize_json_preview(v, 1200));
                    if let Some(tc) = pending_tools.iter_mut().find(|t| t.id == call_id) {
                        tc.output_preview = out;
                    } else if let Some(&(msg_idx, tc_idx)) = tool_index.get(call_id) {
                        if let Some(tc) = messages
                            .get_mut(msg_idx)
                            .and_then(|m| m.tool_calls.get_mut(tc_idx))
                        {
                            tc.output_preview = out;
                        }
                    }
                }
                _ => {}
            }
        }
    }

    if !pending_tools.is_empty() || !pending_reasoning.is_empty() {
        messages.push(ExternalSessionMessage {
            id: "codex-trailing".into(),
            role: "assistant".into(),
            text: String::new(),
            reasoning: if pending_reasoning.is_empty() {
                None
            } else {
                Some(cap_text(&pending_reasoning.join("\n\n"), 4000))
            },
            model: current_model,
            timestamp: Some(summary.updated_at),
            tool_calls: pending_tools,
        });
    }

    Ok(ExternalSessionTranscript { summary, messages })
}

fn extract_codex_response_text(payload: Option<&Value>) -> String {
    let Some(content) = payload
        .and_then(|p| p.get("content"))
        .and_then(Value::as_array)
    else {
        return String::new();
    };
    content
        .iter()
        .filter_map(|item| {
            let kind = item.get("type").and_then(Value::as_str);
            if matches!(kind, Some("input_text" | "output_text" | "text")) {
                item.get("text")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_owned())
            } else {
                None
            }
        })
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}
