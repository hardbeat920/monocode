//! Dual-lifetime launcher and status bridge for `pulsecode-daemon` (legacy
//! `monocode-daemon`), plus SSH remote daemon attachment.
use pulsecode_daemon::remote::path_map::{
    resolve_mapped_path, PathMapDirection, WorkspacePathMapping,
};
use pulsecode_daemon::remote::{validate_target, SshTarget, SshTunnel as Tunnel};
use pulsecode_daemon::{
    read_live_daemon_lock, remove_daemon_lock, start_daemon, write_daemon_lock, DaemonConfig,
    DaemonLockInfo, DaemonState, RunningDaemon,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DaemonPrefs {
    service_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStatus {
    pub connected: bool,
    pub ws_url: Option<String>,
    pub token: Option<String>,
    pub pid: Option<u32>,
    pub service_mode: bool,
    pub external_process: bool,
}

enum DaemonBackend {
    None,
    Attached,
    Child(Child),
    InProcess {
        daemon: RunningDaemon,
        data_dir: PathBuf,
    },
}

struct Inner {
    status: DaemonStatus,
    backend: DaemonBackend,
    data_dir: Option<PathBuf>,
}

struct RemoteTunnelEntry {
    target: String,
    ssh_port: Option<u16>,
    remote_port: u16,
    local_port: u16,
    ws_url: String,
    mappings: Vec<WorkspacePathMapping>,
    _tunnel: Tunnel,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDaemonSummary {
    pub id: String,
    pub target: String,
    pub ssh_port: Option<u16>,
    pub remote_port: u16,
    pub local_port: u16,
    pub ws_url: String,
    pub mappings: Vec<WorkspacePathMapping>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDaemonInfo {
    pub id: String,
    pub target: String,
    pub ssh_port: Option<u16>,
    pub remote_port: u16,
    pub local_port: u16,
    pub ws_url: String,
    pub token: String,
    pub mappings: Vec<WorkspacePathMapping>,
}

pub struct DaemonHost {
    inner: Mutex<Inner>,
    remote_tunnels: Mutex<HashMap<String, RemoteTunnelEntry>>,
}

impl DaemonHost {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                status: DaemonStatus {
                    connected: false,
                    ws_url: None,
                    token: None,
                    pid: None,
                    service_mode: false,
                    external_process: false,
                },
                backend: DaemonBackend::None,
                data_dir: None,
            }),
            remote_tunnels: Mutex::new(HashMap::new()),
        }
    }
}

fn prefs_path(data_dir: &Path) -> PathBuf {
    data_dir.join("daemon_prefs.json")
}

fn read_service_mode(data_dir: &Path) -> bool {
    std::fs::read_to_string(prefs_path(data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<DaemonPrefs>(&raw).ok())
        .map(|prefs| prefs.service_mode)
        .unwrap_or(false)
}

fn write_service_mode(data_dir: &Path, enabled: bool) -> Result<(), String> {
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let body = serde_json::to_string_pretty(&DaemonPrefs {
        service_mode: enabled,
    })
    .map_err(|e| e.to_string())?;
    std::fs::write(prefs_path(data_dir), body).map_err(|e| e.to_string())
}

fn sibling_daemon_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    ["pulsecode-daemon", "monocode-daemon"]
        .into_iter()
        .find_map(|name| {
            let filename = if cfg!(windows) {
                format!("{name}.exe")
            } else {
                name.to_string()
            };
            let candidate = dir.join(filename);
            candidate.is_file().then_some(candidate)
        })
}

fn resolve_companion_dist() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("companion-dist"));
            candidates.push(dir.join("resources").join("companion-dist"));
            if let Some(contents) = dir.parent() {
                candidates.push(contents.join("Resources").join("companion-dist"));
            }
        }
    }
    // A release binary must not carry the maintainer's checkout path.
    #[cfg(debug_assertions)]
    {
        if let Some(manifest_dir) = option_env!("CARGO_MANIFEST_DIR") {
            candidates.push(
                Path::new(manifest_dir)
                    .parent()
                    .map(|p| p.join("mobile").join("dist"))
                    .unwrap_or_else(|| PathBuf::from(manifest_dir)),
            );
        }
    }
    candidates
        .into_iter()
        .find(|dir| dir.join("index.html").is_file())
}

fn read_web_companion_enabled(data_dir: &Path) -> bool {
    std::fs::read_to_string(data_dir.join("mobile-access.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.get("webCompanionEnabled").and_then(Value::as_bool))
        .unwrap_or(false)
}

fn spawn_external_daemon(
    bin: &Path,
    data_dir: &Path,
    service_mode: bool,
) -> Result<(Child, DaemonStatus), String> {
    let token = uuid::Uuid::new_v4().to_string();
    let web_enabled = read_web_companion_enabled(data_dir);
    let mut cmd = Command::new(bin);
    cmd.arg("--data-dir")
        .arg(data_dir)
        .arg("--token")
        .arg(&token)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .stdin(Stdio::null());
    if let Some(dist) = resolve_companion_dist() {
        cmd.arg("--companion-dist")
            .arg(dist)
            .arg("--web-bind")
            .arg("0.0.0.0:0");
        if !web_enabled {
            cmd.arg("--no-web-autostart");
        }
    }
    if service_mode {
        cmd.arg("--service");
    } else {
        cmd.arg("--gui-pid").arg(std::process::id().to_string());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn PulseCode daemon: {e}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "PulseCode daemon stdout unavailable".to_string())?;
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let n = reader
        .read_line(&mut line)
        .map_err(|e| format!("Failed to read PulseCode daemon ready line: {e}"))?;
    if n == 0 {
        let _ = child.kill();
        return Err("PulseCode daemon exited before becoming ready".into());
    }
    let ready: Value = serde_json::from_str(line.trim())
        .map_err(|e| format!("Invalid PulseCode daemon ready JSON: {e}"))?;
    let ws_url = ready
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| "Missing ws url in PulseCode daemon ready output".to_string())?
        .to_string();
    let pid = ready
        .get("pid")
        .and_then(Value::as_u64)
        .map(|p| p as u32)
        .unwrap_or_else(|| child.id());

    Ok((
        child,
        DaemonStatus {
            connected: true,
            ws_url: Some(ws_url),
            token: Some(token),
            pid: Some(pid),
            service_mode,
            external_process: true,
        },
    ))
}

fn start_in_process_daemon(
    data_dir: &Path,
    service_mode: bool,
) -> Result<(RunningDaemon, DaemonStatus), String> {
    let token = uuid::Uuid::new_v4().to_string();
    let companion_dist = resolve_companion_dist();
    let web_auto_start = read_web_companion_enabled(data_dir);
    let config = DaemonConfig {
        data_dir: data_dir.to_path_buf(),
        auth_token: token.clone(),
        gui_pid: None,
        service_mode,
        companion_dist,
        web_bind: "0.0.0.0:0".to_string(),
        web_auto_start,
        ..Default::default()
    };
    let state = Arc::new(DaemonState::open(config)?);
    let running = tauri::async_runtime::block_on(start_daemon(state))?;
    let ws_url = running.ws_url();
    let pid = std::process::id();
    let _ = write_daemon_lock(
        data_dir,
        &DaemonLockInfo {
            pid,
            port: running.addr.port(),
            ws_url: ws_url.clone(),
            token: token.clone(),
            service_mode,
        },
    );
    Ok((
        running,
        DaemonStatus {
            connected: true,
            ws_url: Some(ws_url),
            token: Some(token),
            pid: Some(pid),
            service_mode,
            external_process: false,
        },
    ))
}

fn launch_for_dir(
    data_dir: &Path,
    service_mode: bool,
) -> Result<(DaemonBackend, DaemonStatus), String> {
    if let Some(lock) = read_live_daemon_lock(data_dir) {
        return Ok((
            DaemonBackend::Attached,
            DaemonStatus {
                connected: true,
                ws_url: Some(lock.ws_url),
                token: Some(lock.token),
                pid: Some(lock.pid),
                service_mode: lock.service_mode,
                external_process: true,
            },
        ));
    }
    if let Some(bin) = sibling_daemon_binary() {
        let (child, status) = spawn_external_daemon(&bin, data_dir, service_mode)?;
        return Ok((DaemonBackend::Child(child), status));
    }
    let (daemon, status) = start_in_process_daemon(data_dir, service_mode)?;
    Ok((
        DaemonBackend::InProcess {
            daemon,
            data_dir: data_dir.to_path_buf(),
        },
        status,
    ))
}

pub fn init(app: &AppHandle) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let service_mode = read_service_mode(&data_dir);
    let (backend, status) = launch_for_dir(&data_dir, service_mode)?;
    let host = app.state::<DaemonHost>();
    let mut guard = host.inner.lock().map_err(|_| "Daemon host lock poisoned")?;
    guard.data_dir = Some(data_dir);
    guard.backend = backend;
    guard.status = status;
    Ok(())
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn ensure_running(app: &AppHandle) -> Result<(), String> {
    let connected = app
        .try_state::<DaemonHost>()
        .and_then(|host| host.inner.lock().ok().map(|g| g.status.connected))
        .unwrap_or(false);
    if !connected {
        init(app)?;
    }
    Ok(())
}

pub fn shutdown(app: &AppHandle) {
    let Some(host) = app.try_state::<DaemonHost>() else {
        return;
    };
    if let Ok(mut tunnels) = host.remote_tunnels.lock() {
        tunnels.clear();
    }
    let Ok(mut guard) = host.inner.lock() else {
        return;
    };
    let keep_alive = guard.status.service_mode && guard.status.external_process;
    if keep_alive {
        return;
    }
    let backend = std::mem::replace(&mut guard.backend, DaemonBackend::None);
    match backend {
        DaemonBackend::None | DaemonBackend::Attached => {}
        DaemonBackend::Child(mut child) => {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(dir) = guard.data_dir.as_deref() {
                remove_daemon_lock(dir);
            }
        }
        DaemonBackend::InProcess { daemon, data_dir } => {
            remove_daemon_lock(&data_dir);
            tauri::async_runtime::block_on(daemon.shutdown());
        }
    }
    guard.status.connected = false;
}

#[tauri::command]
pub fn daemon_status(host: State<'_, DaemonHost>) -> Result<DaemonStatus, String> {
    let guard = host.inner.lock().map_err(|_| "Daemon host lock poisoned")?;
    Ok(guard.status.clone())
}

pub(crate) fn active_credentials(app: &AppHandle) -> Option<(String, String)> {
    let host = app.try_state::<DaemonHost>()?;
    let guard = host.inner.lock().ok()?;
    if !guard.status.connected {
        return None;
    }
    Some((guard.status.ws_url.clone()?, guard.status.token.clone()?))
}

#[tauri::command]
pub fn daemon_set_service_mode(
    host: State<'_, DaemonHost>,
    enabled: bool,
) -> Result<DaemonStatus, String> {
    let mut guard = host.inner.lock().map_err(|_| "Daemon host lock poisoned")?;
    let data_dir = guard
        .data_dir
        .clone()
        .ok_or_else(|| "Daemon host not initialized".to_string())?;
    write_service_mode(&data_dir, enabled)?;
    guard.status.service_mode = enabled;
    Ok(guard.status.clone())
}

#[tauri::command]
pub fn daemon_stop(host: State<'_, DaemonHost>) -> Result<(), String> {
    let mut guard = host.inner.lock().map_err(|_| "Daemon host lock poisoned")?;
    let backend = std::mem::replace(&mut guard.backend, DaemonBackend::None);
    match backend {
        DaemonBackend::None | DaemonBackend::Attached => {}
        DaemonBackend::Child(mut child) => {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(dir) = guard.data_dir.as_deref() {
                remove_daemon_lock(dir);
            }
        }
        DaemonBackend::InProcess { daemon, data_dir } => {
            remove_daemon_lock(&data_dir);
            tauri::async_runtime::block_on(daemon.shutdown());
        }
    }
    guard.status.connected = false;
    guard.status.ws_url = None;
    guard.status.token = None;
    guard.status.pid = None;
    Ok(())
}

#[tauri::command(async)]
pub fn daemon_remote_attach(
    host: State<'_, DaemonHost>,
    target: String,
    ssh_port: Option<u16>,
    remote_port: u16,
    token: String,
    mappings: Option<Vec<WorkspacePathMapping>>,
) -> Result<RemoteDaemonInfo, String> {
    if remote_port == 0 {
        return Err("Remote daemon port must be non-zero".into());
    }
    if token.trim().is_empty() {
        return Err("Remote daemon auth token is required".into());
    }
    let validated_target = validate_target(&target, ssh_port)?;
    let ssh_target = SshTarget {
        target: validated_target.clone(),
        port: ssh_port,
        remote_port,
    };
    let tunnel = Tunnel::connect(&ssh_target)?;
    let local_port = tunnel.port;
    let ws_url = format!("ws://127.0.0.1:{local_port}");
    let id = format!("remote-{}", Uuid::new_v4());
    let mappings = mappings.unwrap_or_default();

    let entry = RemoteTunnelEntry {
        target: validated_target.clone(),
        ssh_port,
        remote_port,
        local_port,
        ws_url: ws_url.clone(),
        mappings: mappings.clone(),
        _tunnel: tunnel,
    };
    host.remote_tunnels
        .lock()
        .map_err(|_| "Remote daemon tunnel store locked")?
        .insert(id.clone(), entry);

    Ok(RemoteDaemonInfo {
        id,
        target: validated_target,
        ssh_port,
        remote_port,
        local_port,
        ws_url,
        token,
        mappings,
    })
}

#[tauri::command]
pub fn daemon_remote_list(host: State<'_, DaemonHost>) -> Result<Vec<RemoteDaemonSummary>, String> {
    let tunnels = host
        .remote_tunnels
        .lock()
        .map_err(|_| "Remote daemon tunnel store locked")?;
    Ok(tunnels
        .iter()
        .map(|(id, entry)| RemoteDaemonSummary {
            id: id.clone(),
            target: entry.target.clone(),
            ssh_port: entry.ssh_port,
            remote_port: entry.remote_port,
            local_port: entry.local_port,
            ws_url: entry.ws_url.clone(),
            mappings: entry.mappings.clone(),
        })
        .collect())
}

#[tauri::command]
pub fn daemon_remote_detach(host: State<'_, DaemonHost>, id: String) -> Result<bool, String> {
    let removed = host
        .remote_tunnels
        .lock()
        .map_err(|_| "Remote daemon tunnel store locked")?
        .remove(&id)
        .is_some();
    Ok(removed)
}

#[tauri::command]
pub fn daemon_remote_map_path(
    host: State<'_, DaemonHost>,
    id: String,
    path: String,
    direction: PathMapDirection,
) -> Result<String, String> {
    let tunnels = host
        .remote_tunnels
        .lock()
        .map_err(|_| "Remote daemon tunnel store locked")?;
    let entry = tunnels
        .get(&id)
        .ok_or_else(|| format!("Unknown remote daemon attachment: {id}"))?;
    resolve_mapped_path(&entry.mappings, &path, direction)
}
