//! Standalone headless MonoCode daemon with JSON-RPC 2.0 over WebSocket.
pub mod companion_router;
pub mod ctl;
pub mod orchestrator;
pub mod pty;
pub mod pulse_supervisor;
pub mod relay_client;
pub mod relay_e2ee;
pub mod relay_server;
pub mod teams;
pub use pulsecode_core::remote;
pub use pulsecode_core::store::pulse as pulse_store;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use pulsecode_core::audit::{append as append_audit, AuditInput};
use pulsecode_core::files::document::{read_document, Document};
use pulsecode_core::files::{create_path, delete_path, list_dir, rename_path};
use pulsecode_core::notes::NoteUpsert;
use pulsecode_core::remote::path_map::{
    resolve_mapped_path, PathMapDirection, WorkspacePathMapping,
};
use pulsecode_core::store::kv_board::{
    delete_board_state, delete_kv_preference, ensure_board_state_table,
    ensure_kv_preferences_table, ensure_shared_schema, get_session_from_conn,
    link_board_state_session, list_board_state, list_kv_preferences, list_sessions_from_conn,
    now_millis, set_board_state_column, set_kv_preferences_batch, KvPreferenceWrite,
};
use pulsecode_core::store::notes::{
    delete_note_in_conn, ensure_notes_table, get_note_from_conn, list_notes_from_conn,
    upsert_note_in_conn,
};
use pulsecode_core::worktree_hooks::{
    discover_hooks_for_repo, ensure_trusted_worktree_hooks_table, execute_hook_command,
    resolve_trusted_hook_command, revoke_trusted_hook_sha, run_trusted_hook, set_trusted_hook_sha,
    HookPhase,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{broadcast, mpsc as tokio_mpsc, watch};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

use orchestrator::{
    enqueue_task, ensure_orchestrator_table, get_task, list_tasks, request_gate, respond_gate,
    restore_checkpoint, save_checkpoint, update_task_status, EnqueueTaskParams,
    OrchestratorTaskStatus, RequestGateParams, RespondGateParams, RestoreCheckpointParams,
    SaveCheckpointParams, UpdateTaskStatusParams,
};
use pty::{DaemonNotification, DaemonPtyHost, PtySpawnParams};
use pulse_store::{get_worktree_lease, lease_worktree_port, PulseStatus};
use pulse_supervisor::{PulseSupervisor, SpawnPulseParams};
use relay_client::DaemonRelayHost;

const SUPPORTED_METHODS: &[&str] = &[
    "system.health",
    "system.capabilities",
    "kv.list",
    "kv.setBatch",
    "kv.delete",
    "board.list",
    "board.setColumn",
    "board.linkSession",
    "board.delete",
    "worktreeHooks.discover",
    "worktreeHooks.trust",
    "worktreeHooks.revoke",
    "worktreeHooks.run",
    "sessions.list",
    "sessions.get",
    "notes.list",
    "notes.get",
    "notes.upsert",
    "notes.delete",
    "paths.resolve",
    "fs.listDir",
    "fs.readDocument",
    "fs.writeFile",
    "fs.createPath",
    "fs.renamePath",
    "fs.deletePath",
    "pty.spawn",
    "pty.write",
    "pty.resize",
    "pty.read",
    "pty.kill",
    "relay.status",
    "relay.connect",
    "relay.disconnect",
    "orchestrator.enqueue",
    "orchestrator.list",
    "orchestrator.get",
    "orchestrator.updateStatus",
    "orchestrator.cancel",
    "orchestrator.requestGate",
    "orchestrator.respondGate",
    "orchestrator.saveCheckpoint",
    "orchestrator.restoreCheckpoint",
    "teams.getConfig",
    "teams.save",
    "teams.generateSecret",
    "teams.test",
    "pulses.spawn",
    "pulses.list",
    "pulses.get",
    "pulses.gate",
    "pulses.ask",
    "pulses.reply",
    "pulses.inbox",
    "pulses.steer",
    "pulses.stop",
    "pulses.respond",
    "pulses.answer",
    "worktrees.leasePort",
    "worktrees.list",
    "worktrees.create",
    "preview.open",
    "preview.snapshot",
    "companion.registerGuiHost",
    "companion.unregisterGuiHost",
    "companion.guiReply",
    "companion.publishCatalog",
    "companion.status",
    "companion.webInfo",
    "companion.setWebEnabled",
    "workspace.list",
    "conversation.read",
    "conversation.older",
    "conversation.send",
    "session.start",
    "attachments.begin",
    "attachments.chunk",
    "attachments.status",
    "attachments.commit",
    "attachments.abort",
    "session.configure",
    "session.answerQuestion",
    "session.respondApproval",
    "session.keepQuestionOpen",
    "session.cancel",
    "session.rename",
    "session.delete",
    "session.archive",
    "session.resumeUsage",
    "session.resumeUsageAtReset",
    "models.list",
    "accounts.usage",
    "project.changes",
    "project.worktrees",
    "project.files",
    "project.file",
    "project.search",
    "project.fileHighlight",
    "project.git",
    "project.gitAction",
    "mono.document",
    "mono.profile",
    "mono.update",
    "mono.reset",
    "mono.delete",
    "mono.create",
    "mono.file",
    "mono.saveFile",
];

#[derive(Debug, Clone)]
pub struct DaemonConfig {
    pub bind: String,
    pub port: u16,
    pub data_dir: PathBuf,
    pub auth_token: String,
    pub gui_pid: Option<u32>,
    pub service_mode: bool,
    pub companion_dist: Option<PathBuf>,
    pub web_bind: String,
    pub web_auto_start: bool,
}

impl Default for DaemonConfig {
    fn default() -> Self {
        Self {
            bind: "127.0.0.1".to_string(),
            port: 0,
            data_dir: default_data_dir(),
            auth_token: uuid::Uuid::new_v4().to_string(),
            gui_pid: None,
            service_mode: false,
            companion_dist: None,
            web_bind: "127.0.0.1:0".to_string(),
            web_auto_start: true,
        }
    }
}

pub fn default_data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("PULSECODE_DATA_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    #[cfg(windows)]
    {
        if let Ok(app_data) = std::env::var("APPDATA") {
            let tauri_dir = PathBuf::from(&app_data).join("com.pulsecode.desktop");
            if daemon_lock_path(&tauri_dir).is_file() || tauri_dir.join("pulsecode.db").is_file() {
                return tauri_dir;
            }
            if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
                let legacy = PathBuf::from(local_app_data).join("MonoCode");
                if daemon_lock_path(&legacy).is_file() || legacy.join("pulsecode.db").is_file() {
                    return legacy;
                }
            }
            return tauri_dir;
        }
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local_app_data).join("PulseCode");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".pulsecode");
    }
    std::env::temp_dir().join("pulsecode-daemon")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthScope {
    Master,
    Pulse(String),
}

/// Best-effort audit append for daemon events; the user action still succeeds
/// if the audit write fails, with the error captured on stderr.
pub(crate) fn audit_event(
    conn: &Connection,
    actor: &str,
    session_id: Option<&str>,
    event: &str,
    payload: Value,
) {
    if let Err(error) = append_audit(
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

pub struct DaemonState {
    conn: Mutex<Connection>,
    config: DaemonConfig,
    started_at: Instant,
    bound_port: AtomicU16,
    pty: DaemonPtyHost,
    pulses: PulseSupervisor,
    relay: DaemonRelayHost,
    pub companion: Arc<companion_router::CompanionRouter>,
    companion_web: tokio::sync::Mutex<Option<companion_router::CompanionWebHandle>>,
    pulse_tokens: Mutex<std::collections::HashMap<String, String>>,
    events: broadcast::Sender<DaemonNotification>,
}

impl DaemonState {
    pub fn bound_port(&self) -> u16 {
        let port = self.bound_port.load(Ordering::Relaxed);
        if port != 0 {
            port
        } else {
            self.config.port
        }
    }

    pub fn issue_pulse_token(&self, pulse_id: &str) -> String {
        let token = format!("pulse_{}", uuid::Uuid::new_v4().simple());
        if let Ok(mut guard) = self.pulse_tokens.lock() {
            guard.insert(token.clone(), pulse_id.to_string());
        }
        token
    }

    pub fn revoke_pulse_token(&self, token: &str) {
        if let Ok(mut guard) = self.pulse_tokens.lock() {
            guard.remove(token);
        }
    }

    pub fn authorize_token(&self, candidate: &str) -> Option<AuthScope> {
        if constant_time_eq(candidate, &self.config.auth_token) {
            return Some(AuthScope::Master);
        }
        let guard = self.pulse_tokens.lock().ok()?;
        guard
            .iter()
            .find(|(tok, _)| constant_time_eq(candidate, tok))
            .map(|(_, pulse_id)| AuthScope::Pulse(pulse_id.clone()))
    }

    pub async fn set_web_enabled(
        &self,
        enabled: bool,
    ) -> Result<companion_router::CompanionWebInfo, String> {
        let mut guard = self.companion_web.lock().await;
        if enabled {
            if guard.is_none() {
                let Some(dist) = self.config.companion_dist.clone() else {
                    return Ok(self.companion.web_info());
                };
                let bind = if self.config.web_bind.trim().is_empty() {
                    "0.0.0.0:0"
                } else {
                    self.config.web_bind.trim()
                };
                let handle = companion_router::start_companion_http_server(
                    dist,
                    bind,
                    Arc::clone(&self.companion),
                )
                .await?;
                *guard = Some(handle);
            }
        } else if let Some(handle) = guard.take() {
            handle.shutdown().await;
        }
        Ok(self.companion.web_info())
    }

    pub async fn stop_web_server(&self) {
        if let Some(handle) = self.companion_web.lock().await.take() {
            handle.shutdown().await;
        }
    }

    pub fn open(config: DaemonConfig) -> Result<Self, String> {
        std::fs::create_dir_all(&config.data_dir).map_err(|e| e.to_string())?;
        let db_path = config.data_dir.join("pulsecode.db");
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        Self::from_connection(conn, config)
    }

    pub fn open_in_memory(config: DaemonConfig) -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        Self::from_connection(conn, config)
    }

    fn from_connection(conn: Connection, config: DaemonConfig) -> Result<Self, String> {
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| e.to_string())?;
        ensure_shared_schema(&conn)?;
        ensure_notes_table(&conn).map_err(|e| e.to_string())?;
        ensure_kv_preferences_table(&conn).map_err(|e| e.to_string())?;
        ensure_board_state_table(&conn).map_err(|e| e.to_string())?;
        ensure_trusted_worktree_hooks_table(&conn).map_err(|e| e.to_string())?;
        ensure_orchestrator_table(&conn).map_err(|e| e.to_string())?;
        pulse_store::ensure_pulse_tables(&conn).map_err(|e| e.to_string())?;
        pulsecode_core::audit::ensure_schema(&conn).map_err(|e| e.to_string())?;
        let (events, _) = broadcast::channel(256);
        Ok(Self {
            conn: Mutex::new(conn),
            config,
            started_at: Instant::now(),
            bound_port: AtomicU16::new(0),
            pty: DaemonPtyHost::new(events.clone()),
            pulses: PulseSupervisor::default(),
            relay: DaemonRelayHost::default(),
            companion: Arc::new(companion_router::CompanionRouter::default()),
            companion_web: tokio::sync::Mutex::new(None),
            pulse_tokens: Mutex::new(std::collections::HashMap::new()),
            events,
        })
    }
}

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
struct JsonRpcError {
    code: i64,
    message: String,
}

#[derive(Debug, Serialize)]
struct JsonRpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
}

impl JsonRpcResponse {
    fn ok(id: Value, result: Value) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: Some(result),
            error: None,
        }
    }

    fn err(id: Value, code: i64, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code,
                message: message.into(),
            }),
        }
    }
}

pub struct RunningDaemon {
    pub addr: SocketAddr,
    state: Arc<DaemonState>,
    shutdown_tx: watch::Sender<bool>,
    join: tokio::task::JoinHandle<()>,
}

impl RunningDaemon {
    pub fn ws_url(&self) -> String {
        format!("ws://{}", self.addr)
    }

    pub async fn wait_shutdown(&self) {
        let mut rx = self.shutdown_tx.subscribe();
        while !*rx.borrow() {
            if rx.changed().await.is_err() {
                break;
            }
        }
    }

    pub async fn shutdown(self) {
        self.state.pulses.cancel_all();
        self.state.relay.disconnect_all();
        self.state.pty.kill_all();
        self.state.stop_web_server().await;
        let _ = self.shutdown_tx.send(true);
        let _ = self.join.await;
    }
}

pub async fn start_daemon(state: Arc<DaemonState>) -> Result<RunningDaemon, String> {
    if state.config.companion_dist.is_some() && state.config.web_auto_start {
        state.set_web_enabled(true).await?;
    }
    let bind_addr = format!("{}:{}", state.config.bind, state.config.port);
    let listener = TcpListener::bind(&bind_addr)
        .await
        .map_err(|e| format!("Failed to bind {bind_addr}: {e}"))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    state.bound_port.store(addr.port(), Ordering::Relaxed);
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    if let Some(gui_pid) = state.config.gui_pid {
        let tx = shutdown_tx.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                if !is_process_alive(gui_pid) {
                    let _ = tx.send(true);
                    break;
                }
            }
        });
    }

    let join_state = Arc::clone(&state);
    let join = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((stream, _peer)) => {
                            let conn_state = Arc::clone(&join_state);
                            tokio::spawn(async move {
                                let mut stream = stream;
                                if teams::is_callback_request(&mut stream).await {
                                    let _ = teams::handle_http(stream, conn_state).await;
                                } else {
                                    let _ = handle_connection(stream, conn_state).await;
                                }
                            });
                        }
                        Err(_) => break,
                    }
                }
            }
        }
    });

    Ok(RunningDaemon {
        addr,
        state,
        shutdown_tx,
        join,
    })
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_query_token(uri: &str) -> Option<&str> {
    let query = uri.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "token" {
                return Some(v);
            }
        }
    }
    None
}

#[allow(clippy::result_large_err)]
async fn handle_connection(stream: TcpStream, state: Arc<DaemonState>) -> Result<(), String> {
    let auth_state = Arc::clone(&state);
    let auth_scope = Arc::new(Mutex::new(None::<AuthScope>));
    let capture_scope = Arc::clone(&auth_scope);
    let ws = tokio_tungstenite::accept_hdr_async(stream, move |req: &Request, resp: Response| {
        let header_token = req
            .headers()
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .map(str::trim);
        let query_token = req.uri().to_string();
        let candidate = header_token.or_else(|| extract_query_token(&query_token));
        let scope = candidate.and_then(|tok| auth_state.authorize_token(tok));

        if let Some(scope) = scope {
            if let Ok(mut guard) = capture_scope.lock() {
                *guard = Some(scope);
            }
            Ok(resp)
        } else {
            let mut err = ErrorResponse::new(Some("Unauthorized".to_string()));
            *err.status_mut() = StatusCode::UNAUTHORIZED;
            Err(err)
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    let scope = auth_scope
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or(AuthScope::Master);

    let (mut sink, mut source) = ws.split();
    let mut events_rx = state.events.subscribe();
    let (reply_tx, mut reply_rx) = tokio_mpsc::unbounded_channel::<String>();
    let conn_id = uuid::Uuid::new_v4().to_string();
    loop {
        tokio::select! {
            biased;
            incoming = source.next() => {
                let Some(msg) = incoming else { break };
                let msg = match msg {
                    Ok(m) => m,
                    Err(err) => {
                        state.companion.unregister_gui(&conn_id);
                        return Err(err.to_string());
                    }
                };
                match msg {
                    Message::Text(text) => {
                        let req_state = Arc::clone(&state);
                        let tx = reply_tx.clone();
                        let req_conn = conn_id.clone();
                        let req_scope = scope.clone();
                        tokio::spawn(async move {
                            let response =
                                dispatch_rpc_text_async_conn(&req_state, &text, Some((&req_conn, &tx)), &req_scope)
                                    .await;
                            if let Ok(payload) = serde_json::to_string(&response) {
                                let _ = tx.send(payload);
                            }
                        });
                    }
                    Message::Ping(data) => {
                        if let Err(err) = sink.send(Message::Pong(data)).await {
                            state.companion.unregister_gui(&conn_id);
                            return Err(err.to_string());
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            out = reply_rx.recv() => {
                let Some(payload) = out else { break };
                if let Err(err) = sink.send(Message::Text(payload.into())).await {
                    state.companion.unregister_gui(&conn_id);
                    return Err(err.to_string());
                }
            }
            notif = events_rx.recv() => {
                match notif {
                    Ok(event) => {
                        let payload = serde_json::to_string(&json!({
                            "jsonrpc": "2.0",
                            "method": event.method,
                            "params": event.params,
                        }))
                        .map_err(|e| e.to_string())?;
                        if let Err(err) = sink.send(Message::Text(payload.into())).await {
                            state.companion.unregister_gui(&conn_id);
                            return Err(err.to_string());
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }
    state.companion.unregister_gui(&conn_id);
    Ok(())
}

pub async fn dispatch_rpc_text_async(state: &Arc<DaemonState>, raw: &str) -> Value {
    dispatch_rpc_text_async_conn(state, raw, None, &AuthScope::Master).await
}

fn pulse_scope_allows(method: &str) -> bool {
    matches!(
        method,
        "system.health"
            | "system.capabilities"
            | "pulses.list"
            | "pulses.get"
            | "pulses.gate"
            | "pulses.ask"
            | "pulses.reply"
            | "pulses.inbox"
            | "worktrees.leasePort"
            | "notes.list"
            | "notes.get"
            | "sessions.list"
            | "sessions.get"
    )
}

async fn dispatch_rpc_text_async_conn(
    state: &Arc<DaemonState>,
    raw: &str,
    conn_ctx: Option<(&str, &tokio_mpsc::UnboundedSender<String>)>,
    scope: &AuthScope,
) -> Value {
    let req: JsonRpcRequest = match serde_json::from_str(raw) {
        Ok(req) => req,
        Err(err) => {
            return serde_json::to_value(JsonRpcResponse::err(
                Value::Null,
                -32700,
                format!("Parse error: {err}"),
            ))
            .unwrap_or(Value::Null);
        }
    };
    let id = req.id.clone().unwrap_or(Value::Null);
    if matches!(scope, AuthScope::Pulse(_)) && !pulse_scope_allows(&req.method) {
        return serde_json::to_value(JsonRpcResponse::err(
            id,
            -32001,
            format!(
                "Scoped pulse token is not permitted to call '{}'",
                req.method
            ),
        ))
        .unwrap_or(Value::Null);
    }
    let res = match req.method.as_str() {
        "pulses.gate" => handle_pulses_gate(state, req.params).await,
        "pulses.ask" => handle_pulses_ask(state, req.params).await,
        "companion.registerGuiHost" => {
            let Some((conn_id, tx)) = conn_ctx else {
                return serde_json::to_value(JsonRpcResponse::err(
                    id,
                    -32000,
                    "companion.registerGuiHost requires an active WebSocket connection",
                ))
                .unwrap_or(Value::Null);
            };
            let label = req
                .params
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or("main")
                .to_string();
            let catalog = req.params.get("catalog").cloned();
            state
                .companion
                .register_gui(conn_id.to_string(), label, catalog, tx.clone());
            Ok(json!({ "ok": true, "connId": conn_id }))
        }
        "companion.unregisterGuiHost" => {
            if let Some((conn_id, _)) = conn_ctx {
                state.companion.unregister_gui(conn_id);
            }
            Ok(json!({ "ok": true }))
        }
        "companion.guiReply" => {
            let request_id = req
                .params
                .get("requestId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let ok = req
                .params
                .get("ok")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let result = req.params.get("result").cloned().unwrap_or(Value::Null);
            let error = req
                .params
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_string);
            let resolved = state
                .companion
                .resolve_gui_reply(request_id, ok, result, error);
            Ok(json!({ "resolved": resolved }))
        }
        "companion.publishCatalog" => {
            state.companion.update_catalog(req.params);
            Ok(json!({ "ok": true }))
        }
        "companion.status" => Ok(state.companion.status()),
        "companion.webInfo" => {
            let info = state.companion.web_info();
            serde_json::to_value(info).map_err(|e| (-32000, e.to_string()))
        }
        "companion.setWebEnabled" => {
            match req
                .params
                .get("enabled")
                .and_then(Value::as_bool)
                .ok_or((-32602, "Missing boolean 'enabled'".to_string()))
            {
                Ok(flag) => state
                    .set_web_enabled(flag)
                    .await
                    .map_err(|e| (-32000, e))
                    .and_then(|info| {
                        serde_json::to_value(info).map_err(|e| (-32000, e.to_string()))
                    }),
                Err(err) => Err(err),
            }
        }
        "worktreeHooks.run" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                repo_root: String,
                worktree_root: Option<String>,
                phase: HookPhase,
            }
            match serde_json::from_value::<Params>(req.params) {
                Ok(p) => {
                    let resolved = {
                        let conn = state
                            .conn
                            .lock()
                            .map_err(|_| (-32000, "Daemon store is locked".to_string()));
                        match conn {
                            Ok(conn) => resolve_trusted_hook_command(
                                &conn,
                                Path::new(&p.repo_root),
                                p.repo_root.clone(),
                                &p.repo_root,
                                p.phase,
                            )
                            .map_err(|e| (-32000, e)),
                            Err(err) => Err(err),
                        }
                    };
                    match resolved {
                        Ok(command) => {
                            let repo_root = PathBuf::from(&p.repo_root);
                            let worktree_root = p.worktree_root.map(PathBuf::from);
                            let phase = p.phase;
                            let exec_res = tokio::task::spawn_blocking(move || {
                                execute_hook_command(
                                    &repo_root,
                                    worktree_root.as_deref(),
                                    phase,
                                    command,
                                )
                            })
                            .await
                            .map_err(|e| (-32000, e.to_string()))
                            .and_then(|r| r.map_err(|e| (-32000, e)));
                            exec_res.and_then(|res| {
                                serde_json::to_value(res).map_err(|e| (-32000, e.to_string()))
                            })
                        }
                        Err(err) => Err(err),
                    }
                }
                Err(e) => Err((-32602, e.to_string())),
            }
        }
        "sessions.list"
            if req.params.get("projectId").is_some()
                || req.params.get("offset").is_some()
                || req.params.get("limit").is_some() =>
        {
            companion_router::dispatch_companion_rpc(state, "sessions.list", req.params).await
        }
        "workspace.list"
        | "conversation.read"
        | "conversation.older"
        | "conversation.send"
        | "session.start"
        | "attachments.begin"
        | "attachments.chunk"
        | "attachments.status"
        | "attachments.commit"
        | "attachments.abort"
        | "session.configure"
        | "session.answerQuestion"
        | "session.respondApproval"
        | "session.keepQuestionOpen"
        | "session.cancel"
        | "session.rename"
        | "session.delete"
        | "session.archive"
        | "session.resumeUsage"
        | "session.resumeUsageAtReset"
        | "models.list"
        | "accounts.usage"
        | "project.changes"
        | "project.worktrees"
        | "project.files"
        | "project.file"
        | "project.search"
        | "project.fileHighlight"
        | "project.git"
        | "project.gitAction"
        | "mono.document"
        | "mono.profile"
        | "mono.update"
        | "mono.reset"
        | "mono.delete"
        | "mono.create"
        | "mono.file"
        | "mono.saveFile"
        | "voice.transcribe"
        | "preview.snapshot" => {
            companion_router::dispatch_companion_rpc(state, &req.method, req.params).await
        }
        _ => handle_rpc_method(state, &req.method, req.params),
    };
    let resp = match res {
        Ok(result) => JsonRpcResponse::ok(id, result),
        Err((code, msg)) => JsonRpcResponse::err(id, code, msg),
    };
    serde_json::to_value(resp).unwrap_or(Value::Null)
}

async fn handle_pulses_gate(
    state: &Arc<DaemonState>,
    params: Value,
) -> Result<Value, (i64, String)> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Params {
        pulse_ids: Vec<String>,
        #[serde(default = "default_gate_mode")]
        mode: String,
        #[serde(default = "default_gate_timeout")]
        timeout_seconds: u64,
        #[serde(default = "default_true_flag")]
        wake_on_blocked: bool,
    }
    fn default_gate_mode() -> String {
        "all".to_string()
    }
    fn default_gate_timeout() -> u64 {
        20
    }
    fn default_true_flag() -> bool {
        true
    }
    let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
    let gate = PulseSupervisor::gate(
        Arc::clone(state),
        p.pulse_ids,
        &p.mode,
        p.timeout_seconds,
        p.wake_on_blocked,
    )
    .await
    .map_err(|e| (-32000, e))?;
    serde_json::to_value(gate).map_err(|e| (-32000, e.to_string()))
}

async fn handle_pulses_ask(
    state: &Arc<DaemonState>,
    params: Value,
) -> Result<Value, (i64, String)> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Params {
        #[serde(default = "default_sender")]
        from_pulse_id: String,
        to_pulse_id: String,
        question: String,
        #[serde(default)]
        await_reply: bool,
        #[serde(default = "default_wake")]
        wake: bool,
        #[serde(default = "default_ask_timeout")]
        timeout_seconds: u64,
    }
    fn default_sender() -> String {
        "lead".to_string()
    }
    fn default_wake() -> bool {
        true
    }
    fn default_ask_timeout() -> u64 {
        20
    }
    let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
    let (message, reply) = PulseSupervisor::ask_and_maybe_wait(
        Arc::clone(state),
        &p.from_pulse_id,
        &p.to_pulse_id,
        &p.question,
        p.await_reply,
        p.wake,
        p.timeout_seconds,
    )
    .await
    .map_err(|e| (-32000, e))?;
    Ok(json!({ "message": message, "reply": reply }))
}

pub fn dispatch_rpc_text(state: &Arc<DaemonState>, raw: &str) -> Value {
    let req: JsonRpcRequest = match serde_json::from_str(raw) {
        Ok(req) => req,
        Err(err) => {
            return serde_json::to_value(JsonRpcResponse::err(
                Value::Null,
                -32700,
                format!("Parse error: {err}"),
            ))
            .unwrap_or(Value::Null);
        }
    };
    let id = req.id.clone().unwrap_or(Value::Null);
    let resp = match handle_rpc_method(state, &req.method, req.params) {
        Ok(result) => JsonRpcResponse::ok(id, result),
        Err((code, msg)) => JsonRpcResponse::err(id, code, msg),
    };
    serde_json::to_value(resp).unwrap_or(Value::Null)
}

fn handle_rpc_method(
    state: &Arc<DaemonState>,
    method: &str,
    params: Value,
) -> Result<Value, (i64, String)> {
    match method {
        "system.health" => Ok(json!({
            "status": "ok",
            "version": env!("CARGO_PKG_VERSION"),
            "pid": std::process::id(),
            "uptimeMs": state.started_at.elapsed().as_millis() as u64,
            "serviceMode": state.config.service_mode,
        })),
        "system.capabilities" => Ok(json!({
            "methods": SUPPORTED_METHODS,
        })),
        "kv.list" => {
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let entries = list_kv_preferences(&conn).map_err(|e| (-32000, e.to_string()))?;
            serde_json::to_value(entries).map_err(|e| (-32000, e.to_string()))
        }
        "kv.setBatch" => {
            #[derive(Deserialize)]
            struct Params {
                entries: Vec<KvPreferenceWrite>,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let mut conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            set_kv_preferences_batch(&mut conn, &p.entries).map_err(|e| (-32000, e))?;
            Ok(json!({ "ok": true }))
        }
        "kv.delete" => {
            #[derive(Deserialize)]
            struct Params {
                key: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            delete_kv_preference(&conn, &p.key).map_err(|e| (-32000, e))?;
            Ok(json!({ "ok": true }))
        }
        "board.list" => {
            #[derive(Deserialize, Default)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                project_id: Option<String>,
            }
            let p: Params = if params.is_null() {
                Params::default()
            } else {
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?
            };
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let items =
                list_board_state(&conn, p.project_id.as_deref()).map_err(|e| (-32000, e))?;
            serde_json::to_value(items).map_err(|e| (-32000, e.to_string()))
        }
        "board.setColumn" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                item_key: String,
                source: String,
                project_id: Option<String>,
                board_column: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let item = set_board_state_column(
                &conn,
                &p.item_key,
                &p.source,
                p.project_id,
                &p.board_column,
            )
            .map_err(|e| (-32000, e))?;
            serde_json::to_value(item).map_err(|e| (-32000, e.to_string()))
        }
        "board.linkSession" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                item_key: String,
                source: String,
                project_id: Option<String>,
                board_column: Option<String>,
                session_id: String,
                worktree_cwd: Option<String>,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let item = link_board_state_session(
                &conn,
                &p.item_key,
                &p.source,
                p.project_id,
                p.board_column.as_deref(),
                &p.session_id,
                p.worktree_cwd,
            )
            .map_err(|e| (-32000, e))?;
            serde_json::to_value(item).map_err(|e| (-32000, e.to_string()))
        }
        "board.delete" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                item_key: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let deleted = delete_board_state(&conn, &p.item_key).map_err(|e| (-32000, e))?;
            Ok(json!({ "deleted": deleted }))
        }
        "worktreeHooks.discover" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                repo_root: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let root = Path::new(&p.repo_root);
            let discovered =
                discover_hooks_for_repo(root, p.repo_root.clone(), &p.repo_root, &conn)
                    .map_err(|e| (-32000, e))?;
            serde_json::to_value(discovered).map_err(|e| (-32000, e.to_string()))
        }
        "worktreeHooks.trust" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                repo_root: String,
                sha256: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            set_trusted_hook_sha(&conn, &p.repo_root, &p.sha256, now_millis())
                .map_err(|e| (-32000, e))?;
            Ok(json!({ "ok": true }))
        }
        "worktreeHooks.revoke" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                repo_root: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let revoked = revoke_trusted_hook_sha(&conn, &p.repo_root).map_err(|e| (-32000, e))?;
            Ok(json!({ "revoked": revoked }))
        }
        "worktreeHooks.run" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                repo_root: String,
                worktree_root: Option<String>,
                phase: HookPhase,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let result = run_trusted_hook(
                &conn,
                Path::new(&p.repo_root),
                p.repo_root.clone(),
                &p.repo_root,
                p.worktree_root.as_deref().map(Path::new),
                p.phase,
            )
            .map_err(|e| (-32000, e))?;
            serde_json::to_value(result).map_err(|e| (-32000, e.to_string()))
        }
        "sessions.list" => {
            #[derive(Deserialize, Default)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                cwd: Option<String>,
                #[serde(default)]
                include_archived: bool,
            }
            let p: Params = if params.is_null() {
                Params::default()
            } else {
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?
            };
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let sessions = list_sessions_from_conn(&conn, p.cwd.as_deref(), p.include_archived)
                .map_err(|e| (-32000, e))?;
            serde_json::to_value(sessions).map_err(|e| (-32000, e.to_string()))
        }
        "sessions.get" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                session_id: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let session = get_session_from_conn(&conn, &p.session_id).map_err(|e| (-32000, e))?;
            serde_json::to_value(session).map_err(|e| (-32000, e.to_string()))
        }
        "notes.list" => {
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let notes = list_notes_from_conn(&conn).map_err(|e| (-32000, e))?;
            serde_json::to_value(notes).map_err(|e| (-32000, e.to_string()))
        }
        "notes.get" => {
            #[derive(Deserialize)]
            struct Params {
                id: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let note = get_note_from_conn(&conn, &p.id).map_err(|e| (-32000, e))?;
            serde_json::to_value(note).map_err(|e| (-32000, e.to_string()))
        }
        "notes.upsert" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                id: String,
                #[serde(default)]
                title: String,
                #[serde(default)]
                body: String,
                #[serde(default)]
                tags: Vec<String>,
                #[serde(default, alias = "source_session_id")]
                source_session_id: Option<String>,
                #[serde(default, alias = "source_cwd")]
                source_cwd: Option<String>,
                #[serde(default, alias = "finalize_slug")]
                finalize_slug: bool,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let note = NoteUpsert {
                id: p.id,
                title: p.title,
                body: p.body,
                tags: p.tags,
                source_session_id: p.source_session_id,
                source_cwd: p.source_cwd,
                finalize_slug: p.finalize_slug,
            };
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let saved = upsert_note_in_conn(&conn, &note).map_err(|e| (-32000, e))?;
            serde_json::to_value(saved).map_err(|e| (-32000, e.to_string()))
        }
        "notes.delete" => {
            #[derive(Deserialize)]
            struct Params {
                id: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            delete_note_in_conn(&conn, &p.id).map_err(|e| (-32000, e))?;
            Ok(json!({ "ok": true }))
        }
        "paths.resolve" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                #[serde(default)]
                mappings: Vec<WorkspacePathMapping>,
                path: String,
                direction: PathMapDirection,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let resolved =
                resolve_mapped_path(&p.mappings, &p.path, p.direction).map_err(|e| (-32602, e))?;
            Ok(json!({ "path": resolved }))
        }
        "fs.listDir" => {
            #[derive(Deserialize)]
            struct Params {
                path: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let entries = list_dir(Path::new(&p.path)).map_err(|e| (-32000, e))?;
            serde_json::to_value(entries).map_err(|e| (-32000, e.to_string()))
        }
        "fs.readDocument" => {
            #[derive(Deserialize)]
            struct Params {
                path: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let doc = read_document(Path::new(&p.path)).map_err(|e| (-32000, e))?;
            Ok(match doc {
                Document::Text(text) => json!({
                    "kind": "text",
                    "text": text.text,
                    "crlf": text.crlf,
                    "cr": text.cr,
                    "bom": text.bom,
                }),
                Document::Image {
                    bytes,
                    format,
                    width,
                    height,
                    original_size,
                } => json!({
                    "kind": "image",
                    "format": format,
                    "width": width,
                    "height": height,
                    "originalSize": original_size,
                    "dataBase64": BASE64.encode(&bytes),
                }),
                Document::Video { size, .. } => json!({
                    "kind": "video",
                    "size": size,
                }),
                Document::Unsupported(reason) => json!({
                    "kind": "unsupported",
                    "reason": reason,
                }),
            })
        }
        "fs.writeFile" => {
            #[derive(Deserialize)]
            struct Params {
                path: String,
                content: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let target = Path::new(&p.path);
            if let Some(parent) = target.parent() {
                if !parent.as_os_str().is_empty() {
                    std::fs::create_dir_all(parent).map_err(|e| (-32000, e.to_string()))?;
                }
            }
            std::fs::write(target, p.content.as_bytes()).map_err(|e| (-32000, e.to_string()))?;
            Ok(json!({ "ok": true, "bytesWritten": p.content.len() }))
        }
        "fs.createPath" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                parent: String,
                name: String,
                #[serde(default)]
                is_dir: bool,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let created =
                create_path(Path::new(&p.parent), &p.name, p.is_dir).map_err(|e| (-32000, e))?;
            Ok(json!({ "path": created }))
        }
        "fs.renamePath" => {
            #[derive(Deserialize)]
            struct Params {
                path: String,
                name: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let renamed = rename_path(Path::new(&p.path), &p.name).map_err(|e| (-32000, e))?;
            Ok(json!({ "path": renamed }))
        }
        "fs.deletePath" => {
            #[derive(Deserialize)]
            struct Params {
                path: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            delete_path(Path::new(&p.path)).map_err(|e| (-32000, e))?;
            Ok(json!({ "ok": true }))
        }
        "pty.spawn" => {
            let mut p: PtySpawnParams =
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            if !p.env.contains_key("PULSECODE_PORT") {
                if let Ok(conn) = state.conn.lock() {
                    if let Ok(Some(lease)) = get_worktree_lease(&conn, &p.cwd) {
                        for (k, v) in lease.env {
                            p.env.entry(k).or_insert(v);
                        }
                    }
                }
            }
            let spawned = state.pty.spawn(p).map_err(|e| (-32000, e))?;
            serde_json::to_value(spawned).map_err(|e| (-32000, e.to_string()))
        }
        "pty.write" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                id: String,
                data: Option<String>,
                data_base64: Option<String>,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let bytes = if let Some(b64) = p.data_base64 {
                BASE64
                    .decode(b64.as_bytes())
                    .map_err(|e| (-32602, e.to_string()))?
            } else if let Some(text) = p.data {
                text.into_bytes()
            } else {
                return Err((-32602, "Either 'data' or 'dataBase64' is required".into()));
            };
            state.pty.write(&p.id, &bytes).map_err(|e| (-32000, e))?;
            Ok(json!({ "ok": true }))
        }
        "pty.resize" => {
            #[derive(Deserialize)]
            struct Params {
                id: String,
                cols: u16,
                rows: u16,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            state
                .pty
                .resize(&p.id, p.cols, p.rows)
                .map_err(|e| (-32000, e))?;
            Ok(json!({ "ok": true }))
        }
        "pty.read" => {
            #[derive(Deserialize)]
            struct Params {
                id: String,
                #[serde(default)]
                cursor: usize,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let read = state.pty.read(&p.id, p.cursor).map_err(|e| (-32000, e))?;
            serde_json::to_value(read).map_err(|e| (-32000, e.to_string()))
        }
        "pty.kill" => {
            #[derive(Deserialize)]
            struct Params {
                id: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let killed = state.pty.kill(&p.id).map_err(|e| (-32000, e))?;
            Ok(json!({ "killed": killed }))
        }
        "relay.status" => {
            let rooms = state.relay.list();
            serde_json::to_value(rooms).map_err(|e| (-32000, e.to_string()))
        }
        "relay.connect" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                relay_url: String,
                #[serde(default)]
                room_id: Option<String>,
                #[serde(default)]
                pairing_secret_base64: Option<String>,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let res = state
                .relay
                .connect(
                    Arc::clone(state),
                    p.relay_url,
                    p.room_id,
                    p.pairing_secret_base64,
                )
                .map_err(|e| (-32000, e))?;
            serde_json::to_value(res).map_err(|e| (-32000, e.to_string()))
        }
        "relay.disconnect" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                room_id: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let disconnected = state.relay.disconnect(&p.room_id);
            Ok(json!({ "disconnected": disconnected }))
        }
        "orchestrator.enqueue" => {
            let p: EnqueueTaskParams =
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let task = enqueue_task(&conn, &state.events, p).map_err(|e| (-32000, e))?;
            serde_json::to_value(task).map_err(|e| (-32000, e.to_string()))
        }
        "orchestrator.list" => {
            #[derive(Deserialize, Default)]
            struct Params {
                status: Option<OrchestratorTaskStatus>,
            }
            let p: Params = if params.is_null() {
                Params::default()
            } else {
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?
            };
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let tasks = list_tasks(&conn, p.status).map_err(|e| (-32000, e))?;
            serde_json::to_value(tasks).map_err(|e| (-32000, e.to_string()))
        }
        "orchestrator.get" => {
            #[derive(Deserialize)]
            struct Params {
                id: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let task = get_task(&conn, &p.id).map_err(|e| (-32000, e))?;
            serde_json::to_value(task).map_err(|e| (-32000, e.to_string()))
        }
        "orchestrator.updateStatus" => {
            let p: UpdateTaskStatusParams =
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let task = update_task_status(&conn, &state.events, p).map_err(|e| (-32000, e))?;
            serde_json::to_value(task).map_err(|e| (-32000, e.to_string()))
        }
        "orchestrator.cancel" => {
            #[derive(Deserialize)]
            struct Params {
                id: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let task = update_task_status(
                &conn,
                &state.events,
                UpdateTaskStatusParams {
                    id: p.id,
                    status: OrchestratorTaskStatus::Cancelled,
                    turns_used: None,
                    tokens_used: None,
                    output: None,
                    error: None,
                },
            )
            .map_err(|e| (-32000, e))?;
            serde_json::to_value(task).map_err(|e| (-32000, e.to_string()))
        }
        "orchestrator.requestGate" => {
            let p: RequestGateParams =
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let task = {
                let conn = state
                    .conn
                    .lock()
                    .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
                request_gate(&conn, &state.events, p).map_err(|e| (-32000, e))?
            };
            teams::dispatch_gate(state, &task);
            serde_json::to_value(task).map_err(|e| (-32000, e.to_string()))
        }
        "orchestrator.respondGate" => {
            let p: RespondGateParams =
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let task = respond_gate(&conn, &state.events, p).map_err(|e| (-32000, e))?;
            serde_json::to_value(task).map_err(|e| (-32000, e.to_string()))
        }
        "orchestrator.saveCheckpoint" => {
            let p: SaveCheckpointParams =
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let task = save_checkpoint(&conn, &state.events, p).map_err(|e| (-32000, e))?;
            serde_json::to_value(task).map_err(|e| (-32000, e.to_string()))
        }
        "teams.getConfig" => {
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let config = teams::load_config(&conn).map_err(|e| (-32000, e))?;
            serde_json::to_value(config.view()).map_err(|e| (-32000, e.to_string()))
        }
        "teams.save" => {
            let input: teams::TeamsConfigInput =
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let current = teams::load_config(&conn).map_err(|e| (-32000, e))?;
            let next = teams::apply_config_input(&current, &input).map_err(|e| (-32000, e))?;
            teams::save_config(&conn, &next).map_err(|e| (-32000, e))?;
            serde_json::to_value(next.view()).map_err(|e| (-32000, e.to_string()))
        }
        "teams.generateSecret" => {
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let mut config = teams::load_config(&conn).map_err(|e| (-32000, e))?;
            let secret = teams::generate_secret();
            config.shared_secret = secret.clone();
            teams::save_config(&conn, &config).map_err(|e| (-32000, e))?;
            Ok(Value::String(secret))
        }
        "teams.test" => {
            let config = {
                let conn = state
                    .conn
                    .lock()
                    .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
                teams::load_config(&conn).map_err(|e| (-32000, e))?
            };
            if config.shared_secret.is_empty() {
                return Err((
                    -32000,
                    "Generate a Teams shared secret before sending a test".to_string(),
                ));
            }
            let delivery = teams::send_test(&config).map_err(|e| (-32000, e))?;
            serde_json::to_value(delivery).map_err(|e| (-32000, e.to_string()))
        }
        "orchestrator.restoreCheckpoint" => {
            let p: RestoreCheckpointParams =
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let task = restore_checkpoint(&conn, &state.events, p).map_err(|e| (-32000, e))?;
            serde_json::to_value(task).map_err(|e| (-32000, e.to_string()))
        }
        "pulses.spawn" => {
            let p: SpawnPulseParams =
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let node = PulseSupervisor::spawn(Arc::clone(state), p).map_err(|e| (-32000, e))?;
            serde_json::to_value(node).map_err(|e| (-32000, e.to_string()))
        }
        "pulses.list" => {
            #[derive(Deserialize, Default)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                parent_id: Option<String>,
                status: Option<String>,
                #[serde(default)]
                include_completed: bool,
            }
            let p: Params = if params.is_null() {
                Params::default()
            } else {
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?
            };
            let status = p
                .status
                .as_deref()
                .map(PulseStatus::parse)
                .transpose()
                .map_err(|e| (-32602, e))?;
            let items =
                PulseSupervisor::list(state, p.parent_id.as_deref(), status, p.include_completed)
                    .map_err(|e| (-32000, e))?;
            serde_json::to_value(items).map_err(|e| (-32000, e.to_string()))
        }
        "pulses.get" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                pulse_id: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let item = PulseSupervisor::get(state, &p.pulse_id).map_err(|e| (-32000, e))?;
            serde_json::to_value(item).map_err(|e| (-32000, e.to_string()))
        }
        "pulses.reply" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                from_pulse_id: Option<String>,
                message_id: String,
                answer: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let reply = PulseSupervisor::reply_message(
                state,
                p.from_pulse_id.as_deref(),
                &p.message_id,
                &p.answer,
            )
            .map_err(|e| (-32000, e))?;
            serde_json::to_value(reply).map_err(|e| (-32000, e.to_string()))
        }
        "pulses.inbox" => {
            #[derive(Deserialize, Default)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                pulse_id: Option<String>,
                #[serde(default = "default_true_inbox")]
                unread_only: bool,
                #[serde(default)]
                mark_read: bool,
            }
            fn default_true_inbox() -> bool {
                true
            }
            let p: Params = if params.is_null() {
                Params::default()
            } else {
                serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?
            };
            let items =
                PulseSupervisor::inbox(state, p.pulse_id.as_deref(), p.unread_only, p.mark_read)
                    .map_err(|e| (-32000, e))?;
            serde_json::to_value(items).map_err(|e| (-32000, e.to_string()))
        }
        "pulses.steer" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                pulse_id: String,
                text: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let node =
                PulseSupervisor::steer(state, &p.pulse_id, &p.text).map_err(|e| (-32000, e))?;
            serde_json::to_value(node).map_err(|e| (-32000, e.to_string()))
        }
        "pulses.stop" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                pulse_id: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let node = PulseSupervisor::stop(state, &p.pulse_id).map_err(|e| (-32000, e))?;
            serde_json::to_value(node).map_err(|e| (-32000, e.to_string()))
        }
        "pulses.respond" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                pulse_id: String,
                request_id: Option<String>,
                decision: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let node = PulseSupervisor::respond_approval(
                state,
                &p.pulse_id,
                p.request_id.as_deref(),
                &p.decision,
            )
            .map_err(|e| (-32000, e))?;
            serde_json::to_value(node).map_err(|e| (-32000, e.to_string()))
        }
        "pulses.answer" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                pulse_id: String,
                request_id: Option<String>,
                answers: Vec<Vec<String>>,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let node = PulseSupervisor::answer_question(
                state,
                &p.pulse_id,
                p.request_id.as_deref(),
                p.answers,
            )
            .map_err(|e| (-32000, e))?;
            serde_json::to_value(node).map_err(|e| (-32000, e.to_string()))
        }
        "worktrees.list" => {
            #[derive(Deserialize)]
            struct Params {
                cwd: String,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let trees = pulsecode_core::git::worktrees(Path::new(&p.cwd))
                .map_err(|e| (-32000, e))?;
            let trees: Vec<Value> = trees
                .into_iter()
                .map(|tree| {
                    json!({
                        "path": tree.path,
                        "branch": tree.branch,
                        "head": tree.head,
                        "isMain": tree.main,
                        "missing": tree.missing,
                    })
                })
                .collect();
            Ok(json!({ "worktrees": trees }))
        }
        "worktrees.create" => {
            #[derive(Deserialize)]
            struct Params {
                cwd: String,
                branch: String,
                base: Option<String>,
                #[serde(default)]
                existing: bool,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let tree = pulsecode_core::git::create_project_worktree(
                Path::new(&p.cwd),
                &p.branch,
                p.base.as_deref(),
                p.existing,
            )
            .map_err(|e| (-32000, e))?;
            Ok(json!({
                "path": tree.path,
                "branch": tree.branch,
                "head": tree.head,
                "isMain": tree.main,
                "missing": tree.missing,
            }))
        }
        "worktrees.leasePort" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Params {
                worktree_cwd: String,
                repo_root: Option<String>,
                pulse_id: Option<String>,
                count: Option<u16>,
            }
            let p: Params = serde_json::from_value(params).map_err(|e| (-32602, e.to_string()))?;
            let conn = state
                .conn
                .lock()
                .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
            let lease = lease_worktree_port(
                &conn,
                &p.worktree_cwd,
                p.repo_root.as_deref().unwrap_or(&p.worktree_cwd),
                p.pulse_id.as_deref(),
                p.count,
            )
            .map_err(|e| (-32000, e))?;
            serde_json::to_value(lease).map_err(|e| (-32000, e.to_string()))
        }
        "preview.open" | "preview.snapshot" => Err((
            -32000,
            "Embedded App Preview requires a PulseCode desktop GUI window; launch via the desktop app.".to_string(),
        )),
        _ => Err((-32601, format!("Method not found: {method}"))),
    }
}

#[cfg(unix)]
pub fn is_process_alive(pid: u32) -> bool {
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

#[cfg(windows)]
pub fn is_process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if handle.is_null() {
            return false;
        }
        let alive = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
        CloseHandle(handle);
        alive
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonLockInfo {
    pub pid: u32,
    pub port: u16,
    pub ws_url: String,
    pub token: String,
    pub service_mode: bool,
}

pub fn daemon_lock_path(data_dir: &Path) -> PathBuf {
    data_dir.join("daemon-lock.json")
}

pub fn write_secret_file(path: &Path, content: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("tmp.{}", uuid::Uuid::new_v4().simple()));
    #[cfg(unix)]
    {
        use std::io::Write as _;
        use std::os::unix::fs::OpenOptionsExt as _;
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        f.write_all(content).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&tmp, content).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

pub fn write_daemon_lock(data_dir: &Path, info: &DaemonLockInfo) -> Result<(), String> {
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let body = serde_json::to_string_pretty(info).map_err(|e| e.to_string())?;
    write_secret_file(&daemon_lock_path(data_dir), body.as_bytes())
}

pub fn read_live_daemon_lock(data_dir: &Path) -> Option<DaemonLockInfo> {
    let raw = std::fs::read_to_string(daemon_lock_path(data_dir)).ok()?;
    let info: DaemonLockInfo = serde_json::from_str(&raw).ok()?;
    if info.pid == 0 || !is_process_alive(info.pid) {
        return None;
    }
    Some(info)
}

pub fn remove_daemon_lock(data_dir: &Path) {
    let _ = std::fs::remove_file(daemon_lock_path(data_dir));
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::connect_async;

    #[test]
    fn mobile_approval_responses_are_supported() {
        assert!(SUPPORTED_METHODS.contains(&"session.respondApproval"));
        assert!(SUPPORTED_METHODS.contains(&"session.answerQuestion"));
    }

    #[tokio::test]
    async fn websocket_requires_auth_and_handles_rpc() {
        let config = DaemonConfig {
            auth_token: "secret-test-token".into(),
            ..Default::default()
        };
        let state = Arc::new(DaemonState::open_in_memory(config).unwrap());
        let daemon = start_daemon(state).await.unwrap();

        let bad_url = format!("{}/?token=wrong", daemon.ws_url());
        assert!(connect_async(&bad_url).await.is_err());

        let ok_url = format!("{}/?token=secret-test-token", daemon.ws_url());
        let (mut ws, _) = connect_async(&ok_url).await.unwrap();

        ws.send(Message::Text(
            r#"{"jsonrpc":"2.0","id":1,"method":"system.health"}"#.into(),
        ))
        .await
        .unwrap();
        let msg = ws.next().await.unwrap().unwrap();
        let health: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
        assert_eq!(health["result"]["status"], "ok");

        ws.send(Message::Text(
            r#"{"jsonrpc":"2.0","id":2,"method":"kv.setBatch","params":{"entries":[{"key":"ui.theme","valueJson":"\"obsidian\""}]}}"#.into(),
        ))
        .await
        .unwrap();
        let _ = ws.next().await.unwrap().unwrap();

        ws.send(Message::Text(
            r#"{"jsonrpc":"2.0","id":3,"method":"kv.list"}"#.into(),
        ))
        .await
        .unwrap();
        let list_msg = ws.next().await.unwrap().unwrap();
        let list_val: Value = serde_json::from_str(list_msg.to_text().unwrap()).unwrap();
        assert_eq!(list_val["result"][0]["key"], "ui.theme");

        ws.send(Message::Text(
            r#"{"jsonrpc":"2.0","id":4,"method":"notes.upsert","params":{"id":"note-1","title":"Daemon Note","body":"Hello from daemon","tags":["p2"]}}"#.into(),
        ))
        .await
        .unwrap();
        let note_msg = ws.next().await.unwrap().unwrap();
        let note_val: Value = serde_json::from_str(note_msg.to_text().unwrap()).unwrap();
        assert_eq!(note_val["result"]["title"], "Daemon Note");

        ws.send(Message::Text(
            r#"{"jsonrpc":"2.0","id":5,"method":"notes.list"}"#.into(),
        ))
        .await
        .unwrap();
        let notes_list_msg = ws.next().await.unwrap().unwrap();
        let notes_list_val: Value =
            serde_json::from_str(notes_list_msg.to_text().unwrap()).unwrap();
        assert_eq!(notes_list_val["result"].as_array().unwrap().len(), 1);

        ws.send(Message::Text(
            r#"{"jsonrpc":"2.0","id":6,"method":"sessions.list"}"#.into(),
        ))
        .await
        .unwrap();
        let sess_list_msg = ws.next().await.unwrap().unwrap();
        let sess_list_val: Value = serde_json::from_str(sess_list_msg.to_text().unwrap()).unwrap();
        assert!(sess_list_val["result"].as_array().unwrap().is_empty());

        let _ = ws.close(None).await;
        daemon.shutdown().await;
    }

    #[tokio::test]
    async fn websocket_handles_paths_fs_and_pty_rpcs() {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(
            DaemonState::open_in_memory(DaemonConfig {
                auth_token: "remote-secret".to_string(),
                ..DaemonConfig::default()
            })
            .unwrap(),
        );
        let daemon = start_daemon(state).await.unwrap();
        let url = format!("{}/?token=remote-secret", daemon.ws_url());
        let (mut ws, _) = tokio_tungstenite::connect_async(&url).await.unwrap();

        let file_path = dir.path().join("hello.txt");
        let write_req = json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "fs.writeFile",
            "params": { "path": file_path, "content": "daemon remote ok\n" }
        });
        ws.send(Message::Text(write_req.to_string().into()))
            .await
            .unwrap();
        let write_res: Value =
            serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
        assert_eq!(write_res["result"]["ok"], true);

        let read_req = json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "fs.readDocument",
            "params": { "path": file_path }
        });
        ws.send(Message::Text(read_req.to_string().into()))
            .await
            .unwrap();
        let read_res: Value =
            serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
        assert_eq!(read_res["result"]["kind"], "text");

        let map_req = json!({
            "jsonrpc": "2.0",
            "id": 12,
            "method": "paths.resolve",
            "params": {
                "mappings": [{ "localRoot": "C:/work/app", "remoteRoot": "/srv/app" }],
                "path": "C:\\work\\app\\src\\lib.rs",
                "direction": "localToRemote"
            }
        });
        ws.send(Message::Text(map_req.to_string().into()))
            .await
            .unwrap();
        let map_res: Value =
            serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
        assert_eq!(map_res["result"]["path"], "/srv/app/src/lib.rs");

        let spawn_req = json!({
            "jsonrpc": "2.0",
            "id": 13,
            "method": "pty.spawn",
            "params": { "id": "remote-pty-1", "cwd": dir.path(), "cols": 80, "rows": 24 }
        });
        ws.send(Message::Text(spawn_req.to_string().into()))
            .await
            .unwrap();
        let mut spawn_res = None;
        for _ in 0..8 {
            let msg = ws.next().await.unwrap().unwrap();
            let val: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
            if val.get("id") == Some(&json!(13)) {
                spawn_res = Some(val);
                break;
            }
        }
        let spawn_res = spawn_res.expect("pty.spawn response");
        assert_eq!(spawn_res["result"]["id"], "remote-pty-1");

        let kill_req = json!({
            "jsonrpc": "2.0",
            "id": 14,
            "method": "pty.kill",
            "params": { "id": "remote-pty-1" }
        });
        ws.send(Message::Text(kill_req.to_string().into()))
            .await
            .unwrap();
        let mut kill_res = None;
        for _ in 0..32 {
            let msg = ws.next().await.unwrap().unwrap();
            let val: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
            if val.get("id") == Some(&json!(14)) {
                kill_res = Some(val);
                break;
            }
        }
        let kill_res = kill_res.expect("pty.kill response");
        assert_eq!(kill_res["result"]["killed"], true);

        let _ = ws.close(None).await;
        daemon.shutdown().await;
    }

    #[tokio::test]
    async fn e2ee_relay_routes_encrypted_rpc_between_daemon_and_companion() {
        use crate::relay_e2ee::{
            decrypt_envelope, derive_session_key_from_secret, encrypt_envelope,
        };
        use crate::relay_server::{start_relay_server, RelayRole, RelayWireMessage};
        use base64::engine::general_purpose::STANDARD as B64;
        use base64::Engine as _;

        let relay = start_relay_server("127.0.0.1:0").await.unwrap();
        let state = Arc::new(
            DaemonState::open_in_memory(DaemonConfig {
                auth_token: "daemon-tok".to_string(),
                ..DaemonConfig::default()
            })
            .unwrap(),
        );
        let daemon = start_daemon(Arc::clone(&state)).await.unwrap();
        let (mut ws, _) =
            tokio_tungstenite::connect_async(format!("{}/?token=daemon-tok", daemon.ws_url()))
                .await
                .unwrap();

        let connect_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "relay.connect",
            "params": {
                "relayUrl": relay.ws_url(),
                "roomId": "e2ee-room-1"
            }
        });
        ws.send(Message::Text(connect_req.to_string().into()))
            .await
            .unwrap();
        let connect_res: Value =
            serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
        let secret_b64 = connect_res["result"]["pairingSecretBase64"]
            .as_str()
            .unwrap()
            .to_string();
        let secret = B64.decode(secret_b64.as_bytes()).unwrap();
        let key = derive_session_key_from_secret(&secret, "e2ee-room-1").unwrap();

        // Give daemon background relay task a moment to register with the relay.
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;

        let (mut companion_ws, _) = tokio_tungstenite::connect_async(&relay.ws_url())
            .await
            .unwrap();
        let reg = serde_json::to_string(&RelayWireMessage::Register {
            room_id: "e2ee-room-1".to_string(),
            role: RelayRole::Client,
            device_id: "phone-1".to_string(),
        })
        .unwrap();
        companion_ws.send(Message::Text(reg.into())).await.unwrap();
        let _registered = companion_ws.next().await.unwrap().unwrap();

        let rpc_req = br#"{"jsonrpc":"2.0","id":77,"method":"system.health","params":{}}"#;
        let env = encrypt_envelope(&key, "e2ee-room-1", "phone-1", 1, rpc_req).unwrap();
        let wire = serde_json::to_string(&RelayWireMessage::Envelope { envelope: env }).unwrap();
        companion_ws.send(Message::Text(wire.into())).await.unwrap();

        let mut decrypted_health = None;
        for _ in 0..10 {
            let msg = companion_ws.next().await.unwrap().unwrap();
            let parsed: RelayWireMessage = serde_json::from_str(msg.to_text().unwrap()).unwrap();
            if let RelayWireMessage::Envelope { envelope } = parsed {
                let plain = decrypt_envelope(&key, &envelope).unwrap();
                decrypted_health = Some(serde_json::from_slice::<Value>(&plain).unwrap());
                break;
            }
        }
        let health = decrypted_health.expect("decrypted health response");
        assert_eq!(health["id"], 77);
        assert_eq!(health["result"]["status"], "ok");

        let _ = companion_ws.close(None).await;
        let _ = ws.close(None).await;
        state.relay.disconnect_all();
        daemon.shutdown().await;
        relay.shutdown().await;
    }

    #[tokio::test]
    async fn orchestrator_queue_validates_enforces_budgets_and_cancels() {
        let state = Arc::new(
            DaemonState::open_in_memory(DaemonConfig {
                auth_token: "orch-tok".to_string(),
                ..DaemonConfig::default()
            })
            .unwrap(),
        );
        let daemon = start_daemon(state).await.unwrap();
        let (mut ws, _) =
            tokio_tungstenite::connect_async(format!("{}/?token=orch-tok", daemon.ws_url()))
                .await
                .unwrap();

        let enqueue_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "orchestrator.enqueue",
            "params": {
                "id": "job-1",
                "repoPath": "/repo",
                "prompt": "Fix failing CI",
                "maxTurns": 5,
                "tasks": [
                    { "id": "t1", "title": "Inspect", "prompt": "Read logs", "dependsOn": [], "files": ["a.rs"] },
                    { "id": "t2", "title": "Patch", "prompt": "Edit a.rs", "dependsOn": ["t1"], "files": ["a.rs"] }
                ]
            }
        });
        ws.send(Message::Text(enqueue_req.to_string().into()))
            .await
            .unwrap();
        let mut enqueue_res = None;
        for _ in 0..8 {
            let msg = ws.next().await.unwrap().unwrap();
            let val: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
            if val.get("id") == Some(&json!(1)) {
                enqueue_res = Some(val);
                break;
            }
        }
        let enqueue_res = enqueue_res.expect("enqueue response");
        assert_eq!(enqueue_res["result"]["status"], "queued");
        assert_eq!(enqueue_res["result"]["isolateCredentials"], true);

        let budget_req = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "orchestrator.updateStatus",
            "params": {
                "id": "job-1",
                "status": "running",
                "turnsUsed": 6
            }
        });
        ws.send(Message::Text(budget_req.to_string().into()))
            .await
            .unwrap();
        let mut budget_res = None;
        for _ in 0..8 {
            let msg = ws.next().await.unwrap().unwrap();
            let val: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
            if val.get("id") == Some(&json!(2)) {
                budget_res = Some(val);
                break;
            }
        }
        let budget_res = budget_res.expect("budget response");
        assert_eq!(budget_res["result"]["status"], "failed");
        assert!(budget_res["result"]["error"]
            .as_str()
            .unwrap()
            .contains("Turn budget exceeded"));

        let _ = ws.close(None).await;
        daemon.shutdown().await;
    }
}
