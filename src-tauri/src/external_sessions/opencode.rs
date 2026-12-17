use std::collections::HashMap;
use std::path::Path;

use rusqlite::Connection;
use serde_json::Value;

use crate::cursor_store::open_cursor_store;

use super::{
    cap_text, cwd_exists_on_disk, file_mtime_ms, parse_timestamp_ms, summarize_json_preview,
    summarize_title, ExternalSessionMessage, ExternalSessionSummary, ExternalSessionToolCall,
    ExternalSessionTranscript, ScanRoots,
};

pub(crate) fn list_sessions(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    let mut out = Vec::new();
    for data_dir in &roots.opencode_data_dirs {
        let db_path = data_dir.join("opencode.db");
        if db_path.is_file() {
            if let Ok(db) = open_cursor_store(&db_path) {
                out.extend(list_from_sqlite(&db));
            }
        }
        out.extend(list_from_legacy_storage(&data_dir.join("storage")));
    }
    out
}

pub(crate) fn read_session(
    roots: &ScanRoots,
    provider_session_id: &str,
) -> Result<ExternalSessionTranscript, String> {
    for data_dir in &roots.opencode_data_dirs {
        let db_path = data_dir.join("opencode.db");
        if db_path.is_file() {
            if let Ok(db) = open_cursor_store(&db_path) {
                if let Some(tx) = read_from_sqlite(&db, provider_session_id) {
                    return Ok(tx);
                }
            }
        }
        if let Some(tx) = read_from_legacy_storage(&data_dir.join("storage"), provider_session_id) {
            return Ok(tx);
        }
    }
    Err(format!(
        "OpenCode session '{provider_session_id}' was not found on disk"
    ))
}

fn table_exists(db: &Connection, table: &str) -> bool {
    db.query_row(
        "SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?1 LIMIT 1",
        [table],
        |row| row.get::<_, i64>(0),
    )
    .is_ok()
}

fn has_column(db: &Connection, table: &str, column: &str) -> bool {
    let Ok(mut stmt) = db.prepare(&format!("PRAGMA table_info({table})")) else {
        return false;
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1)) else {
        return false;
    };
    #[allow(clippy::let_and_return)]
    let found = rows.filter_map(Result::ok).any(|name| name == column);
    found
}

fn list_from_sqlite(db: &Connection) -> Vec<ExternalSessionSummary> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    if table_exists(db, "session_v2") {
        if let Ok(mut stmt) = db.prepare(
            "SELECT id, directory, title, model, time_created, time_updated, parent_id FROM session_v2 ORDER BY time_updated DESC LIMIT 300",
        ) {
            if let Ok(rows) = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                ))
            }) {
                for (id, directory, title_opt, model_raw, created, updated, parent_id) in
                    rows.flatten()
                {
                    if parent_id.as_deref().is_some_and(|p| !p.trim().is_empty()) {
                        continue;
                    }
                    if !seen.insert(id.clone()) {
                        continue;
                    }
                    let cwd = directory.unwrap_or_default().trim().to_owned();
                    let created_at = parse_timestamp_ms(created.map(Value::from).as_ref(), 0);
                    let updated_at =
                        parse_timestamp_ms(updated.map(Value::from).as_ref(), created_at);
                    let msg_count: i64 = db
                        .query_row(
                            "SELECT COUNT(*) FROM session_message WHERE session_id = ?1 AND type IN ('user', 'assistant')",
                            [&id],
                            |r| r.get(0),
                        )
                        .unwrap_or(0);
                    let model = model_raw
                        .as_deref()
                        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                        .and_then(|val| extract_opencode_model(&val));
                    let raw_title = title_opt.unwrap_or_default();
                    let title = summarize_title(&raw_title, "OpenCode session");
                    out.push(ExternalSessionSummary {
                        provider_session_id: id,
                        harness: "opencode".into(),
                        cwd_exists: cwd_exists_on_disk(&cwd),
                        cwd,
                        title: title.clone(),
                        preview: title,
                        model,
                        message_count: msg_count.max(0) as usize,
                        created_at,
                        updated_at,
                        source_kind: "disk".into(),
                    });
                }
            }
        }
    }

    if !table_exists(db, "session") {
        return out;
    }

    let has_parent = has_column(db, "session", "parent_id");
    let query = if has_parent {
        "SELECT id, directory, title, time_created, time_updated, parent_id FROM session ORDER BY time_updated DESC LIMIT 300"
    } else {
        "SELECT id, directory, title, time_created, time_updated, NULL FROM session ORDER BY time_updated DESC LIMIT 300"
    };
    let Ok(mut stmt) = db.prepare(query) else {
        return out;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<i64>>(3)?,
            row.get::<_, Option<i64>>(4)?,
            row.get::<_, Option<String>>(5)?,
        ))
    }) else {
        return out;
    };

    for row in rows.flatten() {
        let (id, directory, title_opt, created, updated, parent_id) = row;
        if parent_id.as_deref().is_some_and(|p| !p.trim().is_empty()) {
            continue;
        }
        if !seen.insert(id.clone()) {
            continue;
        }
        let cwd = directory.unwrap_or_default().trim().to_owned();
        let created_at = parse_timestamp_ms(created.map(Value::from).as_ref(), 0);
        let updated_at = parse_timestamp_ms(updated.map(Value::from).as_ref(), created_at);
        let msg_count: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM message WHERE session_id = ?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let raw_title = title_opt.unwrap_or_default();
        let title = summarize_title(&raw_title, "OpenCode session");
        out.push(ExternalSessionSummary {
            provider_session_id: id,
            harness: "opencode".into(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title: title.clone(),
            preview: title,
            model: None,
            message_count: msg_count.max(0) as usize,
            created_at,
            updated_at,
            source_kind: "disk".into(),
        });
    }
    out
}

fn read_from_sqlite(db: &Connection, session_id: &str) -> Option<ExternalSessionTranscript> {
    if table_exists(db, "session_v2") {
        if let Some(tx) = read_from_sqlite_v2(db, session_id) {
            return Some(tx);
        }
    }
    if !table_exists(db, "session") {
        return None;
    }
    let (directory, title_opt, created, updated): (
        Option<String>,
        Option<String>,
        Option<i64>,
        Option<i64>,
    ) = db
        .query_row(
            "SELECT directory, title, time_created, time_updated FROM session WHERE id = ?1",
            [session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .ok()?;

    let mut msg_stmt = db
        .prepare(
            "SELECT id, time_created, data FROM message WHERE session_id = ?1 ORDER BY time_created ASC, rowid ASC",
        )
        .ok()?;
    let msg_rows = msg_stmt
        .query_map([session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .ok()?;

    let mut parts_by_msg: HashMap<String, Vec<Value>> = HashMap::new();
    if let Ok(mut part_stmt) = db.prepare(
        "SELECT message_id, data FROM part WHERE session_id = ?1 ORDER BY time_created ASC, rowid ASC",
    ) {
        if let Ok(part_rows) = part_stmt.query_map([session_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        }) {
            for (mid, raw) in part_rows.flatten() {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    parts_by_msg.entry(mid).or_default().push(val);
                }
            }
        }
    }

    let mut messages = Vec::new();
    let mut latest_model = None;
    for (mid, time_created, data_raw) in msg_rows.flatten() {
        let data: Value = serde_json::from_str(&data_raw).unwrap_or(Value::Null);
        let role = match data.get("role").and_then(Value::as_str) {
            Some("user") => "user",
            Some("assistant") => "assistant",
            _ => continue,
        };
        let model = extract_opencode_model(&data);
        if model.is_some() {
            latest_model = model.clone();
        }
        let parts = parts_by_msg.get(&mid).map(Vec::as_slice).unwrap_or(&[]);
        if let Some(msg) = build_opencode_message(
            mid,
            role,
            model,
            time_created.map(|t| parse_timestamp_ms(Some(&Value::from(t)), 0)),
            parts,
        ) {
            messages.push(msg);
        }
    }

    let cwd = directory.unwrap_or_default().trim().to_owned();
    let created_at = parse_timestamp_ms(created.map(Value::from).as_ref(), 0);
    let updated_at = parse_timestamp_ms(updated.map(Value::from).as_ref(), created_at);
    let first_user = messages
        .iter()
        .find(|m| m.role == "user" && !m.text.is_empty())
        .map(|m| m.text.as_str())
        .unwrap_or("");
    let title = summarize_title(
        title_opt
            .as_deref()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or(first_user),
        "OpenCode session",
    );

    Some(ExternalSessionTranscript {
        summary: ExternalSessionSummary {
            provider_session_id: session_id.to_owned(),
            harness: "opencode".into(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title,
            preview: summarize_title(first_user, ""),
            model: latest_model,
            message_count: messages.len(),
            created_at,
            updated_at,
            source_kind: "disk".into(),
        },
        messages,
    })
}

type SessionV2Row = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<i64>,
    Option<i64>,
);

fn read_from_sqlite_v2(db: &Connection, session_id: &str) -> Option<ExternalSessionTranscript> {
    let (directory, title_opt, session_model_raw, created, updated): SessionV2Row = db
        .query_row(
            "SELECT directory, title, model, time_created, time_updated FROM session_v2 WHERE id = ?1",
            [session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .ok()?;

    let mut parts_by_msg: HashMap<String, Vec<Value>> = HashMap::new();
    if table_exists(db, "session_part") {
        if let Ok(mut part_stmt) = db.prepare(
            "SELECT message_id, data FROM session_part WHERE session_id = ?1 ORDER BY ordinal ASC, time_created ASC",
        ) {
            if let Ok(part_rows) = part_stmt.query_map([session_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            }) {
                for (mid, raw) in part_rows.flatten() {
                    if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                        parts_by_msg.entry(mid).or_default().push(val);
                    }
                }
            }
        }
    }

    let mut msg_stmt = db
        .prepare(
            "SELECT id, type, time_created, data FROM session_message WHERE session_id = ?1 ORDER BY seq ASC, time_created ASC",
        )
        .ok()?;
    let msg_rows = msg_stmt
        .query_map([session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .ok()?;

    let mut messages = Vec::new();
    let mut latest_model = session_model_raw
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|val| extract_opencode_model(&val));

    for (mid, msg_type, time_created, data_raw) in msg_rows.flatten() {
        let role = match msg_type.as_str() {
            "user" => "user",
            "assistant" => "assistant",
            _ => continue,
        };
        let data: Value = serde_json::from_str(&data_raw).unwrap_or(Value::Null);
        let model = extract_opencode_model(&data).or_else(|| latest_model.clone());
        if model.is_some() {
            latest_model = model.clone();
        }
        let mut combined_parts: Vec<Value> = Vec::new();
        if let Some(arr) = data.get("content").and_then(Value::as_array) {
            combined_parts.extend(arr.iter().cloned());
        }
        if let Some(extra) = parts_by_msg.get(&mid) {
            combined_parts.extend(extra.iter().cloned());
        }
        if combined_parts.is_empty() {
            if let Some(text) = data.get("text").and_then(Value::as_str) {
                if !text.trim().is_empty() {
                    combined_parts.push(serde_json::json!({ "type": "text", "text": text }));
                }
            }
        }
        if combined_parts.is_empty() {
            if let Some(err_msg) = data.pointer("/error/message").and_then(Value::as_str) {
                if !err_msg.trim().is_empty() {
                    combined_parts.push(
                        serde_json::json!({ "type": "text", "text": format!("[Error: {}]", err_msg.trim()) }),
                    );
                }
            }
        }

        if let Some(msg) = build_opencode_message(
            mid,
            role,
            model,
            time_created.map(|t| parse_timestamp_ms(Some(&Value::from(t)), 0)),
            &combined_parts,
        ) {
            messages.push(msg);
        }
    }

    let cwd = directory.unwrap_or_default().trim().to_owned();
    let created_at = parse_timestamp_ms(created.map(Value::from).as_ref(), 0);
    let updated_at = parse_timestamp_ms(updated.map(Value::from).as_ref(), created_at);
    let first_user = messages
        .iter()
        .find(|m| m.role == "user" && !m.text.is_empty())
        .map(|m| m.text.as_str())
        .unwrap_or("");
    let title = summarize_title(
        title_opt
            .as_deref()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or(first_user),
        "OpenCode session",
    );

    Some(ExternalSessionTranscript {
        summary: ExternalSessionSummary {
            provider_session_id: session_id.to_owned(),
            harness: "opencode".into(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title,
            preview: summarize_title(first_user, ""),
            model: latest_model,
            message_count: messages.len(),
            created_at,
            updated_at,
            source_kind: "disk".into(),
        },
        messages,
    })
}

fn list_from_legacy_storage(storage_dir: &Path) -> Vec<ExternalSessionSummary> {
    let session_root = storage_dir.join("session");
    let Ok(projects) = std::fs::read_dir(&session_root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for project in projects.flatten() {
        let p = project.path();
        if !p.is_dir() {
            continue;
        }
        let Ok(files) = std::fs::read_dir(&p) else {
            continue;
        };
        for file in files.flatten() {
            let fp = file.path();
            if fp.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Some(summary) = scan_legacy_opencode_session(&fp) {
                out.push(summary);
            }
        }
    }
    out
}

fn scan_legacy_opencode_session(path: &Path) -> Option<ExternalSessionSummary> {
    let bytes = std::fs::read(path).ok()?;
    let val: Value = serde_json::from_slice(&bytes).ok()?;
    if val
        .get("parentID")
        .and_then(Value::as_str)
        .is_some_and(|p| !p.trim().is_empty())
    {
        return None;
    }
    let id = val
        .get("id")
        .and_then(Value::as_str)
        .or_else(|| path.file_stem()?.to_str())?
        .trim()
        .to_owned();
    let cwd = val
        .get("directory")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let mtime = file_mtime_ms(path);
    let created_at = parse_timestamp_ms(val.pointer("/time/created"), mtime);
    let updated_at = parse_timestamp_ms(val.pointer("/time/updated"), created_at);
    let title = summarize_title(
        val.get("title").and_then(Value::as_str).unwrap_or(""),
        "OpenCode session",
    );
    Some(ExternalSessionSummary {
        provider_session_id: id,
        harness: "opencode".into(),
        cwd_exists: cwd_exists_on_disk(&cwd),
        cwd,
        title: title.clone(),
        preview: title,
        model: None,
        message_count: 0,
        created_at,
        updated_at,
        source_kind: "disk".into(),
    })
}

fn read_from_legacy_storage(
    storage_dir: &Path,
    session_id: &str,
) -> Option<ExternalSessionTranscript> {
    let session_root = storage_dir.join("session");
    let target = format!("{session_id}.json");
    let mut found_summary = None;
    for project in std::fs::read_dir(&session_root).ok()?.flatten() {
        let candidate = project.path().join(&target);
        if candidate.is_file() {
            found_summary = scan_legacy_opencode_session(&candidate);
            break;
        }
    }
    let mut summary = found_summary?;

    let msg_dir = storage_dir.join("message").join(session_id);
    let mut msg_vals = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&msg_dir) {
        for entry in entries.flatten() {
            if let Ok(bytes) = std::fs::read(entry.path()) {
                if let Ok(val) = serde_json::from_slice::<Value>(&bytes) {
                    msg_vals.push(val);
                }
            }
        }
    }
    msg_vals.sort_by_key(|v| parse_timestamp_ms(v.pointer("/time/created"), 0));

    let mut messages = Vec::new();
    for val in msg_vals {
        let Some(mid) = val.get("id").and_then(Value::as_str) else {
            continue;
        };
        let role = match val.get("role").and_then(Value::as_str) {
            Some("user") => "user",
            Some("assistant") => "assistant",
            _ => continue,
        };
        let mut parts = Vec::new();
        if let Ok(part_entries) = std::fs::read_dir(storage_dir.join("part").join(mid)) {
            for entry in part_entries.flatten() {
                if let Ok(bytes) = std::fs::read(entry.path()) {
                    if let Ok(p) = serde_json::from_slice::<Value>(&bytes) {
                        parts.push(p);
                    }
                }
            }
        }
        let model = extract_opencode_model(&val);
        if model.is_some() {
            summary.model = model.clone();
        }
        let ts = val
            .pointer("/time/created")
            .map(|t| parse_timestamp_ms(Some(t), summary.updated_at));
        if let Some(msg) = build_opencode_message(mid.to_owned(), role, model, ts, &parts) {
            messages.push(msg);
        }
    }
    summary.message_count = messages.len();
    Some(ExternalSessionTranscript { summary, messages })
}

fn extract_opencode_model(data: &Value) -> Option<String> {
    let provider = data
        .get("providerID")
        .or_else(|| data.pointer("/model/providerID"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let model = data
        .get("modelID")
        .or_else(|| data.get("id"))
        .or_else(|| data.pointer("/model/modelID"))
        .or_else(|| data.pointer("/model/id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match (provider, model) {
        (Some(p), Some(m)) => Some(format!("{p}/{m}")),
        (None, Some(m)) => Some(m.to_owned()),
        _ => None,
    }
}

fn build_opencode_message(
    id: String,
    role: &str,
    model: Option<String>,
    timestamp: Option<i64>,
    parts: &[Value],
) -> Option<ExternalSessionMessage> {
    let mut text_parts = Vec::new();
    let mut reasoning_parts = Vec::new();
    let mut tool_calls = Vec::new();

    for (idx, part) in parts.iter().enumerate() {
        match part.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(t) = part.get("text").and_then(Value::as_str) {
                    if !t.trim().is_empty() {
                        text_parts.push(t.trim().to_owned());
                    }
                }
            }
            Some("reasoning") => {
                if let Some(t) = part.get("text").and_then(Value::as_str) {
                    if !t.trim().is_empty() {
                        reasoning_parts.push(t.trim().to_owned());
                    }
                }
            }
            Some("tool") => {
                let call_id = part
                    .get("callID")
                    .or_else(|| part.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let name = part
                    .get("tool")
                    .or_else(|| part.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("tool")
                    .to_owned();
                let state = part.get("state");
                let status_str = state
                    .and_then(|s| s.get("status"))
                    .and_then(Value::as_str)
                    .unwrap_or("completed");
                let args_preview = state
                    .and_then(|s| s.get("input"))
                    .and_then(|v| summarize_json_preview(v, 400));
                let output_preview = state
                    .and_then(|s| s.get("output").or_else(|| s.get("error")))
                    .and_then(|v| summarize_json_preview(v, 1200));
                tool_calls.push(ExternalSessionToolCall {
                    id: if call_id.is_empty() {
                        format!("{id}-tool-{idx}")
                    } else {
                        call_id
                    },
                    name,
                    args_preview,
                    output_preview,
                    status: Some(if status_str == "error" {
                        "failed".into()
                    } else if status_str == "running" || status_str == "pending" {
                        "in_progress".into()
                    } else {
                        "completed".into()
                    }),
                });
            }
            _ => {}
        }
    }

    let text = text_parts.join("\n\n");
    let reasoning = if reasoning_parts.is_empty() {
        None
    } else {
        Some(cap_text(&reasoning_parts.join("\n\n"), 4000))
    };
    if text.is_empty() && reasoning.is_none() && tool_calls.is_empty() {
        return None;
    }
    Some(ExternalSessionMessage {
        id,
        role: role.into(),
        text: cap_text(&text, 24_000),
        reasoning,
        model,
        timestamp,
        tool_calls,
    })
}
