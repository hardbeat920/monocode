//! Tauri audit-log commands and background event helper.

use std::path::Path;

use pulsecode_core::audit::{
    self as core_audit, AuditEvent, AuditExport, AuditFilter, AuditInput, AuditVerification,
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::Value;
use tauri::State;

use crate::session_store::SessionStore;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditAppendInput {
    pub actor: String,
    #[serde(default)]
    pub session_id: Option<String>,
    pub event: String,
    #[serde(default)]
    pub payload: Value,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditFilterInput {
    pub event: Option<String>,
    pub session_id: Option<String>,
    pub query: Option<String>,
    pub limit: Option<i64>,
}

#[tauri::command(async)]
pub fn audit_append(
    store: State<'_, SessionStore>,
    input: AuditAppendInput,
) -> Result<AuditEvent, String> {
    let conn = store.lock_conn()?;
    core_audit::append(
        &conn,
        AuditInput {
            actor: input.actor,
            session_id: input.session_id,
            event: input.event,
            payload: input.payload,
        },
    )
}

#[tauri::command(async)]
pub fn audit_list(
    store: State<'_, SessionStore>,
    filter: Option<AuditFilterInput>,
) -> Result<Vec<AuditEvent>, String> {
    let filter = filter.unwrap_or_default();
    let conn = store.lock_conn()?;
    core_audit::list(
        &conn,
        AuditFilter {
            event: filter.event,
            session_id: filter.session_id,
            query: filter.query,
            limit: filter.limit,
        },
    )
}

#[tauri::command(async)]
pub fn audit_verify(store: State<'_, SessionStore>) -> Result<AuditVerification, String> {
    let conn = store.lock_conn()?;
    core_audit::verify(&conn)
}

#[tauri::command(async)]
pub fn audit_export(store: State<'_, SessionStore>, path: String) -> Result<AuditExport, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Export path is required".into());
    }
    let conn = store.lock_conn()?;
    core_audit::export_jsonl(&conn, Path::new(trimmed))
}

/// Append a background audit event; failures are logged and never interrupt
/// the action being audited.
pub(crate) fn record(
    conn: &Connection,
    actor: &str,
    session_id: Option<&str>,
    event: &str,
    payload: Value,
) {
    if let Err(error) = core_audit::append(
        conn,
        AuditInput {
            actor: actor.into(),
            session_id: session_id.map(str::to_string),
            event: event.into(),
            payload,
        },
    ) {
        eprintln!("[audit] cannot append {event}: {error}");
    }
}
