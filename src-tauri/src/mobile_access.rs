//! A paired phone controls the workspace through its owning app window.
//! No arbitrary Tauri commands or direct session database writes are exposed.
use crate::mobile_attachments::{UploadConfig, UploadManager};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use pulsecode_core::mobile::{notify, PushRegistration};
use pulsecode_mobile_link::{now, Address, Gate, Identity, PORT, VERSION};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tokio::sync::oneshot;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Device {
    id: String,
    name: String,
    fingerprint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    push: Option<PushRegistration>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    enabled: bool,
    #[serde(default)]
    open_router: bool,
    #[serde(default)]
    remote_address: String,
    #[serde(default)]
    relay_enabled: bool,
    #[serde(default)]
    relay_url: String,
    #[serde(default)]
    relay_room_id: String,
    #[serde(default)]
    relay_push: HashMap<String, PushRegistration>,
    #[serde(default)]
    web_companion_enabled: bool,
    #[serde(default)]
    devices: Vec<Device>,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            enabled: false,
            open_router: true,
            remote_address: String::new(),
            relay_enabled: false,
            relay_url: String::new(),
            relay_room_id: String::new(),
            relay_push: HashMap::new(),
            web_companion_enabled: false,
            devices: Vec::new(),
        }
    }
}
struct Invitation {
    expires: u64,
}
struct Pending {
    window: String,
    reply: oneshot::Sender<Value>,
}
/// A phone watching a conversation through the window that owns it.
struct Watcher {
    window: String,
    peer: String,
    sink: pulsecode_mobile_link::WatchSink,
}
struct Inner {
    watches: HashMap<String, Watcher>,
    config: Config,
    identity: Option<Identity>,
    endpoint: Option<quinn::Endpoint>,
    invitations: HashMap<String, Invitation>,
    catalogs: HashMap<String, Value>,
    pending: HashMap<String, Pending>,
    router_address: Option<Address>,
    router_status: String,
    router_started: bool,
    relay_room_id: Option<String>,
    relay_secret: Option<String>,
    relay_pairing_uri: Option<String>,
    web_port: Option<u16>,
    bridge_shutdown_tx: Option<tokio::sync::watch::Sender<bool>>,
}
#[derive(Clone)]
pub struct MobileHost {
    inner: Arc<Mutex<Inner>>,
    uploads: Arc<Mutex<UploadManager>>,
    gate: Gate,
    path: PathBuf,
}
pub fn init(app: &AppHandle) -> Result<(), String> {
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let path = app_data.join("mobile-access.json");
    let upload_temp_dir = app_data.join("mobile-upload-temp");
    UploadManager::cleanup_stale_dir(&upload_temp_dir);
    let uploads = Arc::new(Mutex::new(UploadManager::new(
        upload_temp_dir,
        UploadConfig::default(),
    )));
    let config: Config = if path.exists() {
        serde_json::from_slice(&std::fs::read(&path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?
    } else {
        Config::default()
    };
    let enabled = config.enabled;
    let relay_enabled = config.relay_enabled;
    let web_companion_enabled = config.web_companion_enabled;
    let gate = Gate::default();
    for device in &config.devices {
        gate.allow(device.fingerprint.clone(), None);
    }
    let host = MobileHost {
        inner: Arc::new(Mutex::new(Inner {
            config,
            identity: None,
            endpoint: None,
            invitations: HashMap::new(),
            catalogs: HashMap::new(),
            pending: HashMap::new(),
            watches: HashMap::new(),
            router_address: None,
            router_status: "Off".into(),
            router_started: false,
            relay_room_id: None,
            relay_secret: None,
            relay_pairing_uri: None,
            web_port: None,
            bridge_shutdown_tx: None,
        })),
        uploads,
        gate,
        path,
    };
    app.manage(host.clone());
    let should_bridge = enabled || relay_enabled || web_companion_enabled;
    if should_bridge {
        let app = app.clone();
        let host_clone = host.clone();
        tauri::async_runtime::spawn(async move {
            if enabled {
                if let Err(error) = start(&app, &host_clone).await {
                    lock_unpoisoned(&host_clone.inner).router_status = error;
                }
            }
            let _ = sync_daemon_companion(&app, &host_clone).await;
        });
    }
    Ok(())
}
fn save(host: &MobileHost, config: &Config) -> Result<(), String> {
    let parent = host.path.parent().ok_or("Invalid mobile settings path")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temporary = parent.join(format!(".mobile-access-{}.json", uuid::Uuid::new_v4()));
    std::fs::write(
        &temporary,
        serde_json::to_vec(config).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    std::fs::rename(&temporary, &host.path).map_err(|e| e.to_string())
}
fn identity(host: &MobileHost) -> Result<Identity, String> {
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Mobile service unavailable")?;
    if let Some(identity) = &inner.identity {
        return Ok(identity.clone());
    }
    let account = format!("desktop:{}", host.path.display());
    let entry = keyring::Entry::new("com.pulsecode.mobile", &account).map_err(|e| e.to_string())?;
    let identity = match entry.get_password() {
        Ok(value) => {
            serde_json::from_str(&value).map_err(|_| "Saved desktop mobile identity is invalid")?
        }
        Err(keyring::Error::NoEntry) => {
            if !inner.config.devices.is_empty() {
                return Err("Desktop mobile identity is missing. Remove paired devices before creating a new identity.".into());
            }
            let identity = Identity::generate()?;
            entry
                .set_password(&serde_json::to_string(&identity).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            identity
        }
        Err(error) => return Err(format!("Cannot read desktop mobile identity: {error}")),
    };
    inner.identity = Some(identity.clone());
    Ok(identity)
}
fn addresses(inner: &Inner) -> Vec<Address> {
    let mut lan: Vec<Address> = Vec::new();
    let mut ipv6: Vec<Address> = Vec::new();
    for interface in if_addrs::get_if_addrs().unwrap_or_default() {
        let ip = interface.ip();
        if ip.is_loopback() || ip.is_unspecified() {
            continue;
        }
        let address = Address {
            host: ip.to_string(),
            port: PORT,
        };
        match ip {
            // APIPA (`169.254.x.x`) and IPv6 link-local cannot carry a LAN URL.
            std::net::IpAddr::V4(v4) if v4.is_link_local() => {}
            std::net::IpAddr::V6(v6) if v6.is_unicast_link_local() => {}
            std::net::IpAddr::V4(_) => lan.push(address),
            std::net::IpAddr::V6(_) => ipv6.push(address),
        }
    }
    // A phone on the same network reaches the interface address, not the
    // UPnP/NAT address or a saved remote host, so those come after LAN IPv4s.
    let mut result = lan;
    if let Some(address) = &inner.router_address {
        result.push(address.clone());
    }
    if let Ok(address) = Address::parse(&inner.config.remote_address) {
        result.push(address);
    }
    result.extend(ipv6);
    let mut seen = HashSet::new();
    result.retain(|address| seen.insert((address.host.clone(), address.port)));
    result.truncate(16);
    result
}
fn name() -> String {
    hostname::get()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}
/// Relay connections live in the daemon process, so ask it for the room's live
/// state instead of assuming a pairing URI means the relay socket is up.
async fn relay_connected(app: &AppHandle, host: &MobileHost) -> bool {
    let (enabled, room_id) = {
        let inner = lock_unpoisoned(&host.inner);
        (inner.config.relay_enabled, inner.relay_room_id.clone())
    };
    let Some(room_id) = room_id.filter(|_| enabled) else {
        return false;
    };
    let Some((ws_url, token)) = crate::daemon::active_credentials(app) else {
        return false;
    };
    let endpoint = pulsecode_daemon::ctl::DaemonEndpoint { ws_url, token };
    let request_id = uuid::Uuid::new_v4().to_string();
    let Ok(reply) = pulsecode_daemon::ctl::call_async(
        &endpoint,
        "relay.status",
        &json!({}),
        &request_id,
        Duration::from_secs(2),
    )
    .await
    else {
        return false;
    };
    reply["ok"] == true
        && reply["result"].as_array().is_some_and(|rooms| {
            rooms.iter().any(|room| {
                room["roomId"].as_str() == Some(room_id.as_str()) && room["connected"] == true
            })
        })
}
#[tauri::command]
pub async fn mobile_status(app: AppHandle, host: State<'_, MobileHost>) -> Result<Value, String> {
    let host = host.inner().clone();
    let relay_connected = relay_connected(&app, &host).await;
    let inner = host
        .inner
        .lock()
        .map_err(|_| "Mobile service unavailable")?;
    Ok(json!({
        "enabled": inner.config.enabled,
        "listening": inner.endpoint.is_some(),
        "name": name(),
        "fingerprint": inner.identity.as_ref().and_then(|v| v.fingerprint().ok()),
        "addresses": addresses(&inner),
        "devices": inner.config.devices,
        "openRouter": inner.config.open_router,
        "remoteAddress": inner.config.remote_address,
        "routerStatus": inner.router_status,
        "relayEnabled": inner.config.relay_enabled,
        "relayUrl": inner.config.relay_url,
        "relayConnected": relay_connected,
        "relayRoomId": inner.relay_room_id,
        "relayPairingUri": inner.relay_pairing_uri,
        "webCompanionEnabled": inner.config.web_companion_enabled,
        "webCompanionUrl": web_companion_url(&inner),
    }))
}
const ALLOWED_MOBILE_APP_METHODS: &[&str] = &[
    "conversation.read",
    "conversation.older",
    "models.list",
    "accounts.usage",
    "session.configure",
    "project.changes",
    "project.worktrees",
    "project.files",
    "project.file",
    "project.search",
    "project.fileHighlight",
    "project.git",
    "project.gitAction",
    "session.start",
    "conversation.send",
    "attachments.begin",
    "attachments.chunk",
    "attachments.status",
    "attachments.commit",
    "attachments.abort",
    "session.answerQuestion",
    "session.respondApproval",
    "session.keepQuestionOpen",
    "session.resumeUsage",
    "session.resumeUsageAtReset",
    "session.cancel",
    "session.rename",
    "session.delete",
    "session.archive",
    "pulses.list",
    "pulses.get",
    "pulses.respond",
    "pulses.answer",
    "pulses.steer",
    "pulses.stop",
    "voice.transcribe",
    "preview.open",
    "preview.snapshot",
    "mono.document",
    "mono.profile",
    "mono.update",
    "mono.reset",
    "mono.delete",
    "mono.create",
    "mono.file",
    "mono.saveFile",
];

fn resolve_mobile_request_owner(
    app: &AppHandle,
    inner: &mut Inner,
    method: &str,
    params: &Value,
) -> Result<String, String> {
    let _catalog = merged_catalog(app, inner);
    if method.starts_with("pulses.")
        || method == "preview.snapshot"
        || method == "voice.transcribe"
        || method == "mono.create"
        || method == "mono.document"
    {
        return Ok(inner
            .catalogs
            .keys()
            .next()
            .cloned()
            .unwrap_or_else(|| "main".to_string()));
    }
    if method.starts_with("mono.") {
        let pulse_agent_id = params["monoId"]
            .as_str()
            .filter(|v| !v.is_empty())
            .ok_or("Missing workspace item")?;
        let scoped = format!("mono:{pulse_agent_id}");
        return pick_owner(&inner.catalogs, "mono.profile", &scoped)
            .ok_or_else(|| "Pulse is no longer available".into());
    }
    // The model sheet asks about a conversation when it has one, else a
    // project, and goes to the window that owns whichever it named.
    let route = match method {
        "models.list" if params["conversationId"].is_string() => "conversation.read",
        "models.list"
        | "accounts.usage"
        | "project.worktrees"
        | "project.files"
        | "project.file"
        | "project.search"
        | "project.fileHighlight"
        | "project.git"
        | "project.gitAction" => "project.changes",
        _ => method,
    };
    let entity = if route == "session.start" || route == "project.changes" {
        params["projectId"].as_str()
    } else {
        params["conversationId"].as_str()
    }
    .ok_or("Missing workspace item")?;
    pick_owner(&inner.catalogs, route, entity)
        .ok_or_else(|| "This workspace item is no longer available".into())
}

fn web_companion_url(inner: &Inner) -> Option<String> {
    if !inner.config.web_companion_enabled {
        return None;
    }
    let port = inner.web_port?;
    if port == 0 {
        return None;
    }
    let host_ip = addresses(inner)
        .into_iter()
        .find(|a| !a.host.contains(':'))
        .map(|a| a.host)
        .unwrap_or_else(|| "127.0.0.1".to_string());
    if let Some(uri) = inner.relay_pairing_uri.as_deref() {
        let encoded: String = url::form_urlencoded::byte_serialize(uri.as_bytes()).collect();
        Some(format!("http://{host_ip}:{port}/#p={encoded}"))
    } else {
        // Web companion relies on E2EE relay (browsers cannot use QUIC), so
        // omit the URL rather than handing out an unconnectable bare address.
        None
    }
}
async fn sync_daemon_companion(app: &AppHandle, host: &MobileHost) -> Result<(), String> {
    let Some((ws_url, token)) = crate::daemon::active_credentials(app) else {
        return Ok(());
    };
    let (want_bridge, relay_enabled, relay_url, web_companion_enabled, prev_room) = {
        let mut inner = host
            .inner
            .lock()
            .map_err(|_| "Mobile service unavailable")?;
        if let Some(tx) = inner.bridge_shutdown_tx.take() {
            let _ = tx.send(true);
        }
        (
            inner.config.enabled
                || inner.config.relay_enabled
                || inner.config.web_companion_enabled,
            inner.config.relay_enabled,
            inner.config.relay_url.clone(),
            inner.config.web_companion_enabled,
            inner.relay_room_id.take(),
        )
    };
    let endpoint = pulsecode_daemon::ctl::DaemonEndpoint {
        ws_url: ws_url.clone(),
        token: token.clone(),
    };
    let web_toggle_req_id = uuid::Uuid::new_v4().to_string();
    let web_toggle_params = json!({ "enabled": web_companion_enabled });
    if let Err(err) = pulsecode_daemon::ctl::call_async(
        &endpoint,
        "companion.setWebEnabled",
        &web_toggle_params,
        &web_toggle_req_id,
        std::time::Duration::from_secs(10),
    )
    .await
    {
        if web_companion_enabled {
            return Err(format!("Failed to start Web Companion server: {err}"));
        }
    }
    if let Some(room_id) = prev_room {
        let req_id = uuid::Uuid::new_v4().to_string();
        let params = json!({ "roomId": room_id });
        let _ = pulsecode_daemon::ctl::call_async(
            &endpoint,
            "relay.disconnect",
            &params,
            &req_id,
            std::time::Duration::from_secs(10),
        )
        .await;
    }
    if !want_bridge {
        let mut inner = host
            .inner
            .lock()
            .map_err(|_| "Mobile service unavailable")?;
        inner.web_port = None;
        inner.relay_pairing_uri = None;
        inner.relay_secret = None;
        return Ok(());
    }

    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    {
        let mut inner = host
            .inner
            .lock()
            .map_err(|_| "Mobile service unavailable")?;
        inner.bridge_shutdown_tx = Some(shutdown_tx);
    }

    let app_bridge = app.clone();
    let host_bridge = host.clone();
    let ws_for_bridge = ws_url.clone();
    let token_for_bridge = token.clone();
    tauri::async_runtime::spawn(async move {
        pulsecode_daemon::companion_router::run_gui_companion_bridge(
            ws_for_bridge,
            token_for_bridge,
            "main".to_string(),
            None,
            shutdown_rx,
            move |method, params, client_id| {
                let app = app_bridge.clone();
                let host = host_bridge.clone();
                async move {
                    let req = json!({
                        "version": VERSION,
                        "id": client_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
                        "method": method,
                        "params": params,
                    });
                    handle_forwarded(&app, &host, req).await
                }
            },
        )
        .await;
    });

    let info_req_id = uuid::Uuid::new_v4().to_string();
    let empty_params = json!({});
    if let Ok(info) = pulsecode_daemon::ctl::call_async(
        &endpoint,
        "companion.webInfo",
        &empty_params,
        &info_req_id,
        std::time::Duration::from_secs(10),
    )
    .await
    {
        let result = &info["result"];
        let port = result["port"].as_u64().unwrap_or(0) as u16;
        if let Ok(mut inner) = host.inner.lock() {
            inner.web_port = if result["enabled"] == true && port > 0 {
                Some(port)
            } else {
                None
            };
        }
    }

    if relay_enabled && !relay_url.trim().is_empty() {
        let (saved_room, saved_secret) = {
            let inner = lock_unpoisoned(&host.inner);
            let room = inner.config.relay_room_id.trim().to_string();
            let secret = if room.is_empty() {
                None
            } else {
                load_saved_relay_secret(host)
            };
            (room, secret)
        };
        let connect_req_id = uuid::Uuid::new_v4().to_string();
        let mut connect_params = json!({ "relayUrl": relay_url });
        if let (false, Some(secret)) = (saved_room.is_empty(), saved_secret.as_ref()) {
            connect_params["roomId"] = json!(saved_room);
            connect_params["pairingSecretBase64"] = json!(secret);
        }
        let res = pulsecode_daemon::ctl::call_async(
            &endpoint,
            "relay.connect",
            &connect_params,
            &connect_req_id,
            std::time::Duration::from_secs(15),
        )
        .await?;
        if res["ok"] != true {
            return Err(res["error"]
                .as_str()
                .unwrap_or("Failed to connect to relay server")
                .to_string());
        }
        let result = &res["result"];
        let room_id = result["roomId"].as_str().map(str::to_string);
        let secret = result["pairingSecretBase64"].as_str().map(str::to_string);
        let pairing_uri = result["pairingUri"].as_str().map(str::to_string);
        let mut inner = host
            .inner
            .lock()
            .map_err(|_| "Mobile service unavailable")?;
        if let Some(ref room) = room_id {
            if inner.config.relay_room_id != *room {
                let mut next_config = inner.config.clone();
                next_config.relay_room_id = room.clone();
                save(host, &next_config)?;
                inner.config = next_config;
            }
        }
        if let Some(ref sec) = secret {
            if saved_secret.as_deref() != Some(sec.as_str()) {
                save_relay_secret(host, sec);
            }
        }
        inner.relay_room_id = room_id;
        inner.relay_secret = secret;
        inner.relay_pairing_uri = pairing_uri;
    } else if let Ok(mut inner) = host.inner.lock() {
        inner.relay_pairing_uri = None;
        inner.relay_secret = None;
    }

    Ok(())
}

fn relay_secret_entry(host: &MobileHost) -> Result<keyring::Entry, String> {
    let account = format!("relay:{}", host.path.display());
    keyring::Entry::new("com.pulsecode.mobile", &account).map_err(|e| e.to_string())
}

fn load_saved_relay_secret(host: &MobileHost) -> Option<String> {
    relay_secret_entry(host)
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn save_relay_secret(host: &MobileHost, secret: &str) {
    match relay_secret_entry(host) {
        Ok(entry) => {
            if let Err(err) = entry.set_password(secret) {
                eprintln!("[pulsecode] Failed to persist relay secret in keyring: {err}");
            }
        }
        Err(err) => {
            eprintln!("[pulsecode] Failed to access keyring for relay secret: {err}");
        }
    }
}

fn clear_relay_secret(host: &MobileHost) {
    if let Ok(entry) = relay_secret_entry(host) {
        let _ = entry.delete_credential();
    }
}

fn parse_push_registration(params: &Value) -> Result<Option<PushRegistration>, String> {
    let raw_token = &params["token"];
    if raw_token.is_null() {
        return Ok(None);
    }
    let token = raw_token
        .as_str()
        .map(str::trim)
        .ok_or("Invalid push token")?;
    if token.is_empty() {
        return Ok(None);
    }
    if token.len() > 256
        || !token.ends_with(']')
        || (!token.starts_with("ExponentPushToken[") && !token.starts_with("ExpoPushToken["))
    {
        return Err("Unsupported push token format".into());
    }
    let mut disabled = Vec::new();
    if let Some(items) = params["disabled"].as_array() {
        for item in items.iter().take(16) {
            if let Some(category) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                if !disabled.iter().any(|existing| existing == category) {
                    disabled.push(category.to_string());
                }
            }
        }
    }
    Ok(Some(PushRegistration {
        token: token.to_string(),
        disabled,
    }))
}

fn apply_device_push(
    host: &MobileHost,
    inner: &mut Inner,
    device_id: &str,
    params: &Value,
) -> Result<(), String> {
    let push = parse_push_registration(params)?;
    let mut config = inner.config.clone();
    if let Some(entry) = config.devices.iter_mut().find(|v| v.id == device_id) {
        entry.push = push;
    }
    save(host, &config)?;
    inner.config = config;
    Ok(())
}

fn apply_relay_push(host: &MobileHost, inner: &mut Inner, params: &Value) -> Result<(), String> {
    let active_room = inner
        .relay_room_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .or({
            if inner.config.relay_room_id.is_empty() {
                None
            } else {
                Some(inner.config.relay_room_id.as_str())
            }
        });
    let room_id = params["_relayRoomId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Push registration requires an authenticated mobile or relay channel")?;
    if !inner.config.relay_enabled || active_room != Some(room_id) {
        return Err("Relay room mismatch for push registration".into());
    }
    let sender_id = params["_relaySenderId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .ok_or("Missing verified relay sender identity")?;
    let push = parse_push_registration(params)?;
    let mut config = inner.config.clone();
    if let Some(reg) = push {
        config.relay_push.insert(sender_id.to_string(), reg);
    } else {
        config.relay_push.remove(sender_id);
    }
    save(host, &config)?;
    inner.config = config;
    Ok(())
}

fn push_allows_category(push: &PushRegistration, category: &str) -> bool {
    !push
        .disabled
        .iter()
        .any(|off| off == category || (category == "pulseMessages" && off == "monoMessages"))
}

fn collect_push_tokens(config: &Config, category: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut push_unique = |token: &str| {
        if !tokens.iter().any(|existing: &String| existing == token) {
            tokens.push(token.to_string());
        }
    };
    if config.enabled {
        for device in &config.devices {
            if let Some(push) = device.push.as_ref() {
                if push_allows_category(push, category) {
                    push_unique(&push.token);
                }
            }
        }
    }
    if config.relay_enabled {
        for push in config.relay_push.values() {
            if push_allows_category(push, category) {
                push_unique(&push.token);
            }
        }
    }
    tokens
}

fn forget_push_tokens(host: &MobileHost, gone: &[String]) -> Result<(), String> {
    if gone.is_empty() {
        return Ok(());
    }
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Mobile service unavailable")?;
    let mut config = inner.config.clone();
    let mut changed = false;
    for device in &mut config.devices {
        if device
            .push
            .as_ref()
            .is_some_and(|push| gone.contains(&push.token))
        {
            device.push = None;
            changed = true;
        }
    }
    let before_relay = config.relay_push.len();
    config
        .relay_push
        .retain(|_, push| !gone.contains(&push.token));
    if config.relay_push.len() != before_relay {
        changed = true;
    }
    if changed {
        save(host, &config)?;
        inner.config = config;
    }
    Ok(())
}

/// Approval pushes must carry what the phone needs to show and answer them.
fn validate_approval_notification(data: &Value) -> Result<(), String> {
    if data.get("categoryId").and_then(Value::as_str) != Some("approval") {
        return Ok(());
    }
    for field in ["sessionId", "conversationId", "taskId", "command"] {
        let present = data
            .get(field)
            .and_then(Value::as_str)
            .is_some_and(|value| !value.trim().is_empty());
        if !present {
            return Err(format!(
                "Approval notification requires a non-empty {field}"
            ));
        }
    }
    if !data
        .get("expiresAt")
        .and_then(Value::as_i64)
        .is_some_and(|value| value > 0)
    {
        return Err("Approval notification requires a positive integer expiresAt".into());
    }
    if data.get("requestId").and_then(Value::as_i64).is_none() {
        return Err("Approval notification requires an integer requestId".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn mobile_notify(
    host: State<'_, MobileHost>,
    category: String,
    title: String,
    subtitle: Option<String>,
    body: String,
    data: Value,
) -> Result<(), String> {
    validate_approval_notification(&data)?;
    let tokens = {
        let inner = lock_unpoisoned(&host.inner);
        collect_push_tokens(&inner.config, &category)
    };
    if tokens.is_empty() {
        return Ok(());
    }
    let host_clone = host.inner().clone();
    let notice = notify::Notice {
        title,
        subtitle,
        body,
        data,
    };
    tauri::async_runtime::spawn_blocking(move || match notify::send(&tokens, &notice) {
        Ok(gone) if !gone.is_empty() => {
            let _ = forget_push_tokens(&host_clone, &gone);
        }
        Ok(_) => {}
        Err(error) => eprintln!("Mobile push not sent: {error}"),
    })
    .await
    .map_err(|e| e.to_string())
}
async fn start(app: &AppHandle, host: &MobileHost) -> Result<(), String> {
    let identity = identity(host)?;
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Mobile service unavailable")?;
    if inner.endpoint.is_some() {
        return Ok(());
    }
    let endpoint = pulsecode_mobile_link::server_endpoint(
        &identity,
        host.gate.clone(),
        format!("[::]:{PORT}").parse().unwrap(),
    )?;
    inner.endpoint = Some(endpoint.clone());
    drop(inner);
    let service = host.clone();
    let watching = host.clone();
    let app = app.clone();
    let watch_app = app.clone();
    tauri::async_runtime::spawn(pulsecode_mobile_link::serve(
        endpoint,
        host.gate.clone(),
        move |peer, request| {
            let host = service.clone();
            let app = app.clone();
            async move { handle(&app, &host, &peer, request).await }
        },
        move |peer, request, sink| {
            let host = watching.clone();
            let app = watch_app.clone();
            async move { watch(&app, &host, &peer, request, sink) }
        },
    ));
    crate::mobile_router::restart(host);
    Ok(())
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn mobile_configure(
    app: AppHandle,
    host: State<'_, MobileHost>,
    enabled: bool,
    open_router: bool,
    remote_address: String,
    relay_enabled: Option<bool>,
    relay_url: Option<String>,
    web_companion_enabled: Option<bool>,
) -> Result<(), String> {
    if !remote_address.trim().is_empty() {
        Address::parse(&remote_address)?;
    }
    if let Some(url) = relay_url.as_deref() {
        let trimmed = url.trim();
        if !trimmed.is_empty() && !trimmed.starts_with("ws://") && !trimmed.starts_with("wss://") {
            return Err("Relay URL must start with ws:// or wss://".into());
        }
    }
    {
        let mut inner = host
            .inner
            .lock()
            .map_err(|_| "Mobile service unavailable")?;
        let next_relay_enabled = relay_enabled.unwrap_or(inner.config.relay_enabled);
        let next_relay_url = relay_url
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| inner.config.relay_url.clone());
        let reset_relay = !next_relay_enabled || next_relay_url != inner.config.relay_url;
        let config = Config {
            enabled,
            open_router,
            remote_address: remote_address.trim().into(),
            relay_enabled: next_relay_enabled,
            relay_url: next_relay_url,
            relay_room_id: if reset_relay {
                String::new()
            } else {
                inner.config.relay_room_id.clone()
            },
            relay_push: if reset_relay {
                HashMap::new()
            } else {
                inner.config.relay_push.clone()
            },
            web_companion_enabled: web_companion_enabled
                .unwrap_or(inner.config.web_companion_enabled),
            devices: inner.config.devices.clone(),
        };
        save(&host, &config)?;
        inner.config = config;
        if reset_relay {
            inner.relay_room_id = None;
            inner.relay_secret = None;
            inner.relay_pairing_uri = None;
            clear_relay_secret(&host);
        }
        if !enabled {
            if let Some(endpoint) = inner.endpoint.take() {
                endpoint.close(1_u32.into(), b"Mobile access disabled");
            }
            for key in inner.invitations.keys() {
                host.gate.remove(key);
            }
            inner.invitations.clear();
            inner.pending.clear();
            inner.watches.clear();
        }
    }
    if enabled {
        start(&app, &host).await?;
    }
    crate::mobile_router::restart(&host);
    sync_daemon_companion(&app, &host).await?;
    Ok(())
}
#[tauri::command]
pub fn mobile_invite(host: State<'_, MobileHost>) -> Result<Value, String> {
    let identity = identity(&host)?;
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Mobile service unavailable")?;
    let bridge_enabled =
        inner.config.enabled || inner.config.relay_enabled || inner.config.web_companion_enabled;
    if !bridge_enabled
        || (inner.config.enabled
            && inner.endpoint.is_none()
            && !inner.config.relay_enabled
            && !inner.config.web_companion_enabled)
    {
        return Err("Enable mobile access, relay, or web companion first".into());
    }
    // One visible invitation at a time; closing or replacing it revokes its key.
    for key in inner.invitations.keys() {
        host.gate.remove(key);
    }
    inner.invitations.clear();
    let join = Identity::generate()?;
    let key = join.fingerprint()?;
    let expires = now() + 15 * 60;
    host.gate.allow(key.clone(), Some(expires));
    inner.invitations.insert(key, Invitation { expires });
    let mut invitation = json!({
        "version": VERSION,
        "name": name(),
        "fingerprint": identity.fingerprint()?,
        "addresses": addresses(&inner),
        "identity": join,
        "expires": expires,
    });
    if inner.config.relay_enabled {
        if let (Some(room), Some(secret)) =
            (inner.relay_room_id.as_ref(), inner.relay_secret.as_ref())
        {
            invitation["relay"] = json!({
                "url": inner.config.relay_url,
                "room": room,
                "secret": secret,
            });
        } else if !inner.config.enabled {
            return Err("E2EE Relay is still connecting. Wait a moment and try again.".into());
        }
    }
    let code = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&invitation).map_err(|e| e.to_string())?);
    Ok(json!({
        "url": format!("pulsecode://pair?i={code}"),
        "webUrl": web_companion_url(&inner),
        "relayUrl": inner.relay_pairing_uri,
        "expires": expires,
    }))
}
#[tauri::command]
pub fn mobile_cancel_invite(host: State<'_, MobileHost>) {
    let mut inner = lock_unpoisoned(&host.inner);
    for key in inner.invitations.keys() {
        host.gate.remove(key);
    }
    inner.invitations.clear();
}
#[tauri::command]
pub fn mobile_revoke(host: State<'_, MobileHost>, device_id: String) -> Result<(), String> {
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Mobile service unavailable")?;
    let mut config = inner.config.clone();
    if let Some(device) = config.devices.iter().find(|v| v.id == device_id) {
        host.gate.remove(&device.fingerprint);
        let peer = device.fingerprint.clone();
        inner.watches.retain(|_, watch| watch.peer != peer);
    }
    config.devices.retain(|device| device.id != device_id);
    save(&host, &config)?;
    inner.config = config;
    Ok(())
}
#[tauri::command]
pub fn mobile_publish(
    window: WebviewWindow,
    host: State<'_, MobileHost>,
    catalog: Value,
) -> Result<(), String> {
    if !crate::window::is_workspace_window(window.label()) {
        return Err("Only workspace windows can publish mobile data".into());
    }
    if !valid_catalog(&catalog) {
        return Err("Invalid mobile catalog".into());
    }
    host.inner
        .lock()
        .map_err(|_| "Mobile service unavailable")?
        .catalogs
        .insert(window.label().into(), normalized_catalog(catalog));
    Ok(())
}
/// Whether a window's catalog carries the lists the phone reads, with its
/// agents under the new `pulses` key or the legacy `monos`.
fn valid_catalog(catalog: &Value) -> bool {
    catalog["projects"].is_array()
        && (catalog["pulses"].is_array() || catalog["monos"].is_array())
        && catalog["sessions"].is_array()
}
/// Keep every window's agents under `pulses`; a window that has not moved to
/// the new key yet still publishes them as `monos`.
fn normalized_catalog(mut catalog: Value) -> Value {
    let legacy = catalog
        .as_object_mut()
        .and_then(|catalog| catalog.remove("monos"));
    if !catalog["pulses"].is_array() {
        if let Some(legacy) = legacy {
            catalog["pulses"] = legacy;
        }
    }
    catalog
}
#[tauri::command]
pub fn mobile_reply(
    window: WebviewWindow,
    host: State<'_, MobileHost>,
    id: String,
    response: Value,
) {
    let mut inner = lock_unpoisoned(&host.inner);
    if inner
        .pending
        .get(&id)
        .is_some_and(|pending| pending.window == window.label())
    {
        if let Some(pending) = inner.pending.remove(&id) {
            let _ = pending.reply.send(response);
        }
    }
}
/// The owning window's next update for a watch. "busy" means the phone has not
/// taken the last ones yet: keep the baseline and send again later.
#[tauri::command]
pub fn mobile_push(
    window: WebviewWindow,
    host: State<'_, MobileHost>,
    id: String,
    update: Value,
) -> Result<(), String> {
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Mobile service unavailable")?;
    let watch = inner
        .watches
        .get(&id)
        .filter(|watch| watch.window == window.label())
        .ok_or("gone")?;
    match watch.sink.try_send(update) {
        Ok(()) => Ok(()),
        Err(tokio::sync::mpsc::error::TrySendError::Full(_)) => Err("busy".into()),
        Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) => {
            inner.watches.remove(&id);
            Err("gone".into())
        }
    }
}
/// A phone starts watching a conversation. The owning window sends its state,
/// then every change, through `mobile_push` until the phone or window goes.
fn watch(
    app: &AppHandle,
    host: &MobileHost,
    peer: &str,
    request: Value,
    sink: pulsecode_mobile_link::WatchSink,
) -> Result<(), String> {
    if request["version"] != VERSION {
        return Err("Update PulseCode on both devices".into());
    }
    if request["method"] != "conversation.watch" {
        return Err("Unsupported mobile operation".into());
    }
    let conversation = request["params"]["conversationId"]
        .as_str()
        .filter(|id| !id.is_empty() && id.len() <= 256)
        .ok_or("Missing workspace item")?
        .to_string();
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Mobile service unavailable")?;
    if !inner.config.enabled {
        return Err("Mobile access disabled".into());
    }
    if !inner
        .config
        .devices
        .iter()
        .any(|device| device.fingerprint == peer)
    {
        return Err("Device revoked or not paired".into());
    }
    inner.watches.retain(|_, watch| !watch.sink.is_closed());
    if inner
        .watches
        .values()
        .filter(|watch| watch.peer == peer)
        .count()
        >= 4
    {
        return Err("Desktop is busy; try again".into());
    }
    merged_catalog(app, &mut inner);
    let window = pick_owner(&inner.catalogs, "conversation.watch", &conversation)
        .ok_or("This workspace item is no longer available")?;
    let id = uuid::Uuid::new_v4().to_string();
    app.emit_to(
        window.as_str(),
        "monocode-mobile-watch",
        json!({
            "id": id,
            "conversationId": conversation,
            "action": "start",
            // Where the phone wants the watch to open: its latest turns, or on
            // from the first turn it already has.
            "tail": request["params"]["tail"].as_u64(),
            "from": request["params"]["from"].as_str().filter(|from| from.len() <= 256),
            // Opt in: older phones continue receiving complete changed turns.
            "incremental": request["params"]["incremental"] == true,
        }),
    )
    .map_err(|_| "Desktop window is unavailable")?;
    inner.watches.insert(
        id.clone(),
        Watcher {
            window: window.clone(),
            peer: peer.into(),
            sink: sink.clone(),
        },
    );
    drop(inner);
    // End the watch with the phone or the window, whichever goes first.
    let host = host.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = sink.closed() => break,
                _ = tokio::time::sleep(Duration::from_secs(5)) => {
                    let watching = host.inner.lock().is_ok_and(|inner| inner.watches.contains_key(&id));
                    if !watching || app.get_webview_window(&window).is_none() {
                        break;
                    }
                }
            }
        }
        if let Ok(mut inner) = host.inner.lock() {
            inner.watches.remove(&id);
        }
        let _ = app.emit_to(
            window.as_str(),
            "monocode-mobile-watch",
            json!({"id":id,"action":"stop"}),
        );
    });
    Ok(())
}
fn merged_catalog(app: &AppHandle, inner: &mut Inner) -> Value {
    inner
        .catalogs
        .retain(|window, _| app.get_webview_window(window).is_some());
    let mut result = json!({"projects":[],"pulses":[],"sessions":[]});
    for field in ["projects", "pulses", "sessions"] {
        let mut items = HashMap::new();
        for catalog in inner.catalogs.values() {
            for item in catalog[field].as_array().into_iter().flatten() {
                if let Some(id) = item["id"].as_str() {
                    let rank = |value: &Value| {
                        (
                            value["busy"] == true,
                            value["live"] == true,
                            value["updatedAt"].as_u64(),
                        )
                    };
                    if items
                        .get(id)
                        .is_none_or(|previous| rank(item) > rank(previous))
                    {
                        items.insert(id.to_owned(), item.clone());
                    }
                }
            }
        }
        let mut items: Vec<_> = items.into_values().collect();
        items.sort_by(|a, b| {
            if field == "sessions" {
                return b["updatedAt"].as_u64().cmp(&a["updatedAt"].as_u64());
            }
            a["name"]
                .as_str()
                .unwrap_or("")
                .cmp(b["name"].as_str().unwrap_or(""))
        });
        result[field] = json!(items);
    }
    // One release of compatibility: phones and desktops that still read the
    // old key see the same roster.
    result["monos"] = result["pulses"].clone();
    result["push"] = json!(true);
    result["attachmentsChunked"] = json!(true);
    result["capabilities"] = json!(["attachments.chunked.v1"]);
    result["voiceWhisperConfigured"] = json!(inner
        .catalogs
        .values()
        .any(|catalog| catalog["voiceWhisperConfigured"] == true));
    result["voiceWhisperPreferred"] = json!(inner
        .catalogs
        .values()
        .any(|catalog| catalog["voiceWhisperPreferred"] == true));
    result
}
/// How many of a project's sessions the workspace poll carries; the sessions
/// sheet pages through the rest with `sessions.list`.
const RECENT_SESSIONS: usize = 20;
const SESSION_PAGE_MAX: usize = 100;

/// The workspace poll's sessions: each project's most recent, every busy one,
/// and every Pulse's. `sessions` is newest first, as `merged_catalog` sorts it.
fn recent_sessions(sessions: &Value) -> Vec<Value> {
    let mut per_project: HashMap<&str, usize> = HashMap::new();
    sessions
        .as_array()
        .into_iter()
        .flatten()
        .filter(|session| {
            let count = per_project
                .entry(session["projectId"].as_str().unwrap_or(""))
                .or_default();
            *count += 1;
            *count <= RECENT_SESSIONS || session["busy"] == true || session["monoId"].is_string()
        })
        .cloned()
        .collect()
}

/// One page of a project's sessions, newest first, optionally matching a query
/// against title, model and branch.
fn session_page(sessions: &Value, params: &Value) -> Value {
    let project = params["projectId"].as_str().unwrap_or("");
    let query = params["query"].as_str().unwrap_or("").trim().to_lowercase();
    let offset = params["offset"].as_u64().unwrap_or(0) as usize;
    let limit = (params["limit"].as_u64().unwrap_or(30) as usize).clamp(1, SESSION_PAGE_MAX);
    // The Sessions screen's filters: active since a time, and providers left out.
    let since = params["since"].as_f64().unwrap_or(0.0);
    let hidden: Vec<&str> = params["hiddenHarnesses"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let matches: Vec<&Value> = sessions
        .as_array()
        .into_iter()
        .flatten()
        .filter(|session| session["projectId"] == project)
        .filter(|session| since <= 0.0 || session["updatedAt"].as_f64().unwrap_or(0.0) >= since)
        .filter(|session| {
            !session["harness"]
                .as_str()
                .is_some_and(|harness| hidden.contains(&harness))
        })
        .filter(|session| {
            query.is_empty()
                || ["title", "model", "branch"].iter().any(|field| {
                    session[*field]
                        .as_str()
                        .is_some_and(|value| value.to_lowercase().contains(&query))
                })
        })
        .collect();
    let page: Vec<&Value> = matches.iter().skip(offset).take(limit).copied().collect();
    json!({
        "sessions": page,
        "hasMore": offset + page.len() < matches.len(),
    })
}

fn pick_owner(catalogs: &HashMap<String, Value>, method: &str, entity: &str) -> Option<String> {
    catalogs
        .iter()
        .filter_map(|(window, catalog)| {
            let (field, id) = if method == "session.start" || method == "project.changes" {
                ("projects", entity)
            } else if let Some(mono) = entity.strip_prefix("mono:") {
                ("pulses", mono)
            } else {
                ("sessions", entity)
            };
            catalog[field]
                .as_array()?
                .iter()
                .find(|item| item["id"] == id)
                .map(|item| {
                    let rank = if item["busy"] == true {
                        3
                    } else if item["live"] == true {
                        2
                    } else {
                        1
                    };
                    (window, rank)
                })
        })
        .max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(a.0)))
        .map(|(window, _)| window.clone())
}
fn session_id(command_id: &str) -> String {
    let digest = Sha256::digest(format!("monocode-mobile/session:{command_id}"));
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    // UUID version 8 reserves the custom data format used here.
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    uuid::Uuid::from_bytes(bytes).to_string()
}
fn enroll(
    host: &MobileHost,
    inner: &mut Inner,
    peer: &str,
    params: &Value,
) -> Result<Value, String> {
    let invitation = inner
        .invitations
        .get(peer)
        .ok_or("Invitation already used or revoked")?;
    if invitation.expires <= now() {
        return Err("Invitation expired".into());
    }
    let certificate = params["certificate"]
        .as_str()
        .ok_or("Missing device identity")?;
    let proof = params["proof"].as_str().ok_or("Missing device proof")?;
    let fingerprint = pulsecode_mobile_link::verify_proof(certificate, peer, proof)?;
    let name = params["name"]
        .as_str()
        .unwrap_or("Phone")
        .trim()
        .chars()
        .take(80)
        .collect::<String>();
    let id = uuid::Uuid::new_v4().to_string();
    let mut config = inner.config.clone();
    config
        .devices
        .retain(|device| device.fingerprint != fingerprint);
    config.devices.push(Device {
        id: id.clone(),
        name,
        fingerprint: fingerprint.clone(),
        push: None,
    });
    save(host, &config)?;
    inner.config = config;
    inner.invitations.remove(peer);
    host.gate.remove(peer);
    host.gate.allow(fingerprint, None);
    let host_fingerprint = inner
        .identity
        .as_ref()
        .ok_or("Mobile host identity is not initialized")?
        .fingerprint()?;
    Ok(
        json!({"deviceId":id,"name":crate::mobile_access::name(),"fingerprint":host_fingerprint,"addresses":addresses(inner)}),
    )
}
async fn handle(
    app: &AppHandle,
    host: &MobileHost,
    peer: &str,
    request: Value,
) -> Result<Value, String> {
    if request["version"] != VERSION {
        return Err("Update PulseCode on both devices".into());
    }
    let method = request["method"].as_str().ok_or("Invalid mobile method")?;
    let mut params = request["params"].clone();
    if !params.is_object() {
        return Err("Invalid mobile parameters".into());
    }
    if is_attachment_method(method) {
        let owner_device_id = {
            let inner = host
                .inner
                .lock()
                .map_err(|_| "Mobile service unavailable")?;
            if !inner.config.enabled {
                return Err("Mobile access disabled".into());
            }
            if !host.gate.admits(peer) {
                return Err("Device revoked".into());
            }
            inner
                .config
                .devices
                .iter()
                .find(|device| device.fingerprint == peer)
                .map(|device| device.id.clone())
                .ok_or_else(|| "Device is not paired".to_string())?
        };
        return dispatch_attachment_method(host, owner_device_id, method.to_string(), params).await;
    }
    if matches!(method, "conversation.send" | "session.start")
        && params.get("attachmentIds").is_some()
    {
        let owner_device_id = {
            let inner = host
                .inner
                .lock()
                .map_err(|_| "Mobile service unavailable")?;
            if !inner.config.enabled {
                return Err("Mobile access disabled".into());
            }
            if !host.gate.admits(peer) {
                return Err("Device revoked".into());
            }
            inner
                .config
                .devices
                .iter()
                .find(|device| device.fingerprint == peer)
                .map(|device| device.id.clone())
                .ok_or_else(|| "Device is not paired".to_string())?
        };
        resolve_and_stage_attachment_ids(host, &owner_device_id, &mut params).await?;
    }
    let receiver = {
        let mut inner = host
            .inner
            .lock()
            .map_err(|_| "Mobile service unavailable")?;
        if !inner.config.enabled {
            return Err("Mobile access disabled".into());
        }
        if method == "device.enroll" {
            return enroll(host, &mut inner, peer, &params);
        }
        let device = inner
            .config
            .devices
            .iter()
            .find(|device| device.fingerprint == peer)
            .ok_or("Device revoked or not paired")?
            .clone();
        if method == "device.leave" {
            let mut config = inner.config.clone();
            config.devices.retain(|v| v.id != device.id);
            save(host, &config)?;
            inner.config = config;
            host.gate.remove(peer);
            inner.watches.retain(|_, watch| watch.peer != peer);
            return Ok(Value::Null);
        }
        if method == "workspace.list" {
            let mut catalog = merged_catalog(app, &mut inner);
            catalog["sessions"] = json!(recent_sessions(&catalog["sessions"]));
            catalog["addresses"] = json!(addresses(&inner));
            return Ok(catalog);
        }
        if method == "sessions.list" {
            let catalog = merged_catalog(app, &mut inner);
            return Ok(session_page(&catalog["sessions"], &params));
        }
        if method == "device.push" {
            apply_device_push(host, &mut inner, &device.id, &params)?;
            return Ok(json!({ "ok": true }));
        }
        if !ALLOWED_MOBILE_APP_METHODS.contains(&method) {
            return Err("Unsupported mobile operation".into());
        }
        if inner.pending.len() >= 16 {
            return Err("Desktop is busy; try again".into());
        }
        let owner = resolve_mobile_request_owner(app, &mut inner, method, &params)?;
        let id = uuid::Uuid::new_v4().to_string();
        let command_id = request["id"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 128)
            .ok_or("Missing command ID")?;
        let command_id = format!("{}:{command_id}", device.id);
        if method == "session.start" {
            params["sessionId"] = json!(session_id(&command_id));
        }
        let (send, receive) = oneshot::channel();
        inner.pending.insert(
            id.clone(),
            Pending {
                window: owner.clone(),
                reply: send,
            },
        );
        if app
            .emit_to(
                owner.as_str(),
                "monocode-mobile-request",
                json!({"id":id,"commandId":command_id,"method":method,"params":params}),
            )
            .is_err()
        {
            inner.pending.remove(&id);
            return Err("Desktop window is unavailable".into());
        }
        (id, receive)
    };
    let response = tokio::time::timeout(Duration::from_secs(25), receiver.1).await;
    lock_unpoisoned(&host.inner).pending.remove(&receiver.0);
    let response = response
        .map_err(|_| "Desktop window did not answer")?
        .map_err(|_| "Desktop window closed")?;
    if !host.gate.admits(peer) {
        return Err("Device revoked".into());
    }
    if response["ok"] == true {
        Ok(response["result"].clone())
    } else {
        Err(response["error"]
            .as_str()
            .unwrap_or("Desktop request failed")
            .into())
    }
}

async fn handle_forwarded(
    app: &AppHandle,
    host: &MobileHost,
    request: Value,
) -> Result<Value, String> {
    let method = request["method"].as_str().ok_or("Invalid mobile method")?;
    let mut params = request["params"].clone();
    if !params.is_object() {
        params = json!({});
    }
    if is_attachment_method(method) {
        let owner_device_id = {
            let inner = host
                .inner
                .lock()
                .map_err(|_| "Mobile service unavailable")?;
            verified_relay_sender_id(&inner, &params)?
        };
        return dispatch_attachment_method(host, owner_device_id, method.to_string(), params).await;
    }
    if matches!(method, "conversation.send" | "session.start") {
        let has_attachment_ids = params.get("attachmentIds").is_some();
        if has_attachment_ids {
            let owner_device_id = {
                let inner = host
                    .inner
                    .lock()
                    .map_err(|_| "Mobile service unavailable")?;
                verified_relay_sender_id(&inner, &params)?
            };
            resolve_and_stage_attachment_ids(host, &owner_device_id, &mut params).await?;
        }
        strip_relay_internal_fields(&mut params);
    }
    let receiver = {
        let mut inner = host
            .inner
            .lock()
            .map_err(|_| "Mobile service unavailable")?;
        if method == "workspace.list" {
            let mut catalog = merged_catalog(app, &mut inner);
            catalog["sessions"] = json!(recent_sessions(&catalog["sessions"]));
            catalog["addresses"] = json!(addresses(&inner));
            return Ok(catalog);
        }
        if method == "sessions.list" {
            let catalog = merged_catalog(app, &mut inner);
            return Ok(session_page(&catalog["sessions"], &params));
        }
        if method == "device.push" {
            apply_relay_push(host, &mut inner, &params)?;
            return Ok(json!({ "ok": true }));
        }
        if !ALLOWED_MOBILE_APP_METHODS.contains(&method) {
            return Err("Unsupported mobile operation".into());
        }
        if inner.pending.len() >= 16 {
            return Err("Desktop is busy; try again".into());
        }
        let owner = resolve_mobile_request_owner(app, &mut inner, method, &params)?;
        let id = uuid::Uuid::new_v4().to_string();
        let command_id = request["id"]
            .as_str()
            .filter(|v| !v.is_empty())
            .unwrap_or(&id)
            .to_string();
        if method == "session.start" {
            params["sessionId"] = json!(session_id(&command_id));
        }
        let (send, receive) = oneshot::channel();
        inner.pending.insert(
            id.clone(),
            Pending {
                window: owner.clone(),
                reply: send,
            },
        );
        if app
            .emit_to(
                owner.as_str(),
                "monocode-mobile-request",
                json!({"id": id, "commandId": command_id, "method": method, "params": params}),
            )
            .is_err()
        {
            inner.pending.remove(&id);
            return Err("Desktop window is unavailable".into());
        }
        (id, receive)
    };
    let response = tokio::time::timeout(Duration::from_secs(20), receiver.1).await;
    lock_unpoisoned(&host.inner).pending.remove(&receiver.0);
    let response = response
        .map_err(|_| "Desktop window did not answer")?
        .map_err(|_| "Desktop window closed")?;
    if response["ok"] == true {
        Ok(response["result"].clone())
    } else {
        Err(response["error"]
            .as_str()
            .unwrap_or("Desktop request failed")
            .into())
    }
}

fn is_attachment_method(method: &str) -> bool {
    matches!(
        method,
        "attachments.begin"
            | "attachments.chunk"
            | "attachments.status"
            | "attachments.commit"
            | "attachments.abort"
    )
}

fn verified_relay_sender_id(inner: &Inner, params: &Value) -> Result<String, String> {
    let active_room = inner
        .relay_room_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .or({
            if inner.config.relay_room_id.is_empty() {
                None
            } else {
                Some(inner.config.relay_room_id.as_str())
            }
        });
    let room_id = params["_relayRoomId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("[UNSUPPORTED] Missing authenticated relay room identity.")?;
    if !inner.config.relay_enabled || active_room != Some(room_id) {
        return Err("[UNSUPPORTED] Relay room mismatch.".into());
    }
    params["_relaySenderId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .map(str::to_string)
        .ok_or_else(|| "[UNSUPPORTED] Missing authenticated relay device identity.".into())
}

fn strip_relay_internal_fields(params: &mut Value) {
    if let Some(map) = params.as_object_mut() {
        map.retain(|key, _| !key.starts_with("_relay"));
    }
}

/// Consumes committed chunked upload IDs bound to `owner_device_id`, streams
/// them into permanent desktop attachment staging, deletes temp upload files
/// unconditionally on success or failure, and replaces `attachmentIds` with
/// path-based attachment descriptors for the WebView.
async fn resolve_and_stage_attachment_ids(
    host: &MobileHost,
    owner_device_id: &str,
    params: &mut Value,
) -> Result<(), String> {
    let raw_ids = params
        .get("attachmentIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "[BAD_INDEX] attachmentIds must be an array.".to_string())?;
    if params
        .get("attachments")
        .and_then(Value::as_array)
        .is_some_and(|arr| !arr.is_empty())
    {
        return Err("[BAD_INDEX] Cannot mix inline attachments and attachmentIds.".into());
    }
    let mut ids = Vec::with_capacity(raw_ids.len());
    for entry in raw_ids {
        let id = entry
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "[BAD_INDEX] Invalid attachment ID.".to_string())?;
        ids.push(id.to_string());
    }
    if ids.is_empty() {
        if let Some(map) = params.as_object_mut() {
            map.remove("attachmentIds");
        }
        return Ok(());
    }

    let uploads = Arc::clone(&host.uploads);
    let owner = owner_device_id.to_string();
    let staged_refs =
        tauri::async_runtime::spawn_blocking(move || -> Result<Vec<Value>, String> {
            let consumed = {
                let mut mgr = lock_unpoisoned(&uploads);
                mgr.consume_committed(&owner, &ids).map_err(String::from)?
            };
            let mut staged_paths: Vec<String> = Vec::with_capacity(consumed.len());
            let mut descriptors: Vec<Value> = Vec::with_capacity(consumed.len());
            for item in &consumed {
                match crate::fs::stage_attachment_from_file_sync(&item.name, &item.temp_path) {
                    Ok(path) => {
                        descriptors.push(json!({
                            "name": item.name,
                            "mimeType": item.mime_type,
                            "path": path,
                            "size": item.size,
                        }));
                        staged_paths.push(path);
                    }
                    Err(err) => {
                        for created in staged_paths {
                            let _ = std::fs::remove_file(created);
                        }
                        // `consumed` drops here and removes every temp upload file.
                        return Err(format!("[INTERNAL] {err}"));
                    }
                }
            }
            // `consumed` drops here and deletes every temp upload file.
            Ok(descriptors)
        })
        .await
        .map_err(|e| format!("[INTERNAL] {e}"))??;

    if let Some(map) = params.as_object_mut() {
        map.remove("attachmentIds");
        map.insert("attachments".to_string(), json!(staged_refs));
    }
    Ok(())
}

async fn dispatch_attachment_method(
    host: &MobileHost,
    owner_device_id: String,
    method: String,
    params: Value,
) -> Result<Value, String> {
    let uploads = Arc::clone(&host.uploads);
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let mut mgr = lock_unpoisoned(&uploads);
        let upload_id = params["uploadId"].as_str().unwrap_or("");
        match method.as_str() {
            "attachments.begin" => {
                let name = params["name"].as_str().unwrap_or("attachment");
                let mime = params["mime"]
                    .as_str()
                    .or_else(|| params["mimeType"].as_str())
                    .unwrap_or("application/octet-stream");
                let total_bytes = params["totalBytes"]
                    .as_u64()
                    .ok_or_else(|| "[BAD_INDEX] Missing or invalid totalBytes.".to_string())?;
                let chunk_size = params["chunkSize"].as_u64().unwrap_or(0);
                let chunk_count = params["chunkCount"].as_u64().unwrap_or(0) as u32;
                let sha256 = params["sha256"].as_str().map(str::to_string);
                let ack = mgr
                    .begin(
                        &owner_device_id,
                        upload_id,
                        name,
                        mime,
                        total_bytes,
                        chunk_size,
                        chunk_count,
                        sha256,
                    )
                    .map_err(String::from)?;
                serde_json::to_value(ack).map_err(|e| format!("[INTERNAL] {e}"))
            }
            "attachments.chunk" => {
                let index = params["index"]
                    .as_u64()
                    .and_then(|v| u32::try_from(v).ok())
                    .ok_or_else(|| "[BAD_INDEX] Missing or invalid chunk index.".to_string())?;
                let data_base64 = params["dataBase64"]
                    .as_str()
                    .ok_or_else(|| "[BAD_INDEX] Missing or invalid dataBase64.".to_string())?;
                let ack = mgr
                    .write_chunk(&owner_device_id, upload_id, index, data_base64)
                    .map_err(String::from)?;
                serde_json::to_value(ack).map_err(|e| format!("[INTERNAL] {e}"))
            }
            "attachments.status" => {
                let status = mgr
                    .status(&owner_device_id, upload_id)
                    .map_err(String::from)?;
                serde_json::to_value(status).map_err(|e| format!("[INTERNAL] {e}"))
            }
            "attachments.commit" => {
                let committed = mgr
                    .commit(&owner_device_id, upload_id)
                    .map_err(String::from)?;
                serde_json::to_value(committed).map_err(|e| format!("[INTERNAL] {e}"))
            }
            "attachments.abort" => {
                let aborted = mgr
                    .abort(&owner_device_id, upload_id)
                    .map_err(String::from)?;
                serde_json::to_value(aborted).map_err(|e| format!("[INTERNAL] {e}"))
            }
            _ => Err("[UNSUPPORTED] Unsupported attachment method.".into()),
        }
    })
    .await
    .map_err(|e| format!("[INTERNAL] {e}"))?
}

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) fn router_config(host: &MobileHost) -> bool {
    let inner = lock_unpoisoned(&host.inner);
    inner.config.enabled && inner.config.open_router && inner.endpoint.is_some()
}
pub(super) fn router_result(host: &MobileHost, address: Option<Address>, status: String) {
    let mut inner = lock_unpoisoned(&host.inner);
    inner.router_address = address;
    inner.router_status = status;
}
pub(super) fn router_claim(host: &MobileHost) -> bool {
    let mut inner = lock_unpoisoned(&host.inner);
    if inner.router_started {
        false
    } else {
        inner.router_started = true;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_supports_old_and_new_agent_keys() {
        let published = serde_json::json!({
            "projects": [],
            "monos": [{"id": "p1", "name": "Pulse"}],
            "sessions": []
        });
        assert!(valid_catalog(&published));
        let merged = normalized_catalog(published);
        assert_eq!(
            merged["pulses"],
            serde_json::json!([{"id": "p1", "name": "Pulse"}])
        );
        assert!(merged.get("monos").is_none());
        let moved = serde_json::json!({
            "projects": [],
            "pulses": [{"id": "p2", "name": "Pulse"}],
            "sessions": []
        });
        assert!(valid_catalog(&moved));
        assert_eq!(normalized_catalog(moved)["pulses"][0]["id"], "p2");
    }
    #[test]
    fn mono_requests_resolve_agents_published_under_pulses() {
        let catalogs =
            HashMap::from([("main".into(), json!({"pulses":[{"id":"m"}],"sessions":[]}))]);
        assert_eq!(
            pick_owner(&catalogs, "mono.profile", "mono:m").as_deref(),
            Some("main")
        );
    }
    #[test]
    fn approval_responses_are_allowed_from_the_phone() {
        assert!(ALLOWED_MOBILE_APP_METHODS.contains(&"session.respondApproval"));
        assert!(ALLOWED_MOBILE_APP_METHODS.contains(&"session.answerQuestion"));
    }
    #[test]
    fn approval_notifications_require_a_complete_payload() {
        let valid = json!({
            "categoryId": "approval",
            "sessionId": "s-1",
            "conversationId": "s-1",
            "requestId": 7,
            "taskId": "tool-1",
            "command": "npm test",
            "expiresAt": 1_700_000_000_000_i64,
        });
        assert!(validate_approval_notification(&valid).is_ok());
        assert!(validate_approval_notification(&json!({"monoId": "m"})).is_ok());
        assert!(validate_approval_notification(&json!({"categoryId": "agentInput"})).is_ok());
        for field in ["sessionId", "conversationId", "taskId", "command"] {
            let mut missing = valid.clone();
            missing.as_object_mut().unwrap().remove(field);
            assert!(
                validate_approval_notification(&missing).is_err(),
                "missing {field} should fail"
            );
            let mut empty = valid.clone();
            empty[field] = json!("   ");
            assert!(
                validate_approval_notification(&empty).is_err(),
                "empty {field} should fail"
            );
        }
        let mut bad_expiry = valid.clone();
        bad_expiry["expiresAt"] = json!(0);
        assert!(validate_approval_notification(&bad_expiry).is_err());
        bad_expiry["expiresAt"] = json!("tomorrow");
        assert!(validate_approval_notification(&bad_expiry).is_err());
        let mut bad_request = valid.clone();
        bad_request["requestId"] = json!("7");
        assert!(validate_approval_notification(&bad_request).is_err());
        bad_request["requestId"] = json!(7.5);
        assert!(validate_approval_notification(&bad_request).is_err());
    }
    #[test]
    fn commands_prefer_the_live_busy_owner_and_choose_stably_between_idle_windows() {
        let catalogs = HashMap::from([
            (
                "main".into(),
                json!({"sessions":[{"id":"s","live":false}],"projects":[{"id":"p"}]}),
            ),
            (
                "workspace-1".into(),
                json!({"sessions":[{"id":"s","live":true,"busy":true}],"projects":[{"id":"p"}]}),
            ),
        ]);
        assert_eq!(
            pick_owner(&catalogs, "conversation.send", "s").as_deref(),
            Some("workspace-1")
        );
        assert_eq!(
            pick_owner(&catalogs, "session.start", "p").as_deref(),
            Some("main")
        );
        assert!(pick_owner(&catalogs, "conversation.read", "missing").is_none());
    }
    #[test]
    fn the_poll_carries_recent_sessions_and_pages_serve_the_rest() {
        let sessions: Vec<Value> = (0..30)
            .map(|i| json!({"id":format!("s{i}"),"projectId":"p","title":format!("Task {i}"),"busy":i == 25}))
            .chain([json!({"id":"m","projectId":"p","monoId":"mono"})])
            .collect();
        let sessions = json!(sessions);
        let recent = recent_sessions(&sessions);
        assert_eq!(recent.len(), RECENT_SESSIONS + 2);
        assert!(recent.iter().any(|s| s["id"] == "s25"));

        let page = session_page(&sessions, &json!({"projectId":"p","offset":28,"limit":10}));
        assert_eq!(page["sessions"].as_array().unwrap().len(), 3);
        assert_eq!(page["hasMore"], false);
        let page = session_page(&sessions, &json!({"projectId":"p","limit":2}));
        assert_eq!(page["hasMore"], true);
        let found = session_page(&sessions, &json!({"projectId":"p","query":"task 2"}));
        assert_eq!(found["sessions"].as_array().unwrap().len(), 11);
        let filtered: Vec<Value> = [
            json!({"id":"a","projectId":"p","harness":"claude","updatedAt":200}),
            json!({"id":"b","projectId":"p","harness":"codex","updatedAt":300}),
            json!({"id":"c","projectId":"p","harness":"claude","updatedAt":100}),
        ]
        .into();
        let filtered = json!(filtered);
        let ids = |params: Value| -> Vec<String> {
            session_page(&filtered, &params)["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s["id"].as_str().unwrap().to_string())
                .collect()
        };
        assert_eq!(ids(json!({"projectId":"p","since":150})), ["a", "b"]);
        assert_eq!(
            ids(json!({"projectId":"p","hiddenHarnesses":["codex"]})),
            ["a", "c"]
        );
        assert!(
            session_page(&sessions, &json!({"projectId":"q"}))["sessions"]
                .as_array()
                .unwrap()
                .is_empty()
        );
    }
    #[test]
    fn session_commands_have_stable_device_scoped_ids_across_restarts() {
        let id = session_id("device-a:request-a");
        assert_eq!(id, session_id("device-a:request-a"));
        assert_ne!(id, session_id("device-b:request-a"));
        assert!(uuid::Uuid::parse_str(&id).is_ok());
    }
    fn fixture() -> (MobileHost, Identity, Identity) {
        let join = Identity::generate().unwrap();
        let phone = Identity::generate().unwrap();
        let key = join.fingerprint().unwrap();
        let gate = Gate::default();
        gate.allow(key.clone(), Some(now() + 900));
        let path = std::env::temp_dir()
            .join(format!("monocode-mobile-test-{}", uuid::Uuid::new_v4()))
            .join("settings.json");
        let mut invitations = HashMap::new();
        invitations.insert(
            key,
            Invitation {
                expires: now() + 900,
            },
        );
        let host = MobileHost {
            gate,
            path,
            uploads: Arc::new(Mutex::new(UploadManager::new(
                std::env::temp_dir()
                    .join(format!("pulsecode-test-uploads-{}", uuid::Uuid::new_v4())),
                UploadConfig::default(),
            ))),
            inner: Arc::new(Mutex::new(Inner {
                config: Config {
                    enabled: true,
                    ..Config::default()
                },
                identity: Some(Identity::generate().unwrap()),
                endpoint: None,
                invitations,
                catalogs: HashMap::new(),
                pending: HashMap::new(),
                watches: HashMap::new(),
                router_address: None,
                router_status: "Off".into(),
                router_started: false,
                relay_room_id: None,
                relay_secret: None,
                relay_pairing_uri: None,
                web_port: None,
                bridge_shutdown_tx: None,
            })),
        };
        (host, join, phone)
    }
    #[test]
    fn invitation_is_consumed_once_and_only_public_device_metadata_is_persisted() {
        let (host, join, phone) = fixture();
        let key = join.fingerprint().unwrap();
        let params = json!({"certificate":phone.certificate,"proof":phone.proof(&key).unwrap(),"name":"iPhone"});
        let mut inner = host.inner.lock().unwrap();
        let result = enroll(&host, &mut inner, &key, &params).unwrap();
        assert!(result["deviceId"].is_string());
        assert!(!host.gate.admits(&key));
        assert!(host.gate.admits(&phone.fingerprint().unwrap()));
        assert!(enroll(&host, &mut inner, &key, &params).is_err());
        let saved = std::fs::read_to_string(&host.path).unwrap();
        assert!(!saved.contains("privateKey") && !saved.contains(&phone.private_key));
        assert_eq!(inner.config.devices.len(), 1);
        std::fs::remove_dir_all(host.path.parent().unwrap()).unwrap();
    }
    #[test]
    fn invalid_proof_or_expiration_does_not_consume_an_invitation_or_enroll_a_device() {
        let (host, join, phone) = fixture();
        let key = join.fingerprint().unwrap();
        let mut inner = host.inner.lock().unwrap();
        let params = json!({"certificate":phone.certificate,"proof":phone.proof("different-invitation").unwrap()});
        assert!(enroll(&host, &mut inner, &key, &params).is_err());
        assert!(inner.config.devices.is_empty() && inner.invitations.contains_key(&key));
        inner.invitations.get_mut(&key).unwrap().expires = now() - 1;
        let params = json!({"certificate":phone.certificate,"proof":phone.proof(&key).unwrap()});
        assert!(enroll(&host, &mut inner, &key, &params).is_err());
        assert!(inner.config.devices.is_empty() && !host.path.exists());
    }
    #[test]
    fn push_tokens_store_separately_for_quic_and_relay_and_prune_unregistered() {
        let (host, join, phone) = fixture();
        let key = join.fingerprint().unwrap();
        let mut inner = host.inner.lock().unwrap();
        inner.config.enabled = true;
        inner.config.relay_enabled = true;
        inner.config.relay_room_id = "mc-room-1".into();
        inner.relay_room_id = Some("mc-room-1".into());
        let params = json!({"certificate":phone.certificate,"proof":phone.proof(&key).unwrap(),"name":"Phone"});
        let enrolled = enroll(&host, &mut inner, &key, &params).unwrap();
        let device_id = enrolled["deviceId"].as_str().unwrap().to_string();

        apply_device_push(
            &host,
            &mut inner,
            &device_id,
            &json!({"token":"ExponentPushToken[quic-1]","disabled":["agentFinished"]}),
        )
        .unwrap();
        assert!(apply_relay_push(
            &host,
            &mut inner,
            &json!({"token":"ExponentPushToken[bad]"}),
        )
        .is_err());
        apply_relay_push(
            &host,
            &mut inner,
            &json!({
                "token":"ExponentPushToken[relay-1]",
                "disabled":["monoMessages"],
                "_relaySenderId":"relay-abc",
                "_relayRoomId":"mc-room-1"
            }),
        )
        .unwrap();

        assert_eq!(
            collect_push_tokens(&inner.config, "agentInput"),
            vec!["ExponentPushToken[quic-1]", "ExponentPushToken[relay-1]"]
        );
        assert_eq!(
            collect_push_tokens(&inner.config, "agentFinished"),
            vec!["ExponentPushToken[relay-1]"]
        );
        assert_eq!(
            collect_push_tokens(&inner.config, "pulseMessages"),
            vec!["ExponentPushToken[quic-1]"]
        );
        drop(inner);

        forget_push_tokens(&host, &["ExponentPushToken[relay-1]".into()]).unwrap();
        let inner = host.inner.lock().unwrap();
        assert_eq!(
            collect_push_tokens(&inner.config, "agentInput"),
            vec!["ExponentPushToken[quic-1]"]
        );
        let _ = std::fs::remove_dir_all(host.path.parent().unwrap());
    }
}
