//! Best-effort local disk scanners for Tier-2 ACP harnesses whose CLIs persist
//! inspectable session files alongside ACP (`session/list`, `session/load`).

use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::Value;

use crate::cursor_store::open_cursor_store;

use super::{
    cap_text, cwd_exists_on_disk, file_mtime_ms, parse_timestamp_ms, summarize_json_preview,
    summarize_title, ExternalSessionMessage, ExternalSessionSummary, ExternalSessionToolCall,
    ExternalSessionTranscript, ScanRoots,
};

pub(crate) fn list_sessions(
    roots: &ScanRoots,
    allows: &dyn Fn(&str) -> bool,
) -> Vec<ExternalSessionSummary> {
    let mut out = Vec::new();
    if allows("gemini") {
        out.extend(list_gemini(roots));
    }
    if allows("qwen") {
        out.extend(list_qwen(roots));
    }
    if allows("goose") {
        out.extend(list_goose(roots));
    }
    if allows("hermes") {
        out.extend(list_hermes(roots));
    }
    if allows("kimi") {
        out.extend(list_kimi(roots));
    }
    if allows("grok") {
        out.extend(list_grok(roots));
    }
    if allows("copilot") {
        out.extend(list_copilot(roots));
    }
    if allows("crush") {
        out.extend(list_crush(roots));
    }
    out
}

pub(crate) fn read_session(
    roots: &ScanRoots,
    harness: &str,
    provider_session_id: &str,
    _cwd: Option<&str>,
) -> Result<ExternalSessionTranscript, String> {
    match harness {
        "gemini" => read_gemini(roots, provider_session_id),
        "qwen" => read_qwen(roots, provider_session_id),
        "goose" => read_goose(roots, provider_session_id),
        "hermes" => read_hermes(roots, provider_session_id),
        "kimi" => read_kimi(roots, provider_session_id),
        "grok" => read_grok(roots, provider_session_id),
        "copilot" => read_copilot(roots, provider_session_id),
        "crush" => read_crush(roots, provider_session_id),
        other => Err(format!(
            "No local disk transcript found for harness '{other}'. Use ACP replay or resume by session id."
        )),
    }
}

fn gemini_chat_files(roots: &ScanRoots) -> Vec<(String, PathBuf)> {
    let Some(tmp_dir) = &roots.gemini_tmp_dir else {
        return Vec::new();
    };
    let Ok(project_dirs) = std::fs::read_dir(tmp_dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for proj in project_dirs.flatten() {
        let proj_path = proj.path();
        if !proj_path.is_dir() {
            continue;
        }
        let cwd = std::fs::read_to_string(proj_path.join(".project_root"))
            .ok()
            .map(|s| s.trim().to_owned())
            .unwrap_or_default();
        let chats_dir = proj_path.join("chats");
        let Ok(files) = std::fs::read_dir(chats_dir) else {
            continue;
        };
        for file in files.flatten() {
            let fp = file.path();
            if fp.is_file() && fp.extension().and_then(|e| e.to_str()) == Some("json") {
                out.push((cwd.clone(), fp));
            }
        }
    }
    out
}

fn list_gemini(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    gemini_chat_files(roots)
        .into_iter()
        .filter_map(|(cwd, path)| parse_gemini_file(&cwd, &path).ok().map(|t| t.summary))
        .collect()
}

fn read_gemini(roots: &ScanRoots, session_id: &str) -> Result<ExternalSessionTranscript, String> {
    for (cwd, path) in gemini_chat_files(roots) {
        if let Ok(tx) = parse_gemini_file(&cwd, &path) {
            if tx.summary.provider_session_id == session_id {
                return Ok(tx);
            }
        }
    }
    Err(format!(
        "Gemini CLI session '{session_id}' was not found on disk"
    ))
}

fn parse_gemini_file(cwd_hint: &str, path: &Path) -> Result<ExternalSessionTranscript, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let val: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let session_id = val
        .get("sessionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| path.file_stem()?.to_str())
        .ok_or("Missing Gemini sessionId")?
        .to_owned();
    let mtime = file_mtime_ms(path);
    let created_at = parse_timestamp_ms(val.get("startTime"), mtime);
    let updated_at = parse_timestamp_ms(val.get("lastUpdated"), created_at);
    let cwd = val
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(cwd_hint)
        .to_owned();

    let mut messages = Vec::new();
    let mut latest_model = None;
    let mut first_user = String::new();

    if let Some(items) = val.get("messages").and_then(Value::as_array) {
        for (idx, item) in items.iter().enumerate() {
            let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
            let role = match kind {
                "user" => "user",
                "gemini" | "model" | "assistant" => "assistant",
                _ => continue,
            };
            let text = gemini_content_text(item.get("content"));
            let thoughts = item
                .get("thoughts")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|t| {
                            t.get("description")
                                .or_else(|| t.get("subject"))
                                .and_then(Value::as_str)
                                .map(str::trim)
                        })
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .filter(|s| !s.is_empty());
            let model = item
                .get("model")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty());
            if model.is_some() {
                latest_model = model.clone();
            }
            let tool_calls = item
                .get("toolCalls")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .enumerate()
                        .map(|(t_idx, tc)| ExternalSessionToolCall {
                            id: tc
                                .get("id")
                                .and_then(Value::as_str)
                                .map(str::to_owned)
                                .unwrap_or_else(|| format!("gem-tc-{idx}-{t_idx}")),
                            name: tc
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .to_owned(),
                            args_preview: tc
                                .get("args")
                                .and_then(|v| summarize_json_preview(v, 400)),
                            output_preview: tc
                                .get("result")
                                .or_else(|| tc.get("resultDisplay"))
                                .and_then(|v| summarize_json_preview(v, 1200)),
                            status: tc
                                .get("status")
                                .and_then(Value::as_str)
                                .map(|s| {
                                    if s.eq_ignore_ascii_case("error") {
                                        "failed".into()
                                    } else {
                                        "completed".into()
                                    }
                                })
                                .or_else(|| Some("completed".into())),
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();

            if text.is_empty() && thoughts.is_none() && tool_calls.is_empty() {
                continue;
            }
            if role == "user" && first_user.is_empty() {
                first_user = text.clone();
            }
            messages.push(ExternalSessionMessage {
                id: item
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("gem-msg-{idx}")),
                role: role.into(),
                text: cap_text(&text, 24_000),
                reasoning: thoughts.map(|t| cap_text(&t, 4000)),
                model,
                timestamp: item
                    .get("timestamp")
                    .map(|t| parse_timestamp_ms(Some(t), updated_at)),
                tool_calls,
            });
        }
    }

    let title = summarize_title(&first_user, "Gemini CLI session");
    Ok(ExternalSessionTranscript {
        summary: ExternalSessionSummary {
            provider_session_id: session_id,
            harness: "gemini".into(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title,
            preview: summarize_title(&first_user, ""),
            model: latest_model,
            message_count: messages.len(),
            created_at,
            updated_at,
            source_kind: "disk".into(),
        },
        messages,
    })
}

fn gemini_content_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(s)) => s.trim().to_owned(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| {
                item.as_str()
                    .or_else(|| item.get("text").and_then(Value::as_str))
                    .map(str::trim)
            })
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n"),
        _ => String::new(),
    }
}

fn qwen_chat_files(roots: &ScanRoots) -> Vec<PathBuf> {
    let Some(dir) = &roots.qwen_projects_dir else {
        return Vec::new();
    };
    let Ok(projects) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for proj in projects.flatten() {
        let chats = proj.path().join("chats");
        let Ok(entries) = std::fs::read_dir(chats) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() && p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                out.push(p);
            }
        }
    }
    out
}

fn list_qwen(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    qwen_chat_files(roots)
        .into_iter()
        .filter_map(|p| parse_qwen_file(&p).ok().map(|t| t.summary))
        .collect()
}

fn read_qwen(roots: &ScanRoots, session_id: &str) -> Result<ExternalSessionTranscript, String> {
    for path in qwen_chat_files(roots) {
        if let Ok(tx) = parse_qwen_file(&path) {
            if tx.summary.provider_session_id == session_id {
                return Ok(tx);
            }
        }
    }
    Err(format!(
        "Qwen Code session '{session_id}' was not found on disk"
    ))
}

fn parse_qwen_file(path: &Path) -> Result<ExternalSessionTranscript, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let reader = BufReader::new(file);
    let mtime = file_mtime_ms(path);
    let mut session_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_owned();
    let mut cwd = String::new();
    let mut first_user = String::new();
    let mut model = None;
    let mut created_at: Option<i64> = None;
    let mut updated_at = mtime;
    let mut messages = Vec::new();

    for (idx, line) in reader.lines().map_while(Result::ok).enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(id) = record.get("sessionId").and_then(Value::as_str) {
            if !id.trim().is_empty() {
                session_id = id.trim().to_owned();
            }
        }
        if cwd.is_empty() {
            if let Some(dir) = record.get("cwd").and_then(Value::as_str) {
                if !dir.trim().is_empty() {
                    cwd = dir.trim().to_owned();
                }
            }
        }
        let ts = parse_timestamp_ms(record.get("timestamp"), mtime);
        if ts > 0 {
            created_at = Some(created_at.map_or(ts, |prev| prev.min(ts)));
            updated_at = updated_at.max(ts);
        }
        let kind = record.get("type").and_then(Value::as_str).unwrap_or("");
        if !matches!(kind, "user" | "assistant") {
            continue;
        }
        let text = gemini_content_text(
            record
                .pointer("/message/parts")
                .or_else(|| record.get("content")),
        );
        if text.is_empty() {
            continue;
        }
        if kind == "user" && first_user.is_empty() {
            first_user = text.clone();
        }
        if let Some(m) = record.get("model").and_then(Value::as_str) {
            if !m.trim().is_empty() {
                model = Some(m.trim().to_owned());
            }
        }
        messages.push(ExternalSessionMessage {
            id: format!("qwen-msg-{idx}"),
            role: kind.into(),
            text: cap_text(&text, 24_000),
            reasoning: None,
            model: model.clone(),
            timestamp: Some(ts),
            tool_calls: Vec::new(),
        });
    }

    if session_id.is_empty() || (messages.is_empty() && cwd.is_empty()) {
        return Err("Empty Qwen session".into());
    }
    let title = summarize_title(&first_user, "Qwen Code session");
    Ok(ExternalSessionTranscript {
        summary: ExternalSessionSummary {
            provider_session_id: session_id,
            harness: "qwen".into(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title,
            preview: summarize_title(&first_user, ""),
            model,
            message_count: messages.len(),
            created_at: created_at.unwrap_or(updated_at),
            updated_at,
            source_kind: "disk".into(),
        },
        messages,
    })
}

fn list_goose(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    let mut out = Vec::new();
    for dir in &roots.goose_sessions_dirs {
        let db_path = dir.join("sessions.db");
        if db_path.is_file() {
            if let Ok(db) = open_cursor_store(&db_path) {
                out.extend(list_goose_sqlite(&db));
            }
        }
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                    if let Some(summary) = scan_generic_jsonl(&p, "goose", "Goose session") {
                        out.push(summary);
                    }
                }
            }
        }
    }
    out
}

fn read_goose(roots: &ScanRoots, session_id: &str) -> Result<ExternalSessionTranscript, String> {
    for dir in &roots.goose_sessions_dirs {
        let db_path = dir.join("sessions.db");
        if db_path.is_file() {
            if let Ok(db) = open_cursor_store(&db_path) {
                if let Some(tx) = read_goose_sqlite(&db, session_id) {
                    return Ok(tx);
                }
            }
        }
        let jsonl = dir.join(format!("{session_id}.jsonl"));
        if jsonl.is_file() {
            if let Some(tx) = parse_generic_jsonl(&jsonl, "goose", "Goose session") {
                return Ok(tx);
            }
        }
    }
    Err(format!(
        "Goose session '{session_id}' was not found on disk"
    ))
}

fn list_goose_sqlite(db: &Connection) -> Vec<ExternalSessionSummary> {
    let Ok(mut stmt) = db.prepare(
        "SELECT id, working_dir, description, created_at, updated_at FROM sessions ORDER BY updated_at DESC LIMIT 200",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<String>>(4)?,
        ))
    }) else {
        return Vec::new();
    };
    rows.flatten()
        .map(|(id, cwd_opt, desc_opt, created, updated)| {
            let cwd = cwd_opt.unwrap_or_default().trim().to_owned();
            let title = summarize_title(desc_opt.as_deref().unwrap_or(""), "Goose session");
            let created_at = parse_timestamp_ms(created.map(Value::String).as_ref(), 0);
            let updated_at = parse_timestamp_ms(updated.map(Value::String).as_ref(), created_at);
            ExternalSessionSummary {
                provider_session_id: id,
                harness: "goose".into(),
                cwd_exists: cwd_exists_on_disk(&cwd),
                cwd,
                title: title.clone(),
                preview: title,
                model: None,
                message_count: 0,
                created_at,
                updated_at,
                source_kind: "disk".into(),
            }
        })
        .collect()
}

fn read_goose_sqlite(db: &Connection, session_id: &str) -> Option<ExternalSessionTranscript> {
    let (cwd_opt, desc_opt, created, updated): (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = db
        .query_row(
            "SELECT working_dir, description, created_at, updated_at FROM sessions WHERE id = ?1",
            [session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .ok()?;
    let cwd = cwd_opt.unwrap_or_default().trim().to_owned();
    let created_at = parse_timestamp_ms(created.map(Value::String).as_ref(), 0);
    let updated_at = parse_timestamp_ms(updated.map(Value::String).as_ref(), created_at);
    let mut messages = Vec::new();
    if let Ok(mut stmt) = db.prepare(
        "SELECT role, content_json, timestamp FROM messages WHERE session_id = ?1 ORDER BY id ASC",
    ) {
        if let Ok(rows) = stmt.query_map([session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        }) {
            for (idx, (role, content_raw, ts_opt)) in rows.flatten().enumerate() {
                let norm_role = if role == "user" { "user" } else { "assistant" };
                let parsed: Value = serde_json::from_str(&content_raw).unwrap_or(Value::Null);
                let text = gemini_content_text(Some(&parsed));
                if text.is_empty() {
                    continue;
                }
                messages.push(ExternalSessionMessage {
                    id: format!("goose-msg-{idx}"),
                    role: norm_role.into(),
                    text: cap_text(&text, 24_000),
                    reasoning: None,
                    model: None,
                    timestamp: ts_opt
                        .map(|s| parse_timestamp_ms(Some(&Value::String(s)), updated_at)),
                    tool_calls: Vec::new(),
                });
            }
        }
    }
    let title = summarize_title(desc_opt.as_deref().unwrap_or(""), "Goose session");
    Some(ExternalSessionTranscript {
        summary: ExternalSessionSummary {
            provider_session_id: session_id.to_owned(),
            harness: "goose".into(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title: title.clone(),
            preview: title,
            model: None,
            message_count: messages.len(),
            created_at,
            updated_at,
            source_kind: "disk".into(),
        },
        messages,
    })
}

fn list_hermes(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    let Some(dir) = &roots.hermes_sessions_dir else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                scan_generic_jsonl(&p, "hermes", "Hermes session")
            } else {
                None
            }
        })
        .collect()
}

fn read_hermes(roots: &ScanRoots, session_id: &str) -> Result<ExternalSessionTranscript, String> {
    let dir = roots
        .hermes_sessions_dir
        .as_ref()
        .ok_or("Hermes sessions directory is unavailable")?;
    let path = dir.join(format!("{session_id}.jsonl"));
    parse_generic_jsonl(&path, "hermes", "Hermes session")
        .ok_or_else(|| format!("Hermes session '{session_id}' was not found on disk"))
}

fn kimi_context_files(roots: &ScanRoots) -> Vec<(String, PathBuf)> {
    let Some(dir) = &roots.kimi_sessions_dir else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let direct = p.join("context.jsonl");
        if direct.is_file() {
            if let Some(id) = p.file_name().and_then(|n| n.to_str()) {
                out.push((id.to_owned(), direct));
            }
        } else if let Ok(nested) = std::fs::read_dir(&p) {
            for sub in nested.flatten() {
                let sp = sub.path();
                let ctx = sp.join("context.jsonl");
                if sp.is_dir() && ctx.is_file() {
                    if let Some(id) = sp.file_name().and_then(|n| n.to_str()) {
                        out.push((id.to_owned(), ctx));
                    }
                }
            }
        }
    }
    out
}

fn list_kimi(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    kimi_context_files(roots)
        .into_iter()
        .filter_map(|(id, path)| {
            parse_generic_jsonl(&path, "kimi", "Kimi session").map(|mut tx| {
                tx.summary.provider_session_id = id;
                tx.summary
            })
        })
        .collect()
}

fn read_kimi(roots: &ScanRoots, session_id: &str) -> Result<ExternalSessionTranscript, String> {
    for (id, path) in kimi_context_files(roots) {
        if id == session_id {
            if let Some(mut tx) = parse_generic_jsonl(&path, "kimi", "Kimi session") {
                tx.summary.provider_session_id = id;
                return Ok(tx);
            }
        }
    }
    Err(format!("Kimi session '{session_id}' was not found on disk"))
}

fn scan_generic_jsonl(
    path: &Path,
    harness: &str,
    default_title: &str,
) -> Option<ExternalSessionSummary> {
    parse_generic_jsonl(path, harness, default_title).map(|tx| tx.summary)
}

fn parse_generic_jsonl(
    path: &Path,
    harness: &str,
    default_title: &str,
) -> Option<ExternalSessionTranscript> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mtime = file_mtime_ms(path);
    let mut id = path.file_stem()?.to_str()?.to_owned();
    let mut cwd = String::new();
    let mut first_user = String::new();
    let mut title_override = String::new();
    let mut messages = Vec::new();

    for (idx, line) in reader.lines().map_while(Result::ok).enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(s) = val
            .get("session_id")
            .or_else(|| val.get("id"))
            .and_then(Value::as_str)
        {
            if idx == 0 && !s.trim().is_empty() {
                id = s.trim().to_owned();
            }
        }
        if cwd.is_empty() {
            if let Some(w) = val
                .get("working_dir")
                .or_else(|| val.get("cwd"))
                .and_then(Value::as_str)
            {
                cwd = w.trim().to_owned();
            }
        }
        if title_override.is_empty() {
            if let Some(d) = val
                .get("description")
                .or_else(|| val.get("title"))
                .and_then(Value::as_str)
            {
                title_override = d.trim().to_owned();
            }
        }
        if let Some(role_raw) = val.get("role").and_then(Value::as_str) {
            let role = if role_raw == "user" {
                "user"
            } else if role_raw == "assistant" {
                "assistant"
            } else {
                continue;
            };
            let text = gemini_content_text(val.get("content"));
            if !text.is_empty() {
                if role == "user" && first_user.is_empty() {
                    first_user = text.clone();
                }
                messages.push(ExternalSessionMessage {
                    id: format!("{harness}-msg-{idx}"),
                    role: role.into(),
                    text: cap_text(&text, 24_000),
                    reasoning: None,
                    model: None,
                    timestamp: val
                        .get("timestamp")
                        .map(|t| parse_timestamp_ms(Some(t), mtime)),
                    tool_calls: Vec::new(),
                });
            }
        }
    }

    if messages.is_empty() && cwd.is_empty() && title_override.is_empty() {
        return None;
    }
    let title = summarize_title(
        if !title_override.is_empty() {
            &title_override
        } else {
            &first_user
        },
        default_title,
    );
    Some(ExternalSessionTranscript {
        summary: ExternalSessionSummary {
            provider_session_id: id,
            harness: harness.to_owned(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title,
            preview: summarize_title(&first_user, ""),
            model: None,
            message_count: messages.len(),
            created_at: mtime,
            updated_at: mtime,
            source_kind: "disk".into(),
        },
        messages,
    })
}

fn decode_percent_path(encoded: &str) -> String {
    let bytes = encoded.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn find_grok_chat_history(sessions_dir: &Path, session_id: &str) -> Option<(String, PathBuf)> {
    let proj_dirs = std::fs::read_dir(sessions_dir).ok()?;
    for entry in proj_dirs.flatten() {
        let proj_path = entry.path();
        if !proj_path.is_dir() {
            continue;
        }
        let candidate = proj_path.join(session_id).join("chat_history.jsonl");
        if candidate.is_file() {
            let folder_name = proj_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            return Some((decode_percent_path(folder_name), candidate));
        }
    }
    None
}

fn list_grok(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    let Some(sessions_dir) = &roots.grok_sessions_dir else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let db_path = sessions_dir.join("session_search.sqlite");
    if db_path.is_file() {
        if let Ok(db) = open_cursor_store(&db_path) {
            if let Ok(mut stmt) = db.prepare(
                "SELECT session_id, cwd, updated_at, title FROM session_docs ORDER BY updated_at DESC LIMIT 300",
            ) {
                if let Ok(rows) = stmt.query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ))
                }) {
                    for (id, cwd_opt, updated_opt, title_opt) in rows.flatten() {
                        if id.trim().is_empty() || !seen.insert(id.clone()) {
                            continue;
                        }
                        let cwd = cwd_opt.unwrap_or_default().trim().to_owned();
                        let updated_at =
                            parse_timestamp_ms(updated_opt.map(Value::from).as_ref(), 0);
                        let raw_title = title_opt.unwrap_or_default();
                        let title = summarize_title(&raw_title, "Grok session");
                        out.push(ExternalSessionSummary {
                            provider_session_id: id,
                            harness: "grok".into(),
                            cwd_exists: cwd_exists_on_disk(&cwd),
                            cwd,
                            title: title.clone(),
                            preview: title,
                            model: None,
                            message_count: 0,
                            created_at: updated_at,
                            updated_at,
                            source_kind: "disk".into(),
                        });
                    }
                }
            }
        }
    }

    if let Ok(proj_dirs) = std::fs::read_dir(sessions_dir) {
        for proj in proj_dirs.flatten() {
            let proj_path = proj.path();
            if !proj_path.is_dir() {
                continue;
            }
            let cwd_hint = proj_path
                .file_name()
                .and_then(|n| n.to_str())
                .map(decode_percent_path)
                .unwrap_or_default();
            let Ok(sess_dirs) = std::fs::read_dir(&proj_path) else {
                continue;
            };
            for sess in sess_dirs.flatten() {
                let sp = sess.path();
                if !sp.is_dir() {
                    continue;
                }
                let Some(sid) = sp.file_name().and_then(|n| n.to_str()).map(str::to_owned) else {
                    continue;
                };
                if seen.contains(&sid) {
                    continue;
                }
                let history = sp.join("chat_history.jsonl");
                if !history.is_file() {
                    continue;
                }
                if let Some(tx) = parse_grok_chat_history(&sid, &cwd_hint, &history) {
                    seen.insert(sid);
                    out.push(tx.summary);
                }
            }
        }
    }

    out
}

fn read_grok(roots: &ScanRoots, session_id: &str) -> Result<ExternalSessionTranscript, String> {
    let sessions_dir = roots
        .grok_sessions_dir
        .as_ref()
        .ok_or("Grok sessions directory is unavailable")?;
    let (cwd_hint, history_path) = find_grok_chat_history(sessions_dir, session_id)
        .ok_or_else(|| format!("Grok session '{session_id}' was not found on disk"))?;
    let mut tx = parse_grok_chat_history(session_id, &cwd_hint, &history_path)
        .ok_or_else(|| format!("Grok session '{session_id}' transcript could not be parsed"))?;

    let db_path = sessions_dir.join("session_search.sqlite");
    if db_path.is_file() {
        if let Ok(db) = open_cursor_store(&db_path) {
            if let Ok((cwd_db, title_db, updated_db)) = db.query_row(
                "SELECT cwd, title, updated_at FROM session_docs WHERE session_id = ?1",
                [session_id],
                |r| {
                    Ok((
                        r.get::<_, Option<String>>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<i64>>(2)?,
                    ))
                },
            ) {
                if let Some(c) = cwd_db.filter(|s| !s.trim().is_empty()) {
                    tx.summary.cwd_exists = cwd_exists_on_disk(&c);
                    tx.summary.cwd = c;
                }
                if let Some(t) = title_db.filter(|s| !s.trim().is_empty()) {
                    tx.summary.title = summarize_title(&t, &tx.summary.title);
                }
                if let Some(u) = updated_db {
                    tx.summary.updated_at =
                        parse_timestamp_ms(Some(&Value::from(u)), tx.summary.updated_at);
                }
            }
        }
    }
    Ok(tx)
}

fn parse_grok_chat_history(
    session_id: &str,
    cwd_hint: &str,
    path: &Path,
) -> Option<ExternalSessionTranscript> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mtime = file_mtime_ms(path);

    let mut messages: Vec<ExternalSessionMessage> = Vec::new();
    let mut tool_index: std::collections::HashMap<String, (usize, usize)> =
        std::collections::HashMap::new();
    let mut first_user = String::new();
    let mut latest_model: Option<String> = None;

    for (idx, line) in reader.lines().map_while(Result::ok).enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if val.get("synthetic_reason").is_some() {
            continue;
        }
        match val.get("type").and_then(Value::as_str) {
            Some("user") => {
                let raw = gemini_content_text(val.get("content"));
                let cleaned = super::clean_prompt_text(&raw);
                if cleaned.is_empty() {
                    continue;
                }
                if first_user.is_empty() {
                    first_user = cleaned.clone();
                }
                messages.push(ExternalSessionMessage {
                    id: format!("grok-msg-{idx}"),
                    role: "user".into(),
                    text: cap_text(&cleaned, 24_000),
                    reasoning: None,
                    model: None,
                    timestamp: Some(mtime),
                    tool_calls: Vec::new(),
                });
            }
            Some("assistant") => {
                let text = gemini_content_text(val.get("content"));
                let model = val
                    .get("model_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                if model.is_some() {
                    latest_model = model.clone();
                }
                let mut tool_calls = Vec::new();
                if let Some(arr) = val.get("tool_calls").and_then(Value::as_array) {
                    for (t_idx, tc) in arr.iter().enumerate() {
                        let call_id = tc
                            .get("id")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned();
                        let name = tc
                            .get("name")
                            .or_else(|| tc.pointer("/function/name"))
                            .and_then(Value::as_str)
                            .unwrap_or("tool")
                            .to_owned();
                        let args_preview = tc
                            .get("arguments")
                            .or_else(|| tc.pointer("/function/arguments"))
                            .and_then(|v| summarize_json_preview(v, 400));
                        let stored_id = if call_id.is_empty() {
                            format!("grok-tool-{idx}-{t_idx}")
                        } else {
                            call_id
                        };
                        tool_index.insert(stored_id.clone(), (messages.len(), tool_calls.len()));
                        tool_calls.push(ExternalSessionToolCall {
                            id: stored_id,
                            name,
                            args_preview,
                            output_preview: None,
                            status: Some("completed".into()),
                        });
                    }
                }
                if text.is_empty() && tool_calls.is_empty() {
                    continue;
                }
                messages.push(ExternalSessionMessage {
                    id: format!("grok-msg-{idx}"),
                    role: "assistant".into(),
                    text: cap_text(&text, 24_000),
                    reasoning: None,
                    model,
                    timestamp: Some(mtime),
                    tool_calls,
                });
            }
            Some("tool_result") => {
                let call_id = val
                    .get("tool_call_id")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if let Some(&(msg_idx, tc_idx)) = tool_index.get(call_id) {
                    if let Some(msg) = messages.get_mut(msg_idx) {
                        if let Some(tc) = msg.tool_calls.get_mut(tc_idx) {
                            tc.output_preview = val
                                .get("content")
                                .and_then(|v| summarize_json_preview(v, 1200));
                        }
                    }
                }
            }
            _ => {}
        }
    }

    let cwd = cwd_hint.trim().to_owned();
    let title = summarize_title(&first_user, "Grok session");
    Some(ExternalSessionTranscript {
        summary: ExternalSessionSummary {
            provider_session_id: session_id.to_owned(),
            harness: "grok".into(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title,
            preview: summarize_title(&first_user, ""),
            model: latest_model,
            message_count: messages.len(),
            created_at: mtime,
            updated_at: mtime,
            source_kind: "disk".into(),
        },
        messages,
    })
}

fn list_copilot(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    let Some(dir) = &roots.copilot_dir else {
        return Vec::new();
    };
    let db_path = dir.join("session-store.db");
    if !db_path.is_file() {
        return Vec::new();
    }
    let Ok(db) = open_cursor_store(&db_path) else {
        return Vec::new();
    };
    let Ok(mut stmt) = db.prepare(
        "SELECT id, cwd, summary, created_at, updated_at FROM sessions ORDER BY updated_at DESC LIMIT 300",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<String>>(4)?,
        ))
    }) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for (id, cwd_opt, summary_opt, created_opt, updated_opt) in rows.flatten() {
        let cwd = cwd_opt.unwrap_or_default().trim().to_owned();
        let created_at = parse_timestamp_ms(created_opt.map(Value::String).as_ref(), 0);
        let updated_at = parse_timestamp_ms(updated_opt.map(Value::String).as_ref(), created_at);
        let turn_count: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM turns WHERE session_id = ?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let model: Option<String> = db
            .query_row(
                "SELECT model FROM assistant_usage_events WHERE session_id = ?1 ORDER BY id DESC LIMIT 1",
                [&id],
                |r| r.get(0),
            )
            .ok();
        let raw_title = summary_opt.unwrap_or_default();
        let title = summarize_title(&raw_title, "Copilot CLI session");
        out.push(ExternalSessionSummary {
            provider_session_id: id,
            harness: "copilot".into(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title: title.clone(),
            preview: title,
            model,
            message_count: (turn_count.max(0) as usize) * 2,
            created_at,
            updated_at,
            source_kind: "disk".into(),
        });
    }
    out
}

fn read_copilot(roots: &ScanRoots, session_id: &str) -> Result<ExternalSessionTranscript, String> {
    let dir = roots
        .copilot_dir
        .as_ref()
        .ok_or("Copilot directory is unavailable")?;
    let db_path = dir.join("session-store.db");
    let db = open_cursor_store(&db_path)
        .map_err(|e| format!("Failed to open Copilot session store: {e}"))?;
    let (cwd_opt, summary_opt, created_opt, updated_opt): (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = db
        .query_row(
            "SELECT cwd, summary, created_at, updated_at FROM sessions WHERE id = ?1",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| format!("Copilot CLI session '{session_id}' was not found on disk"))?;

    let model: Option<String> = db
        .query_row(
            "SELECT model FROM assistant_usage_events WHERE session_id = ?1 ORDER BY id DESC LIMIT 1",
            [session_id],
            |r| r.get(0),
        )
        .ok();

    let mut messages = Vec::new();
    if let Ok(mut stmt) = db.prepare(
        "SELECT turn_index, user_message, assistant_response, timestamp FROM turns WHERE session_id = ?1 ORDER BY turn_index ASC, id ASC",
    ) {
        if let Ok(rows) = stmt.query_map([session_id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        }) {
            for (turn_idx, user_opt, asst_opt, ts_opt) in rows.flatten() {
                let ts = ts_opt
                    .map(|s| parse_timestamp_ms(Some(&Value::String(s)), 0));
                if let Some(u) = user_opt.filter(|s| !s.trim().is_empty()) {
                    messages.push(ExternalSessionMessage {
                        id: format!("copilot-u-{turn_idx}"),
                        role: "user".into(),
                        text: cap_text(u.trim(), 24_000),
                        reasoning: None,
                        model: None,
                        timestamp: ts,
                        tool_calls: Vec::new(),
                    });
                }
                if let Some(a) = asst_opt.filter(|s| !s.trim().is_empty()) {
                    messages.push(ExternalSessionMessage {
                        id: format!("copilot-a-{turn_idx}"),
                        role: "assistant".into(),
                        text: cap_text(a.trim(), 24_000),
                        reasoning: None,
                        model: model.clone(),
                        timestamp: ts,
                        tool_calls: Vec::new(),
                    });
                }
            }
        }
    }

    let cwd = cwd_opt.unwrap_or_default().trim().to_owned();
    let created_at = parse_timestamp_ms(created_opt.map(Value::String).as_ref(), 0);
    let updated_at = parse_timestamp_ms(updated_opt.map(Value::String).as_ref(), created_at);
    let first_user = messages
        .iter()
        .find(|m| m.role == "user")
        .map(|m| m.text.as_str())
        .unwrap_or("");
    let title = summarize_title(
        summary_opt
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(first_user),
        "Copilot CLI session",
    );
    Ok(ExternalSessionTranscript {
        summary: ExternalSessionSummary {
            provider_session_id: session_id.to_owned(),
            harness: "copilot".into(),
            cwd_exists: cwd_exists_on_disk(&cwd),
            cwd,
            title,
            preview: summarize_title(first_user, ""),
            model,
            message_count: messages.len(),
            created_at,
            updated_at,
            source_kind: "disk".into(),
        },
        messages,
    })
}

fn crush_db_candidates(roots: &ScanRoots) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let mut seen_dbs = std::collections::HashSet::new();

    for proj_file in &roots.crush_projects_files {
        let Ok(bytes) = std::fs::read(proj_file) else {
            continue;
        };
        let Ok(val) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if let Some(items) = val.get("projects").and_then(Value::as_array) {
            for item in items {
                let cwd = item
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_owned();
                let Some(data_dir) = item.get("data_dir").and_then(Value::as_str) else {
                    continue;
                };
                let db_path = PathBuf::from(data_dir.trim()).join("crush.db");
                if db_path.is_file() && seen_dbs.insert(db_path.clone()) {
                    out.push((cwd, db_path));
                }
            }
        }
    }

    if let Some(fallback_db) = &roots.crush_default_db {
        if fallback_db.is_file() && seen_dbs.insert(fallback_db.clone()) {
            out.push((String::new(), fallback_db.clone()));
        }
    }
    out
}

fn list_crush(roots: &ScanRoots) -> Vec<ExternalSessionSummary> {
    let mut out = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();
    for (cwd, db_path) in crush_db_candidates(roots) {
        let Ok(db) = open_cursor_store(&db_path) else {
            continue;
        };
        let Ok(mut stmt) = db.prepare(
            "SELECT id, parent_session_id, title, message_count, created_at, updated_at FROM sessions ORDER BY updated_at DESC LIMIT 200",
        ) else {
            continue;
        };
        let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, Option<i64>>(5)?,
            ))
        }) else {
            continue;
        };
        for (id, parent_opt, title_opt, count_opt, created_opt, updated_opt) in rows.flatten() {
            if parent_opt.as_deref().is_some_and(|p| !p.trim().is_empty()) {
                continue;
            }
            if !seen_ids.insert(id.clone()) {
                continue;
            }
            let created_at = parse_timestamp_ms(created_opt.map(Value::from).as_ref(), 0);
            let updated_at = parse_timestamp_ms(updated_opt.map(Value::from).as_ref(), created_at);
            let title = summarize_title(title_opt.as_deref().unwrap_or(""), "Crush session");
            out.push(ExternalSessionSummary {
                provider_session_id: id,
                harness: "crush".into(),
                cwd_exists: cwd_exists_on_disk(&cwd),
                cwd: cwd.clone(),
                title: title.clone(),
                preview: title,
                model: None,
                message_count: count_opt.unwrap_or(0).max(0) as usize,
                created_at,
                updated_at,
                source_kind: "disk".into(),
            });
        }
    }
    out
}

fn read_crush(roots: &ScanRoots, session_id: &str) -> Result<ExternalSessionTranscript, String> {
    for (cwd, db_path) in crush_db_candidates(roots) {
        let Ok(db) = open_cursor_store(&db_path) else {
            continue;
        };
        let Ok((title_opt, created_opt, updated_opt)) = db.query_row(
            "SELECT title, created_at, updated_at FROM sessions WHERE id = ?1",
            [session_id],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                ))
            },
        ) else {
            continue;
        };

        let mut messages = Vec::new();
        let mut latest_model: Option<String> = None;
        if let Ok(mut stmt) = db.prepare(
            "SELECT id, role, parts, model, created_at FROM messages WHERE session_id = ?1 ORDER BY created_at ASC, rowid ASC",
        ) {
            if let Ok(rows) = stmt.query_map([session_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                ))
            }) {
                for (mid, role_raw, parts_raw, model_opt, created_msg) in rows.flatten() {
                    let role = match role_raw.as_str() {
                        "user" => "user",
                        "assistant" => "assistant",
                        _ => continue,
                    };
                    let model = model_opt.filter(|s| !s.trim().is_empty());
                    if model.is_some() {
                        latest_model = model.clone();
                    }
                    let mut texts = Vec::new();
                    let mut reasonings = Vec::new();
                    let mut tool_calls = Vec::new();
                    if let Ok(Value::Array(parts)) = serde_json::from_str::<Value>(&parts_raw) {
                        for (idx, part) in parts.iter().enumerate() {
                            match part.get("type").and_then(Value::as_str) {
                                Some("text") => {
                                    if let Some(t) = part
                                        .pointer("/data/text")
                                        .or_else(|| part.get("text"))
                                        .and_then(Value::as_str)
                                    {
                                        if !t.trim().is_empty() {
                                            texts.push(t.trim().to_owned());
                                        }
                                    }
                                }
                                Some("reasoning") => {
                                    if let Some(t) = part
                                        .pointer("/data/thinking")
                                        .or_else(|| part.pointer("/data/text"))
                                        .and_then(Value::as_str)
                                    {
                                        if !t.trim().is_empty() {
                                            reasonings.push(t.trim().to_owned());
                                        }
                                    }
                                }
                                Some("tool_call") | Some("tool_use") => {
                                    let name = part
                                        .pointer("/data/name")
                                        .or_else(|| part.get("name"))
                                        .and_then(Value::as_str)
                                        .unwrap_or("tool")
                                        .to_owned();
                                    let id = part
                                        .pointer("/data/id")
                                        .or_else(|| part.get("id"))
                                        .and_then(Value::as_str)
                                        .filter(|s| !s.is_empty())
                                        .map(str::to_owned)
                                        .unwrap_or_else(|| format!("{mid}-tool-{idx}"));
                                    let args_preview = part
                                        .pointer("/data/input")
                                        .and_then(|v| summarize_json_preview(v, 400));
                                    tool_calls.push(ExternalSessionToolCall {
                                        id,
                                        name,
                                        args_preview,
                                        output_preview: None,
                                        status: Some("completed".into()),
                                    });
                                }
                                Some("finish") => {
                                    if part.pointer("/data/reason").and_then(Value::as_str)
                                        == Some("error")
                                    {
                                        if let Some(err) = part
                                            .pointer("/data/message")
                                            .and_then(Value::as_str)
                                        {
                                            if !err.trim().is_empty() {
                                                texts.push(format!("[Error: {}]", err.trim()));
                                            }
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    let text = texts.join("\n\n");
                    let reasoning = if reasonings.is_empty() {
                        None
                    } else {
                        Some(cap_text(&reasonings.join("\n\n"), 4000))
                    };
                    if text.is_empty() && reasoning.is_none() && tool_calls.is_empty() {
                        continue;
                    }
                    messages.push(ExternalSessionMessage {
                        id: mid,
                        role: role.into(),
                        text: cap_text(&text, 24_000),
                        reasoning,
                        model,
                        timestamp: created_msg
                            .map(|t| parse_timestamp_ms(Some(&Value::from(t)), 0)),
                        tool_calls,
                    });
                }
            }
        }

        let created_at = parse_timestamp_ms(created_opt.map(Value::from).as_ref(), 0);
        let updated_at = parse_timestamp_ms(updated_opt.map(Value::from).as_ref(), created_at);
        let first_user = messages
            .iter()
            .find(|m| m.role == "user")
            .map(|m| m.text.as_str())
            .unwrap_or("");
        let title = summarize_title(
            title_opt
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(first_user),
            "Crush session",
        );
        return Ok(ExternalSessionTranscript {
            summary: ExternalSessionSummary {
                provider_session_id: session_id.to_owned(),
                harness: "crush".into(),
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
        });
    }
    Err(format!(
        "Crush session '{session_id}' was not found on disk"
    ))
}
