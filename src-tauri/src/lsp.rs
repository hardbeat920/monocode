use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LspServerKind {
    Typescript,
    Rust,
    Python,
}

impl LspServerKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Typescript => "typescript",
            Self::Rust => "rust",
            Self::Python => "python",
        }
    }

    pub fn from_language_id(language_id: &str) -> Option<Self> {
        match language_id.trim().to_ascii_lowercase().as_str() {
            "typescript" | "typescriptreact" | "javascript" | "javascriptreact" | "ts" | "tsx"
            | "js" | "jsx" | "mjs" | "cjs" => Some(Self::Typescript),
            "rust" | "rs" => Some(Self::Rust),
            "python" | "py" => Some(Self::Python),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnostic {
    pub path: String,
    pub start_line: u32,
    pub start_col: u32,
    pub end_line: u32,
    pub end_col: u32,
    pub severity: String,
    pub code: Option<String>,
    pub source: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnosticsEvent {
    pub workspace_root: String,
    pub path: String,
    pub diagnostics: Vec<LspDiagnostic>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspServerStatus {
    pub kind: LspServerKind,
    pub state: String,
    pub binary_path: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspWorkspaceCheckResult {
    pub workspace_root: String,
    pub diagnostics: Vec<LspDiagnostic>,
    pub statuses: Vec<LspServerStatus>,
    pub checked_sources: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LspSyncKind {
    Open,
    Change,
    Save,
    Close,
}

pub fn normalize_path_key(raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    let stripped = trimmed.trim_end_matches('/');
    let mut chars = stripped.chars();
    if let (Some(first), Some(':')) = (chars.next(), chars.next()) {
        if first.is_ascii_alphabetic() {
            return format!("{}{}", first.to_ascii_lowercase(), &stripped[1..]);
        }
    }
    if stripped.is_empty() && trimmed.starts_with('/') {
        "/".to_string()
    } else {
        stripped.to_string()
    }
}

fn path_to_display_slash(raw: &str) -> String {
    raw.trim().replace('\\', "/")
}

pub fn path_to_file_uri(raw: &str) -> String {
    let slash = path_to_display_slash(raw);
    let encoded = slash
        .replace('%', "%25")
        .replace(' ', "%20")
        .replace('#', "%23")
        .replace('?', "%3F");
    if encoded.starts_with('/') {
        format!("file://{encoded}")
    } else {
        format!("file:///{encoded}")
    }
}

pub fn file_uri_to_path(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("file://")?;
    let without_host = if let Some(after_local) = rest.strip_prefix("localhost/") {
        format!("/{after_local}")
    } else {
        rest.to_string()
    };
    let decoded = percent_decode(&without_host);
    // On Windows file:///C:/... leaves a leading slash before drive letter
    let bytes = decoded.as_bytes();
    if bytes.len() >= 3 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
        Some(decoded[1..].to_string())
    } else {
        Some(decoded)
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn write_lsp_frame(
    writer: &mut impl Write,
    payload: &serde_json::Value,
) -> std::io::Result<()> {
    let body = serde_json::to_vec(payload)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
    write!(writer, "Content-Length: {}\r\n\r\n", body.len())?;
    writer.write_all(&body)?;
    writer.flush()
}

pub fn read_lsp_frame(reader: &mut impl BufRead) -> std::io::Result<Option<serde_json::Value>> {
    let mut content_length: Option<usize> = None;
    loop {
        let mut line = String::new();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            return Ok(None);
        }
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() {
            if content_length.is_some() {
                break;
            }
            continue;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            if name.trim().eq_ignore_ascii_case("Content-Length") {
                if let Ok(len) = value.trim().parse::<usize>() {
                    content_length = Some(len);
                }
            }
        }
    }
    let len = content_length.ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "missing Content-Length header",
        )
    })?;
    let mut buf = vec![0u8; len];
    reader.read_exact(&mut buf)?;
    let val = serde_json::from_slice(&buf)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
    Ok(Some(val))
}

struct PendingSync {
    uri: String,
    language_id: String,
    text: String,
    version: i32,
    kind: LspSyncKind,
}

struct LspClient {
    workspace_key: String,
    workspace_root: String,
    kind: LspServerKind,
    binary_path: String,
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    initialized: AtomicBool,
    alive: AtomicBool,
    pending_syncs: Mutex<Vec<PendingSync>>,
    open_uris: Mutex<HashSet<String>>,
    next_id: AtomicU64,
}

impl LspClient {
    fn spawn(
        app: AppHandle,
        host_inner: Arc<LspHostInner>,
        workspace_key: String,
        workspace_root: String,
        kind: LspServerKind,
        binary: PathBuf,
        args: &[&str],
    ) -> Result<Arc<Self>, String> {
        let mut cmd = Command::new(&binary);
        cmd.args(args)
            .current_dir(&workspace_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        crate::hide_window_console(&mut cmd);

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("Failed to start {}: {err}", binary.display()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "LSP child stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "LSP child stdout unavailable".to_string())?;

        let client = Arc::new(Self {
            workspace_key: workspace_key.clone(),
            workspace_root: workspace_root.clone(),
            kind,
            binary_path: binary.to_string_lossy().into_owned(),
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(Some(stdin)),
            initialized: AtomicBool::new(false),
            alive: AtomicBool::new(true),
            pending_syncs: Mutex::new(Vec::new()),
            open_uris: Mutex::new(HashSet::new()),
            next_id: AtomicU64::new(2),
        });

        let init_id = 1u64;
        let root_uri = path_to_file_uri(&workspace_root);
        let init_req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": init_id,
            "method": "initialize",
            "params": {
                "processId": std::process::id(),
                "rootUri": root_uri,
                "workspaceFolders": [{ "uri": path_to_file_uri(&workspace_root), "name": "workspace" }],
                "capabilities": {
                    "textDocument": {
                        "synchronization": {
                            "didSave": true,
                            "dynamicRegistration": false
                        },
                        "publishDiagnostics": {
                            "relatedInformation": false
                        }
                    }
                }
            }
        });
        client.send_json(&init_req)?;

        let reader_client = Arc::clone(&client);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            while reader_client.alive.load(Ordering::Relaxed) {
                match read_lsp_frame(&mut reader) {
                    Ok(Some(msg)) => {
                        reader_client.handle_incoming(&app, &host_inner, msg);
                    }
                    Ok(None) | Err(_) => break,
                }
            }
            reader_client.alive.store(false, Ordering::Relaxed);
            host_inner.mark_stopped(&workspace_key, kind);
        });

        Ok(client)
    }

    fn send_json(&self, payload: &serde_json::Value) -> Result<(), String> {
        let mut guard = self
            .stdin
            .lock()
            .map_err(|_| "stdin lock poisoned".to_string())?;
        let stdin = guard
            .as_mut()
            .ok_or_else(|| "LSP stdin already closed".to_string())?;
        write_lsp_frame(stdin, payload).map_err(|err| format!("LSP write failed: {err}"))
    }

    fn handle_incoming(&self, app: &AppHandle, host_inner: &LspHostInner, msg: serde_json::Value) {
        if msg.get("id").and_then(|v| v.as_u64()) == Some(1) {
            let _ = self.send_json(&serde_json::json!({
                "jsonrpc": "2.0",
                "method": "initialized",
                "params": {}
            }));
            self.initialized.store(true, Ordering::Release);
            host_inner.set_status(
                &self.workspace_key,
                LspServerStatus {
                    kind: self.kind,
                    state: "ready".to_string(),
                    binary_path: Some(self.binary_path.clone()),
                    message: None,
                },
            );
            let queued = {
                let mut guard = self.pending_syncs.lock().unwrap_or_else(|p| p.into_inner());
                std::mem::take(&mut *guard)
            };
            for item in queued {
                let _ = self.dispatch_sync_immediate(
                    &item.uri,
                    &item.language_id,
                    &item.text,
                    item.version,
                    item.kind,
                );
            }
            return;
        }

        if msg.get("method").and_then(|v| v.as_str()) == Some("textDocument/publishDiagnostics") {
            if let Some(params) = msg.get("params") {
                self.handle_publish_diagnostics(app, host_inner, params);
            }
        }
    }

    fn handle_publish_diagnostics(
        &self,
        app: &AppHandle,
        host_inner: &LspHostInner,
        params: &serde_json::Value,
    ) {
        let Some(uri) = params.get("uri").and_then(|v| v.as_str()) else {
            return;
        };
        let Some(raw_path) = file_uri_to_path(uri) else {
            return;
        };
        let path_key = normalize_path_key(&raw_path);
        let diags_arr = params
            .get("diagnostics")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let parsed: Vec<LspDiagnostic> = diags_arr
            .iter()
            .filter_map(|item| {
                let range = item.get("range")?;
                let start = range.get("start")?;
                let end = range.get("end")?;
                let message = item.get("message")?.as_str()?.to_string();
                let severity_num = item.get("severity").and_then(|v| v.as_u64()).unwrap_or(1);
                let severity = match severity_num {
                    1 => "error",
                    2 => "warning",
                    3 => "info",
                    _ => "hint",
                }
                .to_string();
                let code = item.get("code").and_then(|v| {
                    v.as_str()
                        .map(|s| s.to_string())
                        .or_else(|| v.as_i64().map(|n| n.to_string()))
                });
                let source = item
                    .get("source")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .or_else(|| Some(self.kind.as_str().to_string()));
                Some(LspDiagnostic {
                    path: raw_path.clone(),
                    start_line: start.get("line").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                    start_col: start.get("character").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                    end_line: end.get("line").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                    end_col: end.get("character").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                    severity,
                    code,
                    source,
                    message,
                })
            })
            .collect();

        host_inner.update_file_diagnostics(&self.workspace_key, &path_key, parsed.clone());
        let _ = app.emit(
            "lsp:diagnostics",
            LspDiagnosticsEvent {
                workspace_root: self.workspace_root.clone(),
                path: raw_path,
                diagnostics: parsed,
            },
        );
    }

    fn sync_document(
        &self,
        uri: String,
        language_id: String,
        text: String,
        version: i32,
        kind: LspSyncKind,
    ) -> Result<(), String> {
        if !self.initialized.load(Ordering::Acquire) {
            let mut guard = self.pending_syncs.lock().unwrap_or_else(|p| p.into_inner());
            guard.push(PendingSync {
                uri,
                language_id,
                text,
                version,
                kind,
            });
            return Ok(());
        }
        self.dispatch_sync_immediate(&uri, &language_id, &text, version, kind)
    }

    fn dispatch_sync_immediate(
        &self,
        uri: &str,
        language_id: &str,
        text: &str,
        version: i32,
        kind: LspSyncKind,
    ) -> Result<(), String> {
        let mut open_uris = self.open_uris.lock().unwrap_or_else(|p| p.into_inner());
        match kind {
            LspSyncKind::Open => {
                if !open_uris.insert(uri.to_string()) {
                    return self.send_json(&serde_json::json!({
                        "jsonrpc": "2.0",
                        "method": "textDocument/didChange",
                        "params": {
                            "textDocument": { "uri": uri, "version": version },
                            "contentChanges": [{ "text": text }]
                        }
                    }));
                }
                self.send_json(&serde_json::json!({
                    "jsonrpc": "2.0",
                    "method": "textDocument/didOpen",
                    "params": {
                        "textDocument": {
                            "uri": uri,
                            "languageId": language_id,
                            "version": version,
                            "text": text
                        }
                    }
                }))
            }
            LspSyncKind::Change => {
                if !open_uris.contains(uri) {
                    open_uris.insert(uri.to_string());
                    return self.send_json(&serde_json::json!({
                        "jsonrpc": "2.0",
                        "method": "textDocument/didOpen",
                        "params": {
                            "textDocument": {
                                "uri": uri,
                                "languageId": language_id,
                                "version": version,
                                "text": text
                            }
                        }
                    }));
                }
                self.send_json(&serde_json::json!({
                    "jsonrpc": "2.0",
                    "method": "textDocument/didChange",
                    "params": {
                        "textDocument": { "uri": uri, "version": version },
                        "contentChanges": [{ "text": text }]
                    }
                }))
            }
            LspSyncKind::Save => {
                if !open_uris.contains(uri) {
                    open_uris.insert(uri.to_string());
                    let _ = self.send_json(&serde_json::json!({
                        "jsonrpc": "2.0",
                        "method": "textDocument/didOpen",
                        "params": {
                            "textDocument": {
                                "uri": uri,
                                "languageId": language_id,
                                "version": version,
                                "text": text
                            }
                        }
                    }));
                }
                self.send_json(&serde_json::json!({
                    "jsonrpc": "2.0",
                    "method": "textDocument/didSave",
                    "params": {
                        "textDocument": { "uri": uri },
                        "text": text
                    }
                }))
            }
            LspSyncKind::Close => {
                open_uris.remove(uri);
                self.send_json(&serde_json::json!({
                    "jsonrpc": "2.0",
                    "method": "textDocument/didClose",
                    "params": { "textDocument": { "uri": uri } }
                }))
            }
        }
    }

    fn stop(&self) {
        if !self.alive.swap(false, Ordering::AcqRel) {
            return;
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let _ = self.send_json(&serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "shutdown",
            "params": null
        }));
        let _ = self.send_json(&serde_json::json!({
            "jsonrpc": "2.0",
            "method": "exit",
            "params": null
        }));
        if let Ok(mut guard) = self.stdin.lock() {
            guard.take();
        }
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl Drop for LspClient {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Default)]
struct LspHostInner {
    clients: Mutex<HashMap<(String, LspServerKind), Arc<LspClient>>>,
    diagnostics: Mutex<HashMap<String, HashMap<String, Vec<LspDiagnostic>>>>,
    statuses: Mutex<HashMap<String, HashMap<LspServerKind, LspServerStatus>>>,
}

impl LspHostInner {
    fn set_status(&self, workspace_key: &str, status: LspServerStatus) {
        let mut guard = self.statuses.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .entry(workspace_key.to_string())
            .or_default()
            .insert(status.kind, status);
    }

    fn mark_stopped(&self, workspace_key: &str, kind: LspServerKind) {
        if let Ok(mut clients) = self.clients.lock() {
            clients.remove(&(workspace_key.to_string(), kind));
        }
        if let Ok(mut statuses) = self.statuses.lock() {
            if let Some(map) = statuses.get_mut(workspace_key) {
                if let Some(entry) = map.get_mut(&kind) {
                    if entry.state == "starting" || entry.state == "ready" {
                        entry.state = "stopped".to_string();
                    }
                }
            }
        }
    }

    fn update_file_diagnostics(
        &self,
        workspace_key: &str,
        path_key: &str,
        diags: Vec<LspDiagnostic>,
    ) {
        let mut guard = self.diagnostics.lock().unwrap_or_else(|p| p.into_inner());
        let ws = guard.entry(workspace_key.to_string()).or_default();
        if diags.is_empty() {
            ws.remove(path_key);
        } else {
            ws.insert(path_key.to_string(), diags);
        }
    }

    fn get_workspace_diagnostics(&self, workspace_key: &str) -> Vec<LspDiagnostic> {
        let guard = self.diagnostics.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .get(workspace_key)
            .map(|map| map.values().flat_map(|v| v.iter().cloned()).collect())
            .unwrap_or_default()
    }

    fn get_file_diagnostics(&self, workspace_key: &str, path_key: &str) -> Vec<LspDiagnostic> {
        let guard = self.diagnostics.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .get(workspace_key)
            .and_then(|map| map.get(path_key))
            .cloned()
            .unwrap_or_default()
    }

    fn open_file_keys(&self, workspace_key: &str) -> HashSet<String> {
        let clients: Vec<Arc<LspClient>> = {
            let guard = self.clients.lock().unwrap_or_else(|p| p.into_inner());
            guard
                .iter()
                .filter(|((ws, _), _)| ws == workspace_key)
                .map(|(_, c)| Arc::clone(c))
                .collect()
        };
        let mut keys = HashSet::new();
        for client in clients {
            let guard = client.open_uris.lock().unwrap_or_else(|p| p.into_inner());
            for uri in guard.iter() {
                if let Some(path) = file_uri_to_path(uri) {
                    keys.insert(normalize_path_key(&path));
                }
            }
        }
        keys
    }

    fn get_statuses(&self, workspace_key: &str) -> Vec<LspServerStatus> {
        let guard = self.statuses.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .get(workspace_key)
            .map(|map| map.values().cloned().collect())
            .unwrap_or_default()
    }

    fn stop_workspace(&self, workspace_key: &str) {
        let to_stop: Vec<Arc<LspClient>> = {
            let mut guard = self.clients.lock().unwrap_or_else(|p| p.into_inner());
            let keys: Vec<(String, LspServerKind)> = guard
                .keys()
                .filter(|(ws, _)| ws == workspace_key)
                .cloned()
                .collect();
            keys.into_iter().filter_map(|k| guard.remove(&k)).collect()
        };
        for client in to_stop {
            client.stop();
        }
    }

    fn stop_all(&self) {
        let to_stop: Vec<Arc<LspClient>> = {
            let mut guard = self.clients.lock().unwrap_or_else(|p| p.into_inner());
            guard.drain().map(|(_, v)| v).collect()
        };
        for client in to_stop {
            client.stop();
        }
    }
}

#[derive(Clone, Default)]
pub struct LspHost {
    inner: Arc<LspHostInner>,
}

impl LspHost {
    pub fn stop_all(&self) {
        self.inner.stop_all();
    }

    fn ensure_client(
        &self,
        app: &AppHandle,
        workspace_root: &str,
        kind: LspServerKind,
    ) -> Result<Arc<LspClient>, String> {
        let ws_key = normalize_path_key(workspace_root);
        {
            let guard = self.inner.clients.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(existing) = guard.get(&(ws_key.clone(), kind)) {
                if existing.alive.load(Ordering::Relaxed) {
                    return Ok(Arc::clone(existing));
                }
            }
        }

        let (binary, args): (PathBuf, &'static [&'static str]) =
            match resolve_lsp_binary(workspace_root, kind) {
                Some(found) => found,
                None => {
                    self.inner.set_status(
                        &ws_key,
                        LspServerStatus {
                            kind,
                            state: "unavailable".to_string(),
                            binary_path: None,
                            message: Some(format!("No {} language server found", kind.as_str())),
                        },
                    );
                    return Err(format!("{} language server not installed", kind.as_str()));
                }
            };

        self.inner.set_status(
            &ws_key,
            LspServerStatus {
                kind,
                state: "starting".to_string(),
                binary_path: Some(binary.to_string_lossy().into_owned()),
                message: None,
            },
        );

        let client = LspClient::spawn(
            app.clone(),
            Arc::clone(&self.inner),
            ws_key.clone(),
            workspace_root.to_string(),
            kind,
            binary,
            args,
        )?;
        let mut guard = self.inner.clients.lock().unwrap_or_else(|p| p.into_inner());
        guard.insert((ws_key, kind), Arc::clone(&client));
        Ok(client)
    }
}

impl Drop for LspHost {
    fn drop(&mut self) {
        if Arc::strong_count(&self.inner) == 1 {
            self.inner.stop_all();
        }
    }
}

fn resolve_lsp_binary(
    workspace_root: &str,
    kind: LspServerKind,
) -> Option<(PathBuf, &'static [&'static str])> {
    let ws = Path::new(workspace_root);
    match kind {
        LspServerKind::Typescript => {
            #[cfg(target_os = "windows")]
            let local = ws.join("node_modules/.bin/typescript-language-server.cmd");
            #[cfg(not(target_os = "windows"))]
            let local = ws.join("node_modules/.bin/typescript-language-server");
            if local.is_file() {
                return Some((local, &["--stdio"]));
            }
            crate::harness::resolve_gui_binary("typescript-language-server")
                .map(|b| (b, &["--stdio"][..]))
        }
        LspServerKind::Rust => {
            crate::harness::resolve_gui_binary("rust-analyzer").map(|b| (b, &[][..]))
        }
        LspServerKind::Python => {
            #[cfg(target_os = "windows")]
            let venv_pyright = ws.join(".venv/Scripts/pyright-langserver.exe");
            #[cfg(not(target_os = "windows"))]
            let venv_pyright = ws.join(".venv/bin/pyright-langserver");
            if venv_pyright.is_file() {
                return Some((venv_pyright, &["--stdio"]));
            }
            if let Some(pyright) = crate::harness::resolve_gui_binary("pyright-langserver") {
                return Some((pyright, &["--stdio"]));
            }
            crate::harness::resolve_gui_binary("pylsp").map(|b| (b, &[][..]))
        }
    }
}

fn resolve_tsc_binary(workspace_root: &str) -> Option<PathBuf> {
    let ws = Path::new(workspace_root);
    #[cfg(target_os = "windows")]
    let local = ws.join("node_modules/.bin/tsc.cmd");
    #[cfg(not(target_os = "windows"))]
    let local = ws.join("node_modules/.bin/tsc");
    if local.is_file() {
        return Some(local);
    }
    crate::harness::resolve_gui_binary("tsc")
}

pub fn parse_tsc_output(workspace_root: &str, output: &str) -> Vec<LspDiagnostic> {
    let ws_path = Path::new(workspace_root);
    let mut diagnostics = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim_end();
        // Pattern: path(line,col): error TSxxxx: message
        let Some(colon_idx) = trimmed.find("): ") else {
            continue;
        };
        let Some(open_paren) = trimmed[..colon_idx].rfind('(') else {
            continue;
        };
        let raw_file = trimmed[..open_paren].trim();
        let coords = &trimmed[open_paren + 1..colon_idx];
        let Some((line_str, col_str)) = coords.split_once(',') else {
            continue;
        };
        let (Ok(line_1), Ok(col_1)) = (
            line_str.trim().parse::<u32>(),
            col_str.trim().parse::<u32>(),
        ) else {
            continue;
        };
        let rest = &trimmed[colon_idx + 3..];
        let (severity, after_sev) = if let Some(s) = rest.strip_prefix("error ") {
            ("error", s)
        } else if let Some(s) = rest.strip_prefix("warning ") {
            ("warning", s)
        } else {
            continue;
        };
        let Some((code_part, msg_part)) = after_sev.split_once(':') else {
            continue;
        };
        let abs_path = {
            let p = Path::new(raw_file);
            if p.is_absolute() {
                path_to_display_slash(raw_file)
            } else {
                path_to_display_slash(&ws_path.join(p).to_string_lossy())
            }
        };
        diagnostics.push(LspDiagnostic {
            path: abs_path,
            start_line: line_1.saturating_sub(1),
            start_col: col_1.saturating_sub(1),
            end_line: line_1.saturating_sub(1),
            end_col: col_1.saturating_sub(1),
            severity: severity.to_string(),
            code: Some(code_part.trim().to_string()),
            source: Some("tsc".to_string()),
            message: msg_part.trim().to_string(),
        });
    }
    diagnostics
}

pub fn parse_cargo_check_json(workspace_root: &str, output: &str) -> Vec<LspDiagnostic> {
    let ws_path = Path::new(workspace_root);
    let mut diagnostics = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        if val.get("reason").and_then(|v| v.as_str()) != Some("compiler-message") {
            continue;
        }
        let Some(msg_obj) = val.get("message") else {
            continue;
        };
        let level = msg_obj
            .get("level")
            .and_then(|v| v.as_str())
            .unwrap_or("error");
        let severity = match level {
            "error" => "error",
            "warning" => "warning",
            "note" | "help" => "info",
            _ => continue,
        };
        let Some(message) = msg_obj.get("message").and_then(|v| v.as_str()) else {
            continue;
        };
        let code = msg_obj
            .get("code")
            .and_then(|c| c.get("code"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let Some(spans) = msg_obj.get("spans").and_then(|v| v.as_array()) else {
            continue;
        };
        let primary = spans
            .iter()
            .find(|s| s.get("is_primary").and_then(|v| v.as_bool()) == Some(true))
            .or_else(|| spans.first());
        let Some(span) = primary else {
            continue;
        };
        let Some(file_name) = span.get("file_name").and_then(|v| v.as_str()) else {
            continue;
        };
        let abs_path = {
            let p = Path::new(file_name);
            if p.is_absolute() {
                path_to_display_slash(file_name)
            } else {
                path_to_display_slash(&ws_path.join(p).to_string_lossy())
            }
        };
        let start_line = span
            .get("line_start")
            .and_then(|v| v.as_u64())
            .unwrap_or(1)
            .saturating_sub(1) as u32;
        let start_col = span
            .get("column_start")
            .and_then(|v| v.as_u64())
            .unwrap_or(1)
            .saturating_sub(1) as u32;
        let end_line = span
            .get("line_end")
            .and_then(|v| v.as_u64())
            .unwrap_or(1)
            .saturating_sub(1) as u32;
        let end_col = span
            .get("column_end")
            .and_then(|v| v.as_u64())
            .unwrap_or(1)
            .saturating_sub(1) as u32;

        diagnostics.push(LspDiagnostic {
            path: abs_path,
            start_line,
            start_col,
            end_line,
            end_col,
            severity: severity.to_string(),
            code,
            source: Some("cargo".to_string()),
            message: message.to_string(),
        });
    }
    diagnostics
}

pub fn merge_diagnostics(
    open_lsp_paths: &HashSet<String>,
    lsp_diags: Vec<LspDiagnostic>,
    cli_diags: Vec<LspDiagnostic>,
) -> Vec<LspDiagnostic> {
    let mut merged = Vec::new();
    let mut seen: HashSet<(String, u32, u32, String, String)> = HashSet::new();

    for diag in lsp_diags {
        let key = (
            normalize_path_key(&diag.path),
            diag.start_line,
            diag.start_col,
            diag.severity.clone(),
            diag.message.clone(),
        );
        if seen.insert(key) {
            merged.push(diag);
        }
    }

    for diag in cli_diags {
        let norm = normalize_path_key(&diag.path);
        if open_lsp_paths.contains(&norm) {
            continue;
        }
        let key = (
            norm,
            diag.start_line,
            diag.start_col,
            diag.severity.clone(),
            diag.message.clone(),
        );
        if seen.insert(key) {
            merged.push(diag);
        }
    }

    merged
}

fn run_command_bounded(mut cmd: Command, timeout: Duration) -> Option<String> {
    crate::hide_window_console(&mut cmd);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().ok()?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                let mut combined = String::new();
                if let Some(mut out) = child.stdout.take() {
                    let _ = out.read_to_string(&mut combined);
                }
                if let Some(mut err) = child.stderr.take() {
                    let mut err_str = String::new();
                    let _ = err.read_to_string(&mut err_str);
                    if !err_str.is_empty() {
                        if !combined.is_empty() {
                            combined.push('\n');
                        }
                        combined.push_str(&err_str);
                    }
                }
                return Some(combined);
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => return None,
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn lsp_sync_document(
    app: AppHandle,
    host: State<'_, LspHost>,
    workspace_root: String,
    path: String,
    language_id: String,
    text: String,
    version: i32,
    kind: LspSyncKind,
) -> Result<(), String> {
    let Some(server_kind) = LspServerKind::from_language_id(&language_id) else {
        return Ok(());
    };
    let uri = path_to_file_uri(&path);
    match host.ensure_client(&app, &workspace_root, server_kind) {
        Ok(client) => client.sync_document(uri, language_id, text, version, kind),
        Err(_) => Ok(()),
    }
}

#[tauri::command]
pub fn lsp_get_diagnostics(
    host: State<'_, LspHost>,
    workspace_root: String,
    path: Option<String>,
) -> Vec<LspDiagnostic> {
    let ws_key = normalize_path_key(&workspace_root);
    match path {
        Some(p) => host
            .inner
            .get_file_diagnostics(&ws_key, &normalize_path_key(&p)),
        None => host.inner.get_workspace_diagnostics(&ws_key),
    }
}

#[tauri::command]
pub fn lsp_server_statuses(
    host: State<'_, LspHost>,
    workspace_root: String,
) -> Vec<LspServerStatus> {
    let ws_key = normalize_path_key(&workspace_root);
    host.inner.get_statuses(&ws_key)
}

#[tauri::command]
pub async fn lsp_run_workspace_check(
    host: State<'_, LspHost>,
    workspace_root: String,
    _paths: Option<Vec<String>>,
) -> Result<LspWorkspaceCheckResult, String> {
    let host_inner = Arc::clone(&host.inner);
    let ws_clone = workspace_root.clone();
    let check_timeout = Duration::from_secs(25);

    let (cli_diags, checked_sources) = tokio::task::spawn_blocking(move || {
        let ws = Path::new(&ws_clone);
        let mut collected = Vec::new();
        let mut sources = Vec::new();

        if ws.join("tsconfig.json").is_file() {
            if let Some(tsc) = resolve_tsc_binary(&ws_clone) {
                let mut cmd = Command::new(tsc);
                cmd.args(["--noEmit", "--pretty", "false"]).current_dir(ws);
                if let Some(output) = run_command_bounded(cmd, check_timeout) {
                    collected.extend(parse_tsc_output(&ws_clone, &output));
                    sources.push("tsc".to_string());
                }
            }
        }

        let cargo_manifest = if ws.join("Cargo.toml").is_file() {
            Some(ws.join("Cargo.toml"))
        } else if ws.join("src-tauri/Cargo.toml").is_file() {
            Some(ws.join("src-tauri/Cargo.toml"))
        } else {
            None
        };
        if let Some(manifest) = cargo_manifest {
            if let Some(cargo) = crate::harness::resolve_gui_binary("cargo") {
                let mut cmd = Command::new(cargo);
                cmd.args(["check", "--message-format=json", "--manifest-path"])
                    .arg(manifest)
                    .current_dir(ws);
                if let Some(output) = run_command_bounded(cmd, check_timeout) {
                    collected.extend(parse_cargo_check_json(&ws_clone, &output));
                    sources.push("cargo".to_string());
                }
            }
        }

        (collected, sources)
    })
    .await
    .map_err(|err| format!("Workspace check task failed: {err}"))?;

    let ws_key = normalize_path_key(&workspace_root);
    let open_paths = host_inner.open_file_keys(&ws_key);
    let lsp_diags = host_inner.get_workspace_diagnostics(&ws_key);
    let merged = merge_diagnostics(&open_paths, lsp_diags, cli_diags);
    let statuses = host_inner.get_statuses(&ws_key);

    Ok(LspWorkspaceCheckResult {
        workspace_root,
        diagnostics: merged,
        statuses,
        checked_sources,
    })
}

#[tauri::command]
pub fn lsp_stop_workspace(host: State<'_, LspHost>, workspace_root: String) {
    let ws_key = normalize_path_key(&workspace_root);
    host.inner.stop_workspace(&ws_key);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn lsp_frame_roundtrip_and_split_headers() {
        let mut buf = Vec::new();
        let payload = serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize" });
        write_lsp_frame(&mut buf, &payload).expect("write frame");

        let mut cursor = Cursor::new(buf);
        let decoded = read_lsp_frame(&mut cursor)
            .expect("read frame")
            .expect("some");
        assert_eq!(decoded["id"], 1);
        assert_eq!(decoded["method"], "initialize");
    }

    #[test]
    fn parse_tsc_output_extracts_errors_and_warnings() {
        let sample = "\
src/app/App.tsx(12,5): error TS2322: Type 'string' is not assignable to type 'number'.
src/lib/util.ts(3,1): warning TS6133: 'unused' is declared but its value is never read.
";
        let diags = parse_tsc_output("C:/repo", sample);
        assert_eq!(diags.len(), 2);
        assert_eq!(diags[0].path, "C:/repo/src/app/App.tsx");
        assert_eq!(diags[0].start_line, 11);
        assert_eq!(diags[0].start_col, 4);
        assert_eq!(diags[0].severity, "error");
        assert_eq!(diags[0].code.as_deref(), Some("TS2322"));
        assert_eq!(diags[1].severity, "warning");
    }

    #[test]
    fn parse_cargo_check_json_extracts_primary_spans() {
        let sample = r#"{"reason":"compiler-message","message":{"code":{"code":"E0308"},"level":"error","message":"mismatched types","spans":[{"file_name":"src/lib.rs","line_start":10,"line_end":10,"column_start":5,"column_end":9,"is_primary":true}]}}"#;
        let diags = parse_cargo_check_json("C:/repo", sample);
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].path, "C:/repo/src/lib.rs");
        assert_eq!(diags[0].start_line, 9);
        assert_eq!(diags[0].start_col, 4);
        assert_eq!(diags[0].severity, "error");
        assert_eq!(diags[0].code.as_deref(), Some("E0308"));
    }

    #[test]
    fn merge_diagnostics_prefers_live_lsp_for_open_files() {
        let mut open = HashSet::new();
        open.insert(normalize_path_key("C:\\repo\\src\\a.ts"));

        let lsp = vec![LspDiagnostic {
            path: "C:/repo/src/a.ts".to_string(),
            start_line: 1,
            start_col: 0,
            end_line: 1,
            end_col: 4,
            severity: "error".to_string(),
            code: Some("2322".to_string()),
            source: Some("typescript".to_string()),
            message: "live lsp error".to_string(),
        }];
        let cli = vec![
            LspDiagnostic {
                path: "C:/repo/src/a.ts".to_string(),
                start_line: 2,
                start_col: 0,
                end_line: 2,
                end_col: 4,
                severity: "error".to_string(),
                code: Some("TS2322".to_string()),
                source: Some("tsc".to_string()),
                message: "stale cli error".to_string(),
            },
            LspDiagnostic {
                path: "C:/repo/src/b.ts".to_string(),
                start_line: 4,
                start_col: 2,
                end_line: 4,
                end_col: 6,
                severity: "error".to_string(),
                code: Some("TS2304".to_string()),
                source: Some("tsc".to_string()),
                message: "closed file error".to_string(),
            },
        ];

        let merged = merge_diagnostics(&open, lsp, cli);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].message, "live lsp error");
        assert_eq!(merged[1].message, "closed file error");
    }
}
