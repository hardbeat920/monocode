//! GUI-environment-wired Git cloning and GitHub CLI repository discovery,
//! built on the shared `monocode-git-clone` crate.
pub use monocode_git_clone::{
    filter_repos, infer_default_parent, inspect_destination, looks_like_clone_input,
    parse_clone_source, parse_gh_repo_list, same_remote, sanitize_folder_name, CloneProgress,
    CloneRequest, CloneSource, CommandConfig, DestinationState, GitProtocol, HostedRepo,
};
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::AtomicBool,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GitHubRepos {
    Loaded {
        repos: Vec<HostedRepo>,
        protocol: GitProtocol,
    },
    /// `gh` is not installed or not signed in; URL cloning still works.
    Unavailable(String),
}

/// Infer a smart default parent directory from existing workspace projects,
/// expanding `~` if an explicit preference was configured.
pub fn default_clone_parent(configured: Option<&str>, existing_projects: &[String]) -> PathBuf {
    if let Some(raw) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        return crate::scm::expand_home(Path::new(raw));
    }
    let home = crate::scm::shell::dirs_home().map(PathBuf::from);
    infer_default_parent(existing_projects, home.as_deref())
}

/// Inspect `<parent>/<folder_name>` against `expected_url`, reading `origin`
/// when `<dest>/.git` already exists so the UI can offer "Open existing".
pub fn destination_state(parent: &Path, folder_name: &str, expected_url: &str) -> DestinationState {
    let parent = crate::scm::expand_home(parent);
    let existing_origin = sanitize_folder_name(folder_name).ok().and_then(|clean| {
        let candidate = parent.join(clean);
        if candidate.join(".git").exists() {
            origin_remote_url(&candidate)
        } else {
            None
        }
    });
    inspect_destination(
        &parent,
        folder_name,
        expected_url,
        existing_origin.as_deref(),
    )
}

/// Read `remote.origin.url` for a local working copy, if present.
pub fn origin_remote_url(cwd: &Path) -> Option<String> {
    if crate::files::remote::is_remote(cwd) || !cwd.is_dir() {
        return None;
    }
    super::git(cwd, &["remote", "get-url", "origin"])
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

/// Clone a repository using the login-shell GUI `PATH` so credential helpers,
/// `git`, and SSH binaries resolve cleanly in Finder-launched apps.
pub fn clone_repository<F>(
    request: &CloneRequest,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<PathBuf, String>
where
    F: FnMut(CloneProgress),
{
    let git_binary = crate::scm::resolve_gui_binary("git")
        .ok_or_else(|| "Git is not installed. Install Git and try again.".to_owned())?;
    let mut env = vec![("PATH".into(), crate::scm::terminal_search_path())];
    if std::env::var_os("HOME").is_none() {
        if let Some(home) = crate::scm::shell::dirs_home() {
            env.push(("HOME".into(), home));
        }
    }
    let mut expanded = request.clone();
    expanded.destination = crate::scm::expand_home(&request.destination);
    let config = CommandConfig {
        git_binary,
        env,
        allow_local_path: false,
    };
    monocode_git_clone::clone_repository(&expanded, &config, cancel, on_progress)
}

/// Query the signed-in user's GitHub repositories via `gh repo list`, if `gh`
/// is installed and authenticated.
pub fn list_github_repos() -> GitHubRepos {
    let Some(gh) = crate::scm::resolve_gui_binary("gh") else {
        return GitHubRepos::Unavailable(
            "Install GitHub CLI (gh) to browse your repositories here.".into(),
        );
    };
    let protocol = read_gh_protocol(&gh);
    let mut command = Command::new(&gh);
    command
        .args([
            "repo",
            "list",
            "--limit",
            "100",
            "--json",
            "nameWithOwner,name,url,sshUrl,description,isPrivate,updatedAt",
        ])
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_PAGER", "cat")
        .env("GIT_TERMINAL_PROMPT", "0");
    crate::scm::shell::apply_gui_env(&mut command);
    crate::process::configure_child(&mut command);
    let output = match command.output() {
        Ok(out) => out,
        Err(error) => {
            return GitHubRepos::Unavailable(format!("Could not run GitHub CLI (gh): {error}"));
        }
    };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        if stderr.to_ascii_lowercase().contains("not logged into")
            || stderr.to_ascii_lowercase().contains("gh auth login")
            || stderr.to_ascii_lowercase().contains("authentication")
        {
            return GitHubRepos::Unavailable(
                "Sign in with `gh auth login` to browse your GitHub repositories.".into(),
            );
        }
        return GitHubRepos::Unavailable(if stderr.is_empty() {
            "Could not load GitHub repositories.".into()
        } else {
            stderr
        });
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    match parse_gh_repo_list(&stdout) {
        Ok(repos) => GitHubRepos::Loaded { repos, protocol },
        Err(error) => GitHubRepos::Unavailable(error),
    }
}

fn read_gh_protocol(gh: &Path) -> GitProtocol {
    let mut command = Command::new(gh);
    command
        .args(["config", "get", "git_protocol"])
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_PAGER", "cat");
    crate::scm::shell::apply_gui_env(&mut command);
    crate::process::configure_child(&mut command);
    match command.output() {
        Ok(out) if out.status.success() => {
            let value = String::from_utf8_lossy(&out.stdout);
            if value.trim().eq_ignore_ascii_case("ssh") {
                GitProtocol::Ssh
            } else {
                GitProtocol::Https
            }
        }
        _ => GitProtocol::Https,
    }
}
