//! Shared SQLite KV preferences and Kanban work-item board state.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

const KV_PREF_KEY_MAX_BYTES: usize = 256;
const KV_PREF_VALUE_MAX_BYTES: usize = 256 * 1024;
const KV_PREF_BATCH_MAX: usize = 512;

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub fn validate_id(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty()
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(format!("Invalid {label} id"));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KvPreferenceEntry {
    pub key: String,
    pub value_json: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KvPreferenceWrite {
    pub key: String,
    pub value_json: String,
}

pub fn ensure_kv_preferences_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS kv_preferences (
           key TEXT PRIMARY KEY,
           value_json TEXT NOT NULL,
           updated_at INTEGER NOT NULL
         );",
    )
}

fn validate_pref_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > KV_PREF_KEY_MAX_BYTES || key.chars().any(char::is_control) {
        return Err("Invalid preference key".into());
    }
    Ok(())
}

pub fn list_kv_preferences(conn: &Connection) -> rusqlite::Result<Vec<KvPreferenceEntry>> {
    let mut stmt =
        conn.prepare("SELECT key, value_json, updated_at FROM kv_preferences ORDER BY key ASC")?;
    let rows = stmt.query_map([], |row| {
        Ok(KvPreferenceEntry {
            key: row.get(0)?,
            value_json: row.get(1)?,
            updated_at: row.get(2)?,
        })
    })?;
    rows.collect()
}

pub fn set_kv_preferences_batch(
    conn: &mut Connection,
    entries: &[KvPreferenceWrite],
) -> Result<(), String> {
    if entries.len() > KV_PREF_BATCH_MAX {
        return Err("Too many preference entries in one batch".into());
    }
    for entry in entries {
        validate_pref_key(&entry.key)?;
        if entry.value_json.len() > KV_PREF_VALUE_MAX_BYTES {
            return Err(format!("Preference value too large for key {}", entry.key));
        }
    }
    if entries.is_empty() {
        return Ok(());
    }
    let now = now_millis();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO kv_preferences (key, value_json, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET
                   value_json = excluded.value_json,
                   updated_at = excluded.updated_at",
            )
            .map_err(|e| e.to_string())?;
        for entry in entries {
            stmt.execute(params![entry.key, entry.value_json, now])
                .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn delete_kv_preference(conn: &Connection, key: &str) -> Result<(), String> {
    validate_pref_key(key)?;
    conn.execute("DELETE FROM kv_preferences WHERE key = ?1", params![key])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BoardItemState {
    pub item_key: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub board_column: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_cwd: Option<String>,
    pub updated_at: i64,
}

fn validate_board_column(column: &str) -> Result<&str, String> {
    match column.trim() {
        "ready" => Ok("ready"),
        "agent_working" => Ok("agent_working"),
        "needs_review" => Ok("needs_review"),
        "done" => Ok("done"),
        other => Err(format!("Unsupported board column: {other}")),
    }
}

fn clean_optional_text(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub fn ensure_board_state_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS work_item_board_state (
           item_key TEXT PRIMARY KEY,
           source TEXT NOT NULL,
           project_id TEXT,
           board_column TEXT NOT NULL,
           session_id TEXT,
           worktree_cwd TEXT,
           updated_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS work_item_board_state_updated_idx
           ON work_item_board_state (updated_at DESC, item_key);",
    )
}

fn map_board_item_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<BoardItemState> {
    Ok(BoardItemState {
        item_key: row.get(0)?,
        source: row.get(1)?,
        project_id: row.get(2)?,
        board_column: row.get(3)?,
        session_id: row.get(4)?,
        worktree_cwd: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn read_board_item(conn: &Connection, key: &str) -> Result<BoardItemState, String> {
    conn.query_row(
        "SELECT item_key, source, project_id, board_column, session_id, worktree_cwd, updated_at
         FROM work_item_board_state
         WHERE item_key = ?1",
        [key],
        map_board_item_row,
    )
    .map_err(|e| e.to_string())
}

pub fn list_board_state(
    conn: &Connection,
    project_id: Option<&str>,
) -> Result<Vec<BoardItemState>, String> {
    let filter = project_id.map(str::trim).filter(|s| !s.is_empty());
    let mut stmt = if filter.is_some() {
        conn.prepare(
            "SELECT item_key, source, project_id, board_column, session_id, worktree_cwd, updated_at
             FROM work_item_board_state
             WHERE project_id = ?1 OR project_id IS NULL
             ORDER BY updated_at DESC, item_key ASC",
        )
    } else {
        conn.prepare(
            "SELECT item_key, source, project_id, board_column, session_id, worktree_cwd, updated_at
             FROM work_item_board_state
             ORDER BY updated_at DESC, item_key ASC",
        )
    }
    .map_err(|e| e.to_string())?;

    let rows = match filter {
        Some(project) => stmt
            .query_map([project], map_board_item_row)
            .map_err(|e| e.to_string())?,
        None => stmt
            .query_map([], map_board_item_row)
            .map_err(|e| e.to_string())?,
    };
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

pub fn set_board_state_column(
    conn: &Connection,
    item_key: &str,
    source: &str,
    project_id: Option<String>,
    board_column: &str,
) -> Result<BoardItemState, String> {
    let key = item_key.trim();
    if key.is_empty() {
        return Err("Board item key cannot be empty".into());
    }
    let src = source.trim();
    if src.is_empty() {
        return Err("Board item source cannot be empty".into());
    }
    let column = validate_board_column(board_column)?;
    let project = clean_optional_text(project_id);
    let updated_at = now_millis();

    conn.execute(
        "INSERT INTO work_item_board_state (
           item_key, source, project_id, board_column, session_id, worktree_cwd, updated_at
         )
         VALUES (?1, ?2, ?3, ?4, NULL, NULL, ?5)
         ON CONFLICT(item_key) DO UPDATE SET
           source = excluded.source,
           project_id = COALESCE(excluded.project_id, work_item_board_state.project_id),
           board_column = excluded.board_column,
           updated_at = excluded.updated_at",
        params![key, src, project, column, updated_at],
    )
    .map_err(|e| e.to_string())?;

    read_board_item(conn, key)
}

pub fn link_board_state_session(
    conn: &Connection,
    item_key: &str,
    source: &str,
    project_id: Option<String>,
    board_column: Option<&str>,
    session_id: &str,
    worktree_cwd: Option<String>,
) -> Result<BoardItemState, String> {
    let key = item_key.trim();
    if key.is_empty() {
        return Err("Board item key cannot be empty".into());
    }
    let src = source.trim();
    if src.is_empty() {
        return Err("Board item source cannot be empty".into());
    }
    validate_id(session_id, "Session ID")?;
    let column = validate_board_column(board_column.unwrap_or("agent_working"))?;
    let project = clean_optional_text(project_id);
    let worktree = clean_optional_text(worktree_cwd);
    let updated_at = now_millis();

    conn.execute(
        "INSERT INTO work_item_board_state (
           item_key, source, project_id, board_column, session_id, worktree_cwd, updated_at
         )
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(item_key) DO UPDATE SET
           source = excluded.source,
           project_id = COALESCE(excluded.project_id, work_item_board_state.project_id),
           board_column = excluded.board_column,
           session_id = excluded.session_id,
           worktree_cwd = COALESCE(excluded.worktree_cwd, work_item_board_state.worktree_cwd),
           updated_at = excluded.updated_at",
        params![key, src, project, column, session_id, worktree, updated_at],
    )
    .map_err(|e| e.to_string())?;

    read_board_item(conn, key)
}

pub fn delete_board_state(conn: &Connection, item_key: &str) -> Result<bool, String> {
    let key = item_key.trim();
    if key.is_empty() {
        return Ok(false);
    }
    let changed = conn
        .execute(
            "DELETE FROM work_item_board_state WHERE item_key = ?1",
            [key],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kv_and_board_roundtrip() {
        let mut conn = Connection::open_in_memory().unwrap();
        ensure_kv_preferences_table(&conn).unwrap();
        ensure_board_state_table(&conn).unwrap();

        set_kv_preferences_batch(
            &mut conn,
            &[KvPreferenceWrite {
                key: "theme".into(),
                value_json: "\"dark\"".into(),
            }],
        )
        .unwrap();
        let prefs = list_kv_preferences(&conn).unwrap();
        assert_eq!(prefs.len(), 1);
        assert_eq!(prefs[0].key, "theme");
        assert_eq!(prefs[0].value_json, "\"dark\"");

        delete_kv_preference(&conn, "theme").unwrap();
        assert!(list_kv_preferences(&conn).unwrap().is_empty());

        let item = set_board_state_column(&conn, "note:1", "note", Some("proj-1".into()), "ready")
            .unwrap();
        assert_eq!(item.board_column, "ready");

        let linked = link_board_state_session(
            &conn,
            "note:1",
            "note",
            None,
            None,
            "sess_123",
            Some("/tmp/wt".into()),
        )
        .unwrap();
        assert_eq!(linked.board_column, "agent_working");
        assert_eq!(linked.session_id.as_deref(), Some("sess_123"));
        assert!(delete_board_state(&conn, "note:1").unwrap());
    }

    #[test]
    fn shared_schema_and_sessions_roundtrip() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_shared_schema(&conn).unwrap();
        conn.execute(
            "INSERT INTO sessions (
               id, cwd, harness, model, model_settings, runtime_mode, title,
               blocks_json, created_at, updated_at, has_user_message
             ) VALUES (?1, ?2, ?3, ?4, '{}', 'workspace_write', ?5, '[]', 100, 200, 1)",
            params!["sess_1", "/repo", "claude", "sonnet", "Demo"],
        )
        .unwrap();
        let list = list_sessions_from_conn(&conn, None, false).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "sess_1");
        assert_eq!(list[0].title, "Demo");
        let rec = get_session_from_conn(&conn, "sess_1").unwrap().unwrap();
        assert_eq!(rec.cwd, "/repo");
        assert_eq!(rec.runtime_mode, "workspace_write");
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonSessionSummary {
    pub id: String,
    pub cwd: String,
    pub harness: String,
    pub model: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_cwd: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub archived: bool,
    pub pinned: bool,
    pub draft: bool,
    pub has_user_message: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_work_item: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automation_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonSessionRecord {
    pub sidebar_hidden: bool,
    pub id: String,
    pub cwd: String,
    pub harness: String,
    pub model: String,
    pub model_settings: serde_json::Value,
    pub runtime_mode: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_account_id: Option<String>,
    pub blocks: serde_json::Value,
    pub queued_messages: Vec<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queue_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_used: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_cwd: Option<String>,
    pub worktree_removed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_work_item: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automation_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

pub fn ensure_shared_schema(conn: &Connection) -> Result<(), String> {
    let has_sessions: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'sessions'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if has_sessions == 0 {
        conn.execute_batch(include_str!("shared_schema.sql"))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn parse_json_or_default(raw: &str, fallback: serde_json::Value) -> serde_json::Value {
    serde_json::from_str(raw).unwrap_or(fallback)
}

pub fn list_sessions_from_conn(
    conn: &Connection,
    cwd: Option<&str>,
    include_archived: bool,
) -> Result<Vec<DaemonSessionSummary>, String> {
    let cwd_filter = cwd.map(str::trim).filter(|s| !s.is_empty());
    let sql = match (cwd_filter, include_archived) {
        (Some(_), true) => {
            "SELECT id, cwd, harness, model, title, branch, worktree_cwd,
                    created_at, updated_at, archived, pinned, is_draft,
                    has_user_message, linked_work_item_json, automation_id
             FROM sessions
             WHERE sidebar_hidden = 0 AND cwd = ?1
             ORDER BY pinned DESC, updated_at DESC, id ASC"
        }
        (Some(_), false) => {
            "SELECT id, cwd, harness, model, title, branch, worktree_cwd,
                    created_at, updated_at, archived, pinned, is_draft,
                    has_user_message, linked_work_item_json, automation_id
             FROM sessions
             WHERE sidebar_hidden = 0 AND archived = 0 AND cwd = ?1
             ORDER BY pinned DESC, updated_at DESC, id ASC"
        }
        (None, true) => {
            "SELECT id, cwd, harness, model, title, branch, worktree_cwd,
                    created_at, updated_at, archived, pinned, is_draft,
                    has_user_message, linked_work_item_json, automation_id
             FROM sessions
             WHERE sidebar_hidden = 0
             ORDER BY pinned DESC, updated_at DESC, id ASC"
        }
        (None, false) => {
            "SELECT id, cwd, harness, model, title, branch, worktree_cwd,
                    created_at, updated_at, archived, pinned, is_draft,
                    has_user_message, linked_work_item_json, automation_id
             FROM sessions
             WHERE sidebar_hidden = 0 AND archived = 0
             ORDER BY pinned DESC, updated_at DESC, id ASC"
        }
    };
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<DaemonSessionSummary> {
        let linked_raw: Option<String> = row.get(13)?;
        Ok(DaemonSessionSummary {
            id: row.get(0)?,
            cwd: row.get(1)?,
            harness: row.get(2)?,
            model: row.get(3)?,
            title: row.get(4)?,
            branch: row.get(5)?,
            worktree_cwd: row.get(6)?,
            created_at: row.get(7)?,
            updated_at: row.get(8)?,
            archived: row.get::<_, i64>(9)? != 0,
            pinned: row.get::<_, i64>(10)? != 0,
            draft: row.get::<_, i64>(11)? != 0,
            has_user_message: row.get::<_, i64>(12)? != 0,
            linked_work_item: linked_raw.and_then(|s| serde_json::from_str(&s).ok()),
            automation_id: row.get(14)?,
        })
    };
    let rows = match cwd_filter {
        Some(project) => stmt
            .query_map([project], map_row)
            .map_err(|e| e.to_string())?,
        None => stmt.query_map([], map_row).map_err(|e| e.to_string())?,
    };
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

pub fn get_session_from_conn(
    conn: &Connection,
    session_id: &str,
) -> Result<Option<DaemonSessionRecord>, String> {
    validate_id(session_id, "session")?;
    conn.query_row(
        "SELECT sidebar_hidden, id, cwd, harness, model, model_settings, runtime_mode,
                title, provider_session_id, provider_account_id, blocks_json,
                queued_messages_json, queue_status, context_used, context_window,
                branch, worktree_cwd, worktree_removed, linked_work_item_json,
                automation_id, created_at, updated_at
         FROM sessions
         WHERE id = ?1",
        [session_id],
        |row| {
            let model_settings_raw: String = row.get(5)?;
            let blocks_raw: String = row.get(10)?;
            let queued_raw: String = row.get(11)?;
            let linked_raw: Option<String> = row.get(18)?;
            Ok(DaemonSessionRecord {
                sidebar_hidden: row.get::<_, i64>(0)? != 0,
                id: row.get(1)?,
                cwd: row.get(2)?,
                harness: row.get(3)?,
                model: row.get(4)?,
                model_settings: parse_json_or_default(&model_settings_raw, serde_json::json!({})),
                runtime_mode: row.get(6)?,
                title: row.get(7)?,
                provider_session_id: row.get(8)?,
                provider_account_id: row.get(9)?,
                blocks: parse_json_or_default(&blocks_raw, serde_json::json!([])),
                queued_messages: serde_json::from_str(&queued_raw).unwrap_or_default(),
                queue_status: row.get(12)?,
                context_used: row.get(13)?,
                context_window: row.get(14)?,
                branch: row.get(15)?,
                worktree_cwd: row.get(16)?,
                worktree_removed: row.get::<_, i64>(17)? != 0,
                linked_work_item: linked_raw.and_then(|s| serde_json::from_str(&s).ok()),
                automation_id: row.get(19)?,
                created_at: row.get(20)?,
                updated_at: row.get(21)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedMigrationReport {
    pub performed: bool,
    pub backup_path: Option<String>,
    pub merged_sessions: usize,
    pub merged_notes: usize,
    pub merged_kv: usize,
    pub merged_board: usize,
}

fn table_exists(conn: &Connection, schema: &str, table: &str) -> Result<bool, String> {
    let sql = format!("SELECT 1 FROM {schema}.sqlite_master WHERE type = 'table' AND name = ?1");
    conn.query_row(&sql, [table], |_| Ok(()))
        .optional()
        .map(|row| row.is_some())
        .map_err(|e| e.to_string())
}

/// Performs a one-time, `.bak`-guarded merge of `<unified_db>.gpui.sqlite3` into `unified_db`
/// (`pulsecode.db`), preserving any existing rows in `unified_db` via `INSERT OR IGNORE`.
pub fn migrate_legacy_gpui_store(
    unified_db_path: &std::path::Path,
) -> Result<UnifiedMigrationReport, String> {
    if unified_db_path == std::path::Path::new(":memory:") {
        return Ok(UnifiedMigrationReport::default());
    }
    let Some(file_name) = unified_db_path.file_name().and_then(|s| s.to_str()) else {
        return Ok(UnifiedMigrationReport::default());
    };
    let legacy_path = unified_db_path.with_file_name(format!("{file_name}.gpui.sqlite3"));
    if !legacy_path.is_file() {
        return Ok(UnifiedMigrationReport::default());
    }

    if let Some(parent) = unified_db_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }

    let mut conn = Connection::open(unified_db_path).map_err(|e| e.to_string())?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| e.to_string())?;
    ensure_shared_schema(&conn)?;
    crate::store::notes::ensure_notes_table(&conn).map_err(|e| e.to_string())?;
    ensure_kv_preferences_table(&conn).map_err(|e| e.to_string())?;
    ensure_board_state_table(&conn).map_err(|e| e.to_string())?;

    let already_migrated: Option<String> = conn
        .query_row(
            "SELECT value_json FROM kv_preferences WHERE key = 'unified.gpui_migrated_at_ms'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if already_migrated.is_some() {
        return Ok(UnifiedMigrationReport::default());
    }

    let backup_path = unified_db_path.with_file_name(format!("{file_name}.gpui.sqlite3.bak"));
    if !backup_path.exists() {
        std::fs::copy(&legacy_path, &backup_path).map_err(|e| e.to_string())?;
    }

    let legacy_str = legacy_path.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("ATTACH DATABASE '{legacy_str}' AS legacy_gpui;"))
        .map_err(|e| e.to_string())?;

    let mut report = UnifiedMigrationReport {
        performed: true,
        backup_path: Some(backup_path.to_string_lossy().into_owned()),
        ..UnifiedMigrationReport::default()
    };

    if table_exists(&conn, "legacy_gpui", "sessions")? {
        report.merged_sessions = conn
            .execute(
                "INSERT OR IGNORE INTO sessions SELECT * FROM legacy_gpui.sessions",
                [],
            )
            .map_err(|e| e.to_string())?;
    }
    if table_exists(&conn, "legacy_gpui", "notes")? {
        report.merged_notes = conn
            .execute(
                "INSERT OR IGNORE INTO notes SELECT * FROM legacy_gpui.notes",
                [],
            )
            .map_err(|e| e.to_string())?;
    }
    if table_exists(&conn, "legacy_gpui", "kv_preferences")? {
        report.merged_kv = conn
            .execute(
                "INSERT OR IGNORE INTO kv_preferences SELECT * FROM legacy_gpui.kv_preferences",
                [],
            )
            .map_err(|e| e.to_string())?;
    }
    if table_exists(&conn, "legacy_gpui", "work_item_board_state")? {
        report.merged_board = conn
            .execute(
                "INSERT OR IGNORE INTO work_item_board_state SELECT * FROM legacy_gpui.work_item_board_state",
                [],
            )
            .map_err(|e| e.to_string())?;
    }

    let _ = conn.execute_batch("DETACH DATABASE legacy_gpui;");
    set_kv_preferences_batch(
        &mut conn,
        &[KvPreferenceWrite {
            key: "unified.gpui_migrated_at_ms".to_string(),
            value_json: now_millis().to_string(),
        }],
    )?;

    Ok(report)
}

#[cfg(test)]
mod unified_migration_tests {
    use super::*;

    #[test]
    fn migrates_legacy_gpui_store_with_backup_and_idempotency() {
        let dir = tempfile::tempdir().unwrap();
        let unified = dir.path().join("pulsecode.db");
        let legacy = dir.path().join("pulsecode.db.gpui.sqlite3");

        {
            let mut legacy_conn = Connection::open(&legacy).unwrap();
            ensure_shared_schema(&legacy_conn).unwrap();
            crate::store::notes::ensure_notes_table(&legacy_conn).unwrap();
            ensure_kv_preferences_table(&legacy_conn).unwrap();
            ensure_board_state_table(&legacy_conn).unwrap();
            set_kv_preferences_batch(
                &mut legacy_conn,
                &[KvPreferenceWrite {
                    key: "ui.density".to_string(),
                    value_json: "\"compact\"".to_string(),
                }],
            )
            .unwrap();
            set_board_state_column(&legacy_conn, "card-1", "github", None, "agent_working")
                .unwrap();
        }

        let first = migrate_legacy_gpui_store(&unified).unwrap();
        assert!(first.performed);
        assert_eq!(first.merged_kv, 1);
        assert_eq!(first.merged_board, 1);
        assert!(dir.path().join("pulsecode.db.gpui.sqlite3.bak").is_file());

        let second = migrate_legacy_gpui_store(&unified).unwrap();
        assert!(!second.performed);
    }
}
