//! Shared app updater: one check/install across windows; no I/O on the UI thread.
use crate::{
    runtime::{Database, locked},
    theme::*,
};
use gpui::{App, Context, Entity, EventEmitter, Global, Role, div, prelude::*, px};
use monocode_core::app_update::{self, Config, Installation, Installed, PackageKind, Update};
use std::{
    ffi::OsString,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};

const FEED_POLL_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);
const LOCAL_GIT_POLL_INTERVAL: Duration = Duration::from_secs(30 * 60);

#[derive(Clone)]
pub(crate) struct Shared(pub Entity<Updater>, Arc<Mutex<InstallGate>>);
impl Global for Shared {}
#[derive(Default)]
struct InstallGate {
    installing: bool,
    quitting: bool,
}

/// A normal quit can cancel a download, but must not interrupt a file swap or
/// a privileged package install. Keep this gate outside the entity borrow so
/// successful installation can call the regular quit path from its callback.
pub(crate) fn defer_quit(cx: &App) -> bool {
    let Some(shared) = cx.try_global::<Shared>() else {
        return false;
    };
    let mut gate = shared.1.lock().unwrap_or_else(|e| e.into_inner());
    gate.quitting = true;
    gate.installing
}
pub(crate) enum Event {
    Changed,
    UpToDate(String),
    Error(String),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Disabled,
    Idle,
    Checking,
    Current,
    Available,
    Downloading,
    Installing,
}
enum Progress {
    Download(u64, Option<u64>),
    Stage(&'static str),
    Installing,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct LocalGitConfig {
    repo_root: PathBuf,
    remote: String,
    branch: String,
    built_sha: String,
    built_short_sha: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct LocalGitUpdate {
    target_sha: String,
    target_short_sha: String,
    commits_ahead: usize,
    summary: String,
    from_remote: bool,
}

impl LocalGitUpdate {
    fn row_label(&self) -> String {
        match (self.commits_ahead, self.from_remote) {
            (1, true) => format!("1 new commit ({})", self.target_short_sha),
            (n, true) if n > 1 => format!("{n} new commits ({})", self.target_short_sha),
            (1, false) => format!("1 local commit ({})", self.target_short_sha),
            (n, false) if n > 1 => format!("{n} local commits ({})", self.target_short_sha),
            _ => format!("Update to {}", self.target_short_sha),
        }
    }

    fn status_line(&self, config: &LocalGitConfig) -> String {
        let head = match (self.commits_ahead, self.from_remote) {
            (1, true) => format!("1 new commit on {}/{}", config.remote, config.branch),
            (n, true) if n > 1 => {
                format!("{n} new commits on {}/{}", config.remote, config.branch)
            }
            (1, false) => "1 local commit ready to install".into(),
            (n, false) if n > 1 => format!("{n} local commits ready to install"),
            (_, true) => format!(
                "New commit {} on {}/{}",
                self.target_short_sha, config.remote, config.branch
            ),
            (_, false) => format!("Local commit {} ready to install", self.target_short_sha),
        };
        if self.summary.is_empty() {
            head
        } else {
            format!("{head} · {}", self.summary)
        }
    }
}

#[derive(Clone)]
enum Backend {
    Feed(Config),
    LocalGit(LocalGitConfig),
    Disabled,
}

#[derive(Clone)]
enum Pending {
    Feed(Update),
    LocalGit(LocalGitUpdate),
}

pub(crate) fn version() -> &'static str {
    option_env!("MONOCODE_NATIVE_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"))
}
pub(crate) fn channel() -> &'static str {
    option_env!("MONOCODE_NATIVE_UPDATER_CHANNEL")
        .filter(|v| !v.is_empty())
        .unwrap_or(app_update::CHANNEL)
}
pub(crate) fn releases_url() -> &'static str {
    option_env!("MONOCODE_NATIVE_RELEASES_URL")
        .filter(|v| !v.is_empty())
        .unwrap_or("https://github.com/bubb4rd/monocode/releases")
}
pub(crate) fn git_short_sha() -> Option<&'static str> {
    option_env!("MONOCODE_NATIVE_GIT_SHORT_SHA").filter(|v| !v.is_empty())
}
pub(crate) fn display_version() -> String {
    match git_short_sha() {
        Some(sha) => format!("{} ({sha})", version()),
        None => version().to_owned(),
    }
}
fn detect_backend() -> (Backend, Option<String>) {
    if let Some(endpoint) =
        option_env!("MONOCODE_NATIVE_UPDATER_ENDPOINT").filter(|v| !v.is_empty())
    {
        let setup = (|| {
            let key = option_env!("MONOCODE_NATIVE_UPDATER_PUBKEY")
                .filter(|v| !v.is_empty())
                .ok_or("This build has no update verification key")?;
            Config::with_channel(endpoint, key, version(), channel())
        })();
        match setup {
            Ok(config) => (Backend::Feed(config), None),
            Err(error) => (Backend::Disabled, Some(error)),
        }
    } else if let Some(local) = detect_local_git_config() {
        (Backend::LocalGit(local), None)
    } else {
        (Backend::Disabled, None)
    }
}
pub(crate) fn shared(store: Database, cx: &mut App) -> Entity<Updater> {
    if let Some(shared) = cx.try_global::<Shared>() {
        return shared.0.clone();
    }
    let entity = cx.new(|cx| Updater::new(store, cx));
    let gate = entity.read(cx).gate.clone();
    cx.set_global(Shared(entity.clone(), gate));
    entity
}

fn detect_local_git_config() -> Option<LocalGitConfig> {
    if cfg!(test) {
        return None;
    }
    let repo_root = option_env!("MONOCODE_NATIVE_REPO_ROOT")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)?;
    let built_sha = option_env!("MONOCODE_NATIVE_GIT_SHA")
        .filter(|v| !v.is_empty())?
        .to_owned();
    if !repo_root.join(".git").exists() {
        return None;
    }
    let built_short_sha = git_short_sha()
        .map(str::to_owned)
        .unwrap_or_else(|| built_sha.chars().take(8).collect());
    let remote = option_env!("MONOCODE_NATIVE_GIT_REMOTE")
        .filter(|v| !v.is_empty())
        .unwrap_or("origin")
        .to_owned();
    let branch = option_env!("MONOCODE_NATIVE_GIT_BRANCH")
        .filter(|v| !v.is_empty())
        .unwrap_or("main")
        .to_owned();
    Some(LocalGitConfig {
        repo_root,
        remote,
        branch,
        built_sha,
        built_short_sha,
    })
}

fn merge_path_entries(
    mut parts: Vec<PathBuf>,
    extras: &[PathBuf],
    case_insensitive: bool,
) -> Vec<PathBuf> {
    for extra in extras {
        if extra.as_os_str().is_empty() {
            continue;
        }
        let exists = if case_insensitive {
            let needle = extra.to_string_lossy().to_ascii_lowercase();
            parts
                .iter()
                .any(|p| p.to_string_lossy().to_ascii_lowercase() == needle)
        } else {
            parts.iter().any(|p| p == extra)
        };
        if !exists {
            parts.push(extra.clone());
        }
    }
    parts
}

fn augmented_path() -> OsString {
    let current = std::env::var_os("PATH").unwrap_or_default();
    let existing: Vec<PathBuf> = std::env::split_paths(&current)
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    let mut extras = Vec::new();
    #[cfg(windows)]
    {
        if let Some(profile) = std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()) {
            extras.push(PathBuf::from(profile).join(".cargo").join("bin"));
        }
        if let Some(program_files) = std::env::var_os("ProgramFiles").filter(|v| !v.is_empty()) {
            let pf = PathBuf::from(program_files);
            extras.push(pf.join("Git").join("cmd"));
            extras.push(pf.join("Git").join("bin"));
            extras.push(pf.join("PowerShell").join("7"));
        }
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            extras.push(
                PathBuf::from(local_app_data)
                    .join("Programs")
                    .join("Git")
                    .join("cmd"),
            );
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
            extras.push(PathBuf::from(home).join(".cargo/bin"));
        }
        extras.push(PathBuf::from("/opt/homebrew/bin"));
        extras.push(PathBuf::from("/usr/local/bin"));
    }
    let merged = merge_path_entries(existing, &extras, cfg!(windows));
    std::env::join_paths(merged).unwrap_or(current)
}

fn git_command(repo_root: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(repo_root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("PATH", augmented_path());
    cmd
}

fn git_stdout(repo_root: &Path, args: &[&str]) -> Result<String, String> {
    let output = git_command(repo_root)
        .args(args)
        .output()
        .map_err(|e| format!("Failed to run git: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        Err(if err.is_empty() {
            format!("git {} failed", args.join(" "))
        } else {
            err
        })
    }
}

fn rev_list_count(repo_root: &Path, from: &str, to: &str) -> Option<usize> {
    let range = format!("{from}..{to}");
    git_stdout(repo_root, &["rev-list", "--count", &range])
        .ok()?
        .parse()
        .ok()
}

fn check_local_git(config: &LocalGitConfig) -> Result<Option<LocalGitUpdate>, String> {
    let fetch_error = git_stdout(
        &config.repo_root,
        &["fetch", "--quiet", &config.remote, &config.branch],
    )
    .err();

    let remote_ref = format!("{}/{}", config.remote, config.branch);
    if let Ok(remote_sha) = git_stdout(&config.repo_root, &["rev-parse", "--verify", &remote_ref])
        && remote_sha != config.built_sha
    {
        let remote_ahead = rev_list_count(&config.repo_root, &config.built_sha, &remote_ref);
        let built_ahead = rev_list_count(&config.repo_root, &remote_ref, &config.built_sha);
        // Only offer origin/<branch> if it has commits not in the running build
        // (or if built_sha is no longer reachable in the repo). Never downgrade
        // a build that is strictly ahead of origin/<branch>.
        let should_offer = match (remote_ahead, built_ahead) {
            (Some(ahead), _) if ahead > 0 => true,
            (Some(0), Some(ahead)) if ahead > 0 => false,
            (None, _) => true,
            _ => false,
        };
        if should_offer {
            let summary = git_stdout(
                &config.repo_root,
                &["log", "-1", "--format=%s", &remote_ref],
            )
            .unwrap_or_default();
            return Ok(Some(LocalGitUpdate {
                target_short_sha: remote_sha.chars().take(8).collect(),
                target_sha: remote_sha,
                commits_ahead: remote_ahead.unwrap_or(0),
                summary,
                from_remote: true,
            }));
        }
    }

    if let Ok(head_sha) = git_stdout(&config.repo_root, &["rev-parse", "--verify", "HEAD"])
        && head_sha != config.built_sha
    {
        let head_ahead = rev_list_count(&config.repo_root, &config.built_sha, "HEAD");
        if head_ahead.is_some_and(|n| n > 0) {
            let summary = git_stdout(&config.repo_root, &["log", "-1", "--format=%s", "HEAD"])
                .unwrap_or_default();
            return Ok(Some(LocalGitUpdate {
                target_short_sha: head_sha.chars().take(8).collect(),
                target_sha: head_sha,
                commits_ahead: head_ahead.unwrap_or(0),
                summary,
                from_remote: false,
            }));
        }
    }

    if let Some(error) = fetch_error {
        return Err(error);
    }
    Ok(None)
}

fn default_local_git_installation() -> Option<Installation> {
    #[cfg(target_os = "macos")]
    {
        Some(Installation {
            kind: PackageKind::App,
            path: PathBuf::from("/Applications/Monocode Native.app"),
        })
    }
    #[cfg(windows)]
    {
        let local_app_data = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty())?;
        Some(Installation {
            kind: PackageKind::Nsis,
            path: PathBuf::from(local_app_data)
                .join("Programs")
                .join("Monocode Native")
                .join("monocode-gpui.exe"),
        })
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        None
    }
}

#[cfg(windows)]
fn find_powershell() -> PathBuf {
    if let Some(pf) = std::env::var_os("ProgramFiles").filter(|v| !v.is_empty()) {
        let pwsh = PathBuf::from(pf)
            .join("PowerShell")
            .join("7")
            .join("pwsh.exe");
        if pwsh.is_file() {
            return pwsh;
        }
    }
    PathBuf::from("powershell.exe")
}

#[cfg(any(target_os = "macos", windows))]
fn stream_local_install_progress(
    mut child: std::process::Child,
    gate: &Arc<Mutex<InstallGate>>,
    tx: &async_channel::Sender<Progress>,
) -> Result<(), String> {
    let stderr_handle = child.stderr.take().map(|stderr| {
        std::thread::spawn(move || {
            let mut lines = Vec::new();
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    lines.push(trimmed.to_owned());
                    if lines.len() > 20 {
                        lines.remove(0);
                    }
                }
            }
            lines
        })
    });

    if let Some(stdout) = child.stdout.take() {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            match line.trim() {
                "MONOCODE_INSTALL_STAGE=pulling" => {
                    let _ = tx.try_send(Progress::Stage("Pulling…"));
                }
                "MONOCODE_INSTALL_STAGE=building" => {
                    let _ = tx.try_send(Progress::Stage("Building…"));
                }
                "MONOCODE_INSTALL_STAGE=bundling" => {
                    let _ = tx.try_send(Progress::Stage("Bundling…"));
                }
                "MONOCODE_INSTALL_STAGE=installing" => {
                    {
                        let mut guard = gate.lock().unwrap_or_else(|e| e.into_inner());
                        if guard.quitting {
                            let _ = child.kill();
                            let _ = child.wait();
                            return Err("The app is closing; the update was not installed".into());
                        }
                        guard.installing = true;
                    }
                    let _ = tx.send_blocking(Progress::Installing);
                }
                _ => {}
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for local installer: {e}"))?;
    let stderr_lines = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    if !status.success() {
        let detail = stderr_lines
            .iter()
            .rev()
            .take(2)
            .cloned()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" ");
        return Err(if detail.is_empty() {
            format!("Local install failed with status {status}")
        } else {
            detail
        });
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn install_local_git(
    config: &LocalGitConfig,
    update: &LocalGitUpdate,
    installation: &Installation,
    gate: &Arc<Mutex<InstallGate>>,
    tx: &async_channel::Sender<Progress>,
) -> Result<Installed, String> {
    let script = config.repo_root.join("scripts/install-native-macos.sh");
    if !script.is_file() {
        return Err(format!(
            "Installer script not found at {}",
            script.display()
        ));
    }
    let pull_flag = if update.from_remote {
        "--pull"
    } else {
        "--no-pull"
    };
    let child = Command::new("bash")
        .arg(&script)
        .arg(pull_flag)
        .arg("--no-relaunch")
        .arg("--remote")
        .arg(&config.remote)
        .arg("--branch")
        .arg(&config.branch)
        .arg("--dest")
        .arg(&installation.path)
        .current_dir(&config.repo_root)
        .env("PATH", augmented_path())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to launch local installer: {e}"))?;

    stream_local_install_progress(child, gate, tx)?;

    Ok(Installed::Relaunch(
        installation.path.join("Contents/MacOS/monocode-gpui"),
    ))
}

#[cfg(windows)]
fn install_local_git(
    config: &LocalGitConfig,
    update: &LocalGitUpdate,
    installation: &Installation,
    gate: &Arc<Mutex<InstallGate>>,
    tx: &async_channel::Sender<Progress>,
) -> Result<Installed, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let script = config
        .repo_root
        .join("scripts")
        .join("install-native-windows.ps1");
    if !script.is_file() {
        return Err(format!(
            "Installer script not found at {}",
            script.display()
        ));
    }
    let dest_dir = installation
        .path
        .parent()
        .ok_or("Cannot locate the Windows installation directory")?;
    let pull_flag = if update.from_remote {
        "-Pull"
    } else {
        "-NoPull"
    };
    let child = Command::new(find_powershell())
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&script)
        .arg(pull_flag)
        .arg("-Relaunch")
        .arg("-DeferSwapPid")
        .arg(std::process::id().to_string())
        .arg("-Remote")
        .arg(&config.remote)
        .arg("-Branch")
        .arg(&config.branch)
        .arg("-Dest")
        .arg(dest_dir)
        .current_dir(&config.repo_root)
        .env("PATH", augmented_path())
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to launch Windows local installer: {e}"))?;

    stream_local_install_progress(child, gate, tx)?;
    Ok(Installed::InstallerStarted)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn install_local_git(
    _config: &LocalGitConfig,
    _update: &LocalGitUpdate,
    _installation: &Installation,
    _gate: &Arc<Mutex<InstallGate>>,
    _tx: &async_channel::Sender<Progress>,
) -> Result<Installed, String> {
    Err("Run `npm run native:build` in your checkout to install local fork updates.".into())
}

pub(crate) struct Updater {
    backend: Backend,
    installation: Option<Installation>,
    store: Database,
    phase: Phase,
    pending: Option<Pending>,
    progress: Option<u64>,
    stage_label: Option<&'static str>,
    message: Option<String>,
    poll: Option<gpui::Task<()>>,
    gate: Arc<Mutex<InstallGate>>,
}
impl EventEmitter<Event> for Updater {}
impl Updater {
    fn new(store: Database, cx: &mut Context<Self>) -> Self {
        let (backend, message) = detect_backend();
        let installation = if cfg!(test) {
            None
        } else {
            Installation::detect().ok()
        };
        let poll_interval = match &backend {
            Backend::Feed(_) => Some(FEED_POLL_INTERVAL),
            Backend::LocalGit(_) => Some(LOCAL_GIT_POLL_INTERVAL),
            Backend::Disabled => None,
        };
        let mut this = Self {
            phase: if poll_interval.is_some() {
                Phase::Idle
            } else {
                Phase::Disabled
            },
            backend,
            installation,
            store,
            pending: None,
            progress: None,
            stage_label: None,
            message,
            poll: None,
            gate: Arc::new(Mutex::new(InstallGate::default())),
        };
        if let Some(interval) = poll_interval {
            this.check(false, cx);
            this.poll = Some(cx.spawn(async move |this, cx| {
                loop {
                    cx.background_executor().timer(interval).await;
                    if this.update(cx, |this, cx| this.check(false, cx)).is_err() {
                        break;
                    }
                }
            }));
        }
        this
    }
    fn busy(&self) -> bool {
        matches!(
            self.phase,
            Phase::Checking | Phase::Downloading | Phase::Installing
        )
    }
    pub(crate) fn is_disabled(&self) -> bool {
        matches!(self.backend, Backend::Disabled)
    }
    pub(crate) fn actionable(&self) -> bool {
        matches!(
            self.phase,
            Phase::Available | Phase::Downloading | Phase::Installing
        )
    }
    fn changed(&self, cx: &mut Context<Self>) {
        cx.emit(Event::Changed);
        cx.notify();
    }
    pub(crate) fn check(&mut self, manual: bool, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let backend = self.backend.clone();
        if matches!(backend, Backend::Disabled) {
            self.changed(cx);
            return;
        }
        self.phase = Phase::Checking;
        self.message = None;
        self.changed(cx);
        let installation = self.installation.clone();
        let work = cx.background_executor().spawn(async move {
            match backend {
                Backend::Feed(config) => {
                    let installation = match installation {
                        Some(installation) => installation,
                        None => Installation::detect()?,
                    };
                    let update = app_update::check(&config, &installation)?;
                    Ok::<_, String>((Some(installation), update.map(Pending::Feed)))
                }
                Backend::LocalGit(config) => {
                    let installation = installation.or_else(|| Installation::detect().ok());
                    let update = check_local_git(&config)?;
                    Ok::<_, String>((installation, update.map(Pending::LocalGit)))
                }
                Backend::Disabled => Ok((installation, None)),
            }
        });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok((installation, update)) => {
                        if installation.is_some() {
                            this.installation = installation;
                        }
                        let is_current = update.is_none();
                        this.phase = if is_current {
                            Phase::Current
                        } else {
                            Phase::Available
                        };
                        this.pending = update;
                        if manual && is_current {
                            cx.emit(Event::UpToDate(this.current_status_line()));
                        }
                    }
                    Err(error) => {
                        this.phase = if this.pending.is_some() {
                            Phase::Available
                        } else {
                            Phase::Idle
                        };
                        this.message = Some(error.clone());
                        if manual {
                            cx.emit(Event::Error(format!("Couldn’t check for updates: {error}")));
                        }
                    }
                }
                this.changed(cx);
            });
        })
        .detach();
    }
    fn install(&mut self, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let Some(pending) = self.pending.clone() else {
            return;
        };
        let installation = match self.installation.clone() {
            Some(installation) => installation,
            None => match Installation::detect() {
                Ok(installation) => {
                    self.installation = Some(installation.clone());
                    installation
                }
                Err(error) => {
                    if matches!(self.backend, Backend::LocalGit(_))
                        && let Some(fallback) = default_local_git_installation()
                    {
                        self.installation = Some(fallback.clone());
                        fallback
                    } else {
                        self.message = Some(error.clone());
                        cx.emit(Event::Error(format!(
                            "Couldn’t install the update: {error}"
                        )));
                        self.changed(cx);
                        return;
                    }
                }
            },
        };
        self.phase = Phase::Downloading;
        self.progress = matches!(pending, Pending::Feed(_)).then_some(0);
        self.stage_label = match pending {
            Pending::Feed(_) => None,
            Pending::LocalGit(ref u) => Some(if u.from_remote {
                "Pulling…"
            } else {
                "Building…"
            }),
        };
        self.message = None;
        self.changed(cx); // Close the double-click window before starting I/O.
        let backend = self.backend.clone();
        let store = self.store.clone();
        let gate = self.gate.clone();
        let (tx, rx) = async_channel::bounded(8);
        let work = cx.background_executor().spawn(async move {
            let result = match (backend, pending) {
                (Backend::Feed(_), Pending::Feed(update)) => {
                    let result = (|| {
                        let mut last_bytes = 0;
                        let mut last_percent = None;
                        let download = update.download(|n, total| {
                            let percent = total
                                .filter(|n| *n > 0)
                                .map(|total| n.saturating_mul(100) / total);
                            if (percent.is_some() && percent != last_percent)
                                || (percent.is_none() && n - last_bytes >= 1024 * 1024)
                            {
                                let _ = tx.try_send(Progress::Download(n, total));
                                last_percent = percent;
                                last_bytes = n;
                            }
                        })?;
                        {
                            let mut gate = gate.lock().unwrap_or_else(|e| e.into_inner());
                            if gate.quitting {
                                return Err(
                                    "The app is closing; the update was not installed".into()
                                );
                            }
                            gate.installing = true;
                        }
                        let _ = tx.send_blocking(Progress::Installing);
                        locked(&store)?.save_setting(
                            "monocode.installedUpdate",
                            &serde_json::json!({"version": update.version.to_string()}).to_string(),
                        )?;
                        locked(&store)?.save_setting(
                            "monocode.nativeReleaseNotes",
                            &serde_json::json!({
                                "version": update.version.to_string(),
                                "body": update.notes
                            })
                            .to_string(),
                        )?;
                        update.install(download, &installation)
                    })();
                    if result.is_err() {
                        let _ = locked(&store)
                            .and_then(|store| store.save_setting("monocode.installedUpdate", ""));
                    }
                    result
                }
                (Backend::LocalGit(config), Pending::LocalGit(update)) => {
                    install_local_git(&config, &update, &installation, &gate, &tx)
                }
                _ => Err("Update backend does not match pending update".into()),
            };
            gate.lock().unwrap_or_else(|e| e.into_inner()).installing = false;
            result
        });
        cx.spawn(async move |this, cx| {
            while let Ok(progress) = rx.recv().await {
                if this
                    .update(cx, |this, cx| {
                        match progress {
                            Progress::Download(n, total) => {
                                this.progress = total
                                    .filter(|n| *n > 0)
                                    .map(|total| (n.saturating_mul(100) / total).min(100))
                            }
                            Progress::Stage(label) => {
                                this.stage_label = Some(label);
                            }
                            Progress::Installing => {
                                this.phase = Phase::Installing;
                                this.stage_label = None;
                            }
                        }
                        this.changed(cx);
                    })
                    .is_err()
                {
                    return;
                }
            }
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                this.stage_label = None;
                match result {
                    Ok(Installed::Relaunch(path)) => {
                        if let Err(error) = app_update::schedule_relaunch(&path) {
                            this.phase = Phase::Available;
                            this.message = Some(error.clone());
                            cx.emit(Event::Error(format!(
                                "The update was installed. Reopen Monocode Native to finish: {error}"
                            )));
                            this.changed(cx);
                        } else {
                            crate::quit(cx);
                        }
                    }
                    Ok(Installed::InstallerStarted) => crate::quit(cx),
                    Err(error) => {
                        this.phase = Phase::Available;
                        this.message = Some(error.clone());
                        cx.emit(Event::Error(format!(
                            "Couldn’t install the update: {error}"
                        )));
                        this.changed(cx);
                        if this.gate.lock().unwrap_or_else(|e| e.into_inner()).quitting {
                            crate::quit(cx);
                        }
                    }
                }
            });
        })
        .detach();
    }
}
/// What the updater offers right now, for Settings' About button.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Action {
    Check,
    Install(String),
    Busy(String),
    OpenReleases,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct StatusInfo {
    pub text: String,
    pub is_error: bool,
}
pub(crate) fn action(entity: &Entity<Updater>, cx: &App) -> Action {
    let state = entity.read(cx);
    match state.phase {
        Phase::Available => Action::Install(state.install_button_label()),
        Phase::Checking => Action::Busy("Checking…".into()),
        Phase::Downloading | Phase::Installing => Action::Busy(state.progress_label()),
        Phase::Disabled => Action::OpenReleases,
        Phase::Idle | Phase::Current => Action::Check,
    }
}
fn is_fork_build() -> bool {
    channel() == app_update::FORK_CHANNEL || version().contains("-fork.")
}
fn source_badge_for(
    backend: &Backend,
    is_homebrew: bool,
    is_fork: bool,
    is_debug: bool,
) -> Option<String> {
    match backend {
        Backend::LocalGit(_) => Some("Local checkout".into()),
        Backend::Feed(cfg) => {
            let fork = is_fork || cfg.channel == app_update::FORK_CHANNEL;
            match (fork, is_homebrew) {
                (true, true) => Some("Fork · Homebrew".into()),
                (true, false) => Some("Fork".into()),
                (false, true) => Some("Homebrew".into()),
                (false, false) => None,
            }
        }
        Backend::Disabled => {
            if is_homebrew {
                Some(if is_fork {
                    "Fork · Homebrew".into()
                } else {
                    "Homebrew".into()
                })
            } else if is_debug {
                Some("Dev build".into())
            } else if is_fork {
                Some("Fork".into())
            } else {
                None
            }
        }
    }
}
pub(crate) fn source_badge(entity: &Entity<Updater>, cx: &App) -> Option<String> {
    let state = entity.read(cx);
    let is_homebrew = state
        .installation
        .as_ref()
        .is_some_and(Installation::is_homebrew_cask);
    source_badge_for(
        &state.backend,
        is_homebrew,
        is_fork_build(),
        cfg!(debug_assertions),
    )
}
/// A line for Settings' About description: always accurate for the current phase.
pub(crate) fn status_info(entity: &Entity<Updater>, cx: &App) -> StatusInfo {
    let state = entity.read(cx);
    state.status_info()
}
pub(crate) fn install(entity: &Entity<Updater>, cx: &mut App) {
    entity.update(cx, |updater, cx| updater.install(cx));
}
impl Updater {
    fn current_status_line(&self) -> String {
        match &self.backend {
            Backend::LocalGit(cfg) => format!(
                "Up to date with {}/{} ({}).",
                cfg.remote, cfg.branch, cfg.built_short_sha
            ),
            _ => "You’re on the latest version.".into(),
        }
    }
    fn status_info(&self) -> StatusInfo {
        match self.phase {
            Phase::Checking => {
                let text = match &self.backend {
                    Backend::LocalGit(cfg) => {
                        format!("Checking {}/{} for updates…", cfg.remote, cfg.branch)
                    }
                    _ => "Checking for updates…".into(),
                };
                StatusInfo {
                    text,
                    is_error: false,
                }
            }
            Phase::Current => StatusInfo {
                text: self.current_status_line(),
                is_error: false,
            },
            Phase::Available => {
                if let Some(message) = &self.message {
                    return StatusInfo {
                        text: message.clone(),
                        is_error: true,
                    };
                }
                let text = match (&self.backend, &self.pending) {
                    (Backend::LocalGit(cfg), Some(Pending::LocalGit(update))) => {
                        update.status_line(cfg)
                    }
                    (_, Some(Pending::Feed(update))) => {
                        format!("Version {} is available.", update.version)
                    }
                    _ => "An update is available.".into(),
                };
                StatusInfo {
                    text,
                    is_error: false,
                }
            }
            Phase::Downloading | Phase::Installing => {
                let text = match &self.backend {
                    Backend::LocalGit(cfg) => format!(
                        "{} from {}…",
                        self.progress_label().trim_end_matches('…'),
                        cfg.repo_root.display()
                    ),
                    _ => self.progress_label(),
                };
                StatusInfo {
                    text,
                    is_error: false,
                }
            }
            Phase::Idle => {
                if let Some(message) = &self.message {
                    return StatusInfo {
                        text: message.clone(),
                        is_error: true,
                    };
                }
                let text = match &self.backend {
                    Backend::LocalGit(cfg) => {
                        format!(
                            "Rebuilds from local checkout ({}/{}).",
                            cfg.remote, cfg.branch
                        )
                    }
                    Backend::Feed(_) => "Automatic updates are enabled.".into(),
                    Backend::Disabled => "Download updates from GitHub Releases.".into(),
                };
                StatusInfo {
                    text,
                    is_error: false,
                }
            }
            Phase::Disabled => {
                if let Some(message) = &self.message {
                    return StatusInfo {
                        text: message.clone(),
                        is_error: true,
                    };
                }
                let text = if self
                    .installation
                    .as_ref()
                    .is_some_and(Installation::is_homebrew_cask)
                {
                    "Installed via Homebrew. Upgrade with `brew upgrade --cask --greedy monocode-native` or view GitHub Releases."
                        .into()
                } else if cfg!(debug_assertions) {
                    "Development build — install updates from your checkout or GitHub Releases."
                        .into()
                } else if cfg!(target_os = "macos") {
                    "Manual build — install packaged updates via Homebrew or GitHub Releases."
                        .into()
                } else {
                    "Manual build — install packaged updates from GitHub Releases.".into()
                };
                StatusInfo {
                    text,
                    is_error: false,
                }
            }
        }
    }
    fn install_button_label(&self) -> String {
        match &self.pending {
            Some(Pending::Feed(u)) => format!("Update to {}", u.version),
            Some(Pending::LocalGit(u)) => format!("Install update ({})", u.target_short_sha),
            None => "Update".into(),
        }
    }
    fn row_available_label(&self) -> String {
        match &self.pending {
            Some(Pending::Feed(u)) => format!("Update to v{}", u.version),
            Some(Pending::LocalGit(u)) => u.row_label(),
            None => "Update available".into(),
        }
    }
    fn row_current_badge(&self) -> String {
        match &self.backend {
            Backend::LocalGit(cfg) => cfg.built_short_sha.clone(),
            _ => format!("v{}", version()),
        }
    }
    fn progress_label(&self) -> String {
        match self.phase {
            Phase::Installing => "Installing…".into(),
            _ => {
                if let Some(stage) = self.stage_label {
                    return stage.into();
                }
                self.progress
                    .map(|p| format!("Downloading {p}%"))
                    .unwrap_or_else(|| "Downloading…".into())
            }
        }
    }
}
/// The sidebar's update card, shown while an update is available or installing.
pub(crate) fn row(entity: Entity<Updater>, cx: &App) -> gpui::AnyElement {
    let action = entity.clone();
    let state = entity.read(cx);
    let available = state.phase == Phase::Available;
    // Matches the desktop footer: one line, accent-tinted until it starts.
    let label = if available {
        state.row_available_label()
    } else {
        state.progress_label()
    };
    let current_badge = state.row_current_badge();
    let glyph = if state.busy() {
        crate::pulse::looping(
            "native-update-spin",
            Duration::from_secs(1),
            crate::pulse::Rate::Smooth,
            |turn| {
                icon("loader", 16.)
                    .text_color(content(0.7))
                    .with_transformation(gpui::Transformation::rotate(gpui::percentage(turn)))
            },
        )
        .into_any_element()
    } else {
        icon("arrow-down-circle", 16.)
            .text_color(accent_color())
            .into_any_element()
    };
    let mut button = div()
        .id("install-native-update")
        .role(Role::Button)
        .rounded(px(8.))
        .px_2()
        .py_2()
        .flex()
        .items_center()
        .gap_2()
        .bg(if available {
            accent_color().opacity(0.15)
        } else {
            content(0.05)
        })
        .text_color(content(if available { 1. } else { 0.75 }))
        .child(
            div()
                .size(px(18.))
                .flex_shrink_0()
                .flex()
                .items_center()
                .justify_center()
                .child(glyph),
        )
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(px(12.))
                        .font_weight(gpui::FontWeight::MEDIUM)
                        .child(label),
                )
                .child(
                    div()
                        .flex_shrink_0()
                        .text_size(px(11.))
                        .text_color(content(0.4))
                        .child(current_badge),
                ),
        );
    if available {
        button = button
            .aria_label("Install the available Monocode Native update")
            .cursor_pointer()
            .hover(|s| s.bg(accent_color().opacity(0.2)))
            .on_click(move |_, _, cx| action.update(cx, |updater, cx| updater.install(cx)));
    }
    div()
        .id("native-app-update")
        .role(Role::Status)
        .w_full()
        .min_w_0()
        .child(button)
        .into_any_element()
}

pub(crate) fn cli_version() {
    println!("Monocode Native {}", display_version());
    match Installation::detect() {
        Ok(installation) => {
            let source = if installation.is_homebrew_cask() {
                " (Homebrew Cask)"
            } else {
                ""
            };
            println!("Install: {}{source}", installation.path.display());
        }
        Err(_) => {
            if let Ok(exe) = std::env::current_exe() {
                println!("Executable: {}", exe.display());
            }
        }
    }
    let (backend, config_error) = detect_backend();
    match backend {
        Backend::Feed(config) => {
            println!("Updater: signed release feed ({})", config.channel);
            println!("Feed: {}", config.endpoint);
        }
        Backend::LocalGit(cfg) => {
            println!(
                "Updater: local git checkout ({}, {}/{})",
                cfg.repo_root.display(),
                cfg.remote,
                cfg.branch
            );
        }
        Backend::Disabled => {
            if let Some(error) = config_error {
                println!("Updater: disabled ({error})");
            } else {
                println!("Updater: manual ({})", releases_url());
            }
        }
    }
}

pub(crate) fn cli_check_update() -> Result<(), String> {
    let (backend, config_error) = detect_backend();
    match backend {
        Backend::Feed(config) => {
            let installation = Installation::detect()?;
            match app_update::check(&config, &installation)? {
                Some(update) => {
                    println!("Update available: {} -> {}", config.current, update.version);
                    println!("Run `monocode update` to install.");
                }
                None => {
                    println!("Monocode Native {} is up to date.", config.current);
                }
            }
            Ok(())
        }
        Backend::LocalGit(cfg) => match check_local_git(&cfg)? {
            Some(update) => {
                println!("Update available: {}", update.status_line(&cfg));
                println!("Run `monocode update` to rebuild and install.");
                Ok(())
            }
            None => {
                println!(
                    "Up to date with {}/{} ({}).",
                    cfg.remote, cfg.branch, cfg.built_short_sha
                );
                Ok(())
            }
        },
        Backend::Disabled => {
            if let Some(error) = config_error {
                return Err(error);
            }
            if Installation::detect().is_ok_and(|i| i.is_homebrew_cask()) {
                println!("This build does not have an embedded update feed.");
                println!("Upgrade with: brew upgrade --cask --greedy monocode-native");
            } else {
                println!("This build does not have an embedded update feed. Download releases at:");
                println!("  {}", releases_url());
            }
            Ok(())
        }
    }
}

pub(crate) fn cli_update(relaunch: bool) -> Result<(), String> {
    use std::io::Write;
    let (backend, config_error) = detect_backend();
    match backend {
        Backend::Feed(config) => {
            let installation = Installation::detect()?;
            println!("Checking for updates ({})…", config.channel);
            let Some(update) = app_update::check(&config, &installation)? else {
                println!("Monocode Native {} is already up to date.", config.current);
                return Ok(());
            };
            println!("Downloading Monocode Native {}…", update.version);
            let mut last_percent = None;
            let download = update.download(|downloaded, total| {
                if let Some(total) = total.filter(|n| *n > 0) {
                    let pct = (downloaded.saturating_mul(100) / total).min(100);
                    if last_percent != Some(pct) && (pct % 10 == 0 || pct == 100) {
                        eprint!("\rDownloading… {pct}%");
                        let _ = std::io::stderr().flush();
                        last_percent = Some(pct);
                    }
                }
            })?;
            if last_percent.is_some() {
                eprintln!();
            }
            println!(
                "Verifying signature and installing to {}…",
                installation.path.display()
            );
            let installed = update.install_with_relaunch(download, &installation, relaunch)?;
            println!("Updated Monocode Native to {}.", update.version);
            match installed {
                Installed::Relaunch(executable) => {
                    if relaunch {
                        #[cfg(target_os = "macos")]
                        {
                            let _ = Command::new("/usr/bin/osascript")
                                .args(["-e", r#"tell application id "dev.usemono.gpui" to quit"#])
                                .status();
                            std::thread::sleep(Duration::from_millis(600));
                            if let Some(app) = executable.ancestors().nth(3) {
                                let _ = Command::new("/usr/bin/open").arg(app).status();
                            }
                        }
                        #[cfg(not(target_os = "macos"))]
                        {
                            let _ = app_update::schedule_relaunch(&executable);
                        }
                    } else {
                        println!("Restart Monocode Native if it is currently running.");
                    }
                }
                Installed::InstallerStarted => {
                    println!("Installer started.");
                }
            }
            Ok(())
        }
        Backend::LocalGit(cfg) => {
            println!(
                "Checking {}/{} in {}…",
                cfg.remote,
                cfg.branch,
                cfg.repo_root.display()
            );
            let Some(update) = check_local_git(&cfg)? else {
                println!(
                    "Up to date with {}/{} ({}).",
                    cfg.remote, cfg.branch, cfg.built_short_sha
                );
                return Ok(());
            };
            println!("Installing {}…", update.status_line(&cfg));
            #[cfg(target_os = "macos")]
            {
                let script = cfg.repo_root.join("scripts/install-native-macos.sh");
                if !script.is_file() {
                    return Err(format!(
                        "Installer script not found at {}",
                        script.display()
                    ));
                }
                let installation = Installation::detect().ok();
                let dest = installation
                    .map(|i| i.path)
                    .unwrap_or_else(|| PathBuf::from("/Applications/Monocode Native.app"));
                let status = Command::new("bash")
                    .arg(&script)
                    .arg(if update.from_remote {
                        "--pull"
                    } else {
                        "--no-pull"
                    })
                    .arg(if relaunch {
                        "--relaunch"
                    } else {
                        "--no-relaunch"
                    })
                    .arg("--remote")
                    .arg(&cfg.remote)
                    .arg("--branch")
                    .arg(&cfg.branch)
                    .arg("--dest")
                    .arg(&dest)
                    .current_dir(&cfg.repo_root)
                    .env("PATH", augmented_path())
                    .status()
                    .map_err(|e| format!("Failed to run installer: {e}"))?;
                if !status.success() {
                    return Err(format!("Local install failed with status {status}"));
                }
                Ok(())
            }
            #[cfg(windows)]
            {
                let script = cfg
                    .repo_root
                    .join("scripts")
                    .join("install-native-windows.ps1");
                if !script.is_file() {
                    return Err(format!(
                        "Installer script not found at {}",
                        script.display()
                    ));
                }
                let installation = Installation::detect()
                    .ok()
                    .or_else(default_local_git_installation)
                    .ok_or(
                        "Cannot determine Windows installation directory (LOCALAPPDATA unset)",
                    )?;
                let dest_dir = installation
                    .path
                    .parent()
                    .ok_or("Cannot locate the Windows installation directory")?;
                let status = Command::new(find_powershell())
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-ExecutionPolicy",
                        "Bypass",
                        "-File",
                    ])
                    .arg(&script)
                    .arg(if update.from_remote {
                        "-Pull"
                    } else {
                        "-NoPull"
                    })
                    .arg(if relaunch { "-Relaunch" } else { "-NoRelaunch" })
                    .arg("-DeferSwapPid")
                    .arg(std::process::id().to_string())
                    .arg("-Remote")
                    .arg(&cfg.remote)
                    .arg("-Branch")
                    .arg(&cfg.branch)
                    .arg("-Dest")
                    .arg(dest_dir)
                    .current_dir(&cfg.repo_root)
                    .env("PATH", augmented_path())
                    .status()
                    .map_err(|e| format!("Failed to run Windows installer: {e}"))?;
                if !status.success() {
                    return Err(format!("Local install failed with status {status}"));
                }
                Ok(())
            }
            #[cfg(not(any(target_os = "macos", windows)))]
            {
                let _ = relaunch;
                Err("Run `npm run native:build` in your checkout to install local updates.".into())
            }
        }
        Backend::Disabled => {
            if let Some(error) = config_error {
                return Err(error);
            }
            if Installation::detect().is_ok_and(|i| i.is_homebrew_cask()) {
                println!("This build has no embedded update feed; upgrade via Homebrew:");
                println!("  brew upgrade --cask --greedy monocode-native");
            } else {
                println!("This build has no embedded update feed. Download the latest release at:");
                println!("  {}", releases_url());
                #[cfg(target_os = "macos")]
                {
                    println!("Or install via Homebrew:");
                    println!("  brew install --cask bubb4rd/tap/monocode-native");
                }
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::TestAppContext;
    use std::sync::{Arc, Mutex};

    fn run_git(dir: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }

    #[gpui::test]
    fn quit_waits_for_installation_to_finish(cx: &mut TestAppContext) {
        let store = Arc::new(Mutex::new(
            monocode_core::store::Store::open(std::path::Path::new(":memory:")).unwrap(),
        ));
        let updater = cx.update(|cx| shared(store, cx));
        let gate = updater.read_with(cx, |updater, _| updater.gate.clone());
        gate.lock().unwrap().installing = true;
        assert!(cx.update(|cx| defer_quit(cx)));
        assert!(gate.lock().unwrap().quitting);
        gate.lock().unwrap().installing = false;
        assert!(!cx.update(|cx| defer_quit(cx)));
    }
    #[gpui::test]
    fn windows_share_one_updater_and_busy_operations_cannot_start_again(cx: &mut TestAppContext) {
        let store = Arc::new(Mutex::new(
            monocode_core::store::Store::open(std::path::Path::new(":memory:")).unwrap(),
        ));
        let first = cx.update(|cx| shared(store.clone(), cx));
        let second = cx.update(|cx| shared(store, cx));
        assert_eq!(first.entity_id(), second.entity_id());
        first.update(cx, |view, cx| {
            assert!(!view.actionable());
            for phase in [Phase::Downloading, Phase::Installing] {
                view.phase = phase;
                view.progress = Some(42);
                view.install(cx);
                view.check(true, cx);
                assert_eq!(view.phase, phase);
                assert_eq!(view.progress, Some(42));
                assert!(view.actionable());
            }
            view.phase = Phase::Current;
            assert!(!view.actionable());
        });
    }

    #[test]
    fn local_git_check_detects_remote_and_local_commits() {
        let root = std::env::temp_dir().join(format!(
            "monocode-updater-git-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let bare = root.join("origin.git");
        let work = root.join("work");
        let other = root.join("other");
        std::fs::create_dir_all(&bare).unwrap();
        run_git(&bare, &["init", "--bare", "-b", "main"]);
        run_git(
            &root,
            &["clone", bare.to_str().unwrap(), work.to_str().unwrap()],
        );
        std::fs::write(work.join("README.md"), "v1\n").unwrap();
        run_git(&work, &["add", "README.md"]);
        run_git(&work, &["commit", "-m", "Initial commit"]);
        run_git(&work, &["push", "-u", "origin", "main"]);
        let base_sha = run_git(&work, &["rev-parse", "HEAD"]);
        let config = LocalGitConfig {
            repo_root: work.clone(),
            remote: "origin".into(),
            branch: "main".into(),
            built_sha: base_sha.clone(),
            built_short_sha: base_sha.chars().take(8).collect(),
        };

        // Up to date initially.
        assert_eq!(check_local_git(&config).unwrap(), None);

        // Local commit ahead of built_sha is detected without remote push.
        std::fs::write(work.join("README.md"), "v2 local\n").unwrap();
        run_git(&work, &["add", "README.md"]);
        run_git(&work, &["commit", "-m", "Local improvement"]);
        let local_update = check_local_git(&config).unwrap().unwrap();
        assert!(!local_update.from_remote);
        assert_eq!(local_update.commits_ahead, 1);
        assert_eq!(local_update.summary, "Local improvement");

        // Building from the unpushed local commit must not ask to downgrade to origin/main.
        let ahead_config = LocalGitConfig {
            built_sha: local_update.target_sha.clone(),
            built_short_sha: local_update.target_short_sha.clone(),
            ..config.clone()
        };
        assert_eq!(check_local_git(&ahead_config).unwrap(), None);

        // New commits pushed to origin/main are fetched and reported.
        run_git(
            &root,
            &["clone", bare.to_str().unwrap(), other.to_str().unwrap()],
        );
        std::fs::write(other.join("README.md"), "v2 remote\n").unwrap();
        run_git(&other, &["add", "README.md"]);
        run_git(&other, &["commit", "-m", "Merged PR #9"]);
        std::fs::write(other.join("README.md"), "v3 remote\n").unwrap();
        run_git(&other, &["add", "README.md"]);
        run_git(&other, &["commit", "-m", "Merged PR #10"]);
        run_git(&other, &["push", "origin", "main"]);

        let remote_update = check_local_git(&config).unwrap().unwrap();
        assert!(remote_update.from_remote);
        assert_eq!(remote_update.commits_ahead, 2);
        assert_eq!(remote_update.summary, "Merged PR #10");
        assert_eq!(
            remote_update.row_label(),
            format!("2 new commits ({})", remote_update.target_short_sha)
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[gpui::test]
    fn disabled_action_opens_releases_and_status_info_covers_phases(cx: &mut TestAppContext) {
        let store = Arc::new(Mutex::new(
            monocode_core::store::Store::open(std::path::Path::new(":memory:")).unwrap(),
        ));
        let updater = cx.update(|cx| shared(store, cx));
        assert_eq!(cx.read(|cx| action(&updater, cx)), Action::OpenReleases);
        let disabled_status = cx.read(|cx| status_info(&updater, cx));
        assert!(!disabled_status.is_error);
        assert!(
            disabled_status.text.contains("GitHub Releases"),
            "unexpected disabled status: {}",
            disabled_status.text
        );

        updater.update(cx, |view, _| {
            view.phase = Phase::Checking;
        });
        assert_eq!(
            cx.read(|cx| action(&updater, cx)),
            Action::Busy("Checking…".into())
        );
        assert_eq!(
            cx.read(|cx| status_info(&updater, cx)),
            StatusInfo {
                text: "Checking for updates…".into(),
                is_error: false,
            }
        );

        updater.update(cx, |view, _| {
            view.phase = Phase::Idle;
            view.message = Some("Network unreachable".into());
        });
        assert_eq!(
            cx.read(|cx| status_info(&updater, cx)),
            StatusInfo {
                text: "Network unreachable".into(),
                is_error: true,
            }
        );
    }

    #[test]
    fn source_badge_surfaces_fork_channel_and_install_modes() {
        const TEST_KEY: &str =
            include_str!("../../../monocode-core/src/app_update/fixtures/public-key.txt");
        let fork_feed = Backend::Feed(
            Config::with_channel(
                "https://example.com/latest.json",
                TEST_KEY,
                "0.16.0-fork.7",
                app_update::FORK_CHANNEL,
            )
            .unwrap(),
        );
        let preview_feed = Backend::Feed(
            Config::with_channel(
                "https://example.com/latest.json",
                TEST_KEY,
                "0.16.0",
                app_update::CHANNEL,
            )
            .unwrap(),
        );
        assert!(
            Config::with_channel(
                "https://example.com/latest.json",
                TEST_KEY,
                "0.16.0-fork.6.dev",
                app_update::FORK_CHANNEL,
            )
            .is_ok()
        );
        let local_git = Backend::LocalGit(LocalGitConfig {
            repo_root: PathBuf::from("/tmp/repo"),
            remote: "origin".into(),
            branch: "main".into(),
            built_sha: "0123456789abcdef".into(),
            built_short_sha: "01234567".into(),
        });

        assert_eq!(
            source_badge_for(&fork_feed, false, false, false).as_deref(),
            Some("Fork")
        );
        assert_eq!(
            source_badge_for(&fork_feed, true, false, false).as_deref(),
            Some("Fork · Homebrew")
        );
        assert_eq!(source_badge_for(&preview_feed, false, false, false), None);
        assert_eq!(
            source_badge_for(&preview_feed, true, false, false).as_deref(),
            Some("Homebrew")
        );
        assert_eq!(
            source_badge_for(&local_git, false, true, false).as_deref(),
            Some("Local checkout")
        );
        assert_eq!(
            source_badge_for(&Backend::Disabled, true, true, false).as_deref(),
            Some("Fork · Homebrew")
        );
        assert_eq!(
            source_badge_for(&Backend::Disabled, false, true, false).as_deref(),
            Some("Fork")
        );
        assert_eq!(
            source_badge_for(&Backend::Disabled, false, true, true).as_deref(),
            Some("Dev build")
        );
        assert_eq!(
            source_badge_for(&Backend::Disabled, false, false, false),
            None
        );
    }

    #[test]
    fn merge_path_entries_deduplicates_for_windows_and_unix() {
        let win = merge_path_entries(
            vec![PathBuf::from(r"C:\Users\Dev\.cargo\bin")],
            &[
                PathBuf::from(r"c:\users\dev\.cargo\bin"),
                PathBuf::from(r"C:\Program Files\Git\cmd"),
                PathBuf::new(),
            ],
            true,
        );
        assert_eq!(
            win,
            vec![
                PathBuf::from(r"C:\Users\Dev\.cargo\bin"),
                PathBuf::from(r"C:\Program Files\Git\cmd"),
            ]
        );

        let unix = merge_path_entries(
            vec![PathBuf::from("/usr/bin")],
            &[
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/usr/bin"),
            ],
            false,
        );
        assert_eq!(
            unix,
            vec![
                PathBuf::from("/usr/bin"),
                PathBuf::from("/opt/homebrew/bin")
            ]
        );
    }
}
