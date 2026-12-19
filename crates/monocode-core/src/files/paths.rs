//! Display-path helpers ported from paths.ts and fileTree.ts. Paths use `/`;
//! Windows drive and UNC paths compare without case.
use std::path::PathBuf;

use super::name::path_segments;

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

/// Convert Windows verbatim extended-length paths (`\\?\C:\...`, `//?/C:/...`,
/// `\\?\UNC\server\share\...`) to normal Win32 paths whenever doing so is safe
/// for `CreateProcessW`, PowerShell, and `cmd.exe`. No-op on non-Windows.
pub fn simplify_windows_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(simplified) = path.to_str().and_then(simplify_windows_verbatim_str) {
            return PathBuf::from(simplified);
        }
    }
    path
}

fn is_drive(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn starts_with_drive(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn windows_path(path: &str) -> bool {
    (starts_with_drive(path) && matches!(path.as_bytes().get(2), Some(b'\\' | b'/')))
        || path.starts_with("\\\\")
        || path.starts_with("//")
}

fn slash(path: &str) -> String {
    if windows_path(path) || (cfg!(windows) && !path.starts_with('/')) {
        path.replace('\\', "/")
    } else {
        path.to_string()
    }
}

fn strip_verbatim_slash(slashed: &str) -> String {
    if let Some(rest) = slashed.strip_prefix("//?/") {
        if rest.len() >= 4
            && rest.as_bytes()[..3].eq_ignore_ascii_case(b"UNC")
            && rest.as_bytes()[3] == b'/'
        {
            return format!("//{}", &rest[4..]);
        }
        if starts_with_drive(rest) && matches!(rest.as_bytes().get(2), None | Some(b'/')) {
            return rest.to_owned();
        }
    }
    slashed.to_owned()
}

fn trim_slash(path: &str) -> String {
    let path = strip_verbatim_slash(&slash(path));
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".into()
    } else {
        trimmed.into()
    }
}

/// Stable comparison key for Windows paths without changing their display case.
pub fn path_key(path: &str) -> String {
    if let Some(remote) = crate::remote::parse_remote_path(path) {
        return crate::remote::remote_path(&remote.environment_id, &path_key(&remote.host_path));
    }
    let normalized = trim_slash(path);
    let drive =
        starts_with_drive(&normalized) && matches!(normalized.as_bytes().get(2), None | Some(b'/'));
    if drive || normalized.starts_with("//") {
        normalized.to_lowercase()
    } else {
        normalized
    }
}

/// Text after the first `chars` characters.
fn skip_chars(text: &str, chars: usize) -> &str {
    text.char_indices()
        .nth(chars)
        .map_or("", |(index, _)| &text[index..])
}

pub fn parent_path(path: &str) -> String {
    if let Some(remote) = crate::remote::parse_remote_path(path) {
        return crate::remote::remote_path(&remote.environment_id, &parent_path(&remote.host_path));
    }
    let trimmed = trim_slash(path);
    if let Some(rest) = trimmed.strip_prefix("//") {
        let parts: Vec<&str> = rest.split('/').collect();
        if parts.len() == 2 && parts.iter().all(|part| !part.is_empty()) {
            return trimmed;
        }
    }
    if is_drive(&trimmed) {
        return format!("{trimmed}/");
    }
    let Some(i) = trimmed.rfind('/').filter(|i| *i > 0) else {
        return "/".into();
    };
    let parent = &trimmed[..i];
    if is_drive(parent) {
        return format!("{parent}/");
    }
    parent.to_string()
}

/// `path` with its `from` prefix replaced by `to`; unrelated paths are unchanged.
pub fn rebase_path(path: &str, from: &str, to: &str) -> String {
    let normalized = trim_slash(path);
    let source = trim_slash(from);
    let dest = trim_slash(to);
    let key = path_key(&normalized);
    let source_key = path_key(&source);
    if key == source_key {
        return if is_drive(&dest) {
            format!("{dest}/")
        } else {
            dest
        };
    }
    if key.starts_with(&format!("{source_key}/")) {
        return format!("{dest}{}", skip_chars(&normalized, source.chars().count()));
    }
    slash(path)
}

pub fn is_equal_or_inside(path: &str, root: &str) -> bool {
    let key = path_key(path);
    let base_key = path_key(root);
    key == base_key || key.starts_with(&format!("{base_key}/"))
}

pub fn join_path(parent: &str, relative: &str) -> String {
    if let Some(remote) = crate::remote::parse_remote_path(parent) {
        return crate::remote::remote_path(
            &remote.environment_id,
            &join_path(&remote.host_path, relative),
        );
    }
    let mut out = trim_slash(parent);
    let windows = windows_path(parent);
    let parts = relative
        .split(|ch| ch == '/' || (windows && ch == '\\'))
        .filter(|part| !part.is_empty() && *part != ".");
    for part in parts {
        if part == ".." {
            out = parent_path(&out);
            continue;
        }
        out = if out == "/" {
            format!("/{part}")
        } else {
            format!("{out}/{part}")
        };
    }
    out
}

/// Path relative to `cwd` when it lives under the project, otherwise unchanged.
pub fn display_path(path: &str, cwd: Option<&str>) -> String {
    let normalized = trim_slash(path);
    if let Some(base) = cwd.map(trim_slash).filter(|base| base != "~") {
        let key = path_key(&normalized);
        let base_key = path_key(&base);
        if key == base_key {
            return normalized
                .split('/')
                .rfind(|part| !part.is_empty())
                .map_or_else(|| normalized.clone(), str::to_string);
        }
        if key.starts_with(&format!("{base_key}/")) {
            return skip_chars(&normalized, base.chars().count() + 1).to_string();
        }
    }
    normalized
}

/// Folder to create into, given the explorer selection. `is_dir_at` reports
/// whether a path is known to be a folder.
pub fn create_parent_of(
    cwd: &str,
    at_path: Option<&str>,
    is_dir_at: impl Fn(&str) -> bool,
) -> String {
    match at_path {
        None => cwd.to_string(),
        Some(selected) if selected == cwd => cwd.to_string(),
        Some(selected) if is_dir_at(selected) => selected.to_string(),
        Some(selected) => parent_path(selected),
    }
}

/// Directories whose children change when creating `name` under `parent`.
pub fn dirs_touched_by_create(parent: &str, name: &str) -> Vec<String> {
    let segments = path_segments(name);
    let mut out = vec![parent.to_string()];
    let mut cur = parent.to_string();
    for segment in segments.iter().take(segments.len().saturating_sub(1)) {
        cur = join_path(&cur, segment);
        out.push(cur.clone());
    }
    out
}

/// Directories whose children change when moving `from` to `to`.
pub fn dirs_touched_by_move(from: &str, to: &str) -> Vec<String> {
    let from_parent = parent_path(from);
    let to_parent = parent_path(to);
    if from_parent == to_parent {
        vec![from_parent]
    } else {
        vec![from_parent, to_parent]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_backslashes_in_absolute_unix_filenames() {
        assert_eq!(slash("/tmp/a\\b.txt"), "/tmp/a\\b.txt");
        assert_eq!(join_path("/tmp", "a\\b.txt"), "/tmp/a\\b.txt");
        assert_eq!(parent_path("/tmp/a\\b.txt"), "/tmp");
    }

    #[test]
    fn normalizes_windows_separators() {
        assert_eq!(slash("C:\\Users\\me\\code"), "C:/Users/me/code");
    }

    #[test]
    fn preserves_windows_filesystem_roots() {
        assert_eq!(parent_path("//server/share"), "//server/share");
        assert_eq!(rebase_path("C:/old", "C:/old", "D:/"), "D:/");
    }

    #[test]
    fn walks_windows_drive_paths() {
        assert_eq!(parent_path("C:/Users/me/code"), "C:/Users/me");
        assert_eq!(parent_path("C:/Users"), "C:/");
        assert_eq!(parent_path("C:/"), "C:/");
        assert_eq!(join_path("C:/Users/me", "code/app"), "C:/Users/me/code/app");
        assert_eq!(join_path("C:/Users/me/code", ".."), "C:/Users/me");
        assert_eq!(join_path("C:/", "Users"), "C:/Users");
    }

    #[test]
    fn walks_unix_paths() {
        assert_eq!(parent_path("/a/b/"), "/a");
        assert_eq!(parent_path("/a"), "/");
        assert_eq!(parent_path("/"), "/");
        assert_eq!(join_path("/", "a/./b"), "/a/b");
        assert_eq!(join_path("/a/b", "../c"), "/a/c");
    }

    #[test]
    fn treats_backslash_and_slash_as_the_same_path() {
        assert!(is_equal_or_inside(
            "C:\\Users\\me\\app\\src",
            "C:/Users/me/app"
        ));
        assert!(is_equal_or_inside("C:/Users/me", "C:/"));
        assert_eq!(
            rebase_path("C:\\Users\\me\\app\\src\\a.ts", "C:/Users/me/app", "D:/x"),
            "D:/x/src/a.ts"
        );
        assert_eq!(
            display_path("C:\\Users\\me\\app\\src\\a.ts", Some("C:/Users/me/app")),
            "src/a.ts"
        );
    }

    #[test]
    fn compares_windows_paths_without_case() {
        assert!(is_equal_or_inside("c:/USERS/me/App/src", "C:/Users/ME/app"));
        assert_eq!(
            rebase_path("c:/USERS/me/App/src/a.ts", "C:/Users/ME/app", "D:/x"),
            "D:/x/src/a.ts"
        );
        assert_eq!(
            display_path("c:/USERS/me/App/src/a.ts", Some("C:/Users/ME/app")),
            "src/a.ts"
        );
    }

    #[test]
    fn rebases_and_displays_unix_paths() {
        assert_eq!(
            rebase_path("/r/old/a.ts", "/r/old", "/r/new"),
            "/r/new/a.ts"
        );
        assert_eq!(rebase_path("/r/old", "/r/old/", "/r/new"), "/r/new");
        assert_eq!(rebase_path("/r/older/a", "/r/old", "/r/new"), "/r/older/a");
        assert_eq!(display_path("/repo/src/a.ts", Some("/repo")), "src/a.ts");
        assert_eq!(display_path("/repo/", Some("/repo")), "repo");
        assert_eq!(display_path("/other/a.ts", Some("/repo")), "/other/a.ts");
        assert_eq!(display_path("/repo/a.ts", Some("~")), "/repo/a.ts");
        assert_eq!(display_path("/repo/a.ts", None), "/repo/a.ts");
    }

    #[test]
    fn remote_paths_preserve_machine_roots_and_windows_semantics() {
        assert_eq!(parent_path("remote://linux/"), "remote://linux/");
        assert_eq!(
            join_path("remote://linux/", "../../file"),
            "remote://linux/file"
        );
        assert_eq!(
            parent_path("remote://windows/C:/code"),
            "remote://windows/C:/"
        );
        assert_eq!(
            join_path("remote://windows/C:/code", "src\\main.rs"),
            "remote://windows/C:/code/src/main.rs"
        );
        assert!(is_equal_or_inside(
            "remote://windows/c:/CODE/src",
            "remote://windows/C:/code"
        ));
        assert!(!is_equal_or_inside(
            "remote://other/c:/code/src",
            "remote://windows/C:/code"
        ));
    }

    #[test]
    fn create_parent_follows_the_selection() {
        let dirs = |path: &str| path == "/repo/src";
        assert_eq!(create_parent_of("/repo", None, dirs), "/repo");
        assert_eq!(create_parent_of("/repo", Some("/repo"), dirs), "/repo");
        assert_eq!(
            create_parent_of("/repo", Some("/repo/src"), dirs),
            "/repo/src"
        );
        assert_eq!(
            create_parent_of("/repo", Some("/repo/src/a.ts"), dirs),
            "/repo/src"
        );
    }

    #[test]
    fn touched_dirs() {
        assert_eq!(dirs_touched_by_create("/repo", "a.ts"), ["/repo"]);
        assert_eq!(
            dirs_touched_by_create("/repo", "src/lib/a.ts"),
            ["/repo", "/repo/src", "/repo/src/lib"]
        );
        assert_eq!(dirs_touched_by_create("/repo", "src/"), ["/repo"]);
        assert_eq!(dirs_touched_by_move("/r/a/x", "/r/a/y"), ["/r/a"]);
        assert_eq!(dirs_touched_by_move("/r/a/x", "/r/b/x"), ["/r/a", "/r/b"]);
    }

    #[test]
    fn simplifies_safe_windows_verbatim_paths() {
        assert_eq!(
            simplify_windows_verbatim_str(r"\\?\C:\Users\dev\OneDrive\repo").as_deref(),
            Some(r"C:\Users\dev\OneDrive\repo")
        );
        assert_eq!(
            simplify_windows_verbatim_str(r"\\?\C:\").as_deref(),
            Some(r"C:\")
        );
        assert_eq!(
            simplify_windows_verbatim_str(r"\\?\C:\repo\").as_deref(),
            Some(r"C:\repo\")
        );
        assert_eq!(
            simplify_windows_verbatim_str("//?/C:/Users/dev/repo").as_deref(),
            Some(r"C:\Users\dev\repo")
        );
        assert_eq!(
            simplify_windows_verbatim_str(r"\\?\UNC\server\share\repo").as_deref(),
            Some(r"\\server\share\repo")
        );
        assert_eq!(
            simplify_windows_verbatim_str("//?/unc/server/share/repo").as_deref(),
            Some(r"\\server\share\repo")
        );
        assert_eq!(
            simplify_windows_verbatim_str(r"\\?\C:\repo\.git").as_deref(),
            Some(r"C:\repo\.git")
        );
    }

    #[test]
    fn preserves_unsafe_or_non_verbatim_windows_paths() {
        let too_long = format!(r"\\?\C:\{}", "a".repeat(257));
        for unchanged in [
            r"C:\Users\dev\repo",
            "/Users/dev/repo",
            r"\\.\C:\repo",
            r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\repo",
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\repo",
            r"\\?\C:relative",
            r"\\?\C:\\double",
            r"\\?\UNC\server",
            r"\\?\C:\repo\.\sub",
            r"\\?\C:\repo\..\sub",
            r"\\?\C:\repo\CON\sub",
            r"\\?\C:\repo\nul.txt",
            r"\\?\C:\repo\trailing ",
            r"\\?\C:\repo\trailing.",
            too_long.as_str(),
        ] {
            assert_eq!(
                simplify_windows_verbatim_str(unchanged),
                None,
                "expected {unchanged} to stay untouched"
            );
        }
    }

    #[test]
    fn normalizes_windows_verbatim_paths_for_keys_and_display() {
        assert_eq!(
            path_key(r"\\?\C:\Users\dev\Repo"),
            path_key("C:/Users/dev/Repo")
        );
        assert_eq!(
            path_key("//?/C:/Users/dev/Repo"),
            path_key("C:/Users/dev/Repo")
        );
        assert_eq!(
            path_key(r"\\?\UNC\Server\Share\Repo"),
            path_key(r"\\Server\Share\Repo")
        );
        assert!(is_equal_or_inside(
            r"\\?\C:\Users\dev\Repo\src",
            "C:/Users/dev/Repo"
        ));
        assert_eq!(
            display_path(r"\\?\C:\Users\dev\Repo\src\main.rs", Some("C:/Users/dev/Repo")),
            "src/main.rs"
        );
        assert_eq!(
            rebase_path(
                r"\\?\C:\Users\dev\Repo\src\main.rs",
                "C:/Users/dev/Repo",
                "D:/work"
            ),
            "D:/work/src/main.rs"
        );
    }
}
