//! Unified daemon Companion Router (GUI Live Multiplexer + Headless SQLite Fallback)
//! and isolated static HTTP server for Web Companion (`--companion-dist`).
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

use crate::DaemonState;

/// Connects a GUI host window to the local daemon WebSocket and forwards
/// `companion.forwardedRequest` calls to the supplied async callback.
pub async fn run_gui_companion_bridge<F, Fut>(
    ws_url: String,
    token: String,
    label: String,
    catalog: Option<Value>,
    mut shutdown_rx: watch::Receiver<bool>,
    handler: F,
) where
    F: Fn(String, Value, Option<String>) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = Result<Value, String>> + Send + 'static,
{
    let handler = Arc::new(handler);
    let Ok(auth_value) = HeaderValue::from_str(&format!("Bearer {token}")) else {
        return;
    };
    let mut backoff_secs = 1u64;

    loop {
        if *shutdown_rx.borrow() {
            break;
        }
        let Ok(mut req) = ws_url.as_str().into_client_request() else {
            return;
        };
        req.headers_mut().insert(AUTHORIZATION, auth_value.clone());
        let Ok((ws, _)) = tokio_tungstenite::connect_async(req).await else {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
            }
            backoff_secs = (backoff_secs * 2).min(15);
            continue;
        };
        backoff_secs = 1;
        let (mut sink, mut source) = ws.split();
        let (reply_tx, mut reply_rx) = mpsc::unbounded_channel::<String>();

        let reg = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "companion.registerGuiHost",
            "params": {
                "label": label,
                "catalog": catalog,
            }
        });
        if sink
            .send(Message::Text(reg.to_string().into()))
            .await
            .is_err()
        {
            continue;
        }

        loop {
            tokio::select! {
                biased;
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                outgoing = reply_rx.recv() => {
                    let Some(text) = outgoing else { break };
                    if sink.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                incoming = source.next() => {
                    let Some(Ok(msg)) = incoming else { break };
                    if let Message::Text(text) = msg {
                        let Ok(val) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        if val.get("method").and_then(Value::as_str) != Some("companion.forwardedRequest") {
                            continue;
                        }
                        let Some(params) = val.get("params").cloned() else { continue };
                        let req_id = params.get("requestId").and_then(Value::as_str).unwrap_or("").to_string();
                        let fwd_method = params.get("method").and_then(Value::as_str).unwrap_or("").to_string();
                        let fwd_params = params.get("params").cloned().unwrap_or_else(|| json!({}));
                        let client_id = params
                            .get("clientId")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        if req_id.is_empty() || fwd_method.is_empty() {
                            continue;
                        }
                        let h = Arc::clone(&handler);
                        let tx = reply_tx.clone();
                        tokio::spawn(async move {
                            let res = h(fwd_method, fwd_params, client_id).await;
                            let reply = match res {
                                Ok(result) => json!({
                                    "jsonrpc": "2.0",
                                    "id": Uuid::new_v4().to_string(),
                                    "method": "companion.guiReply",
                                    "params": { "requestId": req_id, "ok": true, "result": result }
                                }),
                                Err(err) => json!({
                                    "jsonrpc": "2.0",
                                    "id": Uuid::new_v4().to_string(),
                                    "method": "companion.guiReply",
                                    "params": { "requestId": req_id, "ok": false, "error": err }
                                }),
                            };
                            let _ = tx.send(reply.to_string());
                        });
                    }
                }
            }
        }
        let _ = sink.close().await;
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionWebInfo {
    pub enabled: bool,
    pub port: u16,
    pub bind: String,
    /// Served files live here. Never sent to a client: the path is the
    /// desktop's own install layout.
    #[serde(skip_serializing)]
    pub dist_dir: String,
}

struct GuiHostHandle {
    conn_id: String,
    label: String,
    tx: mpsc::UnboundedSender<String>,
}

type PendingReply = oneshot::Sender<Result<Value, (i64, String)>>;

#[derive(Default)]
pub struct CompanionRouter {
    gui: Mutex<Option<GuiHostHandle>>,
    cached_catalog: Mutex<Option<Value>>,
    pending: Mutex<HashMap<String, PendingReply>>,
    web_info: Mutex<Option<CompanionWebInfo>>,
}

impl CompanionRouter {
    pub fn register_gui(
        &self,
        conn_id: String,
        label: String,
        catalog: Option<Value>,
        tx: mpsc::UnboundedSender<String>,
    ) {
        if let Some(cat) = catalog {
            *self
                .cached_catalog
                .lock()
                .unwrap_or_else(PoisonError::into_inner) = Some(cat);
        }
        *self.gui.lock().unwrap_or_else(PoisonError::into_inner) =
            Some(GuiHostHandle { conn_id, label, tx });
    }

    pub fn unregister_gui(&self, conn_id: &str) {
        let mut gui_guard = self.gui.lock().unwrap_or_else(PoisonError::into_inner);
        let removed = gui_guard
            .as_ref()
            .is_some_and(|handle| handle.conn_id == conn_id);
        if removed {
            *gui_guard = None;
            drop(gui_guard);
            let mut pend = self.pending.lock().unwrap_or_else(PoisonError::into_inner);
            for (_, tx) in pend.drain() {
                let _ = tx.send(Err((
                    -32000,
                    "Desktop GUI host disconnected before replying.".to_string(),
                )));
            }
        }
    }

    pub fn update_catalog(&self, catalog: Value) {
        *self
            .cached_catalog
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(catalog);
    }

    pub fn set_web_info(&self, info: Option<CompanionWebInfo>) {
        *self.web_info.lock().unwrap_or_else(PoisonError::into_inner) = info;
    }

    pub fn web_info(&self) -> CompanionWebInfo {
        self.web_info
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .unwrap_or(CompanionWebInfo {
                enabled: false,
                port: 0,
                bind: String::new(),
                dist_dir: String::new(),
            })
    }

    pub fn status(&self) -> Value {
        let gui_guard = self.gui.lock().unwrap_or_else(PoisonError::into_inner);
        let web = self.web_info();
        json!({
            "guiAttached": gui_guard.is_some(),
            "guiLabel": gui_guard.as_ref().map(|g| g.label.clone()),
            "hasCachedCatalog": self.cached_catalog.lock().unwrap_or_else(PoisonError::into_inner).is_some(),
            "web": web,
        })
    }

    pub fn resolve_gui_reply(
        &self,
        request_id: &str,
        ok: bool,
        result: Value,
        error: Option<String>,
    ) -> bool {
        let sender = self
            .pending
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(request_id);
        let Some(tx) = sender else {
            return false;
        };
        if ok {
            let _ = tx.send(Ok(result));
        } else {
            let _ = tx.send(Err((
                -32000,
                error.unwrap_or_else(|| "GUI host returned error".to_string()),
            )));
        }
        true
    }

    async fn forward_to_gui(
        &self,
        method: &str,
        params: &Value,
        client_id: Option<&str>,
    ) -> Result<Value, (i64, String)> {
        let tx = {
            let gui = self.gui.lock().unwrap_or_else(PoisonError::into_inner);
            gui.as_ref()
                .map(|g| g.tx.clone())
                .ok_or_else(|| (-32000, "No GUI host registered".to_string()))?
        };

        let request_id = Uuid::new_v4().to_string();
        let (resp_tx, resp_rx) = oneshot::channel();
        self.pending
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(request_id.clone(), resp_tx);

        let payload = serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "method": "companion.forwardedRequest",
            "params": {
                "requestId": request_id,
                "clientId": client_id,
                "method": method,
                "params": params,
            }
        }))
        .map_err(|e| (-32000, e.to_string()))?;

        if tx.send(payload).is_err() {
            self.pending
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .remove(&request_id);
            return Err((-32000, "Desktop GUI host channel closed".to_string()));
        }

        match tokio::time::timeout(Duration::from_secs(20), resp_rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err((-32000, "Desktop GUI host dropped reply".to_string())),
            Err(_) => {
                self.pending
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .remove(&request_id);
                Err((
                    -32000,
                    "Timed out waiting for Desktop GUI reply".to_string(),
                ))
            }
        }
    }
}

fn strip_relay_metadata(params: &mut Value) {
    if let Some(map) = params.as_object_mut() {
        map.retain(|key, _| !key.starts_with("_relay"));
    }
}

pub async fn dispatch_companion_rpc(
    state: &Arc<DaemonState>,
    method: &str,
    mut params: Value,
) -> Result<Value, (i64, String)> {
    strip_relay_metadata(&mut params);
    if method == "device.push" {
        return Err((
            -32601,
            "Push token registration is only permitted over authenticated mobile channels."
                .to_string(),
        ));
    }
    dispatch_companion_inner(state, method, params, None).await
}

/// Dispatch an RPC arrived over an authenticated E2EE Relay room, tagging
/// verified AEAD sender and room metadata for `device.push` registration.
pub async fn dispatch_relay_companion_rpc(
    state: &Arc<DaemonState>,
    sender_id: &str,
    room_id: &str,
    method: &str,
    params: Value,
) -> Result<Value, (i64, String)> {
    dispatch_relay_companion_rpc_with_id(state, sender_id, room_id, method, params, None).await
}

/// Like `dispatch_relay_companion_rpc`, while preserving the caller's RPC `id`
/// for end-to-end idempotency/deduplication on the desktop GUI host.
pub async fn dispatch_relay_companion_rpc_with_id(
    state: &Arc<DaemonState>,
    sender_id: &str,
    room_id: &str,
    method: &str,
    mut params: Value,
    client_id: Option<&str>,
) -> Result<Value, (i64, String)> {
    strip_relay_metadata(&mut params);
    let needs_relay_identity = matches!(
        method,
        "device.push"
            | "conversation.send"
            | "session.start"
            | "attachments.begin"
            | "attachments.chunk"
            | "attachments.status"
            | "attachments.commit"
            | "attachments.abort"
    );
    if needs_relay_identity {
        if !params.is_object() {
            params = json!({});
        }
        if let Some(map) = params.as_object_mut() {
            map.insert("_relaySenderId".to_string(), json!(sender_id));
            map.insert("_relayRoomId".to_string(), json!(room_id));
        }
    }
    let scoped_id = client_id
        .filter(|s| !s.is_empty())
        .map(|cid| format!("relay:{sender_id}:{cid}"));
    dispatch_companion_inner(state, method, params, scoped_id.as_deref()).await
}

fn record_companion_approval(state: &Arc<DaemonState>, method: &str, params: &Value) {
    let Ok(conn) = state.conn.lock() else {
        return;
    };
    let session_id = params
        .get("conversationId")
        .or_else(|| params.get("sessionId"))
        .or_else(|| params.get("pulseId"))
        .and_then(Value::as_str);
    let decision = params
        .get("decision")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let request_id = params.get("requestId").cloned();
    crate::audit_event(
        &conn,
        "user",
        session_id,
        "approval.resolved",
        json!({
            "via": "companion",
            "method": method,
            "decision": decision,
            "requestId": request_id,
        }),
    );
}

fn validate_approval_response(params: &Value) -> Result<(), (i64, String)> {
    let has_conversation = params
        .get("conversationId")
        .and_then(Value::as_str)
        .is_some_and(|id| !id.trim().is_empty());
    if !has_conversation {
        return Err((-32602, "Missing conversationId".to_string()));
    }
    if params.get("requestId").and_then(Value::as_i64).is_none() {
        return Err((-32602, "requestId must be an integer".to_string()));
    }
    match params.get("decision").and_then(Value::as_str) {
        Some("allow") | Some("deny") => Ok(()),
        _ => Err((-32602, "decision must be allow or deny".to_string())),
    }
}

async fn dispatch_companion_inner(
    state: &Arc<DaemonState>,
    method: &str,
    params: Value,
    client_id: Option<&str>,
) -> Result<Value, (i64, String)> {
    if method == "session.respondApproval" {
        validate_approval_response(&params)?;
    }
    // 1. Try attached Tauri GUI first when available for live workspace methods.
    let supports_gui_forward = matches!(
        method,
        "device.push"
            | "voice.transcribe"
            | "workspace.list"
            | "sessions.list"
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
            | "session.resumeUsage"
            | "session.resumeUsageAtReset"
            | "mono.document"
            | "mono.profile"
            | "mono.update"
            | "mono.reset"
            | "mono.delete"
            | "mono.create"
            | "mono.file"
            | "mono.saveFile"
            | "pulses.list"
            | "pulses.get"
            | "pulses.respond"
            | "pulses.answer"
            | "pulses.steer"
            | "pulses.stop"
            | "preview.open"
            | "preview.snapshot"
    );

    if supports_gui_forward {
        match state
            .companion
            .forward_to_gui(method, &params, client_id)
            .await
        {
            Ok(gui_result) => {
                if matches!(method, "session.respondApproval" | "pulses.respond") {
                    record_companion_approval(state, method, &params);
                }
                return Ok(gui_result);
            }
            Err(err) if method.starts_with("attachments.") => {
                return Err(err);
            }
            Err(err)
                if matches!(method, "conversation.send" | "session.start")
                    && err.1.starts_with('[') =>
            {
                return Err(err);
            }
            Err(_) => {}
        }
    }

    // 2. Headless monocode-daemon fallback (works cleanly when desktop GUI is closed).
    match method {
        "workspace.list" => headless_workspace_list(state),
        "sessions.list" => headless_sessions_list(state, &params),
        "conversation.read" => headless_conversation_read(state, &params),
        "project.files" => headless_project_files(state, &params),
        "project.file" => headless_project_file(state, &params),
        "pulses.list" => {
            let mut adjusted = if params.is_object() {
                params
            } else {
                json!({})
            };
            if let Some(obj) = adjusted.as_object_mut() {
                obj.entry("includeCompleted".to_string())
                    .or_insert_with(|| json!(true));
            }
            crate::handle_rpc_method(state, "pulses.list", adjusted)
        }
        "pulses.get" | "pulses.respond" | "pulses.answer" | "pulses.steer" | "pulses.stop" => {
            crate::handle_rpc_method(state, method, params)
        }
        "preview.snapshot" => Err((
            -32000,
            "Preview snapshot requires an attached PulseCode desktop GUI window.".to_string(),
        )),
        _ => Err((
            -32601,
            format!("Companion method unavailable headless: {method}"),
        )),
    }
}

fn project_display_name(cwd: &str) -> String {
    Path::new(cwd)
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::to_string)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| cwd.to_string())
}

fn headless_workspace_list(state: &Arc<DaemonState>) -> Result<Value, (i64, String)> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| (-32000, "Daemon database locked".to_string()))?;

    let mut stmt = conn
        .prepare(
            "SELECT id, cwd, harness, model, title, branch, worktree_cwd, updated_at
             FROM sessions
             WHERE archived = 0 AND sidebar_hidden = 0
             ORDER BY updated_at DESC
             LIMIT 60",
        )
        .map_err(|e| (-32000, e.to_string()))?;

    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let cwd: String = row.get(1)?;
            let harness: String = row.get(2)?;
            let model: String = row.get(3)?;
            let title: String = row.get(4)?;
            let branch: Option<String> = row.get(5)?;
            let worktree_cwd: Option<String> = row.get(6)?;
            let updated_at: i64 = row.get(7)?;
            Ok((
                id,
                cwd,
                harness,
                model,
                title,
                branch,
                worktree_cwd,
                updated_at,
            ))
        })
        .map_err(|e| (-32000, e.to_string()))?;

    let mut project_cwds = BTreeSet::new();
    let mut sessions = Vec::new();
    for item in rows {
        let (id, cwd, harness, model, title, branch, worktree_cwd, updated_at) =
            item.map_err(|e| (-32000, e.to_string()))?;
        if !cwd.trim().is_empty() && cwd != "~" {
            project_cwds.insert(cwd.clone());
        }
        sessions.push(json!({
            "id": id,
            "projectId": cwd,
            "title": title,
            "harness": harness,
            "model": model,
            "branch": branch.unwrap_or_else(|| "main".to_string()),
            "worktreePath": worktree_cwd,
            "busy": false,
            "updatedAt": updated_at,
        }));
    }

    drop(stmt);
    drop(conn);

    let projects: Vec<Value> = project_cwds
        .into_iter()
        .map(|cwd| {
            json!({
                "id": cwd,
                "name": project_display_name(&cwd),
                "path": cwd,
            })
        })
        .collect();

    Ok(json!({
        "projects": projects,
        "monos": [],
        "sessions": sessions,
        "headless": true,
    }))
}

fn headless_sessions_list(
    state: &Arc<DaemonState>,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let project_filter = params.get("projectId").and_then(Value::as_str);
    let offset = params.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(30)
        .clamp(1, 100) as usize;

    let full = headless_workspace_list(state)?;
    let all = full["sessions"].as_array().cloned().unwrap_or_default();
    let filtered: Vec<Value> = all
        .into_iter()
        .filter(|s| project_filter.is_none_or(|p| s["projectId"].as_str() == Some(p)))
        .collect();
    let total = filtered.len();
    let page: Vec<Value> = filtered.into_iter().skip(offset).take(limit).collect();
    let has_more = offset + page.len() < total;
    Ok(json!({ "sessions": page, "hasMore": has_more }))
}

fn headless_conversation_read(
    state: &Arc<DaemonState>,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let conv_id = params
        .get("conversationId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or((-32602, "Missing conversationId".to_string()))?;
    let conn = state
        .conn
        .lock()
        .map_err(|_| (-32000, "Daemon database locked".to_string()))?;

    let row = conn.query_row(
        "SELECT id, cwd, harness, model, title, blocks_json, updated_at FROM sessions WHERE id = ?1",
        [conv_id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
            ))
        },
    );

    let (id, cwd, harness, model, title, blocks_json, updated_at) = match row {
        Ok(r) => r,
        Err(_) => return Err((-32000, format!("Session \"{conv_id}\" was not found."))),
    };
    let blocks: Value = serde_json::from_str(&blocks_json).unwrap_or_else(|_| json!([]));
    Ok(json!({
        "id": id,
        "projectId": cwd,
        "harness": harness,
        "model": model,
        "title": title,
        "blocks": blocks,
        "updatedAt": updated_at,
        "headless": true,
    }))
}

fn validate_registered_project(
    state: &Arc<DaemonState>,
    project_id: &str,
) -> Result<PathBuf, (i64, String)> {
    let trimmed = project_id.trim();
    if trimmed.is_empty() {
        return Err((-32602, "Missing projectId".to_string()));
    }
    let requested = Path::new(trimmed)
        .canonicalize()
        .map_err(|e| (-32000, format!("Project root unavailable: {e}")))?;

    let mut allowed = Vec::new();
    {
        let conn = state
            .conn
            .lock()
            .map_err(|_| (-32000, "Daemon store is locked".to_string()))?;
        let mut stmt = conn
            .prepare("SELECT DISTINCT cwd, worktree_cwd FROM sessions WHERE archived = 0")
            .map_err(|e| (-32000, e.to_string()))?;
        let rows = stmt
            .query_map([], |row| {
                let cwd: String = row.get(0)?;
                let worktree_cwd: Option<String> = row.get(1)?;
                Ok((cwd, worktree_cwd))
            })
            .map_err(|e| (-32000, e.to_string()))?;
        for row in rows.flatten() {
            if !row.0.trim().is_empty() && row.0 != "~" {
                allowed.push(row.0);
            }
            if let Some(wt) = row.1.filter(|s| !s.trim().is_empty()) {
                allowed.push(wt);
            }
        }
    }

    let is_registered = allowed.into_iter().any(|candidate| {
        Path::new(candidate.trim())
            .canonicalize()
            .is_ok_and(|canon| canon == requested)
    });
    if !is_registered {
        return Err((
            -32602,
            "Project root is not a registered PulseCode project.".to_string(),
        ));
    }
    Ok(requested)
}

fn safe_project_path(base: &Path, rel: Option<&str>) -> Result<PathBuf, (i64, String)> {
    let Some(rel_path) = rel.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(base.to_path_buf());
    };
    let target = base
        .join(rel_path)
        .canonicalize()
        .map_err(|e| (-32000, format!("Path unavailable: {e}")))?;
    if !target.starts_with(base) || target.components().any(|c| c.as_os_str() == ".git") {
        return Err((-32602, "Path escapes project root.".to_string()));
    }
    Ok(target)
}

fn headless_project_files(
    state: &Arc<DaemonState>,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let project_id = params
        .get("projectId")
        .and_then(Value::as_str)
        .ok_or((-32602, "Missing projectId".to_string()))?;
    let base = validate_registered_project(state, project_id)?;
    let dir = safe_project_path(&base, params.get("path").and_then(Value::as_str))?;
    let entries = std::fs::read_dir(&dir).map_err(|e| (-32000, e.to_string()))?;
    let mut out = Vec::new();
    for entry in entries.flatten().take(250) {
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if file_name == ".git" || file_name == "node_modules" || file_name == "target" {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        out.push(json!({
            "name": file_name,
            "isDir": is_dir,
        }));
    }
    Ok(json!({ "entries": out }))
}

fn headless_project_file(state: &Arc<DaemonState>, params: &Value) -> Result<Value, (i64, String)> {
    let project_id = params
        .get("projectId")
        .and_then(Value::as_str)
        .ok_or((-32602, "Missing projectId".to_string()))?;
    let rel = params
        .get("path")
        .and_then(Value::as_str)
        .ok_or((-32602, "Missing path".to_string()))?;
    let base = validate_registered_project(state, project_id)?;
    let target = safe_project_path(&base, Some(rel))?;
    let bytes = std::fs::read(&target).map_err(|e| (-32000, e.to_string()))?;
    if bytes.len() > 256 * 1024 {
        return Err((-32000, "File too large to preview headless.".to_string()));
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| (-32000, "Binary files cannot be opened as text.".to_string()))?;
    Ok(json!({ "path": rel, "content": text }))
}

pub struct CompanionWebHandle {
    pub addr: std::net::SocketAddr,
    shutdown_tx: watch::Sender<bool>,
}

impl CompanionWebHandle {
    pub fn url(&self) -> String {
        format!("http://{}/", self.addr)
    }

    pub async fn shutdown(self) {
        let _ = self.shutdown_tx.send(true);
    }
}

pub async fn start_companion_http_server(
    dist_dir: PathBuf,
    bind: &str,
    router: Arc<CompanionRouter>,
) -> Result<CompanionWebHandle, String> {
    let canon_dist = dist_dir.canonicalize().map_err(|e| {
        format!(
            "Companion dist directory unavailable ({}): {e}",
            dist_dir.display()
        )
    })?;
    let listener = TcpListener::bind(bind)
        .await
        .map_err(|e| format!("Failed binding companion web server on {bind}: {e}"))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    router.set_web_info(Some(CompanionWebInfo {
        enabled: true,
        port: addr.port(),
        bind: addr.ip().to_string(),
        dist_dir: canon_dist.to_string_lossy().into_owned(),
    }));

    tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else { break };
                    let root = canon_dist.clone();
                    tokio::spawn(async move {
                        let _ = serve_static_http(stream, root).await;
                    });
                }
            }
        }
        router.set_web_info(None);
    });

    Ok(CompanionWebHandle { addr, shutdown_tx })
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" | "cjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        _ => "application/octet-stream",
    }
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    head_only: bool,
) -> Result<(), std::io::Error> {
    let header = format!(
        "HTTP/1.1 {status}\r\n\
Content-Type: {content_type}\r\n\
Content-Length: {}\r\n\
Cache-Control: no-store\r\n\
X-Content-Type-Options: nosniff\r\n\
X-Frame-Options: DENY\r\n\
Content-Security-Policy: default-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data: blob:; frame-src 'none';\r\n\
Connection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    if !head_only && !body.is_empty() {
        stream.write_all(body).await?;
    }
    stream.flush().await
}

fn percent_decode_path(raw: &str) -> Result<String, ()> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(());
            }
            let hi = (bytes[i + 1] as char).to_digit(16).ok_or(())?;
            let lo = (bytes[i + 2] as char).to_digit(16).ok_or(())?;
            let byte = ((hi << 4) | lo) as u8;
            if byte == 0 {
                return Err(());
            }
            out.push(byte);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

async fn read_bounded_line<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<String>, String> {
    let mut buf = Vec::new();
    let n = reader
        .take(max_bytes as u64 + 1)
        .read_until(b'\n', &mut buf)
        .await
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Ok(None);
    }
    if buf.len() > max_bytes {
        return Err("HTTP line exceeds maximum allowed size".to_string());
    }
    String::from_utf8(buf)
        .map(Some)
        .map_err(|e| format!("Invalid HTTP header UTF-8: {e}"))
}

async fn serve_static_http(mut stream: TcpStream, canon_dist: PathBuf) -> Result<(), String> {
    let parsed_head = tokio::time::timeout(Duration::from_secs(5), async {
        let mut reader = BufReader::new(&mut stream);
        let Some(request_line) = read_bounded_line(&mut reader, 8192).await? else {
            return Ok::<Option<(String, String)>, String>(None);
        };
        let parts: Vec<&str> = request_line.split_whitespace().collect();
        let method = parts.first().copied().unwrap_or("").to_string();
        let target = parts.get(1).copied().unwrap_or("").to_string();
        // Drain request headers before responding so closing the socket avoids TCP RST.
        let mut header_bytes = 0usize;
        for _ in 0..64 {
            let Some(line) = read_bounded_line(&mut reader, 8192).await? else {
                break;
            };
            header_bytes += line.len();
            if header_bytes > 32 * 1024 {
                return Err("HTTP headers exceed size limit".to_string());
            }
            if line == "\r\n" || line == "\n" {
                break;
            }
        }
        Ok(Some((method, target)))
    })
    .await
    .map_err(|_| "Timed out reading companion HTTP request".to_string())??;

    let Some((http_method, raw_full_target)) = parsed_head else {
        return Ok(());
    };
    if http_method.is_empty() || raw_full_target.is_empty() {
        return write_http_response(
            &mut stream,
            "400 Bad Request",
            "text/plain",
            b"Bad Request",
            false,
        )
        .await
        .map_err(|e| e.to_string());
    }
    if http_method != "GET" && http_method != "HEAD" {
        return write_http_response(
            &mut stream,
            "405 Method Not Allowed",
            "text/plain",
            b"Method Not Allowed",
            false,
        )
        .await
        .map_err(|e| e.to_string());
    }
    let head_only = http_method == "HEAD";
    let raw_target = raw_full_target.split('?').next().unwrap_or("/");
    let Ok(decoded_target) = percent_decode_path(raw_target) else {
        return write_http_response(
            &mut stream,
            "400 Bad Request",
            "text/plain",
            b"Bad Request",
            head_only,
        )
        .await
        .map_err(|e| e.to_string());
    };
    let clean_rel = decoded_target.trim_start_matches('/');

    if raw_target.contains("..")
        || clean_rel.contains("..")
        || clean_rel.contains('\\')
        || clean_rel.contains('\0')
    {
        return write_http_response(
            &mut stream,
            "403 Forbidden",
            "text/plain",
            b"Forbidden",
            head_only,
        )
        .await
        .map_err(|e| e.to_string());
    }

    let candidate = if clean_rel.is_empty() {
        canon_dist.join("index.html")
    } else {
        canon_dist.join(clean_rel)
    };

    let target = match candidate.canonicalize() {
        Ok(p) if p.starts_with(&canon_dist) && p.is_file() => p,
        _ => {
            if !clean_rel.contains('.') {
                canon_dist.join("index.html")
            } else {
                return write_http_response(
                    &mut stream,
                    "404 Not Found",
                    "text/plain",
                    b"Not Found",
                    head_only,
                )
                .await
                .map_err(|e| e.to_string());
            }
        }
    };

    let target_read = target.clone();
    let Ok(Ok(bytes)) = tokio::task::spawn_blocking(move || std::fs::read(&target_read)).await
    else {
        return write_http_response(
            &mut stream,
            "404 Not Found",
            "text/plain",
            b"Not Found",
            head_only,
        )
        .await
        .map_err(|e| e.to_string());
    };
    let mime = content_type_for(&target);
    write_http_response(&mut stream, "200 OK", mime, &bytes, head_only)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DaemonConfig;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn approval_responses_require_a_conversation_request_and_allow_or_deny() {
        assert!(validate_approval_response(&json!({
            "conversationId": "s-1",
            "requestId": 4,
            "decision": "allow"
        }))
        .is_ok());
        assert!(validate_approval_response(&json!({
            "conversationId": "mono:m1",
            "requestId": 0,
            "decision": "deny"
        }))
        .is_ok());
        for bad in [
            json!({"conversationId": "", "requestId": 4, "decision": "allow"}),
            json!({"requestId": 4, "decision": "allow"}),
            json!({"conversationId": "s-1", "requestId": "4", "decision": "allow"}),
            json!({"conversationId": "s-1", "decision": "allow"}),
            json!({"conversationId": "s-1", "requestId": 4, "decision": "always"}),
            json!({"conversationId": "s-1", "requestId": 4}),
            json!("not an object"),
        ] {
            let (code, _) = validate_approval_response(&bad).unwrap_err();
            assert_eq!(code, -32602, "should reject {bad}");
        }
    }

    #[tokio::test]
    async fn headless_workspace_and_files_work_and_block_traversal() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("README.md"), "# Hello").unwrap();
        let state = Arc::new(DaemonState::open_in_memory(DaemonConfig::default()).unwrap());
        {
            let conn = state.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO sessions (id, cwd, harness, model, model_settings, runtime_mode, title, blocks_json, created_at, updated_at)
                 VALUES (?1, ?2, 'claude', 'sonnet', '{}', 'full-auto', 'UI Polish', '[]', 1, 10)",
                [ "s-1", dir.path().to_str().unwrap() ],
            )
            .unwrap();
        }

        let bad_approval = dispatch_companion_rpc(
            &state,
            "session.respondApproval",
            json!({"conversationId": "s-1", "requestId": 1, "decision": "maybe"}),
        )
        .await
        .unwrap_err();
        assert_eq!(bad_approval.0, -32602);

        let ws = dispatch_companion_rpc(&state, "workspace.list", json!({}))
            .await
            .unwrap();
        assert_eq!(ws["headless"], true);
        assert_eq!(ws["sessions"][0]["id"], "s-1");
        // `pulses` in a workspace catalog means the agents; the daemon's
        // scheduled runs have their own `pulses.list` method.
        assert!(ws.get("pulses").is_none());

        let read_ok = dispatch_companion_rpc(
            &state,
            "project.file",
            json!({ "projectId": dir.path().to_str().unwrap(), "path": "README.md" }),
        )
        .await
        .unwrap();
        assert_eq!(read_ok["content"], "# Hello");

        assert!(dispatch_companion_rpc(
            &state,
            "project.file",
            json!({ "projectId": dir.path().to_str().unwrap(), "path": "../secret" }),
        )
        .await
        .is_err());

        let unregistered = tempfile::tempdir().unwrap();
        std::fs::write(unregistered.path().join("secret.txt"), "top-secret").unwrap();
        assert!(dispatch_companion_rpc(
            &state,
            "project.file",
            json!({ "projectId": unregistered.path().to_str().unwrap(), "path": "secret.txt" }),
        )
        .await
        .is_err());
        assert!(dispatch_companion_rpc(
            &state,
            "project.files",
            json!({ "projectId": unregistered.path().to_str().unwrap() }),
        )
        .await
        .is_err());
    }

    #[tokio::test]
    async fn companion_http_server_serves_dist_with_strict_security_headers() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("index.html"),
            "<html><body>Companion</body></html>",
        )
        .unwrap();
        let router = Arc::new(CompanionRouter::default());
        let server =
            start_companion_http_server(dir.path().to_path_buf(), "127.0.0.1:0", router.clone())
                .await
                .unwrap();
        assert_eq!(router.web_info().port, server.addr.port());

        let mut stream = TcpStream::connect(server.addr).await.unwrap();
        stream
            .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .await
            .unwrap();
        let mut resp = String::new();
        stream.read_to_string(&mut resp).await.unwrap();
        assert!(resp.starts_with("HTTP/1.1 200 OK"));
        assert!(resp.contains("Cache-Control: no-store"));
        assert!(resp.contains("X-Frame-Options: DENY"));
        assert!(resp.contains("Content-Security-Policy:"));
        assert!(resp.contains("Companion"));

        let mut bad = TcpStream::connect(server.addr).await.unwrap();
        bad.write_all(b"GET /../secret.txt HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .await
            .unwrap();
        let mut bad_resp = String::new();
        bad.read_to_string(&mut bad_resp).await.unwrap();
        assert!(bad_resp.starts_with("HTTP/1.1 403 Forbidden"));

        server.shutdown().await;
    }

    #[tokio::test]
    async fn forwards_attachment_and_typed_send_gui_errors_instead_of_headless_fallback() {
        let state = Arc::new(DaemonState::open_in_memory(DaemonConfig::default()).unwrap());
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        state
            .companion
            .register_gui("gui-test".to_string(), "main".to_string(), None, tx);

        let router_state = Arc::clone(&state);
        let responder = tokio::spawn(async move {
            while let Some(raw) = rx.recv().await {
                let msg: Value = serde_json::from_str(&raw).unwrap();
                let req_id = msg["params"]["requestId"].as_str().unwrap().to_string();
                let method = msg["params"]["method"].as_str().unwrap();
                let err_msg = match method {
                    "attachments.begin" => "[TOO_LARGE] File exceeds limit",
                    "conversation.send" => "[EXPIRED] Attachment expired",
                    "session.start" => "window busy",
                    _ => "[INTERNAL] unexpected",
                };
                router_state.companion.resolve_gui_reply(
                    &req_id,
                    false,
                    Value::Null,
                    Some(err_msg.to_string()),
                );
            }
        });

        let attach_err = dispatch_companion_rpc(&state, "attachments.begin", json!({}))
            .await
            .unwrap_err();
        assert_eq!(attach_err.1, "[TOO_LARGE] File exceeds limit");
        assert!(!attach_err.1.contains("unavailable headless"));

        let send_err = dispatch_companion_rpc(&state, "conversation.send", json!({}))
            .await
            .unwrap_err();
        assert_eq!(send_err.1, "[EXPIRED] Attachment expired");
        assert!(!send_err.1.contains("unavailable headless"));

        // Untyped GUI error on session.start preserves existing fallback behavior.
        let untyped_err = dispatch_companion_rpc(&state, "session.start", json!({}))
            .await
            .unwrap_err();
        assert!(untyped_err.1.contains("unavailable headless"));

        responder.abort();
    }
}
