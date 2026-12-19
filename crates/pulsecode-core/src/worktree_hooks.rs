//! Shared worktree hook config, discovery, and trust-store primitives.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Component, Path};

pub const HOOK_EVENT: &str = "pulsecode:worktree-hook";

pub const HOOK_CONFIG_PATH: &str = ".pulsecode/worktree.json";
pub const LIFECYCLE_HOOKS_CONFIG_PATH: &str = ".pulsecode/hooks.json";
pub const UNIX_SETUP_PATH: &str = ".pulsecode/setup.sh";
pub const WIN_SETUP_PATH: &str = ".pulsecode/setup.ps1";
pub const UNIX_TEARDOWN_PATH: &str = ".pulsecode/teardown.sh";
pub const WIN_TEARDOWN_PATH: &str = ".pulsecode/teardown.ps1";
pub const HOOK_SCAN_PATHS: [&str; 6] = [
    LIFECYCLE_HOOKS_CONFIG_PATH,
    HOOK_CONFIG_PATH,
    UNIX_SETUP_PATH,
    WIN_SETUP_PATH,
    UNIX_TEARDOWN_PATH,
    WIN_TEARDOWN_PATH,
];
pub const MAX_HOOK_FILE_BYTES: u64 = 512 * 1024;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeHooksConfig {
    #[serde(default)]
    pub copy_files: Vec<String>,
    #[serde(default)]
    pub symlink_dirs: Vec<String>,
    #[serde(default, alias = "worktreeCreateCommand", alias = "worktree_create")]
    pub setup_command: Option<String>,
    #[serde(default, alias = "worktreeRemoveCommand", alias = "worktree_remove")]
    pub teardown_command: Option<String>,
    #[serde(default, alias = "pre_turn")]
    pub pre_turn_command: Option<String>,
    #[serde(default, alias = "post_turn")]
    pub post_turn_command: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredHooks {
    pub repo_root: String,
    pub sha256: String,
    pub files: Vec<String>,
    pub copy_files: Vec<String>,
    pub symlink_dirs: Vec<String>,
    pub setup_command: Option<String>,
    pub teardown_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pre_turn_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_turn_command: Option<String>,
    pub trusted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookEvent {
    pub run_id: String,
    pub worktree_path: String,
    pub phase: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookRunResult {
    pub run_id: String,
    pub copied_files: Vec<String>,
    pub linked_dirs: Vec<String>,
    pub exit_code: Option<i32>,
    pub cancelled: bool,
    pub logs: Vec<String>,
}

pub fn ensure_trusted_worktree_hooks_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS trusted_worktree_hooks (
           repo_root TEXT PRIMARY KEY,
           sha256 TEXT NOT NULL,
           trusted_at INTEGER NOT NULL
         );",
    )
}

pub fn get_trusted_hook_sha(conn: &Connection, repo_key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT sha256 FROM trusted_worktree_hooks WHERE repo_root = ?1",
        [repo_key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn set_trusted_hook_sha(
    conn: &Connection,
    repo_key: &str,
    sha256: &str,
    trusted_at: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO trusted_worktree_hooks (repo_root, sha256, trusted_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(repo_root) DO UPDATE SET
           sha256 = excluded.sha256,
           trusted_at = excluded.trusted_at",
        params![repo_key, sha256, trusted_at],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn revoke_trusted_hook_sha(conn: &Connection, repo_key: &str) -> Result<bool, String> {
    let changed = conn
        .execute(
            "DELETE FROM trusted_worktree_hooks WHERE repo_root = ?1",
            [repo_key],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

pub fn path_contains_symlink(root: &Path, relative: &str) -> bool {
    let mut cur = root.to_path_buf();
    for component in Path::new(relative).components() {
        let Component::Normal(part) = component else {
            return true;
        };
        cur.push(part);
        match std::fs::symlink_metadata(&cur) {
            Ok(meta) if meta.file_type().is_symlink() => return true,
            Ok(_) => {}
            Err(_) => return false,
        }
    }
    false
}

pub fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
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

pub fn discover_hooks_for_repo(
    root: &Path,
    repo_root_display: String,
    repo_key: &str,
    conn: &Connection,
) -> Result<Option<DiscoveredHooks>, String> {
    let mut files = Vec::new();
    let mut hasher = Sha256::new();
    let mut worktree_config_bytes: Option<Vec<u8>> = None;
    let mut lifecycle_config_bytes: Option<Vec<u8>> = None;

    for relative in HOOK_SCAN_PATHS {
        if let Some(bytes) = read_regular_hook_file(root, relative)? {
            hasher.update(relative.as_bytes());
            hasher.update([0u8]);
            hasher.update((bytes.len() as u64).to_le_bytes());
            hasher.update(&bytes);
            if relative == HOOK_CONFIG_PATH {
                worktree_config_bytes = Some(bytes);
            } else if relative == LIFECYCLE_HOOKS_CONFIG_PATH {
                lifecycle_config_bytes = Some(bytes);
            }
            files.push(relative.to_string());
        }
    }

    if files.is_empty() {
        return Ok(None);
    }

    let mut config = WorktreeHooksConfig::default();
    let mut config_error = None;
    if let Some(bytes) = worktree_config_bytes {
        match serde_json::from_slice::<WorktreeHooksConfig>(&bytes) {
            Ok(parsed) => config = parsed,
            Err(err) => {
                config_error = Some(format!("Invalid {HOOK_CONFIG_PATH}: {err}"));
            }
        }
    }
    if config_error.is_none() {
        if let Some(bytes) = lifecycle_config_bytes {
            match serde_json::from_slice::<WorktreeHooksConfig>(&bytes) {
                Ok(parsed) => {
                    if !parsed.copy_files.is_empty() {
                        config.copy_files = parsed.copy_files;
                    }
                    if !parsed.symlink_dirs.is_empty() {
                        config.symlink_dirs = parsed.symlink_dirs;
                    }
                    if parsed.setup_command.is_some() {
                        config.setup_command = parsed.setup_command;
                    }
                    if parsed.teardown_command.is_some() {
                        config.teardown_command = parsed.teardown_command;
                    }
                    if parsed.pre_turn_command.is_some() {
                        config.pre_turn_command = parsed.pre_turn_command;
                    }
                    if parsed.post_turn_command.is_some() {
                        config.post_turn_command = parsed.post_turn_command;
                    }
                }
                Err(err) => {
                    config_error = Some(format!("Invalid {LIFECYCLE_HOOKS_CONFIG_PATH}: {err}"));
                }
            }
        }
    }

    let sha256 = hex_digest(&hasher.finalize());
    let stored = get_trusted_hook_sha(conn, repo_key)?;
    let trusted = config_error.is_none() && stored.as_deref() == Some(sha256.as_str());

    let clean_cmd = |raw: Option<String>| {
        raw.as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };

    let setup_command = clean_cmd(config.setup_command)
        .or_else(|| default_script_command(&files, WIN_SETUP_PATH, UNIX_SETUP_PATH));

    let teardown_command = clean_cmd(config.teardown_command)
        .or_else(|| default_script_command(&files, WIN_TEARDOWN_PATH, UNIX_TEARDOWN_PATH));

    let pre_turn_command = clean_cmd(config.pre_turn_command);
    let post_turn_command = clean_cmd(config.post_turn_command);

    Ok(Some(DiscoveredHooks {
        repo_root: repo_root_display,
        sha256,
        files,
        copy_files: config.copy_files,
        symlink_dirs: config.symlink_dirs,
        setup_command,
        teardown_command,
        pre_turn_command,
        post_turn_command,
        trusted,
        config_error,
    }))
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HookPhase {
    #[serde(alias = "worktree_create", alias = "worktreeCreate")]
    Setup,
    #[serde(alias = "worktree_remove", alias = "worktreeRemove")]
    Teardown,
    #[serde(rename = "pre_turn", alias = "preTurn")]
    PreTurn,
    #[serde(rename = "post_turn", alias = "postTurn")]
    PostTurn,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HookExecutionResult {
    pub phase: HookPhase,
    pub command: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub ok: bool,
}

/// Resolves and verifies trust for a worktree hook command using `conn`.
pub fn resolve_trusted_hook_command(
    conn: &Connection,
    repo_root: &Path,
    repo_root_display: String,
    repo_key: &str,
    phase: HookPhase,
) -> Result<String, String> {
    let hooks = discover_hooks_for_repo(repo_root, repo_root_display, repo_key, conn)?
        .ok_or_else(|| "No worktree hooks found in this repository".to_string())?;
    if let Some(err) = hooks.config_error {
        return Err(err);
    }
    if !hooks.trusted {
        return Err("Worktree hooks are not trusted for this repository".to_string());
    }
    match phase {
        HookPhase::Setup => hooks.setup_command,
        HookPhase::Teardown => hooks.teardown_command,
        HookPhase::PreTurn => hooks.pre_turn_command,
        HookPhase::PostTurn => hooks.post_turn_command,
    }
    .ok_or_else(|| "No command configured for requested worktree hook phase".to_string())
}

const HOOK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// Executes an already-trusted worktree hook command without holding any database lock.
pub fn execute_hook_command(
    repo_root: &Path,
    worktree_root: Option<&Path>,
    phase: HookPhase,
    command: String,
) -> Result<HookExecutionResult, String> {
    let cwd = worktree_root.unwrap_or(repo_root);
    let trimmed = command.trim();
    let mut cmd = if cfg!(windows) {
        if trimmed.eq_ignore_ascii_case(WIN_SETUP_PATH)
            || trimmed.eq_ignore_ascii_case(WIN_TEARDOWN_PATH)
        {
            let script = repo_root.join(trimmed);
            let mut c = std::process::Command::new("powershell.exe");
            c.args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(script);
            c
        } else if trimmed.eq_ignore_ascii_case(UNIX_SETUP_PATH)
            || trimmed.eq_ignore_ascii_case(UNIX_TEARDOWN_PATH)
        {
            let script = repo_root.join(trimmed);
            let mut c = std::process::Command::new("sh");
            c.arg(script);
            c
        } else {
            let mut c = std::process::Command::new("powershell.exe");
            c.args(["-NoProfile", "-NonInteractive", "-Command", trimmed]);
            c
        }
    } else if trimmed == UNIX_SETUP_PATH || trimmed == UNIX_TEARDOWN_PATH {
        let script = repo_root.join(trimmed);
        let mut c = std::process::Command::new("sh");
        c.arg(script);
        c
    } else {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", trimmed]);
        c
    };

    cmd.current_dir(cwd)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    crate::process::isolate(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to execute worktree hook command: {e}"))?;
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = std::io::Read::read_to_end(&mut pipe, &mut buf);
        }
        buf
    });
    let stderr_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = std::io::Read::read_to_end(&mut pipe, &mut buf);
        }
        buf
    });

    let started = std::time::Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if started.elapsed() >= HOOK_TIMEOUT {
                    timed_out = true;
                    crate::process::terminate(&mut child);
                    break None;
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            Err(err) => {
                crate::process::terminate(&mut child);
                let _ = stdout_thread.join();
                let _ = stderr_thread.join();
                return Err(format!("Failed waiting for worktree hook command: {err}"));
            }
        }
    };

    let stdout = stdout_thread.join().unwrap_or_default();
    let stderr = stderr_thread.join().unwrap_or_default();
    if timed_out {
        return Err("Worktree hook command timed out after 120s".to_string());
    }
    let exit_code = status.and_then(|s| s.code());
    let ok = status.is_some_and(|s| s.success());

    Ok(HookExecutionResult {
        phase,
        command,
        exit_code,
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
        ok,
    })
}

/// Executes a trusted setup or teardown hook command in `worktree_root` (or `repo_root`).
pub fn run_trusted_hook(
    conn: &Connection,
    repo_root: &Path,
    repo_root_display: String,
    repo_key: &str,
    worktree_root: Option<&Path>,
    phase: HookPhase,
) -> Result<HookExecutionResult, String> {
    let command =
        resolve_trusted_hook_command(conn, repo_root, repo_root_display, repo_key, phase)?;
    execute_hook_command(repo_root, worktree_root, phase, command)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn discovers_and_trusts_hooks() {
        let dir = tempdir().unwrap();
        let dot = dir.path().join(".pulsecode");
        std::fs::create_dir_all(&dot).unwrap();
        std::fs::write(
            dot.join("worktree.json"),
            r#"{"copyFiles":[".env"],"setupCommand":"echo hi"}"#,
        )
        .unwrap();

        let conn = Connection::open_in_memory().unwrap();
        ensure_trusted_worktree_hooks_table(&conn).unwrap();

        let found = discover_hooks_for_repo(dir.path(), "repo".into(), "repo", &conn)
            .unwrap()
            .unwrap();
        assert!(!found.trusted);
        assert_eq!(found.setup_command.as_deref(), Some("echo hi"));

        set_trusted_hook_sha(&conn, "repo", &found.sha256, 1).unwrap();
        let trusted = discover_hooks_for_repo(dir.path(), "repo".into(), "repo", &conn)
            .unwrap()
            .unwrap();
        assert!(trusted.trusted);

        assert!(revoke_trusted_hook_sha(&conn, "repo").unwrap());
    }

    #[test]
    fn discovers_and_runs_lifecycle_hooks_json() {
        let dir = tempdir().unwrap();
        let dot = dir.path().join(".pulsecode");
        std::fs::create_dir_all(&dot).unwrap();
        std::fs::write(
            dot.join("hooks.json"),
            r#"{"worktree_create":"echo created","pre_turn":"echo pre","post_turn":"echo post","worktree_remove":"echo removed"}"#,
        )
        .unwrap();

        let conn = Connection::open_in_memory().unwrap();
        ensure_trusted_worktree_hooks_table(&conn).unwrap();

        let found = discover_hooks_for_repo(dir.path(), "repo".into(), "repo", &conn)
            .unwrap()
            .unwrap();
        assert_eq!(found.setup_command.as_deref(), Some("echo created"));
        assert_eq!(found.pre_turn_command.as_deref(), Some("echo pre"));
        assert_eq!(found.post_turn_command.as_deref(), Some("echo post"));
        assert_eq!(found.teardown_command.as_deref(), Some("echo removed"));

        set_trusted_hook_sha(&conn, "repo", &found.sha256, 1).unwrap();
        let res = run_trusted_hook(
            &conn,
            dir.path(),
            "repo".into(),
            "repo",
            None,
            HookPhase::PreTurn,
        )
        .unwrap();
        assert!(res.ok);
        assert!(res.stdout.trim().contains("pre"));
    }
}
