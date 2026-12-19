//! Persistent background sub-agent orchestrator task queue with credential isolation
//! and budget caps (`maxTurns`, `timeoutSecs`, `maxTokens`).
use pulsecode_core::orchestration::{validate, Plan, Task};
use pulsecode_core::store::kv_board::now_millis;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::pty::DaemonNotification;

pub const CREDENTIAL_ENV_STRIP_LIST: &[&str] = &[
    "SSH_AUTH_SOCK",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GIT_ASKPASS",
    "SSH_ASKPASS",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrchestratorTaskStatus {
    Queued,
    Running,
    AwaitingApproval,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecisionGateKind {
    BeforeWrite,
    BeforeShell,
    BeforeMerge,
}

impl DecisionGateKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BeforeWrite => "before_write",
            Self::BeforeShell => "before_shell",
            Self::BeforeMerge => "before_merge",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionGate {
    pub id: String,
    pub kind: DecisionGateKind,
    pub action: String,
    pub status: String,
    pub requested_at_ms: i64,
    pub resolved_at_ms: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunCheckpoint {
    pub id: String,
    pub worktree_head: String,
    pub session_revision: String,
    pub clean: bool,
    pub created_at_ms: i64,
    pub restored_at_ms: Option<i64>,
}

impl OrchestratorTaskStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::AwaitingApproval => "awaiting_approval",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "queued" => Ok(Self::Queued),
            "running" => Ok(Self::Running),
            "awaiting_approval" => Ok(Self::AwaitingApproval),
            "completed" => Ok(Self::Completed),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            other => Err(format!("Invalid orchestrator task status: {other}")),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestratorTaskRecord {
    pub id: String,
    pub repo_path: String,
    pub prompt: String,
    pub tasks: Vec<Task>,
    pub status: OrchestratorTaskStatus,
    pub isolate_credentials: bool,
    pub max_turns: u32,
    pub turns_used: u32,
    pub timeout_secs: u64,
    pub max_tokens: u64,
    pub tokens_used: u64,
    pub output: Option<String>,
    pub error: Option<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub gate: Option<DecisionGate>,
    pub checkpoint: Option<RunCheckpoint>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueTaskParams {
    pub id: Option<String>,
    pub repo_path: String,
    pub prompt: String,
    #[serde(default)]
    pub tasks: Vec<Task>,
    #[serde(default = "default_isolate_credentials")]
    pub isolate_credentials: bool,
    #[serde(default = "default_max_turns")]
    pub max_turns: u32,
    #[serde(default = "default_timeout_secs")]
    pub timeout_secs: u64,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u64,
}

fn default_isolate_credentials() -> bool {
    true
}
fn default_max_turns() -> u32 {
    24
}
fn default_timeout_secs() -> u64 {
    900
}
fn default_max_tokens() -> u64 {
    500_000
}

pub fn ensure_orchestrator_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS orchestrator_tasks (
            id TEXT PRIMARY KEY,
            repo_path TEXT NOT NULL,
            prompt TEXT NOT NULL,
            tasks_json TEXT NOT NULL,
            status TEXT NOT NULL,
            isolate_credentials INTEGER NOT NULL DEFAULT 1,
            max_turns INTEGER NOT NULL,
            turns_used INTEGER NOT NULL DEFAULT 0,
            timeout_secs INTEGER NOT NULL,
            max_tokens INTEGER NOT NULL,
            tokens_used INTEGER NOT NULL DEFAULT 0,
            output TEXT,
            error TEXT,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_orchestrator_tasks_status_updated
            ON orchestrator_tasks(status, updated_at_ms DESC);",
    )?;
    ensure_column(conn, "gate_json", "TEXT")?;
    ensure_column(conn, "checkpoint_json", "TEXT")?;
    Ok(())
}

fn ensure_column(conn: &Connection, name: &str, decl: &str) -> rusqlite::Result<()> {
    let exists = {
        let mut stmt = conn.prepare("PRAGMA table_info(orchestrator_tasks)")?;
        let columns = stmt.query_map([], |row| row.get::<_, String>(1))?;
        let mut found = false;
        for column in columns {
            if column? == name {
                found = true;
                break;
            }
        }
        found
    };
    if !exists {
        conn.execute_batch(&format!(
            "ALTER TABLE orchestrator_tasks ADD COLUMN {name} {decl};"
        ))?;
    }
    Ok(())
}

pub fn enqueue_task(
    conn: &Connection,
    events: &broadcast::Sender<DaemonNotification>,
    params: EnqueueTaskParams,
) -> Result<OrchestratorTaskRecord, String> {
    if params.repo_path.trim().is_empty() {
        return Err("repoPath is required".to_string());
    }
    if params.prompt.trim().is_empty() {
        return Err("prompt is required".to_string());
    }
    if !params.tasks.is_empty() {
        let plan = Plan {
            title: params.prompt.clone(),
            summary: String::new(),
            tasks: params.tasks.clone(),
        };
        validate(&plan)?;
    }

    let id = params
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("orch-{}", Uuid::new_v4()));
    let now = now_millis();
    let tasks_json = serde_json::to_string(&params.tasks).map_err(|e| e.to_string())?;

    conn.execute(
        "INSERT INTO orchestrator_tasks (
            id, repo_path, prompt, tasks_json, status, isolate_credentials,
            max_turns, turns_used, timeout_secs, max_tokens, tokens_used,
            output, error, created_at_ms, updated_at_ms
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, 0, NULL, NULL, ?10, ?10)",
        params![
            id,
            params.repo_path,
            params.prompt,
            tasks_json,
            OrchestratorTaskStatus::Queued.as_str(),
            if params.isolate_credentials { 1 } else { 0 },
            params.max_turns,
            params.timeout_secs as i64,
            params.max_tokens as i64,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;

    let record = get_task(conn, &id)?
        .ok_or_else(|| "Failed to load newly enqueued orchestrator task".to_string())?;
    crate::audit_event(
        conn,
        "daemon",
        Some(&record.id),
        "run.queued",
        json!({
            "repoPath": record.repo_path,
            "maxTurns": record.max_turns,
            "maxTokens": record.max_tokens,
        }),
    );
    emit_task_updated(events, &record);
    Ok(record)
}

pub fn list_tasks(
    conn: &Connection,
    status_filter: Option<OrchestratorTaskStatus>,
) -> Result<Vec<OrchestratorTaskRecord>, String> {
    let mut rows_out = Vec::new();
    if let Some(status) = status_filter {
        let mut stmt = conn
            .prepare(
                "SELECT id, repo_path, prompt, tasks_json, status, isolate_credentials,
                        max_turns, turns_used, timeout_secs, max_tokens, tokens_used,
                        output, error, created_at_ms, updated_at_ms, gate_json, checkpoint_json
                 FROM orchestrator_tasks
                 WHERE status = ?1
                 ORDER BY updated_at_ms DESC",
            )
            .map_err(|e| e.to_string())?;
        let mapped = stmt
            .query_map(params![status.as_str()], row_to_record)
            .map_err(|e| e.to_string())?;
        for item in mapped {
            rows_out.push(item.map_err(|e| e.to_string())?);
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, repo_path, prompt, tasks_json, status, isolate_credentials,
                        max_turns, turns_used, timeout_secs, max_tokens, tokens_used,
                        output, error, created_at_ms, updated_at_ms, gate_json, checkpoint_json
                 FROM orchestrator_tasks
                 ORDER BY updated_at_ms DESC",
            )
            .map_err(|e| e.to_string())?;
        let mapped = stmt
            .query_map([], row_to_record)
            .map_err(|e| e.to_string())?;
        for item in mapped {
            rows_out.push(item.map_err(|e| e.to_string())?);
        }
    }
    Ok(rows_out)
}

pub fn get_task(conn: &Connection, id: &str) -> Result<Option<OrchestratorTaskRecord>, String> {
    conn.query_row(
        "SELECT id, repo_path, prompt, tasks_json, status, isolate_credentials,
                max_turns, turns_used, timeout_secs, max_tokens, tokens_used,
                output, error, created_at_ms, updated_at_ms, gate_json, checkpoint_json
         FROM orchestrator_tasks
         WHERE id = ?1",
        params![id],
        row_to_record,
    )
    .optional()
    .map_err(|e| e.to_string())
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTaskStatusParams {
    pub id: String,
    pub status: OrchestratorTaskStatus,
    pub turns_used: Option<u32>,
    pub tokens_used: Option<u64>,
    pub output: Option<String>,
    pub error: Option<String>,
}

pub fn update_task_status(
    conn: &Connection,
    events: &broadcast::Sender<DaemonNotification>,
    update: UpdateTaskStatusParams,
) -> Result<OrchestratorTaskRecord, String> {
    let existing = get_task(conn, &update.id)?
        .ok_or_else(|| format!("Orchestrator task not found: {}", update.id))?;
    if let Some(gate) = &existing.gate {
        if gate.status == "pending" && update.status != OrchestratorTaskStatus::AwaitingApproval {
            return Err(format!(
                "Run is waiting at a {} decision gate. Respond to the gate first.",
                gate.kind.as_str()
            ));
        }
    }
    let next_turns = update.turns_used.unwrap_or(existing.turns_used);
    let next_tokens = existing
        .tokens_used
        .max(update.tokens_used.unwrap_or(existing.tokens_used));

    let (final_status, final_error) = if next_turns > existing.max_turns {
        (
            OrchestratorTaskStatus::Failed,
            Some(format!(
                "Turn budget exceeded ({next_turns} > {})",
                existing.max_turns
            )),
        )
    } else if next_tokens >= existing.max_tokens {
        (
            OrchestratorTaskStatus::Failed,
            Some(format!(
                "Token budget exceeded ({next_tokens} >= {})",
                existing.max_tokens
            )),
        )
    } else {
        (update.status, update.error.or(existing.error))
    };

    let now = now_millis();
    conn.execute(
        "UPDATE orchestrator_tasks
         SET status = ?2,
             turns_used = ?3,
             tokens_used = ?4,
             output = COALESCE(?5, output),
             error = ?6,
             updated_at_ms = ?7
         WHERE id = ?1",
        params![
            update.id,
            final_status.as_str(),
            next_turns,
            next_tokens as i64,
            update.output,
            final_error,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;

    let updated = get_task(conn, &update.id)?
        .ok_or_else(|| format!("Orchestrator task not found after update: {}", update.id))?;
    if existing.status != updated.status {
        let event = match updated.status {
            OrchestratorTaskStatus::Running => Some("run.started"),
            OrchestratorTaskStatus::Completed
            | OrchestratorTaskStatus::Failed
            | OrchestratorTaskStatus::Cancelled => Some("run.finished"),
            OrchestratorTaskStatus::Queued | OrchestratorTaskStatus::AwaitingApproval => None,
        };
        if let Some(event) = event {
            crate::audit_event(
                conn,
                "daemon",
                Some(&updated.id),
                event,
                json!({
                    "status": updated.status.as_str(),
                    "turnsUsed": updated.turns_used,
                    "tokensUsed": updated.tokens_used,
                    "maxTokens": updated.max_tokens,
                    "budgetExceeded": updated.status == OrchestratorTaskStatus::Failed
                        && updated.error.as_deref().is_some_and(|error| error.contains("budget exceeded")),
                    "error": updated.error,
                }),
            );
        }
    }
    emit_task_updated(events, &updated);
    Ok(updated)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestGateParams {
    pub id: String,
    pub kind: DecisionGateKind,
    pub action: String,
}

pub fn request_gate(
    conn: &Connection,
    events: &broadcast::Sender<DaemonNotification>,
    params: RequestGateParams,
) -> Result<OrchestratorTaskRecord, String> {
    let existing = get_task(conn, &params.id)?
        .ok_or_else(|| format!("Orchestrator task not found: {}", params.id))?;
    if matches!(
        existing.status,
        OrchestratorTaskStatus::Completed
            | OrchestratorTaskStatus::Failed
            | OrchestratorTaskStatus::Cancelled
    ) {
        return Err("Cannot gate a finished orchestrator task".to_string());
    }
    if let Some(gate) = &existing.gate {
        if gate.status == "pending" {
            return Err("This run is already waiting at a decision gate".to_string());
        }
    }
    let action = params.action.trim().to_string();
    if action.is_empty() {
        return Err("Gate action is required".to_string());
    }
    let now = now_millis();
    let gate = DecisionGate {
        id: format!("gate-{}", Uuid::new_v4()),
        kind: params.kind,
        action,
        status: "pending".to_string(),
        requested_at_ms: now,
        resolved_at_ms: None,
    };
    let gate_json = serde_json::to_string(&gate).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE orchestrator_tasks
         SET status = ?2, gate_json = ?3, updated_at_ms = ?4
         WHERE id = ?1",
        params![
            params.id,
            OrchestratorTaskStatus::AwaitingApproval.as_str(),
            gate_json,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;
    let updated = get_task(conn, &params.id)?
        .ok_or_else(|| format!("Orchestrator task not found after gate: {}", params.id))?;
    crate::audit_event(
        conn,
        "daemon",
        Some(&updated.id),
        "run.gate_requested",
        json!({
            "gateId": gate.id,
            "kind": gate.kind.as_str(),
            "action": gate.action,
        }),
    );
    emit_task_updated(events, &updated);
    Ok(updated)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RespondGateParams {
    pub id: String,
    pub gate_id: String,
    pub decision: String,
}

pub fn respond_gate(
    conn: &Connection,
    events: &broadcast::Sender<DaemonNotification>,
    params: RespondGateParams,
) -> Result<OrchestratorTaskRecord, String> {
    let existing = get_task(conn, &params.id)?
        .ok_or_else(|| format!("Orchestrator task not found: {}", params.id))?;
    if existing.status != OrchestratorTaskStatus::AwaitingApproval {
        return Err("This run is not waiting at a decision gate".to_string());
    }
    let mut gate = existing
        .gate
        .clone()
        .ok_or_else(|| "This run has no decision gate".to_string())?;
    if gate.status != "pending" {
        return Err(format!("Decision gate is already {}", gate.status));
    }
    if gate.id != params.gate_id {
        return Err("Decision gate is no longer pending".to_string());
    }
    let decision = params.decision.trim();
    if decision != "allow" && decision != "deny" {
        return Err("decision must be \"allow\" or \"deny\"".to_string());
    }
    let now = now_millis();
    gate.status = if decision == "allow" {
        "allowed".to_string()
    } else {
        "denied".to_string()
    };
    gate.resolved_at_ms = Some(now);
    let next_status = if decision == "allow" {
        OrchestratorTaskStatus::Running
    } else {
        OrchestratorTaskStatus::Cancelled
    };
    let gate_json = serde_json::to_string(&gate).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE orchestrator_tasks
         SET status = ?2, gate_json = ?3, updated_at_ms = ?4
         WHERE id = ?1",
        params![params.id, next_status.as_str(), gate_json, now],
    )
    .map_err(|e| e.to_string())?;
    let updated = get_task(conn, &params.id)?.ok_or_else(|| {
        format!(
            "Orchestrator task not found after gate response: {}",
            params.id
        )
    })?;
    crate::audit_event(
        conn,
        "daemon",
        Some(&updated.id),
        "run.gate_resolved",
        json!({
            "gateId": gate.id,
            "kind": gate.kind.as_str(),
            "decision": decision,
            "status": updated.status.as_str(),
        }),
    );
    emit_task_updated(events, &updated);
    Ok(updated)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCheckpointParams {
    pub id: String,
    pub worktree_head: String,
    pub session_revision: String,
    pub clean: bool,
}

pub fn save_checkpoint(
    conn: &Connection,
    events: &broadcast::Sender<DaemonNotification>,
    params: SaveCheckpointParams,
) -> Result<OrchestratorTaskRecord, String> {
    let existing = get_task(conn, &params.id)?
        .ok_or_else(|| format!("Orchestrator task not found: {}", params.id))?;
    if matches!(
        existing.status,
        OrchestratorTaskStatus::Completed | OrchestratorTaskStatus::Cancelled
    ) {
        return Err("Cannot checkpoint a finished orchestrator task".to_string());
    }
    let worktree_head = params.worktree_head.trim().to_string();
    if worktree_head.is_empty() {
        return Err("worktreeHead is required".to_string());
    }
    let now = now_millis();
    let checkpoint = RunCheckpoint {
        id: format!("checkpoint-{}", Uuid::new_v4()),
        worktree_head,
        session_revision: params.session_revision,
        clean: params.clean,
        created_at_ms: now,
        restored_at_ms: None,
    };
    let checkpoint_json = serde_json::to_string(&checkpoint).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE orchestrator_tasks
         SET checkpoint_json = ?2, updated_at_ms = ?3
         WHERE id = ?1",
        params![params.id, checkpoint_json, now],
    )
    .map_err(|e| e.to_string())?;
    let updated = get_task(conn, &params.id)?.ok_or_else(|| {
        format!(
            "Orchestrator task not found after checkpoint: {}",
            params.id
        )
    })?;
    crate::audit_event(
        conn,
        "daemon",
        Some(&updated.id),
        "run.checkpoint_saved",
        json!({
            "checkpointId": checkpoint.id,
            "worktreeHead": checkpoint.worktree_head,
            "sessionRevision": checkpoint.session_revision,
            "clean": checkpoint.clean,
        }),
    );
    emit_task_updated(events, &updated);
    Ok(updated)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreCheckpointParams {
    pub id: String,
    pub checkpoint_id: String,
}

pub fn restore_checkpoint(
    conn: &Connection,
    events: &broadcast::Sender<DaemonNotification>,
    params: RestoreCheckpointParams,
) -> Result<OrchestratorTaskRecord, String> {
    let existing = get_task(conn, &params.id)?
        .ok_or_else(|| format!("Orchestrator task not found: {}", params.id))?;
    let mut checkpoint = existing
        .checkpoint
        .clone()
        .ok_or_else(|| "This run has no checkpoint".to_string())?;
    if checkpoint.id != params.checkpoint_id {
        return Err("Checkpoint not found".to_string());
    }
    if !checkpoint.clean {
        return Err("Only a clean checkpoint can be restored".to_string());
    }
    if checkpoint.restored_at_ms.is_some() {
        return Err("This checkpoint was already restored".to_string());
    }
    if matches!(
        existing.status,
        OrchestratorTaskStatus::Queued
            | OrchestratorTaskStatus::Running
            | OrchestratorTaskStatus::AwaitingApproval
    ) {
        return Err("Stop or resolve the run before restoring a checkpoint".to_string());
    }
    let now = now_millis();
    checkpoint.restored_at_ms = Some(now);
    let checkpoint_json = serde_json::to_string(&checkpoint).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE orchestrator_tasks
         SET status = ?2, output = NULL, error = NULL, turns_used = 0, tokens_used = 0,
             checkpoint_json = ?3, gate_json = NULL, updated_at_ms = ?4
         WHERE id = ?1",
        params![
            params.id,
            OrchestratorTaskStatus::Queued.as_str(),
            checkpoint_json,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;
    let updated = get_task(conn, &params.id)?
        .ok_or_else(|| format!("Orchestrator task not found after restore: {}", params.id))?;
    crate::audit_event(
        conn,
        "daemon",
        Some(&updated.id),
        "run.checkpoint_restored",
        json!({
            "checkpointId": checkpoint.id,
            "worktreeHead": checkpoint.worktree_head,
            "sessionRevision": checkpoint.session_revision,
        }),
    );
    emit_task_updated(events, &updated);
    Ok(updated)
}

pub fn isolated_worker_env_removals(isolate_credentials: bool) -> &'static [&'static str] {
    if isolate_credentials {
        CREDENTIAL_ENV_STRIP_LIST
    } else {
        &[]
    }
}

fn emit_task_updated(
    events: &broadcast::Sender<DaemonNotification>,
    record: &OrchestratorTaskRecord,
) {
    let payload = serde_json::to_value(record).unwrap_or_else(|_| json!({ "id": record.id }));
    let _ = events.send(DaemonNotification {
        method: "orchestrator.taskUpdated".to_string(),
        params: payload,
    });
}

fn row_to_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<OrchestratorTaskRecord> {
    let tasks_raw: String = row.get(3)?;
    let tasks: Vec<Task> = serde_json::from_str(&tasks_raw).unwrap_or_default();
    let status_raw: String = row.get(4)?;
    let status =
        OrchestratorTaskStatus::parse(&status_raw).unwrap_or(OrchestratorTaskStatus::Failed);
    let isolate_int: i64 = row.get(5)?;
    Ok(OrchestratorTaskRecord {
        id: row.get(0)?,
        repo_path: row.get(1)?,
        prompt: row.get(2)?,
        tasks,
        status,
        isolate_credentials: isolate_int != 0,
        max_turns: row.get(6)?,
        turns_used: row.get(7)?,
        timeout_secs: row.get::<_, i64>(8)?.max(0) as u64,
        max_tokens: row.get::<_, i64>(9)?.max(0) as u64,
        tokens_used: row.get::<_, i64>(10)?.max(0) as u64,
        output: row.get(11)?,
        error: row.get(12)?,
        created_at_ms: row.get(13)?,
        updated_at_ms: row.get(14)?,
        gate: row
            .get::<_, Option<String>>(15)?
            .and_then(|raw| serde_json::from_str(&raw).ok()),
        checkpoint: row
            .get::<_, Option<String>>(16)?
            .and_then(|raw| serde_json::from_str(&raw).ok()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        pulsecode_core::audit::ensure_schema(&conn).unwrap();
        ensure_orchestrator_table(&conn).unwrap();
        conn
    }

    #[test]
    fn run_totals_are_monotonic_and_stop_at_token_budget() {
        let conn = test_db();
        let (events, _) = broadcast::channel(8);
        let queued = enqueue_task(
            &conn,
            &events,
            EnqueueTaskParams {
                id: Some("run-budget".into()),
                repo_path: "D:/repo".into(),
                prompt: "work".into(),
                tasks: vec![],
                isolate_credentials: true,
                max_turns: 24,
                timeout_secs: 900,
                max_tokens: 1_000,
            },
        )
        .unwrap();
        assert_eq!(queued.tokens_used, 0);

        let updated = update_task_status(
            &conn,
            &events,
            UpdateTaskStatusParams {
                id: "run-budget".into(),
                status: OrchestratorTaskStatus::Running,
                turns_used: Some(1),
                tokens_used: Some(800),
                output: None,
                error: None,
            },
        )
        .unwrap();
        assert_eq!(updated.tokens_used, 800);
        assert_eq!(updated.status, OrchestratorTaskStatus::Running);

        let stopped = update_task_status(
            &conn,
            &events,
            UpdateTaskStatusParams {
                id: "run-budget".into(),
                status: OrchestratorTaskStatus::Running,
                turns_used: Some(2),
                tokens_used: Some(1_000),
                output: None,
                error: None,
            },
        )
        .unwrap();
        assert_eq!(stopped.status, OrchestratorTaskStatus::Failed);
        assert_eq!(stopped.tokens_used, 1_000);
        assert!(stopped
            .error
            .as_deref()
            .unwrap_or_default()
            .contains("Token budget exceeded"));

        // A stale caller cannot lower the recorded run total.
        let stale = update_task_status(
            &conn,
            &events,
            UpdateTaskStatusParams {
                id: "run-budget".into(),
                status: OrchestratorTaskStatus::Running,
                turns_used: Some(2),
                tokens_used: Some(10),
                output: None,
                error: None,
            },
        )
        .unwrap();
        assert_eq!(stale.tokens_used, 1_000);
        assert_eq!(stale.status, OrchestratorTaskStatus::Failed);
    }

    #[test]
    fn before_write_gate_blocks_releases_on_allow_and_cancels_on_deny() {
        let conn = test_db();
        let (events, _) = broadcast::channel(8);
        let base = |id: &str| EnqueueTaskParams {
            id: Some(id.into()),
            repo_path: "D:/repo".into(),
            prompt: "edit".into(),
            tasks: vec![],
            isolate_credentials: true,
            max_turns: 24,
            timeout_secs: 900,
            max_tokens: 1_000,
        };
        enqueue_task(&conn, &events, base("run-allow")).unwrap();
        let blocked = request_gate(
            &conn,
            &events,
            RequestGateParams {
                id: "run-allow".into(),
                kind: DecisionGateKind::BeforeWrite,
                action: "Worker will edit src/App.tsx".into(),
            },
        )
        .unwrap();
        assert_eq!(blocked.status, OrchestratorTaskStatus::AwaitingApproval);
        assert_eq!(blocked.gate.as_ref().unwrap().status, "pending");
        let gate_id = blocked.gate.as_ref().unwrap().id.clone();

        let guard = update_task_status(
            &conn,
            &events,
            UpdateTaskStatusParams {
                id: "run-allow".into(),
                status: OrchestratorTaskStatus::Running,
                turns_used: None,
                tokens_used: None,
                output: None,
                error: None,
            },
        );
        assert!(guard.unwrap_err().contains("decision gate"));

        let released = respond_gate(
            &conn,
            &events,
            RespondGateParams {
                id: "run-allow".into(),
                gate_id: gate_id.clone(),
                decision: "allow".into(),
            },
        )
        .unwrap();
        assert_eq!(released.status, OrchestratorTaskStatus::Running);
        assert_eq!(released.gate.as_ref().unwrap().status, "allowed");

        enqueue_task(&conn, &events, base("run-deny")).unwrap();
        let blocked = request_gate(
            &conn,
            &events,
            RequestGateParams {
                id: "run-deny".into(),
                kind: DecisionGateKind::BeforeShell,
                action: "Worker will run shell commands".into(),
            },
        )
        .unwrap();
        let denied = respond_gate(
            &conn,
            &events,
            RespondGateParams {
                id: "run-deny".into(),
                gate_id: blocked.gate.unwrap().id,
                decision: "deny".into(),
            },
        )
        .unwrap();
        assert_eq!(denied.status, OrchestratorTaskStatus::Cancelled);
        assert_eq!(denied.gate.unwrap().status, "denied");
    }

    #[test]
    fn only_clean_checkpoints_can_be_restored() {
        let conn = test_db();
        let (events, _) = broadcast::channel(8);
        let enqueue = |id: &str| {
            enqueue_task(
                &conn,
                &events,
                EnqueueTaskParams {
                    id: Some(id.into()),
                    repo_path: "D:/repo".into(),
                    prompt: "edit".into(),
                    tasks: vec![],
                    isolate_credentials: true,
                    max_turns: 24,
                    timeout_secs: 900,
                    max_tokens: 1_000,
                },
            )
            .unwrap()
        };
        enqueue("run-dirty");
        let dirty = save_checkpoint(
            &conn,
            &events,
            SaveCheckpointParams {
                id: "run-dirty".into(),
                worktree_head: "abc123".into(),
                session_revision: "rev-1".into(),
                clean: false,
            },
        )
        .unwrap();
        assert!(restore_checkpoint(
            &conn,
            &events,
            RestoreCheckpointParams {
                id: "run-dirty".into(),
                checkpoint_id: dirty.checkpoint.unwrap().id,
            },
        )
        .unwrap_err()
        .contains("clean checkpoint"));

        enqueue("run-clean");
        update_task_status(
            &conn,
            &events,
            UpdateTaskStatusParams {
                id: "run-clean".into(),
                status: OrchestratorTaskStatus::Failed,
                turns_used: Some(2),
                tokens_used: Some(50),
                output: None,
                error: Some("failed".into()),
            },
        )
        .unwrap();
        let clean = save_checkpoint(
            &conn,
            &events,
            SaveCheckpointParams {
                id: "run-clean".into(),
                worktree_head: "def456".into(),
                session_revision: "rev-2".into(),
                clean: true,
            },
        )
        .unwrap();
        let checkpoint_id = clean.checkpoint.unwrap().id;
        let restored = restore_checkpoint(
            &conn,
            &events,
            RestoreCheckpointParams {
                id: "run-clean".into(),
                checkpoint_id: checkpoint_id.clone(),
            },
        )
        .unwrap();
        assert_eq!(restored.status, OrchestratorTaskStatus::Queued);
        assert_eq!(restored.turns_used, 0);
        assert!(restored
            .checkpoint
            .as_ref()
            .unwrap()
            .restored_at_ms
            .is_some());
        assert!(restore_checkpoint(
            &conn,
            &events,
            RestoreCheckpointParams {
                id: "run-clean".into(),
                checkpoint_id,
            },
        )
        .is_err());
    }
}
