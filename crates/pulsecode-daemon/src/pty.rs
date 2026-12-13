//! Headless PTY host for `monocode-daemon` with replay cursor and live WebSocket broadcasts.
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::broadcast;
use uuid::Uuid;

const MAX_REPLAY_BYTES: usize = 512 * 1024;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonNotification {
    pub method: String,
    pub params: Value,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySpawnResult {
    pub id: String,
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    pub attached: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyReadResult {
    pub id: String,
    pub data_base64: String,
    pub cursor: usize,
    pub next_cursor: usize,
    pub alive: bool,
    pub exit_code: Option<i32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySpawnParams {
    pub id: Option<String>,
    pub cwd: String,
    #[serde(default = "default_cols")]
    pub cols: u16,
    #[serde(default = "default_rows")]
    pub rows: u16,
    #[serde(default)]
    pub shell: Option<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

fn default_cols() -> u16 {
    80
}

fn default_rows() -> u16 {
    24
}

struct ReplayRing {
    bytes: VecDeque<u8>,
    base_offset: usize,
    total_written: usize,
    alive: bool,
    exit_code: Option<i32>,
}

impl Default for ReplayRing {
    fn default() -> Self {
        Self {
            bytes: VecDeque::new(),
            base_offset: 0,
            total_written: 0,
            alive: true,
            exit_code: None,
        }
    }
}

impl ReplayRing {
    fn push(&mut self, chunk: &[u8]) {
        self.bytes.extend(chunk);
        self.total_written = self.total_written.saturating_add(chunk.len());
        if self.bytes.len() > MAX_REPLAY_BYTES {
            let overflow = self.bytes.len() - MAX_REPLAY_BYTES;
            self.bytes.drain(..overflow);
            self.base_offset = self.base_offset.saturating_add(overflow);
        }
    }

    fn read_from(&self, cursor: usize) -> (Vec<u8>, usize, usize) {
        let clamped_start = cursor.max(self.base_offset).min(self.total_written);
        let rel = clamped_start.saturating_sub(self.base_offset);
        let slice: Vec<u8> = self.bytes.iter().skip(rel).copied().collect();
        (slice, clamped_start, self.total_written)
    }
}

struct LivePtySession {
    cwd: String,
    cols: Mutex<u16>,
    rows: Mutex<u16>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn portable_pty::Child + Send + Sync>>,
    replay: Arc<Mutex<ReplayRing>>,
}

pub struct DaemonPtyHost {
    sessions: Mutex<HashMap<String, Arc<LivePtySession>>>,
    events: broadcast::Sender<DaemonNotification>,
}

impl DaemonPtyHost {
    pub fn new(events: broadcast::Sender<DaemonNotification>) -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            events,
        }
    }

    fn sessions(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<LivePtySession>>> {
        self.sessions.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn spawn(&self, params: PtySpawnParams) -> Result<PtySpawnResult, String> {
        let id = params
            .id
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("pty-{}", Uuid::new_v4()));

        if let Some(existing) = self.sessions().get(&id).cloned() {
            let alive = existing
                .replay
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .alive;
            if alive {
                let cols = *existing.cols.lock().unwrap_or_else(PoisonError::into_inner);
                let rows = *existing.rows.lock().unwrap_or_else(PoisonError::into_inner);
                return Ok(PtySpawnResult {
                    id,
                    cwd: existing.cwd.clone(),
                    cols,
                    rows,
                    attached: true,
                });
            }
        }

        let cwd_path = Path::new(&params.cwd);
        if !cwd_path.is_dir() {
            return Err(format!(
                "PTY working directory does not exist: {}",
                params.cwd
            ));
        }

        let cols = params.cols.max(20);
        let rows = params.rows.max(5);
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to open PTY: {e}"))?;

        let shell = params
            .shell
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(default_shell);

        let mut command = CommandBuilder::new(&shell);
        command.cwd(cwd_path);
        command.env("TERM", "xterm-256color");
        for (key, value) in &params.env {
            if !key.trim().is_empty() {
                command.env(key, value);
            }
        }

        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| format!("Failed to spawn shell '{shell}': {e}"))?;
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Failed to clone PTY reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Failed to take PTY writer: {e}"))?;

        let replay = Arc::new(Mutex::new(ReplayRing::default()));
        let session = Arc::new(LivePtySession {
            cwd: params.cwd.clone(),
            cols: Mutex::new(cols),
            rows: Mutex::new(rows),
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            child: Mutex::new(child),
            replay: replay.clone(),
        });

        self.sessions().insert(id.clone(), session.clone());

        let events = self.events.clone();
        let session_id = id.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let chunk = &buf[..n];
                        let cursor = {
                            let mut ring = replay.lock().unwrap_or_else(PoisonError::into_inner);
                            let start = ring.total_written;
                            ring.push(chunk);
                            start
                        };
                        let _ = events.send(DaemonNotification {
                            method: "pty.data".to_string(),
                            params: json!({
                                "id": session_id,
                                "dataBase64": BASE64.encode(chunk),
                                "cursor": cursor,
                                "nextCursor": cursor + n,
                            }),
                        });
                    }
                }
            }

            let exit_code = session
                .child
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .wait()
                .ok()
                .map(|status| status.exit_code() as i32);
            {
                let mut ring = replay.lock().unwrap_or_else(PoisonError::into_inner);
                ring.alive = false;
                ring.exit_code = exit_code;
            }
            let _ = events.send(DaemonNotification {
                method: "pty.exit".to_string(),
                params: json!({
                    "id": session_id,
                    "exitCode": exit_code,
                }),
            });
        });

        Ok(PtySpawnResult {
            id,
            cwd: params.cwd,
            cols,
            rows,
            attached: false,
        })
    }

    pub fn write(&self, id: &str, bytes: &[u8]) -> Result<(), String> {
        let session = self
            .sessions()
            .get(id)
            .cloned()
            .ok_or_else(|| format!("Unknown PTY session: {id}"))?;
        let mut writer = session
            .writer
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        writer
            .write_all(bytes)
            .and_then(|_| writer.flush())
            .map_err(|e| format!("Failed writing to PTY '{id}': {e}"))
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let session = self
            .sessions()
            .get(id)
            .cloned()
            .ok_or_else(|| format!("Unknown PTY session: {id}"))?;
        let cols = cols.max(20);
        let rows = rows.max(5);
        session
            .master
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed resizing PTY '{id}': {e}"))?;
        *session.cols.lock().unwrap_or_else(PoisonError::into_inner) = cols;
        *session.rows.lock().unwrap_or_else(PoisonError::into_inner) = rows;
        Ok(())
    }

    pub fn read(&self, id: &str, cursor: usize) -> Result<PtyReadResult, String> {
        let session = self
            .sessions()
            .get(id)
            .cloned()
            .ok_or_else(|| format!("Unknown PTY session: {id}"))?;
        let ring = session
            .replay
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let (slice, actual_cursor, next_cursor) = ring.read_from(cursor);
        Ok(PtyReadResult {
            id: id.to_string(),
            data_base64: BASE64.encode(&slice),
            cursor: actual_cursor,
            next_cursor,
            alive: ring.alive,
            exit_code: ring.exit_code,
        })
    }

    pub fn kill(&self, id: &str) -> Result<bool, String> {
        let Some(session) = self.sessions().remove(id) else {
            return Ok(false);
        };
        kill_pty_session(&session);
        let mut ring = session
            .replay
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        ring.alive = false;
        Ok(true)
    }

    pub fn kill_all(&self) {
        let drained: Vec<Arc<LivePtySession>> = self
            .sessions()
            .drain()
            .map(|(_, session)| session)
            .collect();
        for session in drained {
            kill_pty_session(&session);
        }
    }
}

fn kill_pty_session(session: &LivePtySession) {
    let mut child = session.child.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(pid) = child.process_id() {
        #[cfg(unix)]
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

impl Drop for DaemonPtyHost {
    fn drop(&mut self) {
        self.kill_all();
    }
}

fn default_shell() -> String {
    #[cfg(windows)]
    {
        std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string())
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
    }
}
