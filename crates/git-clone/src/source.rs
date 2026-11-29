//! Git repository URL and shorthand parsing, normalization, and safety checks.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GitProtocol {
    #[default]
    Https,
    Ssh,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneSource {
    /// Normalized URL passed to `git clone`.
    pub clone_url: String,
    /// Sanitized local directory name derived from the repository.
    pub repo_name: String,
    /// Short display label (e.g. `owner/repo` or the repo name).
    pub display_name: String,
    /// Hostname when known (e.g. `github.com`).
    pub host: Option<String>,
    /// Branch extracted from pasted web URLs such as `/tree/<branch>`.
    pub branch_hint: Option<String>,
}

/// Fast check for search boxes: whether `input` parses as a Git URL or `owner/repo`.
pub fn looks_like_clone_input(input: &str) -> bool {
    parse_clone_source(input, GitProtocol::Https).is_ok()
}

/// Parse a Git URL (`https://`, `http://`, `ssh://`, `git://`), SCP-style SSH
/// remote (`git@host:owner/repo.git`), or GitHub `owner/repo` shorthand.
pub fn parse_clone_source(raw: &str, default_protocol: GitProtocol) -> Result<CloneSource, String> {
    let input = raw.trim();
    if input.is_empty() {
        return Err("Enter a repository URL or owner/repo.".into());
    }
    if input.starts_with('-') {
        return Err("Repository URL cannot start with '-'.".into());
    }
    if input.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Repository URL cannot contain spaces or control characters.".into());
    }
    let lower = input.to_ascii_lowercase();
    if lower.starts_with("ext::") || lower.starts_with("file://") || lower.starts_with("fd::") {
        return Err("Unsupported Git protocol. Use HTTPS, SSH, or owner/repo.".into());
    }

    if let Some((scheme, rest)) = input.split_once("://") {
        let scheme_lower = scheme.to_ascii_lowercase();
        if !matches!(scheme_lower.as_str(), "https" | "http" | "ssh" | "git") {
            return Err(format!(
                "Unsupported Git protocol '{scheme}'. Use HTTPS, SSH, or owner/repo."
            ));
        }
        return parse_scheme_url(&scheme_lower, rest);
    }

    // SCP-style SSH: `[user@]host:path` (reject Windows drive letters like `C:\repo`).
    if let Some((left, right)) = input.split_once(':') {
        if left.len() == 1 && left.chars().all(|c| c.is_ascii_alphabetic()) {
            return Err("Enter a Git URL or owner/repo, not a local path.".into());
        }
        if !left.contains('/') && !right.is_empty() {
            return parse_scp_url(left, right);
        }
        return Err("Enter a valid Git URL or owner/repo.".into());
    }

    // GitHub `owner/repo` shorthand.
    parse_github_shorthand(input, default_protocol)
}

fn parse_scheme_url(scheme: &str, rest: &str) -> Result<CloneSource, String> {
    let (authority, raw_path) = rest
        .split_once('/')
        .ok_or_else(|| "Repository URL is missing a repository path.".to_owned())?;
    if authority.is_empty() {
        return Err("Repository URL is missing a host.".into());
    }
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = strip_port(host_port);
    if host.is_empty() {
        return Err("Repository URL is missing a host.".into());
    }

    let path_only = raw_path
        .split(['?', '#'])
        .next()
        .unwrap_or(raw_path)
        .trim_matches('/');
    let segments: Vec<&str> = path_only.split('/').filter(|s| !s.is_empty()).collect();
    if segments.is_empty() {
        return Err("Repository URL is missing a repository name.".into());
    }

    let (repo_segments, branch_hint) = extract_browser_repo_and_branch(host, &segments);
    let raw_repo = repo_segments
        .last()
        .copied()
        .ok_or_else(|| "Repository URL is missing a repository name.".to_owned())?;
    let repo_name = sanitize_folder_name(raw_repo)?;

    let clean_path = repo_segments.join("/");
    let display_name = clean_path.trim_end_matches(".git").to_owned();
    let normalized_path = if matches!(scheme, "https" | "http")
        && browser_url_rewritten(&segments, &repo_segments)
        && !clean_path.ends_with(".git")
    {
        format!("{clean_path}.git")
    } else {
        clean_path
    };
    let clone_url = format!("{scheme}://{authority}/{normalized_path}");

    Ok(CloneSource {
        clone_url,
        repo_name,
        display_name,
        host: Some(host.to_ascii_lowercase()),
        branch_hint,
    })
}

fn browser_url_rewritten(original: &[&str], trimmed: &[&str]) -> bool {
    original.len() != trimmed.len()
}

fn extract_browser_repo_and_branch<'a>(
    host: &str,
    segments: &[&'a str],
) -> (Vec<&'a str>, Option<String>) {
    let host_lower = host.to_ascii_lowercase();
    // GitLab uses `/-/` before web views (`group/sub/repo/-/tree/branch`).
    if let Some(dash_ix) = segments.iter().position(|s| *s == "-") {
        if dash_ix >= 2 {
            let branch = match (segments.get(dash_ix + 1), segments.get(dash_ix + 2)) {
                (Some(&"tree"), Some(branch)) if segments.len() == dash_ix + 3 => {
                    valid_branch_hint(branch)
                }
                _ => None,
            };
            return (segments[..dash_ix].to_vec(), branch);
        }
    }

    let is_known_two_segment_host = matches!(
        host_lower.as_str(),
        "github.com" | "www.github.com" | "bitbucket.org" | "codeberg.org"
    );
    if is_known_two_segment_host && segments.len() >= 3 {
        let marker = segments[2];
        if matches!(
            marker,
            "tree"
                | "blob"
                | "pull"
                | "pulls"
                | "issues"
                | "commit"
                | "commits"
                | "releases"
                | "actions"
                | "settings"
                | "branches"
                | "tags"
                | "src"
                | "wiki"
        ) {
            let branch = if marker == "tree" && segments.len() == 4 {
                valid_branch_hint(segments[3])
            } else {
                None
            };
            return (segments[..2].to_vec(), branch);
        }
    }

    (segments.to_vec(), None)
}

fn valid_branch_hint(raw: &str) -> Option<String> {
    let branch = raw.trim();
    if branch.is_empty() || branch.starts_with('-') || branch.contains("..") {
        None
    } else {
        Some(branch.to_owned())
    }
}

fn parse_scp_url(left: &str, right: &str) -> Result<CloneSource, String> {
    let (user, host) = match left.rsplit_once('@') {
        Some((user, host)) => {
            if user.is_empty() || host.is_empty() {
                return Err("Enter a valid SSH repository URL.".into());
            }
            (Some(user), host)
        }
        None => {
            if !left.contains('.') && left != "localhost" {
                return Err("Enter a valid Git URL or owner/repo.".into());
            }
            (None, left)
        }
    };
    let clean_path = right.trim_end_matches('/');
    let trimmed = clean_path.trim_start_matches('/');
    let segments: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();
    if segments.is_empty() {
        return Err("Repository URL is missing a repository name.".into());
    }
    let repo_name = sanitize_folder_name(segments[segments.len() - 1])?;
    let display_name = trimmed.trim_end_matches(".git").to_owned();
    let clone_url = match user {
        Some(user) => format!("{user}@{host}:{clean_path}"),
        None => format!("{host}:{clean_path}"),
    };
    Ok(CloneSource {
        clone_url,
        repo_name,
        display_name,
        host: Some(host.to_ascii_lowercase()),
        branch_hint: None,
    })
}

fn parse_github_shorthand(input: &str, protocol: GitProtocol) -> Result<CloneSource, String> {
    let trimmed = input.trim_end_matches('/');
    let mut parts = trimmed.split('/');
    let (Some(owner), Some(raw_repo), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err("Enter a Git URL (https://… or git@…) or GitHub owner/repo.".into());
    };
    if !is_valid_owner(owner) {
        return Err("Enter a valid Git URL or owner/repo.".into());
    }
    let repo = raw_repo.strip_suffix(".git").unwrap_or(raw_repo);
    if !is_valid_repo_slug(repo) {
        return Err("Enter a valid Git URL or owner/repo.".into());
    }
    let repo_name = sanitize_folder_name(repo)?;
    let clone_url = match protocol {
        GitProtocol::Https => format!("https://github.com/{owner}/{repo}.git"),
        GitProtocol::Ssh => format!("git@github.com:{owner}/{repo}.git"),
    };
    Ok(CloneSource {
        clone_url,
        repo_name,
        display_name: format!("{owner}/{repo}"),
        host: Some("github.com".into()),
        branch_hint: None,
    })
}

fn is_valid_owner(owner: &str) -> bool {
    !owner.is_empty()
        && !owner.starts_with('.')
        && !owner.ends_with('.')
        && !owner.contains("..")
        && owner
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn is_valid_repo_slug(repo: &str) -> bool {
    !repo.is_empty()
        && repo != "."
        && repo != ".."
        && repo
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn strip_port(host_port: &str) -> &str {
    if let Some(rest) = host_port.strip_prefix('[') {
        rest.split(']').next().unwrap_or(host_port)
    } else {
        host_port.split(':').next().unwrap_or(host_port)
    }
}

/// Sanitize a repository name into a safe single directory segment.
pub fn sanitize_folder_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let without_git = trimmed.strip_suffix(".git").unwrap_or(trimmed).trim();
    if without_git.is_empty() || without_git == "." || without_git == ".." {
        return Err("Choose a valid folder name.".into());
    }
    if without_git.chars().any(|c| {
        matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
    }) {
        return Err("Folder name contains invalid characters.".into());
    }
    let stem = without_git
        .split('.')
        .next()
        .unwrap_or(without_git)
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    ) {
        return Err("Folder name is reserved by the operating system.".into());
    }
    Ok(without_git.to_owned())
}

/// Whether two Git remote URLs point to the same repository regardless of
/// HTTPS vs SSH scheme or trailing `.git`.
pub fn same_remote(a: &str, b: &str) -> bool {
    match (canonical_remote_key(a), canonical_remote_key(b)) {
        (Some(ka), Some(kb)) => ka == kb,
        _ => {
            a.trim().trim_end_matches('/').trim_end_matches(".git")
                == b.trim().trim_end_matches('/').trim_end_matches(".git")
        }
    }
}

fn canonical_remote_key(raw: &str) -> Option<(String, String)> {
    let parsed = parse_clone_source(raw, GitProtocol::Https).ok()?;
    let host = parsed.host?;
    let host = host.strip_prefix("www.").unwrap_or(&host).to_owned();
    let path = parsed
        .display_name
        .trim_matches('/')
        .trim_end_matches(".git")
        .to_ascii_lowercase();
    Some((host, path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_https_ssh_scp_and_shorthand() {
        let https = parse_clone_source(
            "https://github.com/hardbeat920/monocode",
            GitProtocol::Https,
        )
        .unwrap();
        assert_eq!(https.clone_url, "https://github.com/hardbeat920/monocode");
        assert_eq!(https.repo_name, "monocode");
        assert_eq!(https.display_name, "hardbeat920/monocode");
        assert_eq!(https.host.as_deref(), Some("github.com"));
        assert_eq!(https.branch_hint, None);

        let scp = parse_clone_source(
            "git@github.com:hardbeat920/monocode.git",
            GitProtocol::Https,
        )
        .unwrap();
        assert_eq!(scp.clone_url, "git@github.com:hardbeat920/monocode.git");
        assert_eq!(scp.repo_name, "monocode");
        assert_eq!(scp.display_name, "hardbeat920/monocode");

        let ssh = parse_clone_source(
            "ssh://git@gitlab.example.com:2222/team/sub/service.git",
            GitProtocol::Https,
        )
        .unwrap();
        assert_eq!(
            ssh.clone_url,
            "ssh://git@gitlab.example.com:2222/team/sub/service.git"
        );
        assert_eq!(ssh.repo_name, "service");
        assert_eq!(ssh.host.as_deref(), Some("gitlab.example.com"));

        let short_https = parse_clone_source("hardbeat920/monocode", GitProtocol::Https).unwrap();
        assert_eq!(
            short_https.clone_url,
            "https://github.com/hardbeat920/monocode.git"
        );
        let short_ssh = parse_clone_source("hardbeat920/monocode", GitProtocol::Ssh).unwrap();
        assert_eq!(
            short_ssh.clone_url,
            "git@github.com:hardbeat920/monocode.git"
        );
    }

    #[test]
    fn extracts_repo_and_branch_from_browser_urls() {
        let gh = parse_clone_source(
            "https://github.com/hardbeat920/monocode/tree/feature-clone",
            GitProtocol::Https,
        )
        .unwrap();
        assert_eq!(gh.clone_url, "https://github.com/hardbeat920/monocode.git");
        assert_eq!(gh.repo_name, "monocode");
        assert_eq!(gh.branch_hint.as_deref(), Some("feature-clone"));

        let gl = parse_clone_source(
            "https://gitlab.com/group/subgroup/app/-/tree/release",
            GitProtocol::Https,
        )
        .unwrap();
        assert_eq!(gl.clone_url, "https://gitlab.com/group/subgroup/app.git");
        assert_eq!(gl.repo_name, "app");
        assert_eq!(gl.branch_hint.as_deref(), Some("release"));
    }

    #[test]
    fn rejects_unsafe_and_non_repo_inputs() {
        assert!(parse_clone_source("--upload-pack=sh", GitProtocol::Https).is_err());
        assert!(parse_clone_source("ext::sh -c evil", GitProtocol::Https).is_err());
        assert!(parse_clone_source("file:///tmp/repo", GitProtocol::Https).is_err());
        assert!(parse_clone_source("C:\\Users\\me\\repo", GitProtocol::Https).is_err());
        assert!(parse_clone_source("monocode", GitProtocol::Https).is_err());
        assert!(parse_clone_source("https://github.com/org/..", GitProtocol::Https).is_err());
        assert!(sanitize_folder_name("CON").is_err());
        assert!(sanitize_folder_name("../escape").is_err());
    }

    #[test]
    fn matches_equivalent_remotes_across_protocols() {
        assert!(same_remote(
            "git@github.com:Hardbeat920/Monocode.git",
            "https://github.com/hardbeat920/monocode"
        ));
        assert!(!same_remote(
            "https://github.com/hardbeat920/monocode",
            "https://github.com/hardbeat920/other"
        ));
    }
}
