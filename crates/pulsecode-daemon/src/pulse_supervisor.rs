//! Headless + GUI-synchronized Pulse supervisor inside `monocode-daemon`.
//! Executes child Pulses using `pulsecode_core::provider`, enforces budgets &
//! loop detection, manages `pulses.gate` dependency barriers, and routes peer
//! `pulses.ask` / `pulses.reply` mailboxes.
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc as std_mpsc, Arc, Mutex, PoisonError};
use std::time::Duration;

use pulsecode_core::agent::{AccessMode, Control, Decision, Settings};
use pulsecode_core::follow_up::Message as FollowUpMessage;
use pulsecode_core::git::create_project_worktree;
use pulsecode_core::provider::{self, Event, Kind, Request};
use pulsecode_core::store::pulse::{
    build_worktree_lease_env, create_pulse_node, find_reply_for_message, get_pulse_message,
    get_pulse_node, get_worktree_lease, lease_worktree_port, list_pulse_inbox, list_pulse_nodes,
    mark_pulse_messages_read, post_pulse_message, update_pulse_node, BlockedReason,
    CreatePulseNodeInput, NewPulseMessage, PulseMessageKind, PulseMessageRecord, PulseNodeRecord,
    PulseNodeUpdate, PulseStatus,
};
use pulsecode_core::tool::ToolState;
use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc as tokio_mpsc;
use uuid::Uuid;

use crate::orchestrator::CREDENTIAL_ENV_STRIP_LIST;
use crate::pty::DaemonNotification;
use crate::DaemonState;

pub const MAX_IDENTICAL_TOOL_FAILURES: u32 = 4;
const LOOP_RING_CAPACITY: usize = 6;
const MAX_GATE_WAIT_SECS: u64 = 25;

#[derive(Clone, Debug, Default)]
pub struct LoopDetector {
    recent_failed: Vec<(String, String)>,
    consecutive_count: u32,
    last_signature: Option<String>,
}

impl LoopDetector {
    pub fn record_tool_outcome(
        &mut self,
        tool_name: &str,
        input: &str,
        state: &ToolState,
    ) -> Option<BlockedReason> {
        match state {
            ToolState::Completed => {
                self.consecutive_count = 0;
                self.last_signature = None;
                self.recent_failed.clear();
                None
            }
            ToolState::Failed => {
                let mut input_bytes = Vec::with_capacity(tool_name.len() + input.len() + 2);
                input_bytes.extend_from_slice(tool_name.trim().as_bytes());
                input_bytes.extend_from_slice(b"::");
                input_bytes.extend_from_slice(input.trim().as_bytes());
                let sum = digest(&SHA256, &input_bytes);
                let sig = hex_digest(sum.as_ref());

                if self.last_signature.as_deref() == Some(sig.as_str()) {
                    self.consecutive_count = self.consecutive_count.saturating_add(1);
                } else {
                    self.last_signature = Some(sig.clone());
                    self.consecutive_count = 1;
                }
                self.recent_failed.push((tool_name.to_string(), sig));
                if self.recent_failed.len() > LOOP_RING_CAPACITY {
                    self.recent_failed.remove(0);
                }
                if self.consecutive_count >= MAX_IDENTICAL_TOOL_FAILURES {
                    Some(BlockedReason::LoopDetected {
                        tool: tool_name.to_string(),
                        consecutive_failures: self.consecutive_count,
                    })
                } else {
                    None
                }
            }
            ToolState::Running | ToolState::Cancelled => None,
        }
    }
}

fn hex_digest(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnBudget {
    pub max_turns: Option<u32>,
    pub timeout_secs: Option<u64>,
    pub max_tokens: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnPulseParams {
    pub id: Option<String>,
    pub parent_pulse_id: Option<String>,
    pub root_session_id: Option<String>,
    #[serde(default = "default_role")]
    pub role: String,
    pub title: Option<String>,
    pub prompt: String,
    pub cwd: String,
    #[serde(default = "default_harness")]
    pub harness: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub workspace_mode: Option<String>,
    pub worktree_cwd: Option<String>,
    pub base_branch: Option<String>,
    pub runtime_mode: Option<String>,
    #[serde(default)]
    pub isolate_credentials: Option<bool>,
    #[serde(default)]
    pub budget: Option<SpawnBudget>,
    #[serde(default)]
    pub dry_run: bool,
}

fn default_role() -> String {
    "worker".to_string()
}

fn default_harness() -> String {
    "claude".to_string()
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateResult {
    pub settled: Vec<PulseNodeRecord>,
    pub pending: Vec<PulseNodeRecord>,
    pub blocked: Vec<PulseNodeRecord>,
    pub failed: Vec<PulseNodeRecord>,
    pub reason: &'static str,
}

struct ActivePulseHandle {
    cancel: Arc<AtomicBool>,
    controls: Option<std_mpsc::Sender<Control>>,
    pending_request_id: Option<String>,
    follow_up_tx: tokio_mpsc::UnboundedSender<String>,
}

#[derive(Default)]
pub struct PulseSupervisor {
    active: Mutex<HashMap<String, ActivePulseHandle>>,
}

impl Drop for PulseSupervisor {
    fn drop(&mut self) {
        self.cancel_all();
    }
}

impl PulseSupervisor {
    pub fn cancel_all(&self) {
        let mut guard = self.active.lock().unwrap_or_else(PoisonError::into_inner);
        for (_, handle) in guard.drain() {
            handle.cancel.store(true, Ordering::Relaxed);
        }
    }

    fn emit_status(
        events: &tokio::sync::broadcast::Sender<DaemonNotification>,
        node: &PulseNodeRecord,
    ) {
        let _ = events.send(DaemonNotification {
            method: "pulse.statusChanged".to_string(),
            params: serde_json::to_value(node).unwrap_or(Value::Null),
        });
    }

    pub fn spawn(
        state: Arc<DaemonState>,
        params: SpawnPulseParams,
    ) -> Result<PulseNodeRecord, String> {
        if params.cwd.trim().is_empty() {
            return Err("cwd is required".into());
        }
        if params.prompt.trim().is_empty() {
            return Err("prompt is required".into());
        }
        let kind = Kind::parse(&params.harness)
            .ok_or_else(|| format!("Unsupported harness: {}", params.harness))?;
        let pulse_id = params
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("pulse-{}", Uuid::new_v4().simple()));
        let root_session_id = params
            .root_session_id
            .clone()
            .or_else(|| params.parent_pulse_id.clone())
            .unwrap_or_else(|| pulse_id.clone());
        let title = params
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("Pulse ({})", params.role.trim()));

        let mode = params.workspace_mode.as_deref().unwrap_or("shared");
        let worktree_cwd = match mode {
            "worktree" => {
                let short = pulse_id.chars().take(12).collect::<String>();
                let branch = format!("pulse/{short}");
                let tree = create_project_worktree(
                    Path::new(params.cwd.trim()),
                    &branch,
                    params.base_branch.as_deref(),
                    false,
                )?;
                Some(tree.path)
            }
            "existing" => {
                let path = params
                    .worktree_cwd
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or("worktreeCwd is required when workspaceMode is 'existing'")?;
                Some(path.to_string())
            }
            "shared" => None,
            other => return Err(format!("Unsupported workspaceMode: {other}")),
        };

        let lease_target = worktree_cwd.as_deref().unwrap_or(params.cwd.trim());
        let budget = params.budget.unwrap_or_default();
        let max_turns = budget.max_turns.unwrap_or(24).clamp(1, 200);
        let timeout_secs = budget.timeout_secs.unwrap_or(900).clamp(10, 86_400);
        let max_tokens = budget
            .max_tokens
            .unwrap_or(500_000)
            .clamp(1_000, 10_000_000);
        let isolate_credentials = params.isolate_credentials.unwrap_or(true);

        let record = {
            let conn = state
                .conn
                .lock()
                .map_err(|_| "Daemon store is locked".to_string())?;
            let lease = lease_worktree_port(
                &conn,
                lease_target,
                params.cwd.trim(),
                Some(&pulse_id),
                None,
            )
            .ok();
            let leased_port = lease.as_ref().map(|item| item.port_start);

            create_pulse_node(
                &conn,
                &CreatePulseNodeInput {
                    id: pulse_id.clone(),
                    parent_pulse_id: params.parent_pulse_id.clone(),
                    root_session_id,
                    role: params.role.trim().to_string(),
                    title,
                    harness: kind.id().to_string(),
                    model: params.model.clone().unwrap_or_default(),
                    cwd: params.cwd.trim().to_string(),
                    worktree_cwd: worktree_cwd.clone(),
                    status: if params.dry_run {
                        PulseStatus::Queued
                    } else {
                        PulseStatus::Working
                    },
                    leased_port,
                    max_turns,
                    max_tokens,
                    timeout_secs,
                    isolate_credentials,
                },
            )?
        };

        let _ = state.events.send(DaemonNotification {
            method: "pulse.spawned".to_string(),
            params: serde_json::to_value(&record).unwrap_or(Value::Null),
        });

        if params.dry_run {
            return Ok(record);
        }

        let (follow_up_tx, follow_up_rx) = tokio_mpsc::unbounded_channel();
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut guard = state
                .pulses
                .active
                .lock()
                .map_err(|_| "Pulse supervisor lock poisoned".to_string())?;
            guard.insert(
                pulse_id.clone(),
                ActivePulseHandle {
                    cancel: Arc::clone(&cancel),
                    controls: None,
                    pending_request_id: None,
                    follow_up_tx,
                },
            );
        }

        let initial_prompt = params.prompt;
        let effort = params.effort;
        let runtime_mode = params.runtime_mode;
        let record_model = record.model.clone();
        let record_port = record.leased_port;
        let exec_cwd = worktree_cwd.unwrap_or_else(|| params.cwd.trim().to_string());
        let daemon_state = Arc::clone(&state);

        tokio::spawn(async move {
            run_pulse_loop(
                daemon_state,
                pulse_id,
                kind,
                exec_cwd,
                record_model,
                effort,
                runtime_mode,
                initial_prompt,
                None,
                0,
                0,
                record_port,
                max_turns,
                max_tokens,
                timeout_secs,
                isolate_credentials,
                cancel,
                follow_up_rx,
            )
            .await;
        });

        Ok(record)
    }

    pub fn respond_approval(
        state: &Arc<DaemonState>,
        pulse_id: &str,
        request_id: Option<&str>,
        decision_str: &str,
    ) -> Result<PulseNodeRecord, String> {
        let decision = match decision_str {
            "allow" => Decision::Allow,
            "session" => Decision::Session,
            "deny" => Decision::Deny,
            other => return Err(format!("Unsupported decision: {other}")),
        };
        let tx = {
            let mut guard = state
                .pulses
                .active
                .lock()
                .map_err(|_| "Pulse supervisor lock poisoned".to_string())?;
            let handle = guard
                .get_mut(pulse_id)
                .ok_or_else(|| format!("Pulse '{pulse_id}' is not active"))?;
            let tx = handle
                .controls
                .clone()
                .ok_or_else(|| "Pulse is not waiting for control input".to_string())?;
            let req = request_id
                .map(ToOwned::to_owned)
                .or_else(|| handle.pending_request_id.take())
                .ok_or_else(|| "requestId is required".to_string())?;
            (tx, req)
        };
        let request_for_audit = tx.1.clone();
        tx.0.send(Control { id: tx.1, decision })
            .map_err(|_| "Failed sending approval decision to pulse worker".to_string())?;

        let updated = {
            let conn = state
                .conn
                .lock()
                .map_err(|_| "Daemon store is locked".to_string())?;
            let updated = update_pulse_node(
                &conn,
                pulse_id,
                PulseNodeUpdate {
                    status: Some(PulseStatus::Working),
                    blocked_reason: Some(None),
                    ..Default::default()
                },
            )?;
            crate::audit_event(
                &conn,
                "user",
                Some(pulse_id),
                "pulse.approval_resolved",
                json!({ "requestId": request_for_audit, "decision": decision_str }),
            );
            updated
        };
        Self::emit_status(&state.events, &updated);
        Ok(updated)
    }

    pub fn answer_question(
        state: &Arc<DaemonState>,
        pulse_id: &str,
        request_id: Option<&str>,
        answers: Vec<Vec<String>>,
    ) -> Result<PulseNodeRecord, String> {
        let (tx, req) = {
            let mut guard = state
                .pulses
                .active
                .lock()
                .map_err(|_| "Pulse supervisor lock poisoned".to_string())?;
            let handle = guard
                .get_mut(pulse_id)
                .ok_or_else(|| format!("Pulse '{pulse_id}' is not active"))?;
            let tx = handle
                .controls
                .clone()
                .ok_or_else(|| "Pulse is not waiting for question input".to_string())?;
            let req = request_id
                .map(ToOwned::to_owned)
                .or_else(|| handle.pending_request_id.take())
                .ok_or_else(|| "requestId is required".to_string())?;
            (tx, req)
        };
        tx.send(Control {
            id: req,
            decision: Decision::Answer(answers),
        })
        .map_err(|_| "Failed sending question answer to pulse worker".to_string())?;

        let updated = {
            let conn = state
                .conn
                .lock()
                .map_err(|_| "Daemon store is locked".to_string())?;
            update_pulse_node(
                &conn,
                pulse_id,
                PulseNodeUpdate {
                    status: Some(PulseStatus::Working),
                    blocked_reason: Some(None),
                    ..Default::default()
                },
            )?
        };
        Self::emit_status(&state.events, &updated);
        Ok(updated)
    }

    pub fn steer(
        state: &Arc<DaemonState>,
        pulse_id: &str,
        text: &str,
    ) -> Result<PulseNodeRecord, String> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Err("steer text cannot be empty".into());
        }
        let sent_live = {
            let guard = state
                .pulses
                .active
                .lock()
                .map_err(|_| "Pulse supervisor lock poisoned".to_string())?;
            if let Some(handle) = guard.get(pulse_id) {
                if let Some(ctrl_tx) = &handle.controls {
                    let msg = FollowUpMessage {
                        id: format!("steer-{}", Uuid::new_v4().simple()),
                        text: trimmed.to_string(),
                        steer: true,
                        ..Default::default()
                    };
                    ctrl_tx
                        .send(Control {
                            id: msg.id.clone(),
                            decision: Decision::Steer(msg),
                        })
                        .is_ok()
                } else {
                    handle.follow_up_tx.send(trimmed.to_string()).is_ok()
                }
            } else {
                false
            }
        };

        let conn = state
            .conn
            .lock()
            .map_err(|_| "Daemon store is locked".to_string())?;
        let mut current = get_pulse_node(&conn, pulse_id)?
            .ok_or_else(|| format!("Pulse '{pulse_id}' not found"))?;
        let can_resume_blocked = current.status == PulseStatus::Blocked
            && matches!(
                current.blocked_reason,
                Some(BlockedReason::LoopDetected { .. } | BlockedReason::BudgetExceeded { .. })
            );
        if !sent_live && current.status != PulseStatus::Idle && !can_resume_blocked {
            return Err(format!("Pulse '{pulse_id}' is not active or resumable"));
        }
        let msg_id = format!("msg-{}", Uuid::new_v4().simple());
        let payload = json!({ "text": trimmed });
        let _ = post_pulse_message(
            &conn,
            NewPulseMessage {
                id: &msg_id,
                thread_id: &current.root_session_id,
                from_pulse_id: "supervisor",
                to_pulse_id: pulse_id,
                kind: PulseMessageKind::Steer,
                reply_to_id: None,
                payload: &payload,
            },
        );
        if !sent_live {
            let kind = Kind::parse(&current.harness).ok_or_else(|| {
                format!("Unsupported pulse harness '{}' for resume", current.harness)
            })?;
            let bumped_turns = current.max_turns.max(current.turns_used.saturating_add(8));
            let bumped_tokens = current
                .max_tokens
                .max(current.tokens_used.saturating_add(100_000));
            current = update_pulse_node(
                &conn,
                pulse_id,
                PulseNodeUpdate {
                    status: Some(PulseStatus::Working),
                    blocked_reason: Some(None),
                    ..Default::default()
                },
            )?;
            let exec_cwd = current
                .worktree_cwd
                .clone()
                .unwrap_or_else(|| current.cwd.clone());
            let record_model = current.model.clone();
            let record_port = current.leased_port;
            let turns_used = current.turns_used;
            let tokens_used = current.tokens_used;
            let provider_session_id = current.provider_session_id.clone();
            let timeout_secs = current.timeout_secs;
            let isolate_credentials = current.isolate_credentials;
            let cancel = Arc::new(AtomicBool::new(false));
            let (follow_up_tx, follow_up_rx) = tokio_mpsc::unbounded_channel();
            {
                let mut guard = state
                    .pulses
                    .active
                    .lock()
                    .map_err(|_| "Pulse supervisor lock poisoned".to_string())?;
                guard.insert(
                    pulse_id.to_string(),
                    ActivePulseHandle {
                        cancel: Arc::clone(&cancel),
                        controls: None,
                        pending_request_id: None,
                        follow_up_tx,
                    },
                );
            }
            Self::emit_status(&state.events, &current);
            let daemon_state = Arc::clone(state);
            let pulse_id_owned = pulse_id.to_string();
            let steer_prompt = trimmed.to_string();
            tokio::spawn(async move {
                run_pulse_loop(
                    daemon_state,
                    pulse_id_owned,
                    kind,
                    exec_cwd,
                    record_model,
                    None,
                    None,
                    steer_prompt,
                    provider_session_id,
                    turns_used,
                    tokens_used,
                    record_port,
                    bumped_turns,
                    bumped_tokens,
                    timeout_secs,
                    isolate_credentials,
                    cancel,
                    follow_up_rx,
                )
                .await;
            });
        }
        Ok(current)
    }

    pub fn stop(state: &Arc<DaemonState>, pulse_id: &str) -> Result<PulseNodeRecord, String> {
        {
            let mut guard = state
                .pulses
                .active
                .lock()
                .map_err(|_| "Pulse supervisor lock poisoned".to_string())?;
            if let Some(handle) = guard.remove(pulse_id) {
                handle.cancel.store(true, Ordering::Relaxed);
            }
        }
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Daemon store is locked".to_string())?;
        let current = get_pulse_node(&conn, pulse_id)?
            .ok_or_else(|| format!("Pulse '{pulse_id}' not found"))?;
        if current.status.is_terminal() {
            return Ok(current);
        }
        let updated = update_pulse_node(
            &conn,
            pulse_id,
            PulseNodeUpdate {
                status: Some(PulseStatus::Cancelled),
                blocked_reason: Some(None),
                ..Default::default()
            },
        )?;
        Self::emit_status(&state.events, &updated);
        Ok(updated)
    }

    pub async fn gate(
        state: Arc<DaemonState>,
        pulse_ids: Vec<String>,
        mode: &str,
        timeout_seconds: u64,
        wake_on_blocked: bool,
    ) -> Result<GateResult, String> {
        if pulse_ids.is_empty() {
            return Err("pulseIds must not be empty".into());
        }
        if !matches!(mode, "all" | "any") {
            return Err(format!(
                "Invalid gate mode '{mode}'; expected 'all' or 'any'"
            ));
        }
        let wait_secs = timeout_seconds.min(MAX_GATE_WAIT_SECS);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(wait_secs);
        let mut rx = state.events.subscribe();

        loop {
            let evaluation = {
                let conn = state
                    .conn
                    .lock()
                    .map_err(|_| "Daemon store is locked".to_string())?;
                evaluate_gate(&conn, &pulse_ids, mode, wake_on_blocked)?
            };
            if let Some(done) = evaluation {
                let _ = state.events.send(DaemonNotification {
                    method: "pulse.gateReady".to_string(),
                    params: json!({
                        "pulseIds": pulse_ids,
                        "reason": done.reason,
                    }),
                });
                return Ok(done);
            }
            if wait_secs == 0 || tokio::time::Instant::now() >= deadline {
                let conn = state
                    .conn
                    .lock()
                    .map_err(|_| "Daemon store is locked".to_string())?;
                return snapshot_gate(&conn, &pulse_ids, "timeout");
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            tokio::select! {
                _ = tokio::time::sleep(remaining) => {
                    let conn = state
                        .conn
                        .lock()
                        .map_err(|_| "Daemon store is locked".to_string())?;
                    return snapshot_gate(&conn, &pulse_ids, "timeout");
                }
                recv = rx.recv() => {
                    if let Err(tokio::sync::broadcast::error::RecvError::Closed) = recv {
                        let conn = state
                            .conn
                            .lock()
                            .map_err(|_| "Daemon store is locked".to_string())?;
                        return snapshot_gate(&conn, &pulse_ids, "closed");
                    }
                }
            }
        }
    }

    pub async fn ask_and_maybe_wait(
        state: Arc<DaemonState>,
        from_pulse_id: &str,
        to_pulse_id: &str,
        question: &str,
        await_reply: bool,
        wake: bool,
        timeout_seconds: u64,
    ) -> Result<(PulseMessageRecord, Option<PulseMessageRecord>), String> {
        let trimmed = question.trim();
        if trimmed.is_empty() {
            return Err("question cannot be empty".into());
        }
        let msg_id = format!("msg-{}", Uuid::new_v4().simple());
        let (msg, target_idle) = {
            let conn = state
                .conn
                .lock()
                .map_err(|_| "Daemon store is locked".to_string())?;
            let target = get_pulse_node(&conn, to_pulse_id)?;
            let thread_id = target
                .as_ref()
                .map(|n| n.root_session_id.clone())
                .unwrap_or_else(|| to_pulse_id.to_string());
            let payload = json!({ "question": trimmed });
            let record = post_pulse_message(
                &conn,
                NewPulseMessage {
                    id: &msg_id,
                    thread_id: &thread_id,
                    from_pulse_id,
                    to_pulse_id,
                    kind: PulseMessageKind::Ask,
                    reply_to_id: None,
                    payload: &payload,
                },
            )?;
            let is_idle = target
                .as_ref()
                .is_some_and(|n| n.status == PulseStatus::Idle);
            (record, is_idle)
        };

        let _ = state.events.send(DaemonNotification {
            method: "pulse.message".to_string(),
            params: serde_json::to_value(&msg).unwrap_or(Value::Null),
        });

        if wake && target_idle {
            let wake_prompt = format!(
                "<pulse_message id=\"{}\" from=\"{}\">\n{}\n</pulse_message>\nReply via `pulses.reply` using messageId \"{}\".",
                msg.id, from_pulse_id, trimmed, msg.id
            );
            let guard = state
                .pulses
                .active
                .lock()
                .map_err(|_| "Pulse supervisor lock poisoned".to_string())?;
            if let Some(handle) = guard.get(to_pulse_id) {
                let _ = handle.follow_up_tx.send(wake_prompt);
            }
        }

        if !await_reply {
            return Ok((msg, None));
        }

        let wait_secs = timeout_seconds.min(MAX_GATE_WAIT_SECS);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(wait_secs);
        let mut rx = state.events.subscribe();
        loop {
            {
                let conn = state
                    .conn
                    .lock()
                    .map_err(|_| "Daemon store is locked".to_string())?;
                if let Some(reply) = find_reply_for_message(&conn, &msg.id)? {
                    return Ok((msg, Some(reply)));
                }
            }
            if wait_secs == 0 || tokio::time::Instant::now() >= deadline {
                return Ok((msg, None));
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            tokio::select! {
                _ = tokio::time::sleep(remaining) => return Ok((msg, None)),
                recv = rx.recv() => {
                    if let Err(tokio::sync::broadcast::error::RecvError::Closed) = recv {
                        return Ok((msg, None));
                    }
                }
            }
        }
    }

    pub fn reply_message(
        state: &Arc<DaemonState>,
        from_pulse_id: Option<&str>,
        message_id: &str,
        answer: &str,
    ) -> Result<PulseMessageRecord, String> {
        let trimmed = answer.trim();
        if trimmed.is_empty() {
            return Err("answer cannot be empty".into());
        }
        let reply = {
            let conn = state
                .conn
                .lock()
                .map_err(|_| "Daemon store is locked".to_string())?;
            let orig = get_pulse_message(&conn, message_id)?
                .ok_or_else(|| format!("Message '{message_id}' not found"))?;
            let sender = from_pulse_id.unwrap_or(&orig.to_pulse_id);
            let reply_id = format!("msg-{}", Uuid::new_v4().simple());
            let payload = json!({ "answer": trimmed });
            let record = post_pulse_message(
                &conn,
                NewPulseMessage {
                    id: &reply_id,
                    thread_id: &orig.thread_id,
                    from_pulse_id: sender,
                    to_pulse_id: &orig.from_pulse_id,
                    kind: PulseMessageKind::Reply,
                    reply_to_id: Some(&orig.id),
                    payload: &payload,
                },
            )?;
            let _ = mark_pulse_messages_read(&conn, &[orig.id]);
            record
        };
        let _ = state.events.send(DaemonNotification {
            method: "pulse.message".to_string(),
            params: serde_json::to_value(&reply).unwrap_or(Value::Null),
        });
        Ok(reply)
    }

    pub fn list(
        state: &Arc<DaemonState>,
        parent_id: Option<&str>,
        status: Option<PulseStatus>,
        include_completed: bool,
    ) -> Result<Vec<PulseNodeRecord>, String> {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Daemon store is locked".to_string())?;
        list_pulse_nodes(&conn, parent_id, status, include_completed)
    }

    pub fn get(
        state: &Arc<DaemonState>,
        pulse_id: &str,
    ) -> Result<Option<PulseNodeRecord>, String> {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Daemon store is locked".to_string())?;
        get_pulse_node(&conn, pulse_id)
    }

    pub fn inbox(
        state: &Arc<DaemonState>,
        pulse_id: Option<&str>,
        unread_only: bool,
        mark_read: bool,
    ) -> Result<Vec<PulseMessageRecord>, String> {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Daemon store is locked".to_string())?;
        let items = list_pulse_inbox(&conn, pulse_id, unread_only)?;
        if mark_read && !items.is_empty() {
            let ids = items.iter().map(|item| item.id.clone()).collect::<Vec<_>>();
            let _ = mark_pulse_messages_read(&conn, &ids);
        }
        Ok(items)
    }
}

fn snapshot_gate(
    conn: &rusqlite::Connection,
    pulse_ids: &[String],
    reason: &'static str,
) -> Result<GateResult, String> {
    let mut settled = Vec::new();
    let mut pending = Vec::new();
    let mut blocked = Vec::new();
    let mut failed = Vec::new();
    for id in pulse_ids {
        let node = get_pulse_node(conn, id)?.ok_or_else(|| format!("Pulse '{id}' not found"))?;
        match node.status {
            PulseStatus::Completed | PulseStatus::Cancelled => settled.push(node),
            PulseStatus::Failed => {
                failed.push(node.clone());
                settled.push(node);
            }
            PulseStatus::Blocked => blocked.push(node),
            PulseStatus::Queued | PulseStatus::Working | PulseStatus::Idle => pending.push(node),
        }
    }
    Ok(GateResult {
        settled,
        pending,
        blocked,
        failed,
        reason,
    })
}

fn evaluate_gate(
    conn: &rusqlite::Connection,
    pulse_ids: &[String],
    mode: &str,
    wake_on_blocked: bool,
) -> Result<Option<GateResult>, String> {
    let snap = snapshot_gate(conn, pulse_ids, "satisfied")?;
    if wake_on_blocked && !snap.blocked.is_empty() {
        return Ok(Some(GateResult {
            reason: "blocked",
            ..snap
        }));
    }
    if mode == "any" && !snap.settled.is_empty() {
        return Ok(Some(snap));
    }
    if mode == "all" && snap.pending.is_empty() && snap.blocked.is_empty() {
        return Ok(Some(snap));
    }
    Ok(None)
}

fn persist_pulse_usage(
    state: &Arc<DaemonState>,
    pulse_id: &str,
    turns_used: u32,
    tokens_used: u64,
    provider_session_id: &Option<String>,
) {
    if let Ok(conn) = state.conn.lock() {
        let _ = update_pulse_node(
            &conn,
            pulse_id,
            PulseNodeUpdate {
                turns_used: Some(turns_used),
                tokens_used: Some(tokens_used),
                provider_session_id: provider_session_id.clone(),
                ..Default::default()
            },
        );
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_pulse_loop(
    state: Arc<DaemonState>,
    pulse_id: String,
    kind: Kind,
    cwd: String,
    model: String,
    effort: Option<String>,
    runtime_mode: Option<String>,
    initial_prompt: String,
    initial_provider_session_id: Option<String>,
    initial_turns_used: u32,
    initial_tokens_used: u64,
    leased_port: Option<u16>,
    max_turns: u32,
    max_tokens: u64,
    timeout_secs: u64,
    isolate_credentials: bool,
    cancel: Arc<AtomicBool>,
    mut follow_up_rx: tokio_mpsc::UnboundedReceiver<String>,
) {
    let mut prompt = initial_prompt;
    let mut turns_used: u32 = initial_turns_used;
    let mut tokens_used: u64 = initial_tokens_used;
    let mut provider_session_id: Option<String> = initial_provider_session_id;
    let started = std::time::Instant::now();

    loop {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        turns_used = turns_used.saturating_add(1);
        if turns_used > max_turns {
            if let Ok(conn) = state.conn.lock() {
                if let Ok(updated) = update_pulse_node(
                    &conn,
                    &pulse_id,
                    PulseNodeUpdate {
                        status: Some(PulseStatus::Blocked),
                        blocked_reason: Some(Some(BlockedReason::BudgetExceeded {
                            metric: "max_turns".into(),
                            limit: u64::from(max_turns),
                            used: u64::from(turns_used - 1),
                        })),
                        ..Default::default()
                    },
                ) {
                    PulseSupervisor::emit_status(&state.events, &updated);
                }
            }
            break;
        }

        let Some(binary) = provider::resolve(kind) else {
            if let Ok(conn) = state.conn.lock() {
                if let Ok(updated) = update_pulse_node(
                    &conn,
                    &pulse_id,
                    PulseNodeUpdate {
                        status: Some(PulseStatus::Failed),
                        error_text: Some(Some(format!(
                            "{} CLI binary not found on PATH",
                            kind.label()
                        ))),
                        ..Default::default()
                    },
                ) {
                    PulseSupervisor::emit_status(&state.events, &updated);
                }
            }
            break;
        };

        let mut env = HashMap::new();
        if let Ok(conn) = state.conn.lock() {
            if let Ok(Some(lease)) = get_worktree_lease(&conn, &cwd) {
                env.extend(lease.env);
            } else if let Some(port) = leased_port {
                for (k, v) in build_worktree_lease_env(port, 10) {
                    env.insert(k, v);
                }
            }
        }
        if isolate_credentials {
            for stripped in CREDENTIAL_ENV_STRIP_LIST {
                env.insert((*stripped).to_string(), String::new());
            }
        }
        let connect_host = match state.config.bind.trim() {
            "" | "0.0.0.0" | "::" | "[::]" => "127.0.0.1",
            other => other,
        };
        let pulse_token = state.issue_pulse_token(&pulse_id);
        struct PulseTokenGuard {
            state: Arc<DaemonState>,
            token: String,
        }
        impl Drop for PulseTokenGuard {
            fn drop(&mut self) {
                self.state.revoke_pulse_token(&self.token);
            }
        }
        let _token_guard = PulseTokenGuard {
            state: Arc::clone(&state),
            token: pulse_token.clone(),
        };
        env.insert(
            "PULSECODE_DAEMON_URL".to_string(),
            format!("ws://{connect_host}:{}", state.bound_port()),
        );
        env.insert("PULSECODE_DAEMON_TOKEN".to_string(), pulse_token);
        env.insert("PULSECODE_PULSE_ID".to_string(), pulse_id.clone());

        let (ctrl_tx, ctrl_rx) = std_mpsc::channel();
        {
            if let Ok(mut guard) = state.pulses.active.lock() {
                if let Some(handle) = guard.get_mut(&pulse_id) {
                    handle.controls = Some(ctrl_tx);
                }
            }
        }

        let request = Request {
            kind,
            binary,
            cwd: cwd.clone().into(),
            prompt: prompt.clone(),
            provider_id: provider_session_id.clone(),
            model: (!model.trim().is_empty()).then(|| model.clone()),
            settings: Settings {
                environment: env,
                effort: effort.clone(),
                access: runtime_mode
                    .as_deref()
                    .map(AccessMode::from_id)
                    .unwrap_or(AccessMode::AutoAcceptEdits),
                ..Default::default()
            },
        };

        let turn_state = Arc::clone(&state);
        let turn_pulse_id = pulse_id.clone();
        let turn_cancel = Arc::clone(&cancel);
        let timed_out = Arc::new(AtomicBool::new(false));
        let loop_detector = Arc::new(Mutex::new(LoopDetector::default()));
        let detector_ref = Arc::clone(&loop_detector);
        let text_acc = Arc::new(Mutex::new(String::new()));
        let text_ref = Arc::clone(&text_acc);
        let mut hit_guardrail = false;

        let remaining_timeout_secs = timeout_secs.saturating_sub(started.elapsed().as_secs());
        let timeout_cancel = Arc::clone(&turn_cancel);
        let timeout_flag = Arc::clone(&timed_out);
        let turn_done = Arc::new(AtomicBool::new(false));
        let timer_done = Arc::clone(&turn_done);
        let timeout_task = tokio::spawn(async move {
            let deadline = tokio::time::Instant::now()
                + tokio::time::Duration::from_secs(remaining_timeout_secs.max(1));
            loop {
                if timer_done.load(Ordering::Relaxed) {
                    return;
                }
                if tokio::time::Instant::now() >= deadline {
                    timeout_flag.store(true, Ordering::Relaxed);
                    timeout_cancel.store(true, Ordering::Relaxed);
                    return;
                }
                tokio::time::sleep(tokio::time::Duration::from_millis(250)).await;
            }
        });

        let run_result = tokio::task::spawn_blocking(move || {
            let mut next_tokens = 0u64;
            let mut observed_sid: Option<String> = None;
            let res = provider::run_with_controls(
                request,
                Arc::clone(&turn_cancel),
                Some(ctrl_rx),
                |events| {
                    if started.elapsed().as_secs() > timeout_secs {
                        turn_cancel.store(true, Ordering::Relaxed);
                        return Err("Pulse execution timed out".into());
                    }
                    for event in events {
                        match event {
                            Event::SessionId(sid) => observed_sid = Some(sid),
                            Event::Text(delta) => {
                                if let Ok(mut buf) = text_ref.lock() {
                                    buf.push_str(&delta);
                                }
                                let _ = turn_state.events.send(DaemonNotification {
                                    method: "pulse.transcriptDelta".to_string(),
                                    params: json!({ "pulseId": turn_pulse_id, "delta": delta }),
                                });
                            }
                            Event::Approval(approval) => {
                                if let Ok(mut guard) = turn_state.pulses.active.lock() {
                                    if let Some(handle) = guard.get_mut(&turn_pulse_id) {
                                        handle.pending_request_id = Some(approval.id.clone());
                                    }
                                }
                                let request_id = approval.id.clone();
                                let tool = approval.title.clone();
                                if let Ok(conn) = turn_state.conn.lock() {
                                    crate::audit_event(
                                        &conn,
                                        "daemon",
                                        Some(&turn_pulse_id),
                                        "pulse.approval_requested",
                                        json!({ "requestId": request_id, "tool": tool }),
                                    );
                                    if let Ok(updated) = update_pulse_node(
                                        &conn,
                                        &turn_pulse_id,
                                        PulseNodeUpdate {
                                            status: Some(PulseStatus::Blocked),
                                            blocked_reason: Some(Some(BlockedReason::Approval {
                                                request_id: approval.id,
                                                tool: approval.title,
                                                summary: Some(approval.detail),
                                            })),
                                            ..Default::default()
                                        },
                                    ) {
                                        PulseSupervisor::emit_status(&turn_state.events, &updated);
                                    }
                                }
                            }
                            Event::Question(question) => {
                                if let Ok(mut guard) = turn_state.pulses.active.lock() {
                                    if let Some(handle) = guard.get_mut(&turn_pulse_id) {
                                        handle.pending_request_id = Some(question.id.clone());
                                    }
                                }
                                let first_prompt = question
                                    .items
                                    .first()
                                    .map(|i| i.prompt.clone())
                                    .unwrap_or_else(|| question.title.clone());
                                let opts = question
                                    .items
                                    .first()
                                    .map(|i| i.options.iter().map(|o| o.label.clone()).collect())
                                    .unwrap_or_default();
                                if let Ok(conn) = turn_state.conn.lock() {
                                    if let Ok(updated) = update_pulse_node(
                                        &conn,
                                        &turn_pulse_id,
                                        PulseNodeUpdate {
                                            status: Some(PulseStatus::Blocked),
                                            blocked_reason: Some(Some(BlockedReason::Question {
                                                request_id: question.id,
                                                prompt: first_prompt,
                                                options: opts,
                                            })),
                                            ..Default::default()
                                        },
                                    ) {
                                        PulseSupervisor::emit_status(&turn_state.events, &updated);
                                    }
                                }
                            }
                            Event::Tool(call) => {
                                if let Ok(mut det) = detector_ref.lock() {
                                    if let Some(reason) = det.record_tool_outcome(
                                        &call.name,
                                        &call.input,
                                        &call.state,
                                    ) {
                                        turn_cancel.store(true, Ordering::Relaxed);
                                        if let Ok(conn) = turn_state.conn.lock() {
                                            if let Ok(updated) = update_pulse_node(
                                                &conn,
                                                &turn_pulse_id,
                                                PulseNodeUpdate {
                                                    status: Some(PulseStatus::Blocked),
                                                    blocked_reason: Some(Some(reason)),
                                                    ..Default::default()
                                                },
                                            ) {
                                                PulseSupervisor::emit_status(
                                                    &turn_state.events,
                                                    &updated,
                                                );
                                            }
                                        }
                                        return Err("Loop detected".into());
                                    }
                                }
                            }
                            Event::Metrics(metrics) => {
                                next_tokens = next_tokens
                                    .saturating_add(metrics.input_tokens + metrics.output_tokens);
                            }
                            _ => {}
                        }
                    }
                    Ok(())
                },
            );
            (res, next_tokens, observed_sid)
        })
        .await;
        turn_done.store(true, Ordering::Relaxed);
        timeout_task.abort();

        let text_out = text_acc.lock().map(|s| s.clone()).unwrap_or_default();
        match run_result {
            Ok((Ok(()), delta_tokens, sid)) => {
                if let Some(sid) = sid {
                    provider_session_id = Some(sid);
                }
                tokens_used = tokens_used.saturating_add(delta_tokens);
                if tokens_used > max_tokens {
                    hit_guardrail = true;
                    if let Ok(conn) = state.conn.lock() {
                        if let Ok(updated) = update_pulse_node(
                            &conn,
                            &pulse_id,
                            PulseNodeUpdate {
                                status: Some(PulseStatus::Blocked),
                                blocked_reason: Some(Some(BlockedReason::BudgetExceeded {
                                    metric: "max_tokens".into(),
                                    limit: max_tokens,
                                    used: tokens_used,
                                })),
                                turns_used: Some(turns_used),
                                tokens_used: Some(tokens_used),
                                provider_session_id: provider_session_id.clone(),
                                ..Default::default()
                            },
                        ) {
                            PulseSupervisor::emit_status(&state.events, &updated);
                        }
                    }
                } else if let Ok(conn) = state.conn.lock() {
                    if let Ok(updated) = update_pulse_node(
                        &conn,
                        &pulse_id,
                        PulseNodeUpdate {
                            status: Some(PulseStatus::Completed),
                            blocked_reason: Some(None),
                            turns_used: Some(turns_used),
                            tokens_used: Some(tokens_used),
                            provider_session_id: provider_session_id.clone(),
                            result_text: Some((!text_out.is_empty()).then_some(text_out)),
                            ..Default::default()
                        },
                    ) {
                        PulseSupervisor::emit_status(&state.events, &updated);
                    }
                }
            }
            Ok((Err(err), delta_tokens, sid)) => {
                if let Some(sid) = sid {
                    provider_session_id = Some(sid);
                }
                tokens_used = tokens_used.saturating_add(delta_tokens);
                persist_pulse_usage(
                    &state,
                    &pulse_id,
                    turns_used,
                    tokens_used,
                    &provider_session_id,
                );
                if err != "Loop detected" {
                    if let Ok(conn) = state.conn.lock() {
                        let is_timeout = timed_out.load(Ordering::Relaxed);
                        let target_status = if is_timeout {
                            PulseStatus::Failed
                        } else if cancel.load(Ordering::Relaxed) {
                            PulseStatus::Cancelled
                        } else {
                            PulseStatus::Failed
                        };
                        let error_msg = if is_timeout {
                            "Pulse execution timed out".to_string()
                        } else {
                            err
                        };
                        if let Ok(updated) = update_pulse_node(
                            &conn,
                            &pulse_id,
                            PulseNodeUpdate {
                                status: Some(target_status),
                                turns_used: Some(turns_used),
                                tokens_used: Some(tokens_used),
                                error_text: Some(Some(error_msg)),
                                ..Default::default()
                            },
                        ) {
                            PulseSupervisor::emit_status(&state.events, &updated);
                        }
                    }
                } else {
                    hit_guardrail = true;
                }
            }
            Err(join_err) => {
                if let Ok(conn) = state.conn.lock() {
                    if let Ok(updated) = update_pulse_node(
                        &conn,
                        &pulse_id,
                        PulseNodeUpdate {
                            status: Some(PulseStatus::Failed),
                            error_text: Some(Some(join_err.to_string())),
                            ..Default::default()
                        },
                    ) {
                        PulseSupervisor::emit_status(&state.events, &updated);
                    }
                }
            }
        }

        if hit_guardrail || cancel.load(Ordering::Relaxed) {
            break;
        }
        // Check if another follow-up prompt arrived immediately; otherwise exit cleanly.
        match follow_up_rx.try_recv() {
            Ok(next_prompt) => {
                prompt = next_prompt;
                if let Ok(conn) = state.conn.lock() {
                    if let Ok(updated) = update_pulse_node(
                        &conn,
                        &pulse_id,
                        PulseNodeUpdate {
                            status: Some(PulseStatus::Working),
                            ..Default::default()
                        },
                    ) {
                        PulseSupervisor::emit_status(&state.events, &updated);
                    }
                }
            }
            Err(_) => break,
        }
    }

    if let Ok(mut guard) = state.pulses.active.lock() {
        guard.remove(&pulse_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loop_detector_triggers_at_four_consecutive_identical_failures() {
        let mut detector = LoopDetector::default();
        for attempt in 1..=3 {
            assert!(
                detector
                    .record_tool_outcome("bash", "npm test", &ToolState::Failed)
                    .is_none(),
                "attempt {attempt} should not trigger yet"
            );
        }
        let triggered = detector.record_tool_outcome("bash", "npm test", &ToolState::Failed);
        assert!(matches!(
            triggered,
            Some(BlockedReason::LoopDetected {
                consecutive_failures: 4,
                ..
            })
        ));
        // A succeeding tool resets the streak.
        assert!(detector
            .record_tool_outcome("bash", "npm test", &ToolState::Completed)
            .is_none());
        assert!(detector
            .record_tool_outcome("bash", "npm test", &ToolState::Failed)
            .is_none());
    }

    #[tokio::test]
    async fn supervisor_dry_run_gate_and_mailbox_work_in_daemon() {
        let state = Arc::new(DaemonState::open_in_memory(Default::default()).unwrap());
        let child = PulseSupervisor::spawn(
            Arc::clone(&state),
            SpawnPulseParams {
                id: Some("pulse_w1".into()),
                parent_pulse_id: Some("pulse_lead".into()),
                root_session_id: Some("pulse_lead".into()),
                role: "api".into(),
                title: Some("API Worker".into()),
                prompt: "Implement health check".into(),
                cwd: ".".into(),
                harness: "codex".into(),
                model: None,
                effort: None,
                workspace_mode: Some("shared".into()),
                worktree_cwd: None,
                base_branch: None,
                runtime_mode: None,
                isolate_credentials: Some(true),
                budget: None,
                dry_run: true,
            },
        )
        .unwrap();
        assert_eq!(child.status, PulseStatus::Queued);
        assert!(child.leased_port.is_some());

        let (ask, maybe_reply) = PulseSupervisor::ask_and_maybe_wait(
            Arc::clone(&state),
            "pulse_w1",
            "pulse_lead",
            "Which port should I bind?",
            false,
            false,
            0,
        )
        .await
        .unwrap();
        assert!(maybe_reply.is_none());

        let reply = PulseSupervisor::reply_message(
            &state,
            Some("pulse_lead"),
            &ask.id,
            "Use PULSECODE_PORT",
        )
        .unwrap();
        assert_eq!(reply.reply_to_id.as_deref(), Some(ask.id.as_str()));

        // Completing the worker immediately resolves `pulses.gate`.
        {
            let conn = state.conn.lock().unwrap();
            let done = update_pulse_node(
                &conn,
                "pulse_w1",
                PulseNodeUpdate {
                    status: Some(PulseStatus::Completed),
                    result_text: Some(Some("OK".into())),
                    ..Default::default()
                },
            )
            .unwrap();
            PulseSupervisor::emit_status(&state.events, &done);
        }

        let gate =
            PulseSupervisor::gate(Arc::clone(&state), vec!["pulse_w1".into()], "all", 1, true)
                .await
                .unwrap();
        assert_eq!(gate.reason, "satisfied");
        assert_eq!(gate.settled.len(), 1);
        assert!(gate.pending.is_empty());
    }
}
