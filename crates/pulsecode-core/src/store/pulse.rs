//! Shared SQLite persistence for hierarchical Pulse runs, peer mailboxes,
//! and collision-free worktree port leases (`pulsecode.db`).
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::net::TcpListener;

use crate::store::kv_board::{now_millis, validate_id};

pub const PORT_LEASE_MIN: u16 = 4100;
pub const PORT_LEASE_MAX: u16 = 4899;
pub const DEFAULT_PORT_LEASE_COUNT: u16 = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PulseStatus {
    Queued,
    Working,
    Idle,
    Blocked,
    Completed,
    Failed,
    Cancelled,
}

impl PulseStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Working => "working",
            Self::Idle => "idle",
            Self::Blocked => "blocked",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "queued" => Ok(Self::Queued),
            "working" => Ok(Self::Working),
            "idle" => Ok(Self::Idle),
            "blocked" => Ok(Self::Blocked),
            "completed" => Ok(Self::Completed),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            other => Err(format!("Invalid pulse status: {other}")),
        }
    }

    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Cancelled)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BlockedReason {
    Approval {
        request_id: String,
        tool: String,
        summary: Option<String>,
    },
    Question {
        request_id: String,
        prompt: String,
        options: Vec<String>,
    },
    LoopDetected {
        tool: String,
        consecutive_failures: u32,
    },
    BudgetExceeded {
        metric: String,
        limit: u64,
        used: u64,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PulseNodeRecord {
    pub id: String,
    pub parent_pulse_id: Option<String>,
    pub root_session_id: String,
    pub role: String,
    pub title: String,
    pub harness: String,
    pub model: String,
    pub cwd: String,
    pub worktree_cwd: Option<String>,
    pub status: PulseStatus,
    pub blocked_reason: Option<BlockedReason>,
    pub leased_port: Option<u16>,
    pub pid: Option<u32>,
    pub provider_session_id: Option<String>,
    pub turns_used: u32,
    pub max_turns: u32,
    pub tokens_used: u64,
    pub max_tokens: u64,
    pub timeout_secs: u64,
    pub isolate_credentials: bool,
    pub result_text: Option<String>,
    pub error_text: Option<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePulseNodeInput {
    pub id: String,
    pub parent_pulse_id: Option<String>,
    pub root_session_id: String,
    pub role: String,
    pub title: String,
    pub harness: String,
    pub model: String,
    pub cwd: String,
    pub worktree_cwd: Option<String>,
    pub status: PulseStatus,
    pub leased_port: Option<u16>,
    pub max_turns: u32,
    pub max_tokens: u64,
    pub timeout_secs: u64,
    pub isolate_credentials: bool,
}

#[derive(Clone, Debug, Default)]
pub struct PulseNodeUpdate {
    pub status: Option<PulseStatus>,
    pub blocked_reason: Option<Option<BlockedReason>>,
    pub leased_port: Option<Option<u16>>,
    pub pid: Option<Option<u32>>,
    pub provider_session_id: Option<String>,
    pub turns_used: Option<u32>,
    pub tokens_used: Option<u64>,
    pub result_text: Option<Option<String>>,
    pub error_text: Option<Option<String>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PulseMessageKind {
    Ask,
    Reply,
    Event,
    Steer,
}

impl PulseMessageKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Reply => "reply",
            Self::Event => "event",
            Self::Steer => "steer",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "ask" => Ok(Self::Ask),
            "reply" => Ok(Self::Reply),
            "event" => Ok(Self::Event),
            "steer" => Ok(Self::Steer),
            other => Err(format!("Invalid pulse message kind: {other}")),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PulseMessageRecord {
    pub id: String,
    pub thread_id: String,
    pub from_pulse_id: String,
    pub to_pulse_id: String,
    pub kind: PulseMessageKind,
    pub reply_to_id: Option<String>,
    pub payload: Value,
    pub read_at_ms: Option<i64>,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeLeaseRecord {
    pub worktree_cwd: String,
    pub repo_root: String,
    pub pulse_id: Option<String>,
    pub port_start: u16,
    pub port_count: u16,
    pub env: BTreeMap<String, String>,
    pub created_at_ms: i64,
}

pub fn ensure_pulse_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS pulse_nodes (
           id TEXT PRIMARY KEY,
           parent_pulse_id TEXT,
           root_session_id TEXT NOT NULL,
           role TEXT NOT NULL,
           title TEXT NOT NULL,
           harness TEXT NOT NULL,
           model TEXT NOT NULL DEFAULT '',
           cwd TEXT NOT NULL,
           worktree_cwd TEXT,
           status TEXT NOT NULL,
           blocked_reason_json TEXT,
           leased_port INTEGER,
           pid INTEGER,
           provider_session_id TEXT,
           turns_used INTEGER NOT NULL DEFAULT 0,
           max_turns INTEGER NOT NULL DEFAULT 24,
           tokens_used INTEGER NOT NULL DEFAULT 0,
           max_tokens INTEGER NOT NULL DEFAULT 500000,
           timeout_secs INTEGER NOT NULL DEFAULT 900,
           isolate_credentials INTEGER NOT NULL DEFAULT 1,
           result_text TEXT,
           error_text TEXT,
           created_at_ms INTEGER NOT NULL,
           updated_at_ms INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_pulse_nodes_parent_status
           ON pulse_nodes(parent_pulse_id, status, updated_at_ms DESC);
         CREATE INDEX IF NOT EXISTS idx_pulse_nodes_root_updated
           ON pulse_nodes(root_session_id, updated_at_ms DESC);

         CREATE TABLE IF NOT EXISTS pulse_messages (
           id TEXT PRIMARY KEY,
           thread_id TEXT NOT NULL,
           from_pulse_id TEXT NOT NULL,
           to_pulse_id TEXT NOT NULL,
           kind TEXT NOT NULL,
           reply_to_id TEXT,
           payload_json TEXT NOT NULL,
           read_at_ms INTEGER,
           created_at_ms INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_pulse_messages_inbox
           ON pulse_messages(to_pulse_id, read_at_ms, created_at_ms ASC);
         CREATE INDEX IF NOT EXISTS idx_pulse_messages_reply
           ON pulse_messages(reply_to_id, created_at_ms ASC);

         CREATE TABLE IF NOT EXISTS worktree_leases (
           worktree_cwd TEXT PRIMARY KEY,
           repo_root TEXT NOT NULL,
           pulse_id TEXT,
           port_start INTEGER NOT NULL,
           port_count INTEGER NOT NULL DEFAULT 10,
           env_json TEXT NOT NULL DEFAULT '{}',
           created_at_ms INTEGER NOT NULL
         );",
    )
}

fn normalize_worktree_key(path: &str) -> String {
    let normalized = path
        .trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_string();
    if cfg!(windows) {
        normalized.to_lowercase()
    } else {
        normalized
    }
}

pub fn build_worktree_lease_env(port_start: u16, port_count: u16) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    env.insert("PULSECODE_PORT".to_string(), port_start.to_string());
    env.insert("PORT".to_string(), port_start.to_string());
    env.insert("PULSECODE_PORT_COUNT".to_string(), port_count.to_string());
    env
}

fn row_to_pulse_node(row: &rusqlite::Row<'_>) -> rusqlite::Result<PulseNodeRecord> {
    let status_raw: String = row.get(9)?;
    let status = PulseStatus::parse(&status_raw).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(
            9,
            rusqlite::types::Type::Text,
            Box::new(std::io::Error::new(std::io::ErrorKind::InvalidData, err)),
        )
    })?;
    let blocked_raw: Option<String> = row.get(10)?;
    let blocked_reason = match blocked_raw {
        Some(raw) if !raw.trim().is_empty() => Some(serde_json::from_str(&raw).map_err(|err| {
            rusqlite::Error::FromSqlConversionFailure(
                10,
                rusqlite::types::Type::Text,
                Box::new(err),
            )
        })?),
        _ => None,
    };
    let leased_port: Option<i64> = row.get(11)?;
    let pid: Option<i64> = row.get(12)?;
    Ok(PulseNodeRecord {
        id: row.get(0)?,
        parent_pulse_id: row.get(1)?,
        root_session_id: row.get(2)?,
        role: row.get(3)?,
        title: row.get(4)?,
        harness: row.get(5)?,
        model: row.get(6)?,
        cwd: row.get(7)?,
        worktree_cwd: row.get(8)?,
        status,
        blocked_reason,
        leased_port: leased_port.and_then(|v| u16::try_from(v).ok()),
        pid: pid.and_then(|v| u32::try_from(v).ok()),
        provider_session_id: row.get(13)?,
        turns_used: row.get::<_, i64>(14)?.max(0) as u32,
        max_turns: row.get::<_, i64>(15)?.max(0) as u32,
        tokens_used: row.get::<_, i64>(16)?.max(0) as u64,
        max_tokens: row.get::<_, i64>(17)?.max(0) as u64,
        timeout_secs: row.get::<_, i64>(18)?.max(0) as u64,
        isolate_credentials: row.get::<_, i64>(19)? != 0,
        result_text: row.get(20)?,
        error_text: row.get(21)?,
        created_at_ms: row.get(22)?,
        updated_at_ms: row.get(23)?,
    })
}

pub fn create_pulse_node(
    conn: &Connection,
    input: &CreatePulseNodeInput,
) -> Result<PulseNodeRecord, String> {
    validate_id(&input.id, "pulse")?;
    if let Some(parent) = input.parent_pulse_id.as_deref() {
        validate_id(parent, "parent pulse")?;
    }
    if input.cwd.trim().is_empty() {
        return Err("cwd is required".into());
    }
    if input.harness.trim().is_empty() {
        return Err("harness is required".into());
    }
    let now = now_millis();
    conn.execute(
        "INSERT INTO pulse_nodes (
           id, parent_pulse_id, root_session_id, role, title, harness, model,
           cwd, worktree_cwd, status, blocked_reason_json, leased_port, pid,
           provider_session_id, turns_used, max_turns, tokens_used, max_tokens,
           timeout_secs, isolate_credentials, result_text, error_text,
           created_at_ms, updated_at_ms
         ) VALUES (
           ?1, ?2, ?3, ?4, ?5, ?6, ?7,
           ?8, ?9, ?10, NULL, ?11, NULL,
           NULL, 0, ?12, 0, ?13,
           ?14, ?15, NULL, NULL,
           ?16, ?16
         )",
        params![
            input.id,
            input.parent_pulse_id,
            input.root_session_id,
            input.role,
            input.title,
            input.harness,
            input.model,
            input.cwd,
            input.worktree_cwd,
            input.status.as_str(),
            input.leased_port.map(i64::from),
            i64::from(input.max_turns),
            input.max_tokens as i64,
            input.timeout_secs as i64,
            if input.isolate_credentials { 1 } else { 0 },
            now,
        ],
    )
    .map_err(|e| e.to_string())?;

    get_pulse_node(conn, &input.id)?.ok_or_else(|| "Failed to load inserted pulse node".into())
}

pub fn get_pulse_node(conn: &Connection, id: &str) -> Result<Option<PulseNodeRecord>, String> {
    validate_id(id, "pulse")?;
    conn.query_row(
        "SELECT id, parent_pulse_id, root_session_id, role, title, harness, model,
                cwd, worktree_cwd, status, blocked_reason_json, leased_port, pid,
                provider_session_id, turns_used, max_turns, tokens_used, max_tokens,
                timeout_secs, isolate_credentials, result_text, error_text,
                created_at_ms, updated_at_ms
         FROM pulse_nodes
         WHERE id = ?1",
        params![id],
        row_to_pulse_node,
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn list_pulse_nodes(
    conn: &Connection,
    parent_id: Option<&str>,
    status: Option<PulseStatus>,
    include_completed: bool,
) -> Result<Vec<PulseNodeRecord>, String> {
    let mut sql = String::from(
        "SELECT id, parent_pulse_id, root_session_id, role, title, harness, model,
                cwd, worktree_cwd, status, blocked_reason_json, leased_port, pid,
                provider_session_id, turns_used, max_turns, tokens_used, max_tokens,
                timeout_secs, isolate_credentials, result_text, error_text,
                created_at_ms, updated_at_ms
         FROM pulse_nodes WHERE 1 = 1",
    );
    let mut values: Vec<rusqlite::types::Value> = Vec::new();
    if let Some(parent) = parent_id {
        validate_id(parent, "parent pulse")?;
        sql.push_str(" AND parent_pulse_id = ?");
        values.push(parent.to_string().into());
    }
    if let Some(st) = status {
        sql.push_str(" AND status = ?");
        values.push(st.as_str().to_string().into());
    } else if !include_completed {
        sql.push_str(" AND status NOT IN ('completed', 'failed', 'cancelled')");
    }
    sql.push_str(" ORDER BY created_at_ms DESC, id ASC");

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(values), row_to_pulse_node)
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn update_pulse_node(
    conn: &Connection,
    id: &str,
    patch: PulseNodeUpdate,
) -> Result<PulseNodeRecord, String> {
    let mut record = get_pulse_node(conn, id)?.ok_or_else(|| format!("Pulse not found: {id}"))?;
    if let Some(status) = patch.status {
        record.status = status;
    }
    if let Some(blocked) = patch.blocked_reason {
        record.blocked_reason = blocked;
    }
    if let Some(port) = patch.leased_port {
        record.leased_port = port;
    }
    if let Some(pid) = patch.pid {
        record.pid = pid;
    }
    if let Some(provider_sid) = patch.provider_session_id {
        record.provider_session_id = Some(provider_sid);
    }
    if let Some(turns) = patch.turns_used {
        record.turns_used = turns;
    }
    if let Some(tokens) = patch.tokens_used {
        record.tokens_used = tokens;
    }
    if let Some(res) = patch.result_text {
        record.result_text = res;
    }
    if let Some(err) = patch.error_text {
        record.error_text = err;
    }
    record.updated_at_ms = now_millis();

    let blocked_json = match &record.blocked_reason {
        Some(reason) => Some(serde_json::to_string(reason).map_err(|e| e.to_string())?),
        None => None,
    };

    conn.execute(
        "UPDATE pulse_nodes
         SET status = ?2,
             blocked_reason_json = ?3,
             leased_port = ?4,
             pid = ?5,
             provider_session_id = ?6,
             turns_used = ?7,
             tokens_used = ?8,
             result_text = ?9,
             error_text = ?10,
             updated_at_ms = ?11
         WHERE id = ?1",
        params![
            record.id,
            record.status.as_str(),
            blocked_json,
            record.leased_port.map(i64::from),
            record.pid.map(i64::from),
            record.provider_session_id,
            i64::from(record.turns_used),
            record.tokens_used as i64,
            record.result_text,
            record.error_text,
            record.updated_at_ms,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(record)
}

fn row_to_pulse_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<PulseMessageRecord> {
    let kind_raw: String = row.get(4)?;
    let kind = PulseMessageKind::parse(&kind_raw).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(
            4,
            rusqlite::types::Type::Text,
            Box::new(std::io::Error::new(std::io::ErrorKind::InvalidData, err)),
        )
    })?;
    let payload_raw: String = row.get(6)?;
    let payload =
        serde_json::from_str(&payload_raw).unwrap_or_else(|_| json!({ "raw": payload_raw }));
    Ok(PulseMessageRecord {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        from_pulse_id: row.get(2)?,
        to_pulse_id: row.get(3)?,
        kind,
        reply_to_id: row.get(5)?,
        payload,
        read_at_ms: row.get(7)?,
        created_at_ms: row.get(8)?,
    })
}

pub struct NewPulseMessage<'a> {
    pub id: &'a str,
    pub thread_id: &'a str,
    pub from_pulse_id: &'a str,
    pub to_pulse_id: &'a str,
    pub kind: PulseMessageKind,
    pub reply_to_id: Option<&'a str>,
    pub payload: &'a Value,
}

pub fn post_pulse_message(
    conn: &Connection,
    input: NewPulseMessage<'_>,
) -> Result<PulseMessageRecord, String> {
    validate_id(input.id, "message")?;
    validate_id(input.from_pulse_id, "sender pulse")?;
    validate_id(input.to_pulse_id, "recipient pulse")?;
    let now = now_millis();
    let payload_json = serde_json::to_string(input.payload).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO pulse_messages (
           id, thread_id, from_pulse_id, to_pulse_id, kind, reply_to_id,
           payload_json, read_at_ms, created_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8)",
        params![
            input.id,
            input.thread_id,
            input.from_pulse_id,
            input.to_pulse_id,
            input.kind.as_str(),
            input.reply_to_id,
            payload_json,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    get_pulse_message(conn, input.id)?
        .ok_or_else(|| "Failed to load newly inserted pulse message".into())
}

pub fn get_pulse_message(
    conn: &Connection,
    id: &str,
) -> Result<Option<PulseMessageRecord>, String> {
    validate_id(id, "message")?;
    conn.query_row(
        "SELECT id, thread_id, from_pulse_id, to_pulse_id, kind, reply_to_id,
                payload_json, read_at_ms, created_at_ms
         FROM pulse_messages
         WHERE id = ?1",
        params![id],
        row_to_pulse_message,
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn find_reply_for_message(
    conn: &Connection,
    ask_message_id: &str,
) -> Result<Option<PulseMessageRecord>, String> {
    validate_id(ask_message_id, "message")?;
    conn.query_row(
        "SELECT id, thread_id, from_pulse_id, to_pulse_id, kind, reply_to_id,
                payload_json, read_at_ms, created_at_ms
         FROM pulse_messages
         WHERE reply_to_id = ?1
         ORDER BY created_at_ms ASC
         LIMIT 1",
        params![ask_message_id],
        row_to_pulse_message,
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn list_pulse_inbox(
    conn: &Connection,
    to_pulse_id: Option<&str>,
    unread_only: bool,
) -> Result<Vec<PulseMessageRecord>, String> {
    let mut sql = String::from(
        "SELECT id, thread_id, from_pulse_id, to_pulse_id, kind, reply_to_id,
                payload_json, read_at_ms, created_at_ms
         FROM pulse_messages WHERE 1 = 1",
    );
    let mut values: Vec<rusqlite::types::Value> = Vec::new();
    if let Some(pulse_id) = to_pulse_id {
        validate_id(pulse_id, "pulse")?;
        sql.push_str(" AND to_pulse_id = ?");
        values.push(pulse_id.to_string().into());
    }
    if unread_only {
        sql.push_str(" AND read_at_ms IS NULL");
    }
    sql.push_str(" ORDER BY created_at_ms ASC");

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(values), row_to_pulse_message)
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn mark_pulse_messages_read(conn: &Connection, ids: &[String]) -> Result<usize, String> {
    if ids.is_empty() {
        return Ok(0);
    }
    let now = now_millis();
    let mut updated = 0usize;
    for id in ids {
        validate_id(id, "message")?;
        updated += conn
            .execute(
                "UPDATE pulse_messages SET read_at_ms = COALESCE(read_at_ms, ?2) WHERE id = ?1",
                params![id, now],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(updated)
}

fn row_to_worktree_lease(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorktreeLeaseRecord> {
    let env_raw: String = row.get(5)?;
    let env = serde_json::from_str(&env_raw).unwrap_or_default();
    Ok(WorktreeLeaseRecord {
        worktree_cwd: row.get(0)?,
        repo_root: row.get(1)?,
        pulse_id: row.get(2)?,
        port_start: u16::try_from(row.get::<_, i64>(3)?.max(0)).unwrap_or(PORT_LEASE_MIN),
        port_count: u16::try_from(row.get::<_, i64>(4)?.max(1)).unwrap_or(DEFAULT_PORT_LEASE_COUNT),
        env,
        created_at_ms: row.get(6)?,
    })
}

pub fn get_worktree_lease(
    conn: &Connection,
    worktree_cwd: &str,
) -> Result<Option<WorktreeLeaseRecord>, String> {
    let key = normalize_worktree_key(worktree_cwd);
    if key.is_empty() {
        return Ok(None);
    }
    conn.query_row(
        "SELECT worktree_cwd, repo_root, pulse_id, port_start, port_count, env_json, created_at_ms
         FROM worktree_leases
         WHERE worktree_cwd = ?1",
        params![key],
        row_to_worktree_lease,
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn release_worktree_lease(conn: &Connection, worktree_cwd: &str) -> Result<bool, String> {
    let key = normalize_worktree_key(worktree_cwd);
    if key.is_empty() {
        return Ok(false);
    }
    let deleted = conn
        .execute(
            "DELETE FROM worktree_leases WHERE worktree_cwd = ?1",
            params![key],
        )
        .map_err(|e| e.to_string())?;
    Ok(deleted > 0)
}

pub fn lease_worktree_port_with_probe<F>(
    conn: &Connection,
    worktree_cwd: &str,
    repo_root: &str,
    pulse_id: Option<&str>,
    count: Option<u16>,
    mut probe_port: F,
) -> Result<WorktreeLeaseRecord, String>
where
    F: FnMut(u16) -> bool,
{
    let key = normalize_worktree_key(worktree_cwd);
    if key.is_empty() {
        return Err("worktreeCwd is required".into());
    }
    if let Some(existing) = get_worktree_lease(conn, &key)? {
        if let Some(pid) = pulse_id {
            if existing.pulse_id.as_deref() != Some(pid) {
                conn.execute(
                    "UPDATE worktree_leases SET pulse_id = ?2 WHERE worktree_cwd = ?1",
                    params![key, pid],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        return get_worktree_lease(conn, &key)?
            .ok_or_else(|| "Worktree lease vanished concurrently".into());
    }

    let port_count = count.unwrap_or(DEFAULT_PORT_LEASE_COUNT).clamp(1, 50);

    let mut stmt = conn
        .prepare("SELECT port_start, port_count FROM worktree_leases")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut reserved = HashSet::new();
    for item in rows {
        let (start, len) = item.map_err(|e| e.to_string())?;
        for offset in 0..len {
            if let Ok(p) = u16::try_from(start + offset) {
                reserved.insert(p);
            }
        }
    }

    let mut chosen: Option<u16> = None;
    let step = usize::from(port_count);
    let mut candidate = PORT_LEASE_MIN;
    while candidate.saturating_add(port_count - 1) <= PORT_LEASE_MAX {
        let block_free = (0..port_count).all(|offset| !reserved.contains(&(candidate + offset)));
        if block_free && probe_port(candidate) {
            chosen = Some(candidate);
            break;
        }
        let next = usize::from(candidate) + step;
        if next > usize::from(PORT_LEASE_MAX) {
            break;
        }
        candidate = next as u16;
    }

    let port_start = chosen
        .ok_or_else(|| format!("No free port block left in {PORT_LEASE_MIN}..={PORT_LEASE_MAX}"))?;
    let env = build_worktree_lease_env(port_start, port_count);
    let env_json = serde_json::to_string(&env).map_err(|e| e.to_string())?;
    let now = now_millis();

    conn.execute(
        "INSERT INTO worktree_leases (
           worktree_cwd, repo_root, pulse_id, port_start, port_count, env_json, created_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            key,
            repo_root.trim(),
            pulse_id,
            i64::from(port_start),
            i64::from(port_count),
            env_json,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;

    get_worktree_lease(conn, &key)?.ok_or_else(|| "Failed to read newly created lease".into())
}

pub fn lease_worktree_port(
    conn: &Connection,
    worktree_cwd: &str,
    repo_root: &str,
    pulse_id: Option<&str>,
    count: Option<u16>,
) -> Result<WorktreeLeaseRecord, String> {
    lease_worktree_port_with_probe(conn, worktree_cwd, repo_root, pulse_id, count, |port| {
        TcpListener::bind(("127.0.0.1", port)).is_ok()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_pulse_tables(&conn).unwrap();
        // Idempotent second call simulates Tauri + daemon startup in any order.
        ensure_pulse_tables(&conn).unwrap();
        conn
    }

    #[test]
    fn pulse_nodes_crud_and_tree_filtering() {
        let conn = setup();
        let parent = create_pulse_node(
            &conn,
            &CreatePulseNodeInput {
                id: "pulse_lead".into(),
                parent_pulse_id: None,
                root_session_id: "pulse_lead".into(),
                role: "lead".into(),
                title: "Lead".into(),
                harness: "claude".into(),
                model: "claude-sonnet-4-6".into(),
                cwd: "/repo".into(),
                worktree_cwd: None,
                status: PulseStatus::Working,
                leased_port: None,
                max_turns: 24,
                max_tokens: 200_000,
                timeout_secs: 600,
                isolate_credentials: true,
            },
        )
        .unwrap();
        assert_eq!(parent.status, PulseStatus::Working);

        let child_a = create_pulse_node(
            &conn,
            &CreatePulseNodeInput {
                id: "pulse_child_a".into(),
                parent_pulse_id: Some("pulse_lead".into()),
                root_session_id: "pulse_lead".into(),
                role: "frontend".into(),
                title: "UI Polish".into(),
                harness: "codex".into(),
                model: "gpt-5".into(),
                cwd: "/repo".into(),
                worktree_cwd: Some("/wt/a".into()),
                status: PulseStatus::Working,
                leased_port: Some(4100),
                max_turns: 16,
                max_tokens: 100_000,
                timeout_secs: 300,
                isolate_credentials: true,
            },
        )
        .unwrap();
        assert_eq!(child_a.leased_port, Some(4100));

        let blocked = update_pulse_node(
            &conn,
            "pulse_child_a",
            PulseNodeUpdate {
                status: Some(PulseStatus::Blocked),
                blocked_reason: Some(Some(BlockedReason::LoopDetected {
                    tool: "bash".into(),
                    consecutive_failures: 4,
                })),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(blocked.status, PulseStatus::Blocked);
        assert!(matches!(
            blocked.blocked_reason,
            Some(BlockedReason::LoopDetected {
                consecutive_failures: 4,
                ..
            })
        ));

        let children = list_pulse_nodes(&conn, Some("pulse_lead"), None, false).unwrap();
        assert_eq!(children.len(), 1);
        assert_eq!(children[0].id, "pulse_child_a");

        update_pulse_node(
            &conn,
            "pulse_child_a",
            PulseNodeUpdate {
                status: Some(PulseStatus::Completed),
                blocked_reason: Some(None),
                result_text: Some(Some("done".into())),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(list_pulse_nodes(&conn, Some("pulse_lead"), None, false)
            .unwrap()
            .is_empty());
        assert_eq!(
            list_pulse_nodes(&conn, Some("pulse_lead"), None, true)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn pulse_mailbox_ask_reply_and_read_tracking() {
        let conn = setup();
        let ask = post_pulse_message(
            &conn,
            NewPulseMessage {
                id: "msg_1",
                thread_id: "thread_1",
                from_pulse_id: "pulse_lead",
                to_pulse_id: "pulse_worker",
                kind: PulseMessageKind::Ask,
                reply_to_id: None,
                payload: &json!({"question": "Which schema?"}),
            },
        )
        .unwrap();
        assert!(ask.read_at_ms.is_none());

        let unread = list_pulse_inbox(&conn, Some("pulse_worker"), true).unwrap();
        assert_eq!(unread.len(), 1);

        let reply = post_pulse_message(
            &conn,
            NewPulseMessage {
                id: "msg_2",
                thread_id: "thread_1",
                from_pulse_id: "pulse_worker",
                to_pulse_id: "pulse_lead",
                kind: PulseMessageKind::Reply,
                reply_to_id: Some("msg_1"),
                payload: &json!({"answer": "v20"}),
            },
        )
        .unwrap();
        assert_eq!(
            find_reply_for_message(&conn, "msg_1").unwrap().unwrap().id,
            reply.id
        );

        mark_pulse_messages_read(&conn, &["msg_1".into()]).unwrap();
        assert!(list_pulse_inbox(&conn, Some("pulse_worker"), true)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn worktree_port_lease_avoids_collisions_and_reuses_same_worktree() {
        let conn = setup();
        // Simulate external listener holding port 4100.
        let first = lease_worktree_port_with_probe(
            &conn,
            "/repo/.worktrees/wt-1",
            "/repo",
            Some("pulse_1"),
            Some(10),
            |port| port != 4100,
        )
        .unwrap();
        assert_eq!(first.port_start, 4110);
        assert_eq!(
            first.env.get("PULSECODE_PORT").map(String::as_str),
            Some("4110")
        );

        // Same worktree returns identical lease.
        let reuse = lease_worktree_port_with_probe(
            &conn,
            "/repo/.worktrees/wt-1/",
            "/repo",
            Some("pulse_1"),
            Some(10),
            |_| true,
        )
        .unwrap();
        assert_eq!(reuse.port_start, 4110);

        // Second worktree skips reserved 4110..4119 and takes 4100 if free.
        let second = lease_worktree_port_with_probe(
            &conn,
            "/repo/.worktrees/wt-2",
            "/repo",
            Some("pulse_2"),
            Some(10),
            |_| true,
        )
        .unwrap();
        assert_eq!(second.port_start, 4100);

        assert!(release_worktree_lease(&conn, "/repo/.worktrees/wt-2").unwrap());
        assert!(get_worktree_lease(&conn, "/repo/.worktrees/wt-2")
            .unwrap()
            .is_none());
    }
}
