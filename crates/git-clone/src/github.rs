//! GitHub CLI (`gh repo list`) response model, parser, and search filter.
use crate::source::GitProtocol;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostedRepo {
    pub full_name: String,
    pub name: String,
    pub https_url: String,
    pub ssh_url: String,
    pub description: String,
    pub private: bool,
    pub updated_at: String,
}

impl HostedRepo {
    pub fn clone_url(&self, protocol: GitProtocol) -> &str {
        match protocol {
            GitProtocol::Ssh if !self.ssh_url.is_empty() => &self.ssh_url,
            _ => &self.https_url,
        }
    }
}

/// Parse JSON output from:
/// `gh repo list --limit 100 --json nameWithOwner,name,url,sshUrl,description,isPrivate,updatedAt`
pub fn parse_gh_repo_list(json: &str) -> Result<Vec<HostedRepo>, String> {
    #[derive(Deserialize)]
    struct RawRepo {
        #[serde(rename = "nameWithOwner")]
        name_with_owner: String,
        #[serde(default)]
        name: String,
        #[serde(default)]
        url: String,
        #[serde(rename = "sshUrl", default)]
        ssh_url: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(rename = "isPrivate", default)]
        is_private: bool,
        #[serde(rename = "updatedAt", default)]
        updated_at: String,
    }

    let raw: Vec<RawRepo> = serde_json::from_str(json)
        .map_err(|e| format!("Could not parse GitHub repository list: {e}"))?;
    Ok(raw
        .into_iter()
        .filter(|item| !item.name_with_owner.trim().is_empty())
        .map(|item| {
            let full_name = item.name_with_owner.trim().to_owned();
            let name = if item.name.trim().is_empty() {
                full_name
                    .rsplit('/')
                    .next()
                    .unwrap_or(&full_name)
                    .to_owned()
            } else {
                item.name.trim().to_owned()
            };
            let https_url = if item.url.trim().is_empty() {
                format!("https://github.com/{full_name}.git")
            } else if item.url.trim().ends_with(".git") {
                item.url.trim().to_owned()
            } else {
                format!("{}.git", item.url.trim().trim_end_matches('/'))
            };
            let ssh_url = if item.ssh_url.trim().is_empty() {
                format!("git@github.com:{full_name}.git")
            } else {
                item.ssh_url.trim().to_owned()
            };
            HostedRepo {
                full_name,
                name,
                https_url,
                ssh_url,
                description: item.description.unwrap_or_default().trim().to_owned(),
                private: item.is_private,
                updated_at: item.updated_at.trim().to_owned(),
            }
        })
        .collect())
}

/// Filter hosted repos by name, owner, or description (case-insensitive).
pub fn filter_repos<'a>(repos: &'a [HostedRepo], query: &str) -> Vec<&'a HostedRepo> {
    let query = query.trim().to_ascii_lowercase();
    if query.is_empty() {
        return repos.iter().collect();
    }
    repos
        .iter()
        .filter(|repo| {
            repo.full_name.to_ascii_lowercase().contains(&query)
                || repo.description.to_ascii_lowercase().contains(&query)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_filters_gh_repo_list() {
        let json = r#"[
            {
                "nameWithOwner": "hardbeat920/monocode",
                "name": "monocode",
                "url": "https://github.com/hardbeat920/monocode",
                "sshUrl": "git@github.com:hardbeat920/monocode.git",
                "description": "One UI for every agent harness",
                "isPrivate": false,
                "updatedAt": "2026-11-28T12:00:00Z"
            },
            {
                "nameWithOwner": "acme/secret-tool",
                "name": "secret-tool",
                "url": "https://github.com/acme/secret-tool",
                "sshUrl": "",
                "description": null,
                "isPrivate": true,
                "updatedAt": "2026-11-20T08:00:00Z"
            }
        ]"#;

        let repos = parse_gh_repo_list(json).unwrap();
        assert_eq!(repos.len(), 2);
        assert_eq!(
            repos[0].clone_url(GitProtocol::Https),
            "https://github.com/hardbeat920/monocode.git"
        );
        assert_eq!(
            repos[0].clone_url(GitProtocol::Ssh),
            "git@github.com:hardbeat920/monocode.git"
        );
        assert_eq!(repos[1].ssh_url, "git@github.com:acme/secret-tool.git");
        assert!(repos[1].private);

        assert_eq!(filter_repos(&repos, "harness").len(), 1);
        assert_eq!(filter_repos(&repos, "acme").len(), 1);
        assert_eq!(filter_repos(&repos, "missing").len(), 0);
    }
}
