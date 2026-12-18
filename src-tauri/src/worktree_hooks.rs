use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use crate::fs::{expand_home, path_to_js, resolve_repo_path};
use crate::session_store::{now_millis, SessionStore};
use crate::worktrees::{list as list_worktrees, path_contains_symlink};

pub const HOOK_EVENT: &str = "pulsecode:worktree-hook";

const HOOK_CONFIG_PATH: &str = ".pulsecode/worktree.json";
const UNIX_SETUP_PATH: &str = ".pulsecode/setup.sh";
const WIN_SETUP_PATH: &str = ".pulsecode/setup.ps1";
const UNIX_TEARDOWN_PATH: &str = ".pulsecode/teardown.sh";
const WIN_TEARDOWN_PATH: &str = ".pulsecode/teardown.ps1";
const HOOK_SCAN_PATHS: [&str; 5] = [
    HOOK_CONFIG_PATH,
    UNIX_SETUP_PATH,
    WIN_SETUP_PATH,
    UNIX_TEARDOWN_PATH,
    WIN_TEARDOWN_PATH,
];
const MAX_HOOK_FILE_BYTES: u64 = 512 * 1024;
const MAX_LOG_LINES_RETURNED: usize = 200;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeHooksConfig {
    #[serde(default)]
    pub copy_files: Vec<String>,
    #[serde(default)]
    pub symlink_dirs: Vec<String>,
    pub setup_command: Option<String>,
    pub teardown_command: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredHooks {
    pub repo_root: String,
    pub sha256: String,
    pub files: Vec<String>,
    pub copy_files: Vec<String>,
    pub symlink_dirs: Vec<String>,
    pub setup_command: Option<String>,
    pub teardown_command: Option<String>,
    pub trusted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookEvent {
    pub run_id: String,
    pub worktree_path: String,
    pub phase: &'static str,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookRunResult {
    pub run_id: String,
    pub copied_files: Vec<String>,
    pub linked_dirs: Vec<String>,
    pub exit_code: Option<i32>,
    pub cancelled: bool,
    pub logs: Vec<String>,
}

struct ActiveHookRun {
    pid: Option<u32>,
    cancelled: Arc<AtomicBool>,
}

#[derive(Clone, Default)]
pub struct WorktreeHookHost {
    runs: Arc<Mutex<HashMap<String, ActiveHookRun>>>,
}

impl WorktreeHookHost {
    pub fn new() -> Self {
        Self::default()
    }

    fn register(&self, run_id: &str) -> Result<Arc<AtomicBool>, String> {
        let mut runs = self
            .runs
            .lock()
            .map_err(|_| "Hook host is locked".to_string())?;
        if runs.contains_key(run_id) {
            return Err("Duplicate worktree hook run id".into());
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        runs.insert(
            run_id.to_string(),
            ActiveHookRun {
                pid: None,
                cancelled: Arc::clone(&cancelled),
            },
        );
        Ok(cancelled)
    }

    fn attach_pid(&self, run_id: &str, pid: u32) -> bool {
        let Ok(mut runs) = self.runs.lock() else {
            return false;
        };
        if let Some(entry) = runs.get_mut(run_id) {
            if entry.cancelled.load(Ordering::SeqCst) {
                return false;
            }
            entry.pid = Some(pid);
            return true;
        }
        false
    }

    fn clear_pid(&self, run_id: &str) {
        if let Ok(mut runs) = self.runs.lock() {
            if let Some(entry) = runs.get_mut(run_id) {
                entry.pid = None;
            }
        }
    }

    fn finish(&self, run_id: &str) {
        if let Ok(mut runs) = self.runs.lock() {
            runs.remove(run_id);
        }
    }

    pub fn cancel(&self, run_id: &str) -> bool {
        let pid = {
            let Ok(mut runs) = self.runs.lock() else {
                return false;
            };
            let Some(entry) = runs.get_mut(run_id) else {
                return false;
            };
            entry.cancelled.store(true, Ordering::SeqCst);
            entry.pid.take()
        };
        if let Some(pid) = pid {
            crate::harness::terminate(pid);
        }
        true
    }

    pub(crate) fn kill_all(&self) {
        let pids: Vec<u32> = {
            let Ok(mut runs) = self.runs.lock() else {
                return;
            };
            runs.drain()
                .filter_map(|(_, entry)| {
                    entry.cancelled.store(true, Ordering::SeqCst);
                    entry.pid
                })
                .collect()
        };
        if !pids.is_empty() {
            crate::harness::terminate_all(&pids);
        }
    }
}

pub(crate) fn ensure_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS trusted_worktree_hooks (
           repo_root TEXT PRIMARY KEY,
           sha256 TEXT NOT NULL,
           approved_at INTEGER NOT NULL
         );",
    )
}

fn repo_key(root: &Path) -> String {
    let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let key = path_to_js(&canonical);
    if cfg!(windows) {
        key.to_lowercase()
    } else {
        key
    }
}

pub(crate) fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

pub(crate) fn main_repo_root(cwd: &Path) -> Result<PathBuf, String> {
    if let Ok(trees) = list_worktrees(cwd) {
        if let Some(main) = trees.into_iter().find(|tree| tree.is_main) {
            return Ok(PathBuf::from(main.path));
        }
    }
    Ok(cwd.to_path_buf())
}

fn read_regular_hook_file(root: &Path, relative: &str) -> Result<Option<Vec<u8>>, String> {
    if path_contains_symlink(root, relative) {
        return Err(format!("Refusing symlinked worktree hook file: {relative}"));
    }
    let path = root.join(relative);
    let meta = match std::fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    if !meta.is_file() {
        return Err(format!(
            "Worktree hook path is not a regular file: {relative}"
        ));
    }
    if meta.len() > MAX_HOOK_FILE_BYTES {
        return Err(format!("Worktree hook file exceeds size limit: {relative}"));
    }
    std::fs::read(&path).map(Some).map_err(|e| e.to_string())
}

fn default_script_command(files: &[String], win_script: &str, unix_script: &str) -> Option<String> {
    if cfg!(windows) {
        if files.iter().any(|file| file == win_script) {
            return Some(win_script.to_string());
        }
        if files.iter().any(|file| file == unix_script) {
            return Some(unix_script.to_string());
        }
    } else if files.iter().any(|file| file == unix_script) {
        return Some(unix_script.to_string());
    }
    None
}

pub(crate) fn inspect_discovered(
    root: &Path,
    conn: &Connection,
) -> Result<Option<DiscoveredHooks>, String> {
    let mut files = Vec::new();
    let mut hasher = Sha256::new();
    let mut config_bytes: Option<Vec<u8>> = None;

    for relative in HOOK_SCAN_PATHS {
        if let Some(bytes) = read_regular_hook_file(root, relative)? {
            hasher.update(relative.as_bytes());
            hasher.update([0u8]);
            hasher.update((bytes.len() as u64).to_le_bytes());
            hasher.update(&bytes);
            if relative == HOOK_CONFIG_PATH {
                config_bytes = Some(bytes);
            }
            files.push(relative.to_string());
        }
    }

    if files.is_empty() {
        return Ok(None);
    }

    let mut config = WorktreeHooksConfig::default();
    let mut config_error = None;
    if let Some(bytes) = config_bytes {
        match serde_json::from_slice::<WorktreeHooksConfig>(&bytes) {
            Ok(parsed) => config = parsed,
            Err(err) => {
                config_error = Some(format!("Invalid {HOOK_CONFIG_PATH}: {err}"));
            }
        }
    }

    let sha256 = hex_digest(&hasher.finalize());
    let key = repo_key(root);
    let stored: Option<String> = conn
        .query_row(
            "SELECT sha256 FROM trusted_worktree_hooks WHERE repo_root = ?1",
            [&key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let trusted = config_error.is_none() && stored.as_deref() == Some(sha256.as_str());

    let setup_command = config
        .setup_command
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| default_script_command(&files, WIN_SETUP_PATH, UNIX_SETUP_PATH));
    let teardown_command = config
        .teardown_command
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| default_script_command(&files, WIN_TEARDOWN_PATH, UNIX_TEARDOWN_PATH));

    Ok(Some(DiscoveredHooks {
        repo_root: path_to_js(root),
        sha256,
        files,
        copy_files: config.copy_files,
        symlink_dirs: config.symlink_dirs,
        setup_command,
        teardown_command,
        trusted,
        config_error,
    }))
}

pub(crate) fn trust_repo_hooks(
    conn: &Connection,
    root: &Path,
    expected_sha256: &str,
) -> Result<(), String> {
    let hooks = inspect_discovered(root, conn)?
        .ok_or_else(|| "No worktree hooks found in this repository".to_string())?;
    if let Some(err) = hooks.config_error {
        return Err(err);
    }
    if hooks.sha256 != expected_sha256 {
        return Err(
            "Worktree hook files changed on disk before approval. Review and try again.".into(),
        );
    }
    let key = repo_key(root);
    conn.execute(
        "INSERT INTO trusted_worktree_hooks (repo_root, sha256, approved_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(repo_root) DO UPDATE SET sha256 = excluded.sha256, approved_at = excluded.approved_at",
        params![key, hooks.sha256, now_millis()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn revoke_repo_hooks(conn: &Connection, root: &Path) -> Result<(), String> {
    let key = repo_key(root);
    conn.execute(
        "DELETE FROM trusted_worktree_hooks WHERE repo_root = ?1",
        [key],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn validate_hook_rel_path(root: &Path, raw: &str) -> Result<String, String> {
    let relative = resolve_repo_path(root, raw.trim())?;
    if relative == ".git" || relative.starts_with(".git/") {
        return Err(format!("Refusing worktree hook access to {relative}"));
    }
    Ok(relative)
}

fn apply_copy_files(
    source_root: &Path,
    worktree_root: &Path,
    entries: &[String],
) -> Result<Vec<String>, String> {
    let mut copied = Vec::new();
    for raw in entries {
        let relative = validate_hook_rel_path(source_root, raw)?;
        if path_contains_symlink(source_root, &relative)
            || path_contains_symlink(worktree_root, &relative)
        {
            return Err(format!(
                "Refusing worktree hook copy across symlink: {relative}"
            ));
        }
        let src = source_root.join(&relative);
        let dst = worktree_root.join(&relative);
        let meta = match std::fs::symlink_metadata(&src) {
            Ok(meta) => meta,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err.to_string()),
        };
        if !meta.is_file() {
            return Err(format!("copyFiles entry is not a regular file: {relative}"));
        }
        if dst.exists() {
            continue;
        }
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::copy(&src, &dst).map_err(|e| e.to_string())?;
        std::fs::set_permissions(&dst, meta.permissions()).map_err(|e| e.to_string())?;
        copied.push(relative);
    }
    Ok(copied)
}

fn create_dir_link(src: &Path, dst: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        junction::create(src, dst).map_err(|e| e.to_string())
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(src, dst).map_err(|e| e.to_string())
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = (src, dst);
        Err("Directory linking is unsupported on this platform".into())
    }
}

fn apply_symlink_dirs(
    source_root: &Path,
    worktree_root: &Path,
    entries: &[String],
) -> Result<Vec<String>, String> {
    let mut linked = Vec::new();
    for raw in entries {
        let relative = validate_hook_rel_path(source_root, raw)?;
        if path_contains_symlink(source_root, &relative) {
            return Err(format!(
                "Refusing worktree hook symlink across symlinked source path: {relative}"
            ));
        }
        let src = source_root.join(&relative);
        let dst = worktree_root.join(&relative);
        let meta = match std::fs::symlink_metadata(&src) {
            Ok(meta) => meta,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err.to_string()),
        };
        if !meta.is_dir() {
            return Err(format!("symlinkDirs entry is not a directory: {relative}"));
        }
        if std::fs::symlink_metadata(&dst).is_ok() {
            continue;
        }
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        create_dir_link(&src, &dst)?;
        linked.push(relative);
    }
    Ok(linked)
}

fn build_hook_command(
    spec: &str,
    root_path: &Path,
    worktree_path: &Path,
    branch: Option<&str>,
) -> Command {
    let trimmed = spec.trim();
    let mut cmd = if cfg!(windows) {
        if trimmed.eq_ignore_ascii_case(WIN_SETUP_PATH)
            || trimmed.eq_ignore_ascii_case(WIN_TEARDOWN_PATH)
        {
            let script = root_path.join(trimmed);
            let mut c = Command::new("powershell.exe");
            c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
                .arg(script);
            c
        } else if trimmed.eq_ignore_ascii_case(UNIX_SETUP_PATH)
            || trimmed.eq_ignore_ascii_case(UNIX_TEARDOWN_PATH)
        {
            let script = root_path.join(trimmed);
            let mut c = Command::new("sh");
            c.arg(script);
            c
        } else {
            let mut c = Command::new("powershell.exe");
            c.args(["-NoProfile", "-Command", trimmed]);
            c
        }
    } else if trimmed == UNIX_SETUP_PATH || trimmed == UNIX_TEARDOWN_PATH {
        let script = root_path.join(trimmed);
        let mut c = Command::new("sh");
        c.arg(script);
        c
    } else {
        let mut c = Command::new("sh");
        c.args(["-c", trimmed]);
        c
    };

    cmd.current_dir(worktree_path)
        .env("PULSECODE_WORKTREE_PATH", path_to_js(worktree_path))
        .env("PULSECODE_ROOT_PATH", path_to_js(root_path))
        .env("PATH", crate::harness::gui_search_path());
    if let Some(branch) = branch {
        cmd.env("PULSECODE_BRANCH", branch);
    }
    crate::harness::isolate_child(&mut cmd);
    cmd
}

fn emit_hook_event(app: Option<&AppHandle>, event: HookEvent) {
    if let Some(app) = app {
        let _ = app.emit(HOOK_EVENT, event);
    }
}

fn run_setup_hooks_blocking(
    app: Option<&AppHandle>,
    host: &WorktreeHookHost,
    hooks: &DiscoveredHooks,
    root_path: &Path,
    worktree_path: &Path,
    branch: Option<&str>,
    run_id: &str,
) -> Result<HookRunResult, String> {
    if let Some(err) = &hooks.config_error {
        return Err(err.clone());
    }
    if !hooks.trusted {
        return Err("Repository worktree hooks are not trusted yet.".into());
    }
    if !worktree_path.is_dir() {
        return Err("Target worktree directory does not exist.".into());
    }

    let cancelled_flag = host.register(run_id)?;
    let result = (|| -> Result<HookRunResult, String> {
        let copied_files = apply_copy_files(root_path, worktree_path, &hooks.copy_files)?;
        if cancelled_flag.load(Ordering::SeqCst) {
            return Ok(HookRunResult {
                run_id: run_id.to_string(),
                copied_files,
                linked_dirs: Vec::new(),
                exit_code: None,
                cancelled: true,
                logs: Vec::new(),
            });
        }
        let linked_dirs = apply_symlink_dirs(root_path, worktree_path, &hooks.symlink_dirs)?;
        if cancelled_flag.load(Ordering::SeqCst) {
            return Ok(HookRunResult {
                run_id: run_id.to_string(),
                copied_files,
                linked_dirs,
                exit_code: None,
                cancelled: true,
                logs: Vec::new(),
            });
        }

        let Some(command_spec) = hooks.setup_command.as_deref() else {
            emit_hook_event(
                app,
                HookEvent {
                    run_id: run_id.to_string(),
                    worktree_path: path_to_js(worktree_path),
                    phase: "setup",
                    kind: "done",
                    line: None,
                    exit_code: Some(0),
                    error: None,
                },
            );
            return Ok(HookRunResult {
                run_id: run_id.to_string(),
                copied_files,
                linked_dirs,
                exit_code: Some(0),
                cancelled: false,
                logs: Vec::new(),
            });
        };

        let mut cmd = build_hook_command(command_spec, root_path, worktree_path, branch);
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = crate::harness::spawn_managed(&mut cmd)
            .map_err(|e| format!("Failed to start worktree setup hook: {e}"))?;
        let pid = child.id();
        if !host.attach_pid(run_id, pid) {
            crate::harness::terminate(pid);
            let _ = child.wait();
            return Ok(HookRunResult {
                run_id: run_id.to_string(),
                copied_files,
                linked_dirs,
                exit_code: None,
                cancelled: true,
                logs: Vec::new(),
            });
        }

        let (tx, rx) = std::sync::mpsc::channel::<String>();
        let stdout_handle = child.stdout.take().map(|stdout| {
            let tx = tx.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    let _ = tx.send(line);
                }
            })
        });
        let stderr_handle = child.stderr.take().map(|stderr| {
            let tx = tx.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    let _ = tx.send(line);
                }
            })
        });
        drop(tx);

        let mut logs = Vec::new();
        for line in rx {
            emit_hook_event(
                app,
                HookEvent {
                    run_id: run_id.to_string(),
                    worktree_path: path_to_js(worktree_path),
                    phase: "setup",
                    kind: "log",
                    line: Some(line.clone()),
                    exit_code: None,
                    error: None,
                },
            );
            if logs.len() >= MAX_LOG_LINES_RETURNED {
                logs.remove(0);
            }
            logs.push(line);
        }

        if let Some(handle) = stdout_handle {
            let _ = handle.join();
        }
        if let Some(handle) = stderr_handle {
            let _ = handle.join();
        }

        let status = child.wait().map_err(|e| e.to_string())?;
        host.clear_pid(run_id);

        if cancelled_flag.load(Ordering::SeqCst) {
            emit_hook_event(
                app,
                HookEvent {
                    run_id: run_id.to_string(),
                    worktree_path: path_to_js(worktree_path),
                    phase: "setup",
                    kind: "error",
                    line: None,
                    exit_code: status.code(),
                    error: Some("Worktree setup hook cancelled".into()),
                },
            );
            return Ok(HookRunResult {
                run_id: run_id.to_string(),
                copied_files,
                linked_dirs,
                exit_code: status.code(),
                cancelled: true,
                logs,
            });
        }

        if !status.success() {
            let code = status.code();
            let detail = logs
                .last()
                .map(|line| format!(": {line}"))
                .unwrap_or_default();
            let message = format!(
                "Worktree setup hook failed (exit code {}){detail}",
                code.map(|c| c.to_string())
                    .unwrap_or_else(|| "unknown".into())
            );
            emit_hook_event(
                app,
                HookEvent {
                    run_id: run_id.to_string(),
                    worktree_path: path_to_js(worktree_path),
                    phase: "setup",
                    kind: "error",
                    line: None,
                    exit_code: code,
                    error: Some(message.clone()),
                },
            );
            return Err(message);
        }

        emit_hook_event(
            app,
            HookEvent {
                run_id: run_id.to_string(),
                worktree_path: path_to_js(worktree_path),
                phase: "setup",
                kind: "done",
                line: None,
                exit_code: status.code(),
                error: None,
            },
        );
        Ok(HookRunResult {
            run_id: run_id.to_string(),
            copied_files,
            linked_dirs,
            exit_code: status.code(),
            cancelled: false,
            logs,
        })
    })();

    host.finish(run_id);
    result
}

pub(crate) fn run_trusted_teardown_for_removal(
    conn: &Connection,
    root: &Path,
    worktree_path: &Path,
    branch: Option<&str>,
    force: bool,
) -> Result<(), String> {
    if !worktree_path.is_dir() {
        return Ok(());
    }
    let main_root = main_repo_root(root)?;
    let Some(hooks) = inspect_discovered(&main_root, conn)? else {
        return Ok(());
    };
    if !hooks.trusted {
        return Ok(());
    }
    let Some(teardown_spec) = hooks.teardown_command.as_deref() else {
        return Ok(());
    };

    let mut cmd = build_hook_command(teardown_spec, &main_root, worktree_path, branch);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let output =
        match crate::harness::spawn_managed(&mut cmd).and_then(|child| child.wait_with_output()) {
            Ok(output) => output,
            Err(error) => {
                let message = format!("Worktree teardown hook failed to start: {error}");
                if force {
                    eprintln!("{message}");
                    return Ok(());
                }
                return Err(message);
            }
        };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        let message = if detail.is_empty() {
            format!(
                "Worktree teardown hook exited with status {}",
                output.status.code().unwrap_or(1)
            )
        } else {
            format!("Worktree teardown hook failed: {detail}")
        };
        if force {
            eprintln!("{message}");
            return Ok(());
        }
        return Err(message);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn worktree_hooks_inspect(
    cwd: String,
    store: State<'_, SessionStore>,
) -> Result<Option<DiscoveredHooks>, String> {
    let cwd = expand_home(&cwd);
    let main_root = main_repo_root(&cwd)?;
    let conn = store.lock_conn()?;
    inspect_discovered(&main_root, &conn)
}

#[tauri::command(async)]
pub fn worktree_hooks_trust(
    cwd: String,
    sha256: String,
    store: State<'_, SessionStore>,
) -> Result<(), String> {
    let cwd = expand_home(&cwd);
    let main_root = main_repo_root(&cwd)?;
    let conn = store.lock_conn()?;
    trust_repo_hooks(&conn, &main_root, &sha256)
}

#[tauri::command(async)]
pub fn worktree_hooks_revoke(cwd: String, store: State<'_, SessionStore>) -> Result<(), String> {
    let cwd = expand_home(&cwd);
    let main_root = main_repo_root(&cwd)?;
    let conn = store.lock_conn()?;
    revoke_repo_hooks(&conn, &main_root)
}

#[tauri::command(async)]
pub async fn worktree_hooks_run_setup(
    app: AppHandle,
    cwd: String,
    worktree_path: String,
    branch: Option<String>,
    run_id: String,
    store: State<'_, SessionStore>,
    host: State<'_, WorktreeHookHost>,
) -> Result<HookRunResult, String> {
    crate::session_store::validate_id(&run_id, "Hook run")?;
    let cwd = expand_home(&cwd);
    let worktree_path = expand_home(&worktree_path);
    let main_root = main_repo_root(&cwd)?;
    let hooks = {
        let conn = store.lock_conn()?;
        inspect_discovered(&main_root, &conn)?
            .ok_or_else(|| "No worktree hooks found in this repository.".to_string())?
    };
    let host = host.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        run_setup_hooks_blocking(
            Some(&app),
            &host,
            &hooks,
            &main_root,
            &worktree_path,
            branch.as_deref(),
            &run_id,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn worktree_hooks_cancel(run_id: String, host: State<'_, WorktreeHookHost>) -> bool {
    host.cancel(&run_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    struct TempRepo {
        path: PathBuf,
    }

    impl TempRepo {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("monocode-hooks-test-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            let git = |args: &[&str]| {
                let output = Command::new("git")
                    .arg("-C")
                    .arg(&path)
                    .args(args)
                    .output()
                    .unwrap();
                assert!(
                    output.status.success(),
                    "git {args:?} failed: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
            };
            git(&["init", "-b", "main"]);
            git(&["config", "user.email", "test@example.invalid"]);
            git(&["config", "user.name", "Test"]);
            std::fs::write(path.join("README.md"), "hello").unwrap();
            git(&["add", "README.md"]);
            git(&["commit", "-m", "initial"]);
            Self { path }
        }
    }

    impl Drop for TempRepo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn discovers_hashes_and_invalidates_trust_on_edit() {
        let repo = TempRepo::new();
        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();

        assert!(inspect_discovered(&repo.path, &conn).unwrap().is_none());

        let monocode_dir = repo.path.join(".pulsecode");
        std::fs::create_dir_all(&monocode_dir).unwrap();
        std::fs::write(
            monocode_dir.join("worktree.json"),
            r#"{"copyFiles":[".env"],"setupCommand":"echo hi"}"#,
        )
        .unwrap();

        let first = inspect_discovered(&repo.path, &conn).unwrap().unwrap();
        assert!(!first.trusted);
        assert_eq!(first.copy_files, vec![".env"]);
        assert_eq!(first.setup_command.as_deref(), Some("echo hi"));

        trust_repo_hooks(&conn, &repo.path, &first.sha256).unwrap();
        let trusted = inspect_discovered(&repo.path, &conn).unwrap().unwrap();
        assert!(trusted.trusted);

        // Editing the hook config must immediately invalidate prior approval.
        std::fs::write(
            monocode_dir.join("worktree.json"),
            r#"{"copyFiles":[".env"],"setupCommand":"echo tampered"}"#,
        )
        .unwrap();
        let changed = inspect_discovered(&repo.path, &conn).unwrap().unwrap();
        assert!(!changed.trusted);
        assert_ne!(changed.sha256, first.sha256);

        revoke_repo_hooks(&conn, &repo.path).unwrap();
        assert!(trust_repo_hooks(&conn, &repo.path, &first.sha256).is_err());
    }

    #[test]
    fn rejects_invalid_json_without_trust_bypass() {
        let repo = TempRepo::new();
        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        let monocode_dir = repo.path.join(".pulsecode");
        std::fs::create_dir_all(&monocode_dir).unwrap();
        std::fs::write(monocode_dir.join("worktree.json"), "{broken json").unwrap();

        let hooks = inspect_discovered(&repo.path, &conn).unwrap().unwrap();
        assert!(hooks.config_error.is_some());
        assert!(!hooks.trusted);
        assert!(trust_repo_hooks(&conn, &repo.path, &hooks.sha256).is_err());
    }

    #[test]
    fn copy_files_and_symlink_dirs_reject_traversal_and_copy_safely() {
        let repo = TempRepo::new();
        let worktree = repo.path.join("wt");
        std::fs::create_dir_all(&worktree).unwrap();
        std::fs::write(repo.path.join(".env"), "SECRET=123\n").unwrap();
        std::fs::create_dir_all(repo.path.join("cache/sub")).unwrap();
        std::fs::write(repo.path.join("cache/sub/data.txt"), "cached").unwrap();

        assert!(apply_copy_files(&repo.path, &worktree, &["../outside".into()]).is_err());
        assert!(apply_copy_files(&repo.path, &worktree, &[".git/config".into()]).is_err());
        assert!(apply_symlink_dirs(&repo.path, &worktree, &["../outside".into()]).is_err());

        let copied = apply_copy_files(&repo.path, &worktree, &[".env".into()]).unwrap();
        assert_eq!(copied, vec![".env"]);
        assert_eq!(
            std::fs::read_to_string(worktree.join(".env")).unwrap(),
            "SECRET=123\n"
        );

        let linked = apply_symlink_dirs(&repo.path, &worktree, &["cache".into()]).unwrap();
        assert_eq!(linked, vec!["cache"]);
        assert_eq!(
            std::fs::read_to_string(worktree.join("cache/sub/data.txt")).unwrap(),
            "cached"
        );
    }

    #[test]
    fn setup_and_teardown_hooks_run_with_env_and_enforce_trust() {
        let repo = TempRepo::new();
        let worktree = repo.path.join("wt");
        std::fs::create_dir_all(&worktree).unwrap();
        let monocode_dir = repo.path.join(".pulsecode");
        std::fs::create_dir_all(&monocode_dir).unwrap();

        let setup_cmd = if cfg!(windows) {
            "echo \"setup:$env:PULSECODE_BRANCH\""
        } else {
            "echo \"setup:$PULSECODE_BRANCH\""
        };
        let teardown_cmd = if cfg!(windows) {
            "Set-Content -Path \"$env:PULSECODE_ROOT_PATH/teardown-ran.txt\" -Value \"$env:PULSECODE_BRANCH\""
        } else {
            "printf '%s' \"$PULSECODE_BRANCH\" > \"$PULSECODE_ROOT_PATH/teardown-ran.txt\""
        };
        std::fs::write(
            monocode_dir.join("worktree.json"),
            serde_json::json!({
                "setupCommand": setup_cmd,
                "teardownCommand": teardown_cmd,
            })
            .to_string(),
        )
        .unwrap();

        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        let host = WorktreeHookHost::new();

        // Untrusted hooks must be rejected.
        let untrusted = inspect_discovered(&repo.path, &conn).unwrap().unwrap();
        assert!(run_setup_hooks_blocking(
            None,
            &host,
            &untrusted,
            &repo.path,
            &worktree,
            Some("mc/feat"),
            "run-untrusted",
        )
        .is_err());

        // Untrusted teardown must silently no-op.
        run_trusted_teardown_for_removal(&conn, &repo.path, &worktree, Some("mc/feat"), false)
            .unwrap();
        assert!(!repo.path.join("teardown-ran.txt").exists());

        // Trust and verify setup + teardown run.
        trust_repo_hooks(&conn, &repo.path, &untrusted.sha256).unwrap();
        let trusted = inspect_discovered(&repo.path, &conn).unwrap().unwrap();
        let result = run_setup_hooks_blocking(
            None,
            &host,
            &trusted,
            &repo.path,
            &worktree,
            Some("mc/feat"),
            "run-1",
        )
        .unwrap();
        assert!(!result.cancelled);
        assert_eq!(result.exit_code, Some(0));
        assert!(result
            .logs
            .iter()
            .any(|line| line.contains("setup:mc/feat")));

        run_trusted_teardown_for_removal(&conn, &repo.path, &worktree, Some("mc/feat"), false)
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(repo.path.join("teardown-ran.txt"))
                .unwrap()
                .trim(),
            "mc/feat"
        );
    }

    #[test]
    fn failing_teardown_blocks_non_force_and_allows_force_removal() {
        let repo = TempRepo::new();
        let worktree = repo.path.join("wt");
        std::fs::create_dir_all(&worktree).unwrap();
        let monocode_dir = repo.path.join(".pulsecode");
        std::fs::create_dir_all(&monocode_dir).unwrap();
        std::fs::write(
            monocode_dir.join("worktree.json"),
            r#"{"teardownCommand":"exit 9"}"#,
        )
        .unwrap();

        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        let hooks = inspect_discovered(&repo.path, &conn).unwrap().unwrap();
        trust_repo_hooks(&conn, &repo.path, &hooks.sha256).unwrap();

        assert!(
            run_trusted_teardown_for_removal(&conn, &repo.path, &worktree, None, false).is_err()
        );
        assert!(run_trusted_teardown_for_removal(&conn, &repo.path, &worktree, None, true).is_ok());
    }

    #[test]
    fn cancels_running_setup_hook_and_terminates_child() {
        let repo = TempRepo::new();
        let worktree = repo.path.join("wt");
        std::fs::create_dir_all(&worktree).unwrap();
        let monocode_dir = repo.path.join(".pulsecode");
        std::fs::create_dir_all(&monocode_dir).unwrap();
        let sleep_cmd = if cfg!(windows) {
            "Write-Output 'started'; Start-Sleep -Seconds 30"
        } else {
            "echo started; sleep 30"
        };
        std::fs::write(
            monocode_dir.join("worktree.json"),
            serde_json::json!({ "setupCommand": sleep_cmd }).to_string(),
        )
        .unwrap();

        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        let untrusted = inspect_discovered(&repo.path, &conn).unwrap().unwrap();
        trust_repo_hooks(&conn, &repo.path, &untrusted.sha256).unwrap();
        let hooks = inspect_discovered(&repo.path, &conn).unwrap().unwrap();
        drop(conn);

        let host = WorktreeHookHost::new();
        let host_bg = host.clone();
        let root_bg = repo.path.clone();
        let wt_bg = worktree.clone();
        let handle = std::thread::spawn(move || {
            run_setup_hooks_blocking(None, &host_bg, &hooks, &root_bg, &wt_bg, None, "run-cancel")
        });

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let has_pid = host
                .runs
                .lock()
                .unwrap()
                .get("run-cancel")
                .is_some_and(|run| run.pid.is_some());
            if has_pid {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "setup hook child did not start in time"
            );
            std::thread::sleep(std::time::Duration::from_millis(25));
        }

        assert!(host.cancel("run-cancel"));
        let outcome = handle.join().unwrap().unwrap();
        assert!(outcome.cancelled);
        assert!(host.runs.lock().unwrap().is_empty());
    }
}
