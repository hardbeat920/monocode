use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::Value;

use crate::cursor_store::{
    cursor_content_text, open_cursor_store, read_cursor_metadata, MAX_BLOB_BYTES,
};

use super::{
    cap_text, clean_prompt_text, cwd_exists_on_disk, file_mtime_ms, parse_timestamp_ms,
    summarize_json_preview, summarize_title, ExternalSessionMessage, ExternalSessionSummary,
    ExternalSessionToolCall, ExternalSessionTranscript, ScanRoots,
};

pub(crate) fn list_sessions(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    let Some(cursor_dir) = &roots.cursor_dir else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for path in collect_cursor_stores(cursor_dir) {
        if let Some(summary) = scan_cursor_store(&path) {
            if seen.insert(summary.provider_session_id.clone()) {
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
    let cursor_dir = roots
        .cursor_dir
        .as_ref()
        .ok_or("Cursor directory is unavailable")?;
    for path in collect_cursor_stores(cursor_dir) {
        if let Ok(conn) = open_cursor_store(&path) {
            if let Ok(meta) = read_cursor_metadata(&conn) {
                if meta.get("subagentInfo").is_some() {
                    continue;
                }
                let agent_id = meta
                    .get("agentId")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or_else(|| {
                        path.parent()
                            .and_then(|p| p.file_name())
                            .and_then(|n| n.to_str())
                            .map(str::to_owned)
                    });
                if agent_id.as_deref() == Some(provider_session_id) {
                    return parse_cursor_transcript(&path, &conn, &meta);
                }
            }
        }
    }
    Err(format!(
        "Cursor session '{provider_session_id}' was not found on disk"
    ))
}

fn collect_cursor_stores(cursor_dir: &Path) -> Vec<PathBuf> {
    // Prefer `acp-sessions` (directly resumable via ACP `session/load`) before `chats`.
    let mut roots = vec![cursor_dir.join("acp-sessions")];
    if let Ok(projects) = std::fs::read_dir(cursor_dir.join("chats")) {
        roots.extend(projects.flatten().map(|entry| entry.path()));
    }
    let mut stores = Vec::new();
    for root in roots {
        let Ok(sessions) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in sessions.flatten() {
            let db_path = entry.path().join("store.db");
            if db_path.is_file() {
                stores.push(db_path);
            }
        }
    }
    stores
}

fn extract_cursor_cwd(meta: &Value, first_user_raw: &str) -> String {
    for key in ["workspacePath", "cwd", "workingDirectory", "projectPath"] {
        if let Some(val) = meta.get(key).and_then(Value::as_str) {
            if !val.trim().is_empty() {
                return val.trim().to_owned();
            }
        }
    }
    if let Some(first_root) = meta
        .pointer("/workspaceRoots/0")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    {
        return first_root.trim().to_owned();
    }
    for line in first_user_raw.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Workspace Path:") {
            let path = rest.trim();
            if !path.is_empty() {
                return path.to_owned();
            }
        }
    }
    String::new()
}

fn scan_cursor_store(path: &Path) -> Option<ExternalSessionSummary> {
    let conn = open_cursor_store(path).ok()?;
    let meta = read_cursor_metadata(&conn).ok()?;
    if meta.get("subagentInfo").is_some() {
        return None;
    }
    let session_id = meta
        .get("agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            path.parent()?
                .file_name()?
                .to_str()
                .map(|s| s.trim().to_owned())
        })?;

    let mtime = file_mtime_ms(path);
    let created_at = parse_timestamp_ms(meta.get("createdAt"), mtime);
    let updated_at = parse_timestamp_ms(meta.get("updatedAt"), mtime).max(created_at);

    let mut first_user_raw = String::new();
    let mut message_count = 0usize;
    let mut model = meta
        .get("lastUsedModel")
        .or_else(|| meta.get("model"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());

    if let Ok(mut stmt) = conn.prepare(
        "SELECT data FROM blobs WHERE length(data) <= ?1 AND substr(data, 1, 1) = x'7b' ORDER BY rowid ASC LIMIT 200",
    ) {
        if let Ok(rows) = stmt.query_map([MAX_BLOB_BYTES as i64], |row| row.get::<_, Vec<u8>>(0)) {
            for data in rows.flatten() {
                let Ok(val) = serde_json::from_slice::<Value>(&data) else {
                    continue;
                };
                let role = val.get("role").and_then(Value::as_str);
                if matches!(role, Some("user" | "assistant")) {
                    message_count += 1;
                }
                if role == Some("user") && first_user_raw.is_empty() {
                    let raw = cursor_content_text(val.get("content"));
                    if !raw.trim().is_empty() {
                        first_user_raw = raw;
                    }
                }
                if role == Some("assistant") && model.is_none() {
                    if let Some(m) = val
                        .pointer("/providerOptions/cursor/systemPromptFingerprint/model")
                        .and_then(Value::as_str)
                    {
                        if !m.trim().is_empty() {
                            model = Some(m.trim().to_owned());
                        }
                    }
                }
            }
        }
    }

    let cwd = extract_cursor_cwd(&meta, &first_user_raw);
    let meta_name = meta
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let cleaned_first = clean_prompt_text(&first_user_raw);
    let title_src = if !meta_name.is_empty() && !meta_name.eq_ignore_ascii_case("New Agent") {
        meta_name
    } else {
        &cleaned_first
    };
    let title = summarize_title(title_src, "Cursor session");
    let preview = summarize_title(&cleaned_first, meta_name);

    Some(ExternalSessionSummary {
        provider_session_id: session_id,
        harness: "cursor".into(),
        cwd_exists: cwd_exists_on_disk(&cwd),
        cwd,
        title,
        preview,
        model,
        message_count,
        created_at,
        updated_at,
        source_kind: "disk".into(),
    })
}

fn parse_cursor_transcript(
    path: &Path,
    conn: &Connection,
    meta: &Value,
) -> Result<ExternalSessionTranscript, String> {
    let mut summary = scan_cursor_store(path).ok_or("Could not parse Cursor session metadata")?;
    let mut stmt = conn
        .prepare(
            "SELECT id, data FROM blobs WHERE length(data) <= ?1 AND substr(data, 1, 1) = x'7b' ORDER BY rowid ASC LIMIT 1200",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([MAX_BLOB_BYTES as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
        })
        .map_err(|e| e.to_string())?;

    let mut messages: Vec<ExternalSessionMessage> = Vec::new();
    let mut tool_index: HashMap<String, (usize, usize)> = HashMap::new();

    for (blob_id, data) in rows.flatten() {
        let Ok(val) = serde_json::from_slice::<Value>(&data) else {
            continue;
        };
        let Some(role) = val.get("role").and_then(Value::as_str) else {
            continue;
        };
        let content = val.get("content");

        if role == "tool" {
            if let Some(parts) = content.and_then(Value::as_array) {
                for part in parts {
                    if part.get("type").and_then(Value::as_str) == Some("tool-result") {
                        if let Some(call_id) = part.get("toolCallId").and_then(Value::as_str) {
                            if let Some(&(msg_idx, tc_idx)) = tool_index.get(call_id) {
                                let is_err =
                                    part.get("isError").and_then(Value::as_bool) == Some(true);
                                let out = cursor_content_text(part.get("result"));
                                if let Some(tc) = messages
                                    .get_mut(msg_idx)
                                    .and_then(|m| m.tool_calls.get_mut(tc_idx))
                                {
                                    tc.status = Some(if is_err {
                                        "failed".into()
                                    } else {
                                        "completed".into()
                                    });
                                    if !out.trim().is_empty() {
                                        tc.output_preview = Some(cap_text(out.trim(), 1200));
                                    }
                                }
                            }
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

        match content {
            Some(Value::String(s)) => {
                let cleaned = if role == "user" {
                    clean_prompt_text(s)
                } else {
                    s.trim().to_owned()
                };
                if !cleaned.is_empty() {
                    text_parts.push(cleaned);
                }
            }
            Some(Value::Array(parts)) => {
                for (idx, part) in parts.iter().enumerate() {
                    match part.get("type").and_then(Value::as_str) {
                        Some("text") => {
                            if let Some(t) = part.get("text").and_then(Value::as_str) {
                                let cleaned = if role == "user" {
                                    clean_prompt_text(t)
                                } else {
                                    t.trim().to_owned()
                                };
                                if !cleaned.is_empty() {
                                    text_parts.push(cleaned);
                                }
                            }
                        }
                        Some("reasoning") if role == "assistant" => {
                            if let Some(t) = part.get("text").and_then(Value::as_str) {
                                if !t.trim().is_empty() {
                                    reasoning_parts.push(t.trim().to_owned());
                                }
                            }
                        }
                        Some("tool-call") if role == "assistant" => {
                            let call_id = part
                                .get("toolCallId")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            let name = part
                                .get("toolName")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .to_owned();
                            let args_preview = part
                                .get("args")
                                .and_then(|a| summarize_json_preview(a, 400));
                            tool_calls.push(ExternalSessionToolCall {
                                id: if call_id.is_empty() {
                                    format!("{blob_id}-tool-{idx}")
                                } else {
                                    call_id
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
        let model = val
            .pointer("/providerOptions/cursor/systemPromptFingerprint/model")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                meta.get("lastUsedModel")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_owned())
            });
        messages.push(ExternalSessionMessage {
            id: blob_id,
            role: role.into(),
            text: cap_text(&joined_text, 24_000),
            reasoning: joined_reasoning,
            model,
            timestamp: None,
            tool_calls,
        });
    }

    summary.message_count = messages.len();
    Ok(ExternalSessionTranscript { summary, messages })
}
