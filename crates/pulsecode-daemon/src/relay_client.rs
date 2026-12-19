//! Daemon-side E2EE relay connector: bridges encrypted companion WebSocket envelopes
//! to the local `DaemonState` JSON-RPC dispatcher and event broadcast stream.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;
use tokio::sync::{broadcast, watch};
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

use crate::companion_router;
use crate::relay_e2ee::{
    decrypt_envelope, derive_session_key_from_secret, encrypt_envelope, generate_pairing_secret,
    EcdhHelloPayload, EphemeralP256Pair, ReplayGuard,
};
use crate::relay_server::{RelayRole, RelayWireMessage};
use crate::DaemonState;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayConnectResult {
    pub room_id: String,
    pub relay_url: String,
    pub pairing_secret_base64: String,
    pub pairing_uri: String,
    pub device_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayRoomStatus {
    pub room_id: String,
    pub relay_url: String,
    pub device_id: String,
    pub connected: bool,
    pub peer_count: usize,
}

struct ActiveRelayRoom {
    room_id: String,
    relay_url: String,
    device_id: String,
    connected: Arc<AtomicBool>,
    peer_count: Arc<AtomicU64>,
    shutdown_tx: watch::Sender<bool>,
}

pub struct DaemonRelayHost {
    rooms: Mutex<HashMap<String, ActiveRelayRoom>>,
}

impl Default for DaemonRelayHost {
    fn default() -> Self {
        Self {
            rooms: Mutex::new(HashMap::new()),
        }
    }
}

impl DaemonRelayHost {
    pub fn list(&self) -> Vec<RelayRoomStatus> {
        let guard = self.rooms.lock().unwrap_or_else(PoisonError::into_inner);
        guard
            .values()
            .map(|r| RelayRoomStatus {
                room_id: r.room_id.clone(),
                relay_url: r.relay_url.clone(),
                device_id: r.device_id.clone(),
                connected: r.connected.load(Ordering::Relaxed),
                peer_count: r.peer_count.load(Ordering::Relaxed) as usize,
            })
            .collect()
    }

    pub fn disconnect(&self, room_id: &str) -> bool {
        let removed = self
            .rooms
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(room_id);
        if let Some(room) = removed {
            let _ = room.shutdown_tx.send(true);
            true
        } else {
            false
        }
    }

    pub fn disconnect_all(&self) {
        let drained: Vec<ActiveRelayRoom> = self
            .rooms
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .drain()
            .map(|(_, room)| room)
            .collect();
        for room in drained {
            let _ = room.shutdown_tx.send(true);
        }
    }

    pub fn connect(
        &self,
        state: Arc<DaemonState>,
        relay_url: String,
        room_id: Option<String>,
        pairing_secret_base64: Option<String>,
    ) -> Result<RelayConnectResult, String> {
        let relay_url = relay_url.trim().to_string();
        if !relay_url.starts_with("ws://") && !relay_url.starts_with("wss://") {
            return Err("Relay URL must start with ws:// or wss://".to_string());
        }

        let room_id = room_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("mc-{}", Uuid::new_v4()));

        let secret_bytes = match pairing_secret_base64 {
            Some(b64) if !b64.trim().is_empty() => BASE64
                .decode(b64.trim().as_bytes())
                .map_err(|e| format!("Invalid pairingSecretBase64: {e}"))?,
            _ => generate_pairing_secret()?.to_vec(),
        };
        let session_key = derive_session_key_from_secret(&secret_bytes, &room_id)?;
        let secret_b64 = BASE64.encode(&secret_bytes);
        let device_id = format!("daemon-{}", Uuid::new_v4());

        // Replace any existing relay task for the same room_id.
        self.disconnect(&room_id);

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let connected = Arc::new(AtomicBool::new(false));
        let peer_count = Arc::new(AtomicU64::new(0));

        let connected_flag = Arc::clone(&connected);
        let peer_counter = Arc::clone(&peer_count);
        let task_relay_url = relay_url.clone();
        let task_room_id = room_id.clone();
        let task_device_id = device_id.clone();

        tokio::spawn(async move {
            let mut backoff_secs = 1u64;
            let mut seq: u64 = 1;

            loop {
                if *shutdown_rx.borrow() {
                    break;
                }

                let Ok((ws, _)) = tokio_tungstenite::connect_async(&task_relay_url).await else {
                    connected_flag.store(false, Ordering::Relaxed);
                    tokio::select! {
                        _ = shutdown_rx.changed() => {
                            if *shutdown_rx.borrow() {
                                break;
                            }
                        }
                        _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                    }
                    backoff_secs = (backoff_secs * 2).min(30);
                    continue;
                };

                backoff_secs = 1;
                let (mut sink, mut source) = ws.split();
                let register = RelayWireMessage::Register {
                    room_id: task_room_id.clone(),
                    role: RelayRole::Host,
                    device_id: task_device_id.clone(),
                };
                let Ok(reg_text) = serde_json::to_string(&register) else {
                    break;
                };
                if sink.send(Message::Text(reg_text.into())).await.is_err() {
                    let _ = sink.close().await;
                    continue;
                }
                connected_flag.store(true, Ordering::Relaxed);

                let mut peer_keys: HashMap<String, [u8; 32]> = HashMap::new();
                let mut replay_guard = ReplayGuard::new();
                let mut events_rx = state.events.subscribe();
                let (rpc_out_tx, mut rpc_out_rx) =
                    tokio::sync::mpsc::unbounded_channel::<(Option<[u8; 32]>, serde_json::Value)>();

                loop {
                    tokio::select! {
                        biased;
                        _ = shutdown_rx.changed() => {
                            if *shutdown_rx.borrow() {
                                break;
                            }
                        }
                        rpc_reply = rpc_out_rx.recv() => {
                            let Some((peer_key, response)) = rpc_reply else { break };
                            let Ok(resp_json) = serde_json::to_vec(&response) else {
                                continue;
                            };
                            let reply_key = peer_key.as_ref().unwrap_or(&session_key);
                            let Ok(resp_env) = encrypt_envelope(
                                reply_key,
                                &task_room_id,
                                &task_device_id,
                                seq,
                                &resp_json,
                            ) else {
                                continue;
                            };
                            seq = seq.wrapping_add(1);
                            let Ok(out_text) = serde_json::to_string(&RelayWireMessage::Envelope {
                                envelope: resp_env,
                            }) else {
                                continue;
                            };
                            if sink.send(Message::Text(out_text.into())).await.is_err() {
                                break;
                            }
                        }
                        incoming = source.next() => {
                            let Some(Ok(msg)) = incoming else { break };
                            match msg {
                                Message::Text(text) => {
                                    let Ok(wire) = serde_json::from_str::<RelayWireMessage>(&text) else {
                                        continue;
                                    };
                                    match wire {
                                        RelayWireMessage::Registered { peer_count: count, .. } => {
                                            peer_counter.store(count as u64, Ordering::Relaxed);
                                        }
                                        RelayWireMessage::PeerJoined { .. } => {
                                            peer_counter.fetch_add(1, Ordering::Relaxed);
                                        }
                                        RelayWireMessage::PeerLeft { device_id: left_id, .. } => {
                                            peer_keys.remove(&left_id);
                                            replay_guard.reset_sender(&left_id);
                                            let _ = peer_counter.try_update(
                                                Ordering::Relaxed,
                                                Ordering::Relaxed,
                                                |v| Some(v.saturating_sub(1)),
                                            );
                                        }
                                        RelayWireMessage::Envelope { envelope } => {
                                            if envelope.room_id != task_room_id {
                                                continue;
                                            }
                                            // Read-only replay check first: only record after AEAD auth succeeds.
                                            if replay_guard.check(&envelope.sender_id, envelope.seq).is_err() {
                                                continue;
                                            }
                                            let peer_key = peer_keys.get(&envelope.sender_id).copied();
                                            let (plain_bytes, reply_with_session_key) =
                                                if let Some(ref k) = peer_key {
                                                    if let Ok(bytes) = decrypt_envelope(k, &envelope) {
                                                        (bytes, false)
                                                    } else if let Ok(bytes) = decrypt_envelope(&session_key, &envelope) {
                                                        (bytes, true)
                                                    } else {
                                                        continue;
                                                    }
                                                } else if let Ok(bytes) = decrypt_envelope(&session_key, &envelope) {
                                                    (bytes, true)
                                                } else {
                                                    continue;
                                                };
                                            replay_guard.record(&envelope.sender_id, envelope.seq);
                                            let Ok(plain_text) = String::from_utf8(plain_bytes) else {
                                                continue;
                                            };
                                            let Ok(rpc_req) = serde_json::from_str::<serde_json::Value>(&plain_text) else {
                                                continue;
                                            };
                                            let method = rpc_req.get("method").and_then(|v| v.as_str()).unwrap_or("");
                                            if method == "companion.ecdhHello" {
                                                let req_id = rpc_req.get("id").cloned().unwrap_or(serde_json::Value::Null);
                                                let hello_res = rpc_req
                                                    .get("params")
                                                    .cloned()
                                                    .ok_or_else(|| "Missing ECDH params".to_string())
                                                    .and_then(|p| serde_json::from_value::<EcdhHelloPayload>(p).map_err(|e| e.to_string()))
                                                    .and_then(|hello| {
                                                        let peer_pub = BASE64
                                                            .decode(hello.public_key_base64.as_bytes())
                                                            .map_err(|e| format!("Invalid peer ECDH key: {e}"))?;
                                                        let host_pair = EphemeralP256Pair::generate()?;
                                                        let host_pub_b64 = BASE64.encode(&host_pair.public_raw);
                                                        let agreed = host_pair.derive_key(&peer_pub, &task_room_id)?;
                                                        Ok((host_pub_b64, agreed))
                                                    });
                                                let (response, next_ratchet_key) = match hello_res {
                                                    Ok((host_pub_b64, agreed)) => (
                                                        json!({
                                                            "jsonrpc": "2.0",
                                                            "id": req_id,
                                                            "result": { "publicKeyBase64": host_pub_b64 }
                                                        }),
                                                        Some(agreed),
                                                    ),
                                                    Err(err) => (
                                                        json!({
                                                            "jsonrpc": "2.0",
                                                            "id": req_id,
                                                            "error": { "code": -32602, "message": err }
                                                        }),
                                                        None,
                                                    ),
                                                };
                                                let Ok(resp_json) = serde_json::to_vec(&response) else {
                                                    continue;
                                                };
                                                let reply_key = if reply_with_session_key {
                                                    &session_key
                                                } else {
                                                    peer_key.as_ref().unwrap_or(&session_key)
                                                };
                                                let Ok(resp_env) = encrypt_envelope(
                                                    reply_key,
                                                    &task_room_id,
                                                    &task_device_id,
                                                    seq,
                                                    &resp_json,
                                                ) else {
                                                    continue;
                                                };
                                                seq = seq.wrapping_add(1);
                                                let Ok(out_text) = serde_json::to_string(&RelayWireMessage::Envelope {
                                                    envelope: resp_env,
                                                }) else {
                                                    continue;
                                                };
                                                if sink.send(Message::Text(out_text.into())).await.is_err() {
                                                    break;
                                                }
                                                if let Some(next_key) = next_ratchet_key {
                                                    if peer_keys.len() >= 64 && !peer_keys.contains_key(&envelope.sender_id) {
                                                        if let Some(old_id) = peer_keys.keys().next().cloned() {
                                                            peer_keys.remove(&old_id);
                                                        }
                                                    }
                                                    peer_keys.insert(envelope.sender_id, next_key);
                                                }
                                            } else {
                                                let rpc_state = Arc::clone(&state);
                                                let rpc_tx = rpc_out_tx.clone();
                                                let sender_id = envelope.sender_id.clone();
                                                let room_id = task_room_id.clone();
                                                let reply_k = if reply_with_session_key { None } else { peer_key };
                                                tokio::spawn(async move {
                                                    let response = dispatch_relay_rpc(
                                                        &rpc_state,
                                                        &sender_id,
                                                        &room_id,
                                                        &plain_text,
                                                    )
                                                    .await;
                                                    let _ = rpc_tx.send((reply_k, response));
                                                });
                                            }
                                        }
                                        _ => {}
                                    }
                                }
                                Message::Close(_) => break,
                                _ => {}
                            }
                        }
                        notif = events_rx.recv() => {
                            match notif {
                                Ok(event) => {
                                    let Ok(notif_bytes) = serde_json::to_vec(&json!({
                                        "jsonrpc": "2.0",
                                        "method": event.method,
                                        "params": event.params,
                                    })) else {
                                        continue;
                                    };
                                    let target_keys: Vec<[u8; 32]> = if peer_keys.is_empty() {
                                        vec![session_key]
                                    } else {
                                        peer_keys.values().copied().collect()
                                    };
                                    for key in target_keys {
                                        let Ok(env) = encrypt_envelope(
                                            &key,
                                            &task_room_id,
                                            &task_device_id,
                                            seq,
                                            &notif_bytes,
                                        ) else {
                                            continue;
                                        };
                                        seq = seq.wrapping_add(1);
                                        let Ok(out_text) = serde_json::to_string(&RelayWireMessage::Envelope {
                                            envelope: env,
                                        }) else {
                                            continue;
                                        };
                                        if sink.send(Message::Text(out_text.into())).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                                Err(broadcast::error::RecvError::Closed) => break,
                            }
                        }
                    }
                }
                connected_flag.store(false, Ordering::Relaxed);
                let _ = sink.close().await;
                if *shutdown_rx.borrow() {
                    break;
                }
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                }
                backoff_secs = (backoff_secs * 2).min(30);
            }
        });

        self.rooms
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(
                room_id.clone(),
                ActiveRelayRoom {
                    room_id: room_id.clone(),
                    relay_url: relay_url.clone(),
                    device_id: device_id.clone(),
                    connected,
                    peer_count,
                    shutdown_tx,
                },
            );

        let pairing_uri = format!(
            "pulsecode://relay?url={}&room={}&secret={}",
            url_encode_component(&relay_url),
            url_encode_component(&room_id),
            url_encode_component(&secret_b64),
        );

        Ok(RelayConnectResult {
            room_id,
            relay_url,
            pairing_secret_base64: secret_b64,
            pairing_uri,
            device_id,
        })
    }
}

impl Drop for DaemonRelayHost {
    fn drop(&mut self) {
        self.disconnect_all();
    }
}

fn url_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{byte:02X}"));
            }
        }
    }
    out
}

async fn dispatch_relay_rpc(
    state: &Arc<DaemonState>,
    sender_id: &str,
    room_id: &str,
    raw: &str,
) -> serde_json::Value {
    let req: crate::JsonRpcRequest = match serde_json::from_str(raw) {
        Ok(req) => req,
        Err(err) => {
            return json!({
                "jsonrpc": "2.0",
                "id": serde_json::Value::Null,
                "error": { "code": -32700, "message": format!("Parse error: {err}") }
            });
        }
    };
    let id = req.id.unwrap_or(serde_json::Value::Null);
    let res = match req.method.as_str() {
        "system.health" => Ok(json!({
            "status": "ok",
            "version": env!("CARGO_PKG_VERSION"),
            "pid": std::process::id(),
            "uptimeMs": state.started_at.elapsed().as_millis() as u64,
            "serviceMode": state.config.service_mode,
        })),
        "companion.status" => Ok(state.companion.status()),
        "companion.webInfo" => {
            let info = state.companion.web_info();
            serde_json::to_value(info).map_err(|e| (-32000, e.to_string()))
        }
        "device.leave" => Ok(json!({ "ok": true })),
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
        | "pulses.list"
        | "pulses.get"
        | "pulses.respond"
        | "pulses.answer"
        | "pulses.steer"
        | "pulses.stop"
        | "preview.open"
        | "preview.snapshot" => {
            let client_id_owned = match &id {
                serde_json::Value::String(s) if !s.is_empty() => Some(s.clone()),
                serde_json::Value::Number(n) => Some(n.to_string()),
                _ => None,
            };
            companion_router::dispatch_relay_companion_rpc_with_id(
                state,
                sender_id,
                room_id,
                &req.method,
                req.params,
                client_id_owned.as_deref(),
            )
            .await
        }
        _ => Err((
            -32601,
            format!("Relay method not permitted: {}", req.method),
        )),
    };
    match res {
        Ok(result) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        }),
        Err((code, message)) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message },
        }),
    }
}
