//! Streaming `git clone --progress` runner with cancellation and safe cleanup.
use crate::source::{parse_clone_source, GitProtocol};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    io::Read,
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneRequest {
    pub url: String,
    pub destination: PathBuf,
    pub branch: Option<String>,
    pub shallow: bool,
    pub submodules: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneProgress {
    pub phase: String,
    pub percent: Option<u8>,
    pub detail: String,
}

#[derive(Clone, Debug)]
pub struct CommandConfig {
    pub git_binary: PathBuf,
    pub env: Vec<(String, String)>,
    /// Disabled in production; tests may enable local bare-repository cloning.
    pub allow_local_path: bool,
}

impl Default for CommandConfig {
    fn default() -> Self {
        Self {
            git_binary: PathBuf::from("git"),
            env: Vec::new(),
            allow_local_path: false,
        }
    }
}

/// Clone a repository while streaming progress updates and supporting
/// cancellation. If the destination directory did not exist beforehand, it is
/// removed on failure or cancellation.
pub fn clone_repository<F>(
    request: &CloneRequest,
    config: &CommandConfig,
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<PathBuf, String>
where
    F: FnMut(CloneProgress),
{
    let url = request.url.trim();
    if url.is_empty() || url.starts_with('-') {
        return Err("Enter a valid repository URL.".into());
    }
    if !config.allow_local_path {
        parse_clone_source(url, GitProtocol::Https)?;
    }
    if let Some(branch) = request.branch.as_deref() {
        let branch = branch.trim();
        if branch.is_empty() || branch.starts_with('-') {
            return Err("Enter a valid branch name.".into());
        }
    }
    let parent = request
        .destination
        .parent()
        .ok_or_else(|| "Choose a valid destination folder.".to_owned())?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("Could not create destination folder: {e}"))?;

    let existed_before = request.destination.exists();

    let mut command = Command::new(&config.git_binary);
    command
        .arg("-c")
        .arg("protocol.ext.allow=never")
        .arg("clone")
        .arg("--progress");
    if let Some(branch) = request
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
    {
        command.arg("--branch").arg(branch);
    }
    if request.shallow {
        command.arg("--depth").arg("1");
    }
    if request.submodules {
        command.arg("--recurse-submodules");
    }
    command
        .arg("--")
        .arg(url)
        .arg(&request.destination)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    for (key, value) in &config.env {
        command.env(key, value);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    on_progress(CloneProgress {
        phase: "Starting clone…".into(),
        percent: None,
        detail: url.to_owned(),
    });

    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not run Git: {e}"))?;
    let stderr = child.stderr.take();
    let (tx, rx) = mpsc::channel::<String>();
    let reader = stderr.map(|mut pipe| {
        std::thread::spawn(move || {
            let mut buf = [0u8; 1024];
            let mut current = Vec::new();
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        for &byte in &buf[..n] {
                            if byte == b'\r' || byte == b'\n' {
                                if !current.is_empty() {
                                    let line = String::from_utf8_lossy(&current).trim().to_owned();
                                    current.clear();
                                    if !line.is_empty() {
                                        let _ = tx.send(line);
                                    }
                                }
                            } else if current.len() < 4096 {
                                current.push(byte);
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            if !current.is_empty() {
                let line = String::from_utf8_lossy(&current).trim().to_owned();
                if !line.is_empty() {
                    let _ = tx.send(line);
                }
            }
        })
    });

    let mut recent_lines: VecDeque<String> = VecDeque::new();
    let mut record = |line: String, on_progress: &mut F| {
        if let Some(progress) = parse_progress_line(&line) {
            on_progress(progress);
        }
        if recent_lines.len() >= 24 {
            recent_lines.pop_front();
        }
        recent_lines.push_back(line);
    };

    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(handle) = reader {
                let _ = handle.join();
            }
            cleanup_partial(&request.destination, existed_before);
            return Err("Clone cancelled.".into());
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(line) => record(line, &mut on_progress),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                break child.wait().map_err(|e| e.to_string())?;
            }
        }
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
    };

    if let Some(handle) = reader {
        let _ = handle.join();
    }
    while let Ok(line) = rx.try_recv() {
        record(line, &mut on_progress);
    }

    if !status.success() {
        cleanup_partial(&request.destination, existed_before);
        let lines: Vec<&str> = recent_lines.iter().map(String::as_str).collect();
        return Err(friendly_git_error(&lines));
    }

    let resolved =
        std::fs::canonicalize(&request.destination).unwrap_or_else(|_| request.destination.clone());
    Ok(simplify_windows_path(resolved))
}

const WINDOWS_MAX_PATH: usize = 259;

const WINDOWS_RESERVED_NAMES: [&str; 22] = [
    "AUX", "NUL", "PRN", "CON", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn is_valid_win32_component(segment: &str) -> bool {
    if segment.is_empty() || segment == "." || segment == ".." {
        return false;
    }
    if segment.encode_utf16().count() > 255 {
        return false;
    }
    if segment.bytes().any(|b| {
        matches!(
            b,
            0..=31 | b'<' | b'>' | b':' | b'"' | b'/' | b'\\' | b'|' | b'?' | b'*'
        )
    }) {
        return false;
    }
    if segment.ends_with([' ', '.']) {
        return false;
    }
    let stem = segment
        .split('.')
        .next()
        .unwrap_or(segment)
        .trim_end_matches([' ', '.']);
    if stem.len() <= 4
        && WINDOWS_RESERVED_NAMES
            .iter()
            .any(|reserved| stem.eq_ignore_ascii_case(reserved))
    {
        return false;
    }
    true
}

fn simplify_windows_verbatim_str(raw: &str) -> Option<String> {
    let body = raw
        .strip_prefix(r"\\?\")
        .or_else(|| raw.strip_prefix("//?/"))?;

    let (prefix, tail, min_components) = if body.len() >= 4
        && body.as_bytes()[..3].eq_ignore_ascii_case(b"UNC")
        && matches!(body.as_bytes()[3], b'\\' | b'/')
    {
        (r"\\".to_owned(), &body[4..], 2usize)
    } else if body.len() >= 3
        && body.as_bytes()[0].is_ascii_alphabetic()
        && body.as_bytes()[1] == b':'
        && matches!(body.as_bytes()[2], b'\\' | b'/')
    {
        (format!(r"{}:\", &body[..1]), &body[3..], 0usize)
    } else {
        return None;
    };

    if tail.starts_with(['\\', '/']) {
        return None;
    }
    let trailing_sep = !tail.is_empty() && tail.ends_with(['\\', '/']);
    let body_without_trailing = if trailing_sep {
        &tail[..tail.len() - 1]
    } else {
        tail
    };
    let mut parts = Vec::new();
    if !body_without_trailing.is_empty() {
        for segment in body_without_trailing.split(['\\', '/']) {
            if !is_valid_win32_component(segment) {
                return None;
            }
            parts.push(segment);
        }
    }
    if parts.len() < min_components {
        return None;
    }

    let mut simplified = prefix;
    if !parts.is_empty() {
        simplified.push_str(&parts.join(r"\"));
        if trailing_sep {
            simplified.push('\\');
        }
    }
    if simplified.encode_utf16().count() > WINDOWS_MAX_PATH {
        return None;
    }
    Some(simplified)
}

fn simplify_windows_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(simplified) = path.to_str().and_then(simplify_windows_verbatim_str) {
            return PathBuf::from(simplified);
        }
    }
    path
}

fn cleanup_partial(destination: &PathBuf, existed_before: bool) {
    if !existed_before && destination.exists() {
        let _ = std::fs::remove_dir_all(destination);
    }
}

/// Parse one stderr line emitted by `git clone --progress`.
pub fn parse_progress_line(line: &str) -> Option<CloneProgress> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let body = trimmed
        .strip_prefix("remote:")
        .map(str::trim)
        .unwrap_or(trimmed);
    if body.starts_with("Cloning into ") {
        return Some(CloneProgress {
            phase: "Cloning repository…".into(),
            percent: None,
            detail: body.to_owned(),
        });
    }
    if let Some((phase, rest)) = body.split_once(':') {
        let phase = phase.trim();
        let recognized = matches!(
            phase,
            "Enumerating objects"
                | "Counting objects"
                | "Compressing objects"
                | "Receiving objects"
                | "Resolving deltas"
                | "Updating files"
                | "Filtering content"
        );
        if recognized {
            let percent = parse_percent(rest);
            return Some(CloneProgress {
                phase: format!("{phase}…"),
                percent,
                detail: body.to_owned(),
            });
        }
    }
    None
}

fn parse_percent(rest: &str) -> Option<u8> {
    let before_pct = rest.split('%').next()?;
    let digits: String = before_pct
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<u8>().ok().map(|p| p.min(100))
}

/// Turn raw Git stderr lines into a concise, actionable error message.
pub fn friendly_git_error(lines: &[&str]) -> String {
    let joined = lines.join("\n");
    let lower = joined.to_ascii_lowercase();
    if lower.contains("host key verification failed") {
        return "SSH host key verification failed. Connect to this host once in a terminal (or use HTTPS) and try again.".into();
    }
    if lower.contains("permission denied (publickey)") {
        return "SSH authentication failed. Unlock your SSH key or add it to ssh-agent, or clone with HTTPS.".into();
    }
    if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("terminal prompts disabled")
    {
        return "Authentication failed. Sign in with your Git credential helper or GitHub CLI (`gh auth login`), or use SSH.".into();
    }
    if lower.contains("repository not found")
        || lower.contains("not found") && lower.contains("fatal:")
    {
        return "Repository not found, or you do not have access to it.".into();
    }
    if lower.contains("could not resolve host") {
        return "Could not reach the Git host. Check your network connection and URL.".into();
    }
    if lower.contains("remote branch") && lower.contains("not found") {
        return "The requested branch was not found on the remote repository.".into();
    }
    if let Some(fatal) = lines.iter().rev().find(|line| {
        line.trim_start().starts_with("fatal:") || line.trim_start().starts_with("error:")
    }) {
        return fatal
            .trim_start()
            .trim_start_matches("fatal:")
            .trim_start_matches("error:")
            .trim()
            .to_owned();
    }
    if joined.trim().is_empty() {
        "Git clone failed.".into()
    } else {
        joined.trim().to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_git(cwd: &std::path::Path, args: &[&str]) {
        let out = Command::new("git")
            .current_dir(cwd)
            .args(args)
            .output()
            .expect("git installed");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn parses_git_progress_lines() {
        let p =
            parse_progress_line("Receiving objects:  42% (21/50), 1.20 MiB | 2.40 MiB/s").unwrap();
        assert_eq!(p.phase, "Receiving objects…");
        assert_eq!(p.percent, Some(42));

        let r = parse_progress_line("remote: Compressing objects: 100% (10/10), done.").unwrap();
        assert_eq!(r.phase, "Compressing objects…");
        assert_eq!(r.percent, Some(100));

        assert!(parse_progress_line("random noise").is_none());
    }

    #[test]
    fn maps_common_git_errors_to_friendly_messages() {
        assert!(friendly_git_error(&["Permission denied (publickey)."])
            .contains("SSH authentication failed"));
        assert!(friendly_git_error(&[
            "fatal: could not read Username for 'https://github.com': terminal prompts disabled"
        ])
        .contains("Authentication failed"));
        assert!(friendly_git_error(&["Host key verification failed."])
            .contains("SSH host key verification failed"));
    }

    #[test]
    fn clones_local_bare_repo_and_cleans_up_on_failure() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        let bare = tmp.path().join("origin.git");
        std::fs::create_dir_all(&src).unwrap();
        run_git(&src, &["init", "-b", "main"]);
        run_git(&src, &["config", "user.email", "test@example.invalid"]);
        run_git(&src, &["config", "user.name", "Test"]);
        std::fs::write(src.join("README.md"), "hello\n").unwrap();
        run_git(&src, &["add", "README.md"]);
        run_git(&src, &["commit", "-m", "initial"]);
        run_git(
            tmp.path(),
            &[
                "clone",
                "--bare",
                src.to_str().unwrap(),
                bare.to_str().unwrap(),
            ],
        );

        let dest = tmp.path().join("clones").join("my-repo");
        let cancel = AtomicBool::new(false);
        let mut updates = Vec::new();
        let config = CommandConfig {
            allow_local_path: true,
            ..Default::default()
        };
        let cloned = clone_repository(
            &CloneRequest {
                url: bare.to_string_lossy().into_owned(),
                destination: dest.clone(),
                branch: Some("main".into()),
                shallow: false,
                submodules: false,
            },
            &config,
            &cancel,
            |p| updates.push(p),
        )
        .unwrap();
        assert!(cloned.join("README.md").is_file());
        #[cfg(windows)]
        assert!(
            !cloned.to_string_lossy().starts_with(r"\\?\"),
            "cloned path should not carry verbatim prefix: {}",
            cloned.display()
        );
        assert!(!updates.is_empty());

        // Failing branch cleans up destination directory.
        let bad_dest = tmp.path().join("clones").join("bad-repo");
        let err = clone_repository(
            &CloneRequest {
                url: bare.to_string_lossy().into_owned(),
                destination: bad_dest.clone(),
                branch: Some("does-not-exist".into()),
                shallow: false,
                submodules: false,
            },
            &config,
            &cancel,
            |_| {},
        )
        .unwrap_err();
        assert!(err.contains("branch") || err.contains("not found"));
        assert!(!bad_dest.exists());
    }

    #[test]
    fn simplifies_windows_verbatim_clone_paths_safely() {
        assert_eq!(
            simplify_windows_verbatim_str(r"\\?\C:\Users\dev\my-repo").as_deref(),
            Some(r"C:\Users\dev\my-repo")
        );
        assert_eq!(
            simplify_windows_verbatim_str(r"\\?\UNC\server\share\my-repo").as_deref(),
            Some(r"\\server\share\my-repo")
        );
        assert_eq!(
            simplify_windows_verbatim_str(r"\\?\C:\Users\dev\CON"),
            None
        );
        assert_eq!(
            simplify_windows_verbatim_str(&format!(r"\\?\C:\{}", "a".repeat(257))),
            None
        );
    }
}
