//! Some unrelated programs also install `pi`, `omp`, `fx` or `grok`. As in the
//! legacy binary resolver, verify their CLI contract before marking them installed.
use super::*;
use std::sync::OnceLock;
type IdentityCache = HashMap<(Kind, PathBuf), Option<std::time::SystemTime>>;
pub(super) fn matches(kind: Kind, path: &Path) -> bool {
    if kind == Kind::Cursor {
        if path.components().any(|p| p.as_os_str() == ".grok") {
            return false;
        }
        if path.file_stem().is_some_and(|name| name == "agent") {
            // Inspect only one symlink hop, as in the Tauri resolver. Never
            // mistake Grok's unrelated `agent` shim for Cursor.
            return std::fs::read_link(path).ok().is_some_and(|target| {
                target
                    .to_string_lossy()
                    .to_lowercase()
                    .contains("cursor-agent")
            });
        }
    }
    if !matches!(
        kind,
        Kind::Pi | Kind::Omp | Kind::Fx | Kind::Grok | Kind::Antigravity
    ) {
        return true;
    }
    if kind == Kind::Antigravity
        && !path
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("agy"))
    {
        return true;
    }
    static CACHE: OnceLock<Mutex<IdentityCache>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    let key = (kind, path.to_path_buf());
    let modified = path.metadata().ok().and_then(|m| m.modified().ok());
    if cache.lock().unwrap().get(&key) == Some(&modified) {
        return true;
    }
    if kind == Kind::Pi && pi_binary_matches_marker(path) {
        cache.lock().unwrap().insert(key, modified);
        return true;
    }
    let probe_args: &[&[&str]] = if matches!(kind, Kind::Pi | Kind::Omp) {
        &[&["--no-extensions", "--help"], &["--help"]]
    } else if kind == Kind::Antigravity {
        &[&["acp", "--help"]]
    } else {
        &[&["--help"]]
    };
    let valid = probe_args.iter().any(|args| {
        let text = read_help_output(path, args);
        help_matches(kind, &text.to_lowercase())
    });
    if valid {
        cache.lock().unwrap().insert(key, modified);
    }
    valid
}

fn read_help_output(path: &Path, args: &[&str]) -> String {
    let mut command = super::command_for_binary(path);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::scm::shell::apply_gui_env(&mut command);
    process::isolate(&mut command);
    let Ok(mut child) = command.spawn() else {
        return String::new();
    };
    let _registration = process::register(child.id());
    let stdout = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::sync_channel(1);
    let reader = thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.take(64 * 1024).read_to_string(&mut text);
        let _ = tx.send(text);
    });
    let text = rx.recv_timeout(Duration::from_secs(10)).unwrap_or_default();
    process::terminate(&mut child);
    drop(rx);
    let _ = reader.join();
    text
}

fn pi_binary_matches_marker(path: &Path) -> bool {
    let check_file = |candidate: &Path| -> bool {
        let Ok(mut file) = std::fs::File::open(candidate) else {
            return false;
        };
        let mut buf = vec![0u8; 64 * 1024];
        let Ok(n) = file.read(&mut buf) else {
            return false;
        };
        let slice = &buf[..n];
        let has_marker = |text: &str| {
            text.contains("pi-coding-agent")
                || text.contains("@earendil-works/pi")
                || text.contains("@mariozechner/pi-coding-agent")
                || text.contains("PI_CODING_AGENT")
        };
        if has_marker(&String::from_utf8_lossy(slice)) {
            return true;
        }
        if slice.contains(&0) && slice.len() >= 2 {
            let utf16: Vec<u16> = slice
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_le_bytes(*pair))
                .collect();
            return has_marker(&String::from_utf16_lossy(&utf16));
        }
        false
    };
    if check_file(path) {
        return true;
    }
    #[cfg(windows)]
    for ext in ["bunx", "cmd", "bat"] {
        let sibling = path.with_extension(ext);
        if sibling != path && sibling.is_file() && check_file(&sibling) {
            return true;
        }
    }
    false
}
fn help_matches(kind: Kind, text: &str) -> bool {
    match kind {
        Kind::Pi | Kind::Omp => text.contains("--mode") && text.contains("rpc"),
        Kind::Fx => {
            text.contains("acp") && (text.contains("fx.sh") || text.contains("coding agent"))
        }
        Kind::Grok => text.contains("agent") && (text.contains("x.ai") || text.contains("grok")),
        Kind::Antigravity => text.contains("acp") && text.contains("stdio"),
        _ => true,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_unrelated_binaries_with_the_same_name() {
        assert!(!help_matches(
            Kind::Fx,
            "fx: command-line json processing tool"
        ));
        assert!(help_matches(
            Kind::Fx,
            "fx: coding agent. acp stdio. https://fx.sh"
        ));
        assert!(!help_matches(
            Kind::Pi,
            "pi: print digits of pi --precision"
        ));
        assert!(help_matches(Kind::Pi, "pi --mode rpc"));
        assert!(help_matches(Kind::Grok, "grok build: x.ai agent stdio"));
    }
}
