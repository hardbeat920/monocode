//! Default clone parent directory inference and destination conflict checks.
use crate::source::{same_remote, sanitize_folder_name};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DestinationState {
    Available { path: PathBuf },
    ExistingSameRepo { path: PathBuf },
    Conflict { path: PathBuf, reason: String },
}

impl DestinationState {
    pub fn path(&self) -> &Path {
        match self {
            Self::Available { path }
            | Self::ExistingSameRepo { path }
            | Self::Conflict { path, .. } => path,
        }
    }
}

/// Infer the best default parent directory for new clones from the user's
/// existing local projects, falling back to a sensible folder under `home_dir`.
pub fn infer_default_parent(existing_projects: &[String], home_dir: Option<&Path>) -> PathBuf {
    let home_parent = home_dir.and_then(|h| h.parent().map(Path::to_path_buf));
    let mut counts: HashMap<PathBuf, (usize, usize)> = HashMap::new();

    for (ix, project) in existing_projects.iter().enumerate() {
        if project.is_empty() || project.starts_with("remote://") {
            continue;
        }
        let path = Path::new(project);
        let Some(parent) = path.parent() else {
            continue;
        };
        if parent.as_os_str().is_empty() || parent.parent().is_none() {
            continue;
        }
        if home_parent.as_deref() == Some(parent) {
            continue;
        }
        if home_dir == Some(parent) {
            continue;
        }
        if !parent.is_dir() {
            continue;
        }
        counts
            .entry(parent.to_path_buf())
            .and_modify(|(count, _)| *count += 1)
            .or_insert((1, ix));
    }

    if let Some((best, _)) = counts
        .into_iter()
        .max_by(|(_, (ca, ia)), (_, (cb, ib))| ca.cmp(cb).then_with(|| ib.cmp(ia)))
    {
        return best;
    }

    if let Some(home) = home_dir {
        for candidate in ["Projects", "Code", "Developer", "dev", "src", "repos"] {
            let dir = home.join(candidate);
            if dir.is_dir() {
                return dir;
            }
        }
        return home.join("Projects");
    }

    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Inspect `<parent>/<folder_name>` against `expected_url` and an optional
/// `existing_origin` read from `<dest>/.git`.
pub fn inspect_destination(
    parent: &Path,
    folder_name: &str,
    expected_url: &str,
    existing_origin: Option<&str>,
) -> DestinationState {
    let clean_folder = match sanitize_folder_name(folder_name) {
        Ok(name) => name,
        Err(reason) => {
            return DestinationState::Conflict {
                path: parent.join(folder_name),
                reason,
            };
        }
    };
    let dest = parent.join(&clean_folder);
    if !dest.exists() {
        return DestinationState::Available { path: dest };
    }
    if !dest.is_dir() {
        return DestinationState::Conflict {
            path: dest,
            reason: "A file with this name already exists.".into(),
        };
    }
    if dest.join(".git").exists()
        && existing_origin.is_some_and(|origin| same_remote(origin, expected_url))
    {
        return DestinationState::ExistingSameRepo { path: dest };
    }
    let is_empty = std::fs::read_dir(&dest)
        .ok()
        .and_then(|mut entries| entries.next().transpose().ok())
        .is_some_and(|first| first.is_none());
    if is_empty {
        return DestinationState::Available { path: dest };
    }
    DestinationState::Conflict {
        path: dest,
        reason: "Folder already exists and is not empty.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_most_common_project_parent_and_ignores_remote_and_home_parent() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("Users").join("me");
        let swe = home.join("Documents").join("SWE");
        let other = home.join("Sandbox");
        std::fs::create_dir_all(&swe).unwrap();
        std::fs::create_dir_all(&other).unwrap();

        let projects = vec![
            "remote://env-1/home/me/app".into(),
            home.to_string_lossy().into_owned(),
            other.join("one").to_string_lossy().into_owned(),
            swe.join("alpha").to_string_lossy().into_owned(),
            swe.join("beta").to_string_lossy().into_owned(),
        ];

        assert_eq!(infer_default_parent(&projects, Some(&home)), swe);
    }

    #[test]
    fn detects_available_same_repo_and_conflict_destinations() {
        let tmp = tempfile::tempdir().unwrap();
        let url = "https://github.com/org/repo.git";

        assert!(matches!(
            inspect_destination(tmp.path(), "repo", url, None),
            DestinationState::Available { .. }
        ));

        let repo_dir = tmp.path().join("repo");
        std::fs::create_dir_all(repo_dir.join(".git")).unwrap();
        assert!(matches!(
            inspect_destination(tmp.path(), "repo", url, Some("git@github.com:org/repo.git")),
            DestinationState::ExistingSameRepo { .. }
        ));

        assert!(matches!(
            inspect_destination(
                tmp.path(),
                "repo",
                url,
                Some("https://github.com/org/other.git")
            ),
            DestinationState::Conflict { .. }
        ));

        let empty_dir = tmp.path().join("empty");
        std::fs::create_dir_all(&empty_dir).unwrap();
        assert!(matches!(
            inspect_destination(tmp.path(), "empty", url, None),
            DestinationState::Available { .. }
        ));
    }
}
