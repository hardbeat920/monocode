//! Workspace path mapping between local desktop roots and remote daemon roots.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePathMapping {
    pub local_root: String,
    pub remote_root: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PathMapDirection {
    LocalToRemote,
    RemoteToLocal,
}

/// Normalizes path separators to forward slashes and strips trailing slashes
/// (preserving `/` and Windows drive roots like `C:/`).
pub fn normalize_slash_path(raw: &str) -> String {
    let replaced = raw.trim().replace('\\', "/");
    if replaced.is_empty() {
        return String::new();
    }
    if replaced == "/" {
        return "/".to_string();
    }
    let trimmed = replaced.trim_end_matches('/');
    if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        return format!("{trimmed}/");
    }
    if trimmed.is_empty() {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

fn join_slash(root: &str, rel: &str) -> String {
    let base = normalize_slash_path(root);
    let rel = rel.trim_start_matches('/');
    if rel.is_empty() {
        return base;
    }
    if base == "/" {
        format!("/{rel}")
    } else if base.ends_with('/') {
        format!("{base}{rel}")
    } else {
        format!("{base}/{rel}")
    }
}

fn has_parent_traversal(rel: &str) -> bool {
    rel.split('/').any(|seg| seg == "..")
}

fn is_windows_drive_root(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn strip_root_prefix<'a>(path: &'a str, root: &str) -> Option<&'a str> {
    let matches = if is_windows_drive_root(root) {
        path.len() >= root.len()
            && path.is_char_boundary(root.len())
            && path[..root.len()].eq_ignore_ascii_case(root)
    } else {
        path.starts_with(root)
    };
    if !matches {
        return None;
    }
    let rest = &path[root.len()..];
    if rest.is_empty() {
        Some("")
    } else if root == "/" || root.ends_with('/') {
        Some(rest)
    } else if let Some(stripped) = rest.strip_prefix('/') {
        Some(stripped)
    } else {
        None
    }
}

/// Maps `path` across a single `WorkspacePathMapping` in `direction`.
/// Returns `Ok(None)` if `path` is outside the source root, or `Err` on `..` traversal.
pub fn try_map_path(
    mapping: &WorkspacePathMapping,
    path: &str,
    direction: PathMapDirection,
) -> Result<Option<String>, String> {
    let (from_raw, to_raw) = match direction {
        PathMapDirection::LocalToRemote => (&mapping.local_root, &mapping.remote_root),
        PathMapDirection::RemoteToLocal => (&mapping.remote_root, &mapping.local_root),
    };
    let from_root = normalize_slash_path(from_raw);
    let to_root = normalize_slash_path(to_raw);
    let candidate = normalize_slash_path(path);
    if from_root.is_empty() || to_root.is_empty() || candidate.is_empty() {
        return Ok(None);
    }

    let Some(rel) = strip_root_prefix(&candidate, &from_root) else {
        return Ok(None);
    };
    if has_parent_traversal(rel) {
        return Err("Path traversal ('..') is not allowed in mapped workspace paths".into());
    }
    Ok(Some(join_slash(&to_root, rel)))
}

/// Resolves `path` against the longest matching mapping in `mappings`.
/// Falls back to normalized `path` when no mapping matches.
pub fn resolve_mapped_path(
    mappings: &[WorkspacePathMapping],
    path: &str,
    direction: PathMapDirection,
) -> Result<String, String> {
    let mut best: Option<(usize, String)> = None;
    for mapping in mappings {
        let from_len = match direction {
            PathMapDirection::LocalToRemote => normalize_slash_path(&mapping.local_root).len(),
            PathMapDirection::RemoteToLocal => normalize_slash_path(&mapping.remote_root).len(),
        };
        if let Some(mapped) = try_map_path(mapping, path, direction)? {
            if best
                .as_ref()
                .is_none_or(|(best_len, _)| from_len > *best_len)
            {
                best = Some((from_len, mapped));
            }
        }
    }
    Ok(best
        .map(|(_, mapped)| mapped)
        .unwrap_or_else(|| normalize_slash_path(path)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_windows_local_and_linux_remote_paths() {
        let mapping = WorkspacePathMapping {
            local_root: r"C:\Users\dev\monocode\".into(),
            remote_root: "/home/ubuntu/work/monocode/".into(),
        };

        assert_eq!(
            try_map_path(
                &mapping,
                r"c:\Users\dev\monocode\crates\pulsecode-daemon\src\lib.rs",
                PathMapDirection::LocalToRemote,
            )
            .unwrap()
            .as_deref(),
            Some("/home/ubuntu/work/monocode/crates/pulsecode-daemon/src/lib.rs")
        );

        assert_eq!(
            try_map_path(
                &mapping,
                "/home/ubuntu/work/monocode",
                PathMapDirection::RemoteToLocal,
            )
            .unwrap()
            .as_deref(),
            Some("C:/Users/dev/monocode")
        );
    }

    #[test]
    fn rejects_parent_traversal_and_ignores_unrelated_prefix() {
        let mapping = WorkspacePathMapping {
            local_root: "/Users/dev/repo".into(),
            remote_root: "/srv/repo".into(),
        };

        assert_eq!(
            try_map_path(
                &mapping,
                "/Users/dev/repo-other/file.rs",
                PathMapDirection::LocalToRemote
            )
            .unwrap(),
            None
        );

        let err = try_map_path(
            &mapping,
            "/Users/dev/repo/../secret",
            PathMapDirection::LocalToRemote,
        )
        .unwrap_err();
        assert!(err.contains("Path traversal"));
    }

    #[test]
    fn resolve_prefers_longest_matching_mapping() {
        let mappings = vec![
            WorkspacePathMapping {
                local_root: "C:/work".into(),
                remote_root: "/srv/work".into(),
            },
            WorkspacePathMapping {
                local_root: "C:/work/monocode".into(),
                remote_root: "/opt/monocode".into(),
            },
        ];

        assert_eq!(
            resolve_mapped_path(
                &mappings,
                r"C:\work\monocode\src\main.ts",
                PathMapDirection::LocalToRemote
            )
            .unwrap(),
            "/opt/monocode/src/main.ts"
        );
    }
}
