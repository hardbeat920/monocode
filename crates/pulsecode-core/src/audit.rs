//! Append-only, hash-chained audit events.
//!
//! The table lives in the shared `pulsecode.db` database so desktop and daemon
//! writers extend one chain. Every append takes SQLite's immediate write lock;
//! verification walks the chain in id order and checks each link and SHA-256.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";
pub const MAX_PAYLOAD_BYTES: usize = 16 * 1024;
const MAX_LIST_LIMIT: i64 = 500;
const DEFAULT_LIST_LIMIT: i64 = 200;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY,
    ts INTEGER NOT NULL,
    actor TEXT NOT NULL,
    session_id TEXT,
    event TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS audit_events_ts_idx
    ON audit_events (ts DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_event_idx
    ON audit_events (event, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_session_idx
    ON audit_events (session_id, id DESC) WHERE session_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS audit_events_append_only_update
    BEFORE UPDATE ON audit_events
BEGIN
    SELECT RAISE(ABORT, 'audit_events is append-only');
END;
CREATE TRIGGER IF NOT EXISTS audit_events_append_only_delete
    BEFORE DELETE ON audit_events
BEGIN
    SELECT RAISE(ABORT, 'audit_events is append-only');
END;
"#;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuditEvent {
    pub id: i64,
    pub ts: i64,
    pub actor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub event: String,
    pub payload: Value,
    pub prev_hash: String,
    pub hash: String,
}

#[derive(Clone, Debug)]
pub struct AuditInput {
    pub actor: String,
    pub session_id: Option<String>,
    pub event: String,
    pub payload: Value,
}

#[derive(Clone, Debug, Default)]
pub struct AuditFilter {
    pub event: Option<String>,
    pub session_id: Option<String>,
    pub query: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuditVerification {
    pub valid: bool,
    pub count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub broken_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuditExport {
    pub path: String,
    pub count: u64,
    pub verification: AuditVerification,
}

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(SCHEMA).map_err(|e| e.to_string())
}

pub fn append(conn: &Connection, input: AuditInput) -> Result<AuditEvent, String> {
    let actor = input.actor.trim();
    if actor.is_empty() {
        return Err("Audit actor is required".into());
    }
    let event = input.event.trim();
    if event.is_empty() {
        return Err("Audit event is required".into());
    }
    if event.len() > 128 {
        return Err("Audit event is too long".into());
    }
    let payload_json = canonical_json(&input.payload);
    if payload_json.len() > MAX_PAYLOAD_BYTES {
        return Err(format!("Audit payload exceeds {MAX_PAYLOAD_BYTES} bytes"));
    }
    let session_id = input
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);

    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| format!("Cannot start audit transaction: {e}"))?;
    let result = (|| -> Result<AuditEvent, String> {
        let last: Option<(i64, String)> = conn
            .query_row(
                "SELECT id, hash FROM audit_events ORDER BY id DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let (id, prev_hash) = match last {
            Some((last_id, last_hash)) => (last_id + 1, last_hash),
            None => (1, GENESIS_HASH.to_string()),
        };
        let ts = i64::try_from(crate::time::now_ms()).unwrap_or(i64::MAX);
        let mut record = AuditEvent {
            id,
            ts,
            actor: actor.to_string(),
            session_id,
            event: event.to_string(),
            payload: input.payload,
            prev_hash,
            hash: String::new(),
        };
        record.hash = event_hash(&record)?;
        conn.execute(
            "INSERT INTO audit_events
               (id, ts, actor, session_id, event, payload_json, prev_hash, hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                record.id,
                record.ts,
                record.actor,
                record.session_id,
                record.event,
                payload_json,
                record.prev_hash,
                record.hash,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(record)
    })();

    match result {
        Ok(record) => {
            conn.execute_batch("COMMIT")
                .map_err(|e| format!("Cannot commit audit event: {e}"))?;
            Ok(record)
        }
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

pub fn list(conn: &Connection, filter: AuditFilter) -> Result<Vec<AuditEvent>, String> {
    let event = non_empty(filter.event);
    let session_id = non_empty(filter.session_id);
    let query = non_empty(filter.query);
    let limit = filter
        .limit
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .clamp(1, MAX_LIST_LIMIT);
    let mut statement = conn
        .prepare(
            "SELECT id, ts, actor, session_id, event, payload_json, prev_hash, hash
             FROM audit_events
             WHERE (?1 IS NULL OR event = ?1)
               AND (?2 IS NULL OR session_id = ?2)
               AND (?3 IS NULL OR lower(event) LIKE '%' || lower(?3) || '%'
                    OR lower(coalesce(session_id, '')) LIKE '%' || lower(?3) || '%'
                    OR lower(actor) LIKE '%' || lower(?3) || '%'
                    OR lower(payload_json) LIKE '%' || lower(?3) || '%')
             ORDER BY id DESC
             LIMIT ?4",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![event, session_id, query, limit], row_to_event)
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

pub fn verify(conn: &Connection) -> Result<AuditVerification, String> {
    let mut statement = conn
        .prepare(
            "SELECT id, ts, actor, session_id, event, payload_json, prev_hash, hash
             FROM audit_events ORDER BY id ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([], row_to_event)
        .map_err(|e| e.to_string())?;
    let mut expected_id = 1_i64;
    let mut previous_hash = GENESIS_HASH.to_string();
    let mut count = 0_u64;
    for row in rows {
        let event = row.map_err(|e| e.to_string())?;
        count += 1;
        if event.id != expected_id {
            return Ok(invalid(count - 1, event.id, "event id gap"));
        }
        if event.prev_hash != previous_hash {
            return Ok(invalid(count - 1, event.id, "previous hash mismatch"));
        }
        let expected_hash = event_hash(&event)?;
        if event.hash != expected_hash {
            return Ok(invalid(count - 1, event.id, "event hash mismatch"));
        }
        previous_hash = event.hash;
        expected_id += 1;
    }
    Ok(AuditVerification {
        valid: true,
        count,
        broken_at: None,
        reason: None,
    })
}

pub fn export_jsonl(conn: &Connection, path: &Path) -> Result<AuditExport, String> {
    if path.as_os_str().is_empty() {
        return Err("Export path is required".into());
    }
    let verification = verify(conn)?;
    let file = File::create(path).map_err(|e| format!("Cannot create audit export: {e}"))?;
    let mut writer = BufWriter::new(file);
    let mut statement = conn
        .prepare(
            "SELECT id, ts, actor, session_id, event, payload_json, prev_hash, hash
             FROM audit_events ORDER BY id ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([], row_to_event)
        .map_err(|e| e.to_string())?;
    let mut count = 0_u64;
    for row in rows {
        let event = row.map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut writer, &event)
            .map_err(|e| format!("Cannot serialize audit event: {e}"))?;
        writer
            .write_all(b"\n")
            .map_err(|e| format!("Cannot write audit export: {e}"))?;
        count += 1;
    }
    writer
        .flush()
        .map_err(|e| format!("Cannot flush audit export: {e}"))?;
    Ok(AuditExport {
        path: path.to_string_lossy().to_string(),
        count,
        verification,
    })
}

fn invalid(count: u64, broken_at: i64, reason: &str) -> AuditVerification {
    AuditVerification {
        valid: false,
        count,
        broken_at: Some(broken_at),
        reason: Some(reason.to_string()),
    }
}

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn row_to_event(row: &rusqlite::Row<'_>) -> rusqlite::Result<AuditEvent> {
    let payload_json: String = row.get(5)?;
    let payload: Value = serde_json::from_str(&payload_json).map_err(|e| {
        rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("Invalid audit payload: {e}"),
        )))
    })?;
    Ok(AuditEvent {
        id: row.get(0)?,
        ts: row.get(1)?,
        actor: row.get(2)?,
        session_id: row.get(3)?,
        event: row.get(4)?,
        payload,
        prev_hash: row.get(6)?,
        hash: row.get(7)?,
    })
}

fn event_hash(event: &AuditEvent) -> Result<String, String> {
    let mut fields = BTreeMap::new();
    fields.insert("actor", Value::String(event.actor.clone()));
    fields.insert("event", Value::String(event.event.clone()));
    fields.insert("id", Value::from(event.id));
    fields.insert("payload", event.payload.clone());
    fields.insert("prev_hash", Value::String(event.prev_hash.clone()));
    fields.insert(
        "session_id",
        event
            .session_id
            .as_ref()
            .map(|value| Value::String(value.clone()))
            .unwrap_or(Value::Null),
    );
    fields.insert("ts", Value::from(event.ts));
    let value = Value::Object(
        fields
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    );
    let canonical = canonical_json(&value);
    let digest = Sha256::digest(canonical.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    Ok(out)
}

/// Compact canonical JSON: object keys sorted, no whitespace, stable numbers.
pub fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

fn write_canonical(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(boolean) => out.push_str(if *boolean { "true" } else { "false" }),
        Value::Number(number) => out.push_str(&number.to_string()),
        Value::String(text) => {
            let quoted = serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
            out.push_str(&quoted);
        }
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_canonical(item, out);
            }
            out.push(']');
        }
        Value::Object(fields) => {
            let mut keys: Vec<&String> = fields.keys().collect();
            keys.sort_unstable();
            out.push('{');
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                let quoted = serde_json::to_string(key).unwrap_or_else(|_| "\"\"".into());
                out.push_str(&quoted);
                out.push(':');
                write_canonical(&fields[key], out);
            }
            out.push('}');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_json_sorts_nested_keys_and_is_stable() {
        let a = serde_json::json!({"b": 1, "a": {"z": true, "y": "x"}});
        let b = serde_json::json!({"a": {"y": "x", "z": true}, "b": 1});
        assert_eq!(canonical_json(&a), canonical_json(&b));
        assert_eq!(canonical_json(&a), r#"{"a":{"y":"x","z":true},"b":1}"#);
    }
}
