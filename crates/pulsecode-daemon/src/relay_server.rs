//! Self-hostable zero-knowledge WebSocket relay for companion devices.
//! Routes opaque `EncryptedEnvelope` frames by `roomId` without ever holding decryption keys.
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch, Mutex};
use tokio_tungstenite::tungstenite::Message;

use crate::relay_e2ee::EncryptedEnvelope;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RelayRole {
    Host,
    Client,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RelayWireMessage {
    Register {
        #[serde(rename = "roomId")]
        room_id: String,
        role: RelayRole,
        #[serde(rename = "deviceId")]
        device_id: String,
    },
    Registered {
        #[serde(rename = "roomId")]
        room_id: String,
        role: RelayRole,
        #[serde(rename = "peerCount")]
        peer_count: usize,
    },
    PeerJoined {
        #[serde(rename = "roomId")]
        room_id: String,
        role: RelayRole,
        #[serde(rename = "deviceId")]
        device_id: String,
    },
    PeerLeft {
        #[serde(rename = "roomId")]
        room_id: String,
        role: RelayRole,
        #[serde(rename = "deviceId")]
        device_id: String,
    },
    Envelope {
        envelope: EncryptedEnvelope,
    },
    Ping,
    Pong,
    Error {
        message: String,
    },
}

struct RoomPeer {
    conn_id: u64,
    device_id: String,
    tx: mpsc::UnboundedSender<String>,
}

#[derive(Default)]
struct RelayRooms {
    next_conn_id: u64,
    rooms: HashMap<String, Vec<RoomPeer>>,
}

pub struct RunningRelay {
    pub addr: SocketAddr,
    shutdown_tx: watch::Sender<bool>,
    join: tokio::task::JoinHandle<()>,
}

impl RunningRelay {
    pub fn ws_url(&self) -> String {
        format!("ws://{}", self.addr)
    }

    pub async fn shutdown(self) {
        let _ = self.shutdown_tx.send(true);
        let _ = self.join.await;
    }
}

pub async fn start_relay_server(bind_addr: &str) -> Result<RunningRelay, String> {
    let listener = TcpListener::bind(bind_addr)
        .await
        .map_err(|e| format!("Failed binding relay on {bind_addr}: {e}"))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let rooms = Arc::new(Mutex::new(RelayRooms::default()));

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
                            let state = Arc::clone(&rooms);
                            tokio::spawn(async move {
                                let _ = handle_relay_conn(stream, state).await;
                            });
                        }
                        Err(_) => break,
                    }
                }
            }
        }
    });

    Ok(RunningRelay {
        addr,
        shutdown_tx,
        join,
    })
}

const MAX_RELAY_FRAME_BYTES: usize = 2 * 1024 * 1024;
const MAX_RELAY_ROOMS: usize = 256;
const MAX_PEERS_PER_ROOM: usize = 32;

async fn handle_relay_conn(stream: TcpStream, rooms: Arc<Mutex<RelayRooms>>) -> Result<(), String> {
    let ws = tokio_tungstenite::accept_async(stream)
        .await
        .map_err(|e| e.to_string())?;
    let (mut sink, mut source) = ws.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();

    let conn_id = {
        let mut guard = rooms.lock().await;
        guard.next_conn_id = guard.next_conn_id.wrapping_add(1);
        guard.next_conn_id
    };

    let mut joined: Option<(String, RelayRole, String)> = None;

    loop {
        tokio::select! {
            biased;
            outgoing = rx.recv() => {
                let Some(text) = outgoing else { break };
                sink.send(Message::Text(text.into()))
                    .await
                    .map_err(|e| e.to_string())?;
            }
            incoming = source.next() => {
                let Some(msg) = incoming else { break };
                let msg = msg.map_err(|e| e.to_string())?;
                match msg {
                    Message::Text(text) => {
                        if text.len() > MAX_RELAY_FRAME_BYTES {
                            let _ = tx.send(json!({ "type": "error", "message": "Relay frame exceeds size limit" }).to_string());
                            continue;
                        }
                        let parsed = serde_json::from_str::<RelayWireMessage>(&text);
                        match parsed {
                            Ok(RelayWireMessage::Register { room_id, role, device_id }) => {
                                if room_id.trim().is_empty() || device_id.trim().is_empty() {
                                    let _ = tx.send(json!({ "type": "error", "message": "roomId and deviceId are required" }).to_string());
                                    continue;
                                }
                                let mut guard = rooms.lock().await;
                                if !guard.rooms.contains_key(&room_id) && guard.rooms.len() >= MAX_RELAY_ROOMS {
                                    let _ = tx.send(json!({ "type": "error", "message": "Relay room capacity reached" }).to_string());
                                    continue;
                                }
                                if let Some(existing) = guard.rooms.get(&room_id) {
                                    if existing.len() >= MAX_PEERS_PER_ROOM {
                                        let _ = tx.send(json!({ "type": "error", "message": "Room peer limit reached" }).to_string());
                                        continue;
                                    }
                                }
                                if let Some((old_room, old_role, old_dev)) = joined.take() {
                                    remove_peer(&mut guard, &old_room, conn_id, old_role, &old_dev);
                                }
                                let peers = guard.rooms.entry(room_id.clone()).or_default();
                                // Evict any stale socket sharing the same device_id so reconnects
                                // cleanly reset host replay guards without clobbering the new peer.
                                let had_duplicate = peers.iter().any(|p| p.device_id == device_id);
                                if had_duplicate {
                                    peers.retain(|p| p.device_id != device_id);
                                    let left_notice = serde_json::to_string(&RelayWireMessage::PeerLeft {
                                        room_id: room_id.clone(),
                                        role,
                                        device_id: device_id.clone(),
                                    })
                                    .unwrap_or_default();
                                    for peer in peers.iter() {
                                        let _ = peer.tx.send(left_notice.clone());
                                    }
                                }
                                let peer_count = peers.len();
                                let join_notice = serde_json::to_string(&RelayWireMessage::PeerJoined {
                                    room_id: room_id.clone(),
                                    role,
                                    device_id: device_id.clone(),
                                }).unwrap_or_default();
                                for peer in peers.iter() {
                                    let _ = peer.tx.send(join_notice.clone());
                                }
                                peers.push(RoomPeer {
                                    conn_id,
                                    device_id: device_id.clone(),
                                    tx: tx.clone(),
                                });
                                joined = Some((room_id.clone(), role, device_id));
                                let ack = serde_json::to_string(&RelayWireMessage::Registered {
                                    room_id,
                                    role,
                                    peer_count,
                                }).unwrap_or_default();
                                let _ = tx.send(ack);
                            }
                            Ok(RelayWireMessage::Envelope { envelope }) => {
                                let Some((ref room_id, _, ref sender_device_id)) = joined else {
                                    let _ = tx.send(json!({ "type": "error", "message": "Must register room before sending envelopes" }).to_string());
                                    continue;
                                };
                                if &envelope.room_id != room_id {
                                    let _ = tx.send(json!({ "type": "error", "message": "Envelope roomId mismatch" }).to_string());
                                    continue;
                                }
                                if &envelope.sender_id != sender_device_id {
                                    let _ = tx.send(json!({ "type": "error", "message": "Envelope senderId mismatch" }).to_string());
                                    continue;
                                }
                                let guard = rooms.lock().await;
                                if let Some(peers) = guard.rooms.get(room_id) {
                                    for peer in peers {
                                        if peer.conn_id != conn_id {
                                            let _ = peer.tx.send(text.to_string());
                                        }
                                    }
                                }
                            }
                            Ok(RelayWireMessage::Ping) => {
                                let _ = tx.send(r#"{"type":"pong"}"#.to_string());
                            }
                            Ok(_) => {}
                            Err(err) => {
                                let _ = tx.send(json!({ "type": "error", "message": format!("Invalid relay message: {err}") }).to_string());
                            }
                        }
                    }
                    Message::Ping(data) => {
                        sink.send(Message::Pong(data)).await.map_err(|e| e.to_string())?;
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        }
    }

    if let Some((room_id, role, device_id)) = joined {
        let mut guard = rooms.lock().await;
        remove_peer(&mut guard, &room_id, conn_id, role, &device_id);
    }

    Ok(())
}

fn remove_peer(
    guard: &mut RelayRooms,
    room_id: &str,
    conn_id: u64,
    role: RelayRole,
    device_id: &str,
) {
    let mut empty = false;
    if let Some(peers) = guard.rooms.get_mut(room_id) {
        peers.retain(|p| p.conn_id != conn_id);
        let notice = serde_json::to_string(&RelayWireMessage::PeerLeft {
            room_id: room_id.to_string(),
            role,
            device_id: device_id.to_string(),
        })
        .unwrap_or_default();
        for peer in peers.iter() {
            let _ = peer.tx.send(notice.clone());
        }
        empty = peers.is_empty();
    }
    if empty {
        guard.rooms.remove(room_id);
    }
}
