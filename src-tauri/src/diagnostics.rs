//! Local-only diagnostics: bounded logs, hang-report markers, and a redacted
//! ZIP export. Nothing here uploads automatically.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::session_store::SessionStore;

pub(crate) const HANG_REPORT_DIR: &str = "hang-reports";
const LOG_DIR: &str = "logs";
const LOG_FILE: &str = "app.log";
const MAX_LOG_LINES: usize = 500;
const EXPORT_LOG_LINES: usize = 200;
const MAX_LOG_MESSAGE_CHARS: usize = 4_000;
const MAX_CRASH_REPORTS: usize = 3;
const MAX_CRASH_BYTES: usize = 16 * 1024;

static LOG_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsFrontend {
    #[serde(default)]
    pub user_agent: Option<String>,
    #[serde(default)]
    pub platform: Option<String>,
    #[serde(default)]
    pub gpu: Option<String>,
    #[serde(default)]
    pub webview: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSummary {
    pub app_version: String,
    pub generated_at: i64,
    pub os: String,
    pub arch: String,
    pub cpu_count: usize,
    #[serde(default)]
    pub gpu: Option<String>,
    #[serde(default)]
    pub webview: Option<String>,
    #[serde(default)]
    pub user_agent: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
    pub session_count: u64,
    pub project_count: u64,
    pub log_line_count: usize,
    pub crash_marker_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsExport {
    pub path: String,
    pub bytes: u64,
    pub summary: DiagnosticsSummary,
}

pub(crate) fn hang_reports_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(HANG_REPORT_DIR)
}

fn logs_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(LOG_DIR)
}

fn log_file(data_dir: &Path) -> PathBuf {
    logs_dir(data_dir).join(LOG_FILE)
}

fn app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("PULSECODE_DATA_DIR") {
        let dir = PathBuf::from(dir);
        if !dir.as_os_str().is_empty() {
            return Ok(dir);
        }
    }
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn truncate_chars(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        value.to_string()
    } else {
        value.chars().take(max).collect()
    }
}

fn redaction_roots(data_dir: &Path, home: Option<&str>) -> Vec<String> {
    let mut roots = Vec::new();
    if let Some(home) = home {
        let home = home.trim();
        if !home.is_empty() {
            roots.push(home.to_string());
            roots.push(home.replace('\\', "/"));
        }
    }
    let data = data_dir.to_string_lossy().into_owned();
    if !data.trim().is_empty() {
        roots.push(data.clone());
        roots.push(data.replace('\\', "/"));
    }
    let temp = std::env::temp_dir().to_string_lossy().into_owned();
    if !temp.trim().is_empty() {
        roots.push(temp);
    }
    roots.sort_by_key(|root| std::cmp::Reverse(root.len()));
    roots.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    roots
}

fn replace_ci(input: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() {
        return input.to_string();
    }
    let haystack = input.to_ascii_lowercase();
    let needle_lower = needle.to_ascii_lowercase();
    let mut output = String::with_capacity(input.len());
    let mut cursor = 0;
    while let Some(offset) = haystack[cursor..].find(&needle_lower) {
        let start = cursor + offset;
        output.push_str(&input[cursor..start]);
        output.push_str(replacement);
        cursor = start + needle.len();
    }
    output.push_str(&input[cursor..]);
    output
}

fn is_path_delimiter(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '"' | '\''
                | '`'
                | '<'
                | '>'
                | ','
                | ';'
                | ')'
                | ']'
                | '}'
                | '('
                | '['
                | '{'
                | '='
                | '&'
        )
}

fn is_token_delimiter(ch: char) -> bool {
    is_path_delimiter(ch) || matches!(ch, '&' | '=' | ':' | '?' | '#')
}

fn redact_generic_paths(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut output = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        if i + 2 < chars.len()
            && (i == 0 || is_path_delimiter(chars[i - 1]))
            && chars[i].is_ascii_alphabetic()
            && chars[i + 1] == ':'
            && matches!(chars[i + 2], '\\' | '/')
        {
            output.push_str("<path>");
            i += 3;
            while i < chars.len() && !is_path_delimiter(chars[i]) {
                i += 1;
            }
            continue;
        }
        if chars[i] == '/' {
            let tail: String = chars[i..].iter().take(10).collect();
            if tail.starts_with("/Users/")
                || tail.starts_with("/home/")
                || tail.starts_with("/tmp/")
                || tail.starts_with("/var/folders/")
            {
                output.push_str("<path>");
                i += 1;
                while i < chars.len() && !is_path_delimiter(chars[i]) {
                    i += 1;
                }
                continue;
            }
        }
        output.push(chars[i]);
        i += 1;
    }
    output
}

fn is_sensitive_key(key: &str) -> bool {
    let key = key.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-');
    let key = key.to_ascii_lowercase();
    if key.is_empty() {
        return false;
    }
    matches!(
        key.as_str(),
        "token"
            | "access_token"
            | "refresh_token"
            | "id_token"
            | "auth_token"
            | "api_key"
            | "apikey"
            | "api-key"
            | "secret"
            | "client_secret"
            | "password"
            | "passwd"
            | "pwd"
            | "authorization"
            | "cookie"
            | "set-cookie"
            | "signature"
            | "private_key"
            | "license_key"
    ) || key.ends_with("_token")
        || key.ends_with("-token")
        || key.ends_with("_secret")
        || key.ends_with("-secret")
        || key.ends_with("_password")
        || key.ends_with("-password")
        || key.ends_with("_key")
        || key.ends_with("-key")
}

fn redact_prefixed_secrets(input: &str) -> String {
    const PREFIXES: &[&str] = &[
        "sk-",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "github_pat_",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "AKIA",
        "eyJ",
    ];
    let chars: Vec<char> = input.chars().collect();
    let mut output = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        let at_start = i == 0 || is_token_delimiter(chars[i - 1]);
        if at_start {
            let remaining: String = chars[i..].iter().take(24).collect();
            if let Some(prefix) = PREFIXES
                .iter()
                .find(|prefix| remaining.starts_with(**prefix))
            {
                output.push_str("<redacted>");
                i += prefix.chars().count();
                while i < chars.len() && !is_token_delimiter(chars[i]) {
                    i += 1;
                }
                continue;
            }
        }
        output.push(chars[i]);
        i += 1;
    }
    output
}

fn redact_bearer_tokens(input: &str) -> String {
    let lowered = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut output = String::with_capacity(input.len());
    let mut cursor = 0;
    let mut search = 0;
    while let Some(offset) = lowered[search..].find("bearer") {
        let start = search + offset;
        let boundary = start == 0
            || !bytes
                .get(start.saturating_sub(1))
                .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-');
        let mut i = start + "bearer".len();
        if !boundary {
            search = i;
            continue;
        }
        while i < bytes.len() && (bytes[i] as char).is_ascii_whitespace() {
            i += 1;
        }
        let token_start = i;
        while i < bytes.len() {
            let ch = input[i..].chars().next().unwrap_or_default();
            if is_token_delimiter(ch) {
                break;
            }
            i += ch.len_utf8();
        }
        if i > token_start {
            output.push_str(&input[cursor..token_start]);
            output.push_str("<redacted>");
            cursor = i;
        }
        search = i.max(start + "bearer".len());
    }
    output.push_str(&input[cursor..]);
    output
}

fn redact_key_values(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut output = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch != '=' && ch != ':' {
            output.push(ch);
            i += 1;
            continue;
        }
        // Find the key immediately before the separator, skipping spaces.
        let mut key_end = i;
        while key_end > 0 && chars[key_end - 1].is_whitespace() {
            key_end -= 1;
        }
        if key_end > 0 && matches!(chars[key_end - 1], '"' | '\'') {
            key_end -= 1;
        }
        let mut key_start = key_end;
        while key_start > 0
            && (chars[key_start - 1].is_ascii_alphanumeric()
                || matches!(chars[key_start - 1], '_' | '-'))
        {
            key_start -= 1;
        }
        let key: String = chars[key_start..key_end].iter().collect();
        if !is_sensitive_key(&key) {
            output.push(ch);
            i += 1;
            continue;
        }
        output.push(ch);
        i += 1;
        while i < chars.len() && chars[i].is_whitespace() {
            output.push(chars[i]);
            i += 1;
        }
        if i < chars.len() && matches!(chars[i], '"' | '\'') {
            let quote = chars[i];
            output.push(quote);
            i += 1;
            output.push_str("<redacted>");
            while i < chars.len() {
                if chars[i] == '\\' && i + 1 < chars.len() {
                    i += 2;
                    continue;
                }
                if chars[i] == quote {
                    output.push(quote);
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        let value_start = i;
        while i < chars.len() && !is_token_delimiter(chars[i]) && !matches!(chars[i], '"' | '\'') {
            i += 1;
        }
        if i > value_start {
            output.push_str("<redacted>");
        }
    }
    output
}

pub(crate) fn redact_text(input: &str, roots: &[String]) -> String {
    let mut text = input.to_string();
    for root in roots {
        text = replace_ci(&text, root, "<path>");
    }
    text = redact_generic_paths(&text);
    text = redact_bearer_tokens(&text);
    text = redact_prefixed_secrets(&text);
    redact_key_values(&text)
}

pub(crate) fn append_local_log(data_dir: &Path, level: &str, message: &str) -> Result<(), String> {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|poison| poison.into_inner());
    let directory = logs_dir(data_dir);
    fs::create_dir_all(&directory).map_err(|e| format!("could not create log folder: {e}"))?;
    let path = log_file(data_dir);
    let home = crate::dirs_home();
    let roots = redaction_roots(data_dir, home.as_deref());
    let level: String = level
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-')
        .take(24)
        .collect();
    let level = if level.is_empty() {
        "info".to_string()
    } else {
        level.to_ascii_lowercase()
    };
    let message = redact_text(
        &truncate_chars(&message.replace(['\r', '\n'], " "), MAX_LOG_MESSAGE_CHARS),
        &roots,
    );
    let line = format!("{} {} {}\n", now_ms(), level, message.trim());
    let existing = fs::read_to_string(&path).unwrap_or_default();
    let mut lines: Vec<&str> = existing.lines().collect();
    lines.push(line.trim_end());
    if lines.len() > MAX_LOG_LINES {
        lines = lines.split_off(lines.len() - MAX_LOG_LINES);
    }
    let mut next = lines.join("\n");
    if !next.is_empty() {
        next.push('\n');
    }
    fs::write(&path, next).map_err(|e| format!("could not write log: {e}"))
}

fn read_log_lines(data_dir: &Path, limit: usize) -> Vec<String> {
    let path = log_file(data_dir);
    let content = fs::read_to_string(path).unwrap_or_default();
    let lines: Vec<String> = content
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(str::to_string)
        .collect();
    let start = lines.len().saturating_sub(limit);
    lines[start..].to_vec()
}

fn log_line_count(data_dir: &Path) -> usize {
    fs::read_to_string(log_file(data_dir))
        .map(|content| {
            content
                .lines()
                .filter(|line| !line.trim().is_empty())
                .count()
        })
        .unwrap_or(0)
}

fn read_crash_reports(data_dir: &Path) -> Vec<(String, String)> {
    let directory = hang_reports_dir(data_dir);
    let Ok(entries) = fs::read_dir(&directory) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_file())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(".txt"))
        })
        .collect();
    files.sort();
    let start = files.len().saturating_sub(MAX_CRASH_REPORTS);
    files[start..]
        .iter()
        .filter_map(|path| {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("hang-report.txt")
                .to_string();
            let data = fs::File::open(path).ok()?;
            let mut bytes = Vec::new();
            data.take(MAX_CRASH_BYTES as u64)
                .read_to_end(&mut bytes)
                .ok()?;
            Some((name, String::from_utf8_lossy(&bytes).into_owned()))
        })
        .collect()
}

fn crash_marker_count(data_dir: &Path) -> usize {
    let directory = hang_reports_dir(data_dir);
    let Ok(entries) = fs::read_dir(&directory) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|entry| {
            entry
                .path()
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(".txt"))
        })
        .count()
}

fn session_counts(store: &SessionStore) -> (u64, u64) {
    let Ok(conn) = store.lock_conn() else {
        return (0, 0);
    };
    let sessions = conn
        .query_row("SELECT COUNT(*) FROM sessions", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap_or(0)
        .max(0) as u64;
    let projects = conn
        .query_row("SELECT COUNT(DISTINCT cwd) FROM sessions", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap_or(0)
        .max(0) as u64;
    (sessions, projects)
}

fn os_label(frontend: &DiagnosticsFrontend) -> String {
    if let Some(user_agent) = frontend.user_agent.as_deref() {
        if let Some(rest) = user_agent.split("Windows NT ").nth(1) {
            let version: String = rest
                .chars()
                .take_while(|ch| ch.is_ascii_digit() || *ch == '.')
                .collect();
            if !version.is_empty() {
                return format!("Windows NT {version}");
            }
        }
        if user_agent.contains("Mac OS X") {
            return "macOS".to_string();
        }
        if user_agent.contains("Linux") {
            return "Linux".to_string();
        }
    }
    if let Some(platform) = frontend.platform.as_deref() {
        let platform = platform.trim();
        if !platform.is_empty() && platform != "Win32" {
            return platform.to_string();
        }
    }
    std::env::consts::OS.to_string()
}

fn build_summary(
    data_dir: &Path,
    frontend: &DiagnosticsFrontend,
    session_count: u64,
    project_count: u64,
) -> DiagnosticsSummary {
    let home = crate::dirs_home();
    let roots = redaction_roots(data_dir, home.as_deref());
    let clean = |value: Option<&String>| {
        value
            .map(|value| redact_text(&truncate_chars(value, 500), &roots))
            .filter(|value| !value.trim().is_empty())
    };
    DiagnosticsSummary {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        generated_at: now_ms(),
        os: os_label(frontend),
        arch: std::env::consts::ARCH.to_string(),
        cpu_count: std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(1),
        gpu: clean(frontend.gpu.as_ref()),
        webview: clean(frontend.webview.as_ref()),
        user_agent: clean(frontend.user_agent.as_ref()),
        language: clean(frontend.language.as_ref()),
        session_count,
        project_count,
        log_line_count: log_line_count(data_dir),
        crash_marker_count: crash_marker_count(data_dir),
    }
}

fn summary_text(summary: &DiagnosticsSummary) -> String {
    let mut lines = vec![
        "PulseCode diagnostics summary".to_string(),
        format!("App version: {}", summary.app_version),
        format!("Generated: {}", summary.generated_at),
        format!("OS: {} ({})", summary.os, summary.arch),
        format!("CPU threads: {}", summary.cpu_count),
        format!("GPU: {}", summary.gpu.as_deref().unwrap_or("not reported")),
        format!(
            "WebView: {}",
            summary.webview.as_deref().unwrap_or("not reported")
        ),
        format!("Sessions: {}", summary.session_count),
        format!("Projects: {}", summary.project_count),
        format!("Log lines kept: {}", summary.log_line_count),
        format!("Crash markers: {}", summary.crash_marker_count),
        "No automatic upload. Review the ZIP before sharing it.".to_string(),
    ];
    if let Some(language) = &summary.language {
        lines.insert(10, format!("Language: {language}"));
    }
    lines.join("\n") + "\n"
}

fn unique_stamp() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{}-{nanos}", std::process::id())
}

fn build_export_bundle(
    out: &Path,
    data_dir: &Path,
    summary: &DiagnosticsSummary,
) -> Result<DiagnosticsExport, String> {
    let home = crate::dirs_home();
    let roots = redaction_roots(data_dir, home.as_deref());
    let log_text = read_log_lines(data_dir, EXPORT_LOG_LINES).join("\n");
    let log_text = redact_text(&log_text, &roots);
    let crash_reports: Vec<(String, String)> = read_crash_reports(data_dir)
        .into_iter()
        .map(|(name, content)| (name, redact_text(&content, &roots)))
        .collect();
    let summary_txt = summary_text(summary);
    let summary_json = serde_json::to_string_pretty(summary).map_err(|e| e.to_string())?;

    let parent = out.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| format!("could not create export folder: {e}"))?;
    let temp = parent.join(format!(".pulsecode-diagnostics-{}.zip", unique_stamp()));
    let file = fs::File::create(&temp).map_err(|e| format!("could not write bundle: {e}"))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .unix_permissions(0o600);
    let write_entry = |zip: &mut zip::ZipWriter<fs::File>, name: &str, data: &[u8]| {
        zip.start_file(name, options)
            .map_err(|e| format!("could not write bundle: {e}"))?;
        zip.write_all(data)
            .map_err(|e| format!("could not write bundle: {e}"))
    };
    if let Err(error) = (|| -> Result<(), String> {
        write_entry(&mut zip, "summary.txt", summary_txt.as_bytes())?;
        write_entry(&mut zip, "summary.json", summary_json.as_bytes())?;
        write_entry(
            &mut zip,
            "logs/app.log",
            if log_text.is_empty() {
                b"(no log lines)\n".as_slice()
            } else {
                log_text.as_bytes()
            },
        )?;
        for (name, content) in &crash_reports {
            let safe = Path::new(name)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("hang-report.txt");
            write_entry(&mut zip, &format!("crashes/{safe}"), content.as_bytes())?;
        }
        zip.finish()
            .map_err(|e| format!("could not finish bundle: {e}"))?;
        Ok(())
    })() {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    if out.exists() {
        fs::remove_file(out).map_err(|e| format!("could not replace {}: {e}", out.display()))?;
    }
    fs::rename(&temp, out).map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("could not save bundle: {e}")
    })?;
    let bytes = fs::metadata(out).map(|meta| meta.len()).unwrap_or(0);
    Ok(DiagnosticsExport {
        path: crate::fs::path_to_js(out),
        bytes,
        summary: summary.clone(),
    })
}

#[tauri::command(async)]
pub fn diagnostics_log(app: AppHandle, level: String, message: String) -> Result<(), String> {
    let data_dir = app_data_dir(&app)?;
    append_local_log(&data_dir, &level, &message)
}

#[tauri::command(async)]
pub fn diagnostics_summary(
    app: AppHandle,
    store: State<'_, SessionStore>,
    frontend: Option<DiagnosticsFrontend>,
) -> Result<DiagnosticsSummary, String> {
    let data_dir = app_data_dir(&app)?;
    let (sessions, projects) = session_counts(&store);
    Ok(build_summary(
        &data_dir,
        &frontend.unwrap_or_default(),
        sessions,
        projects,
    ))
}

#[tauri::command(async)]
pub fn diagnostics_export(
    app: AppHandle,
    store: State<'_, SessionStore>,
    out: String,
    frontend: Option<DiagnosticsFrontend>,
) -> Result<DiagnosticsExport, String> {
    let out = out.trim();
    if out.is_empty() {
        return Err("Export path is required".into());
    }
    let data_dir = app_data_dir(&app)?;
    let (sessions, projects) = session_counts(&store);
    let summary = build_summary(&data_dir, &frontend.unwrap_or_default(), sessions, projects);
    build_export_bundle(Path::new(out), &data_dir, &summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn redacts_paths_and_tokens() {
        let roots = vec!["C:\\Users\\Acer\\AppData".to_string()];
        let input = "cwd=C:\\Users\\Acer\\AppData\\PulseCode\\pulsecode.db \
            token=abc123 Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig \
            \"access_token\":\"json-secret\" sk-secret-123 password=\"hunter2\" Authorization: Bearer xyz \
            https://example.test/?access_token=zzz&ok=1";
        let out = redact_text(input, &roots);
        assert!(!out.contains("Acer"));
        assert!(!out.contains("abc123"));
        assert!(!out.contains("sk-secret-123"));
        assert!(!out.contains("hunter2"));
        assert!(!out.contains("eyJhbGci"));
        assert!(!out.contains("xyz"));
        assert!(!out.contains("zzz"));
        assert!(!out.contains("json-secret"));
        assert!(out.contains("<path>"));
        assert!(out.contains("<redacted>"));
        assert!(out.contains("ok=1"));
    }

    #[test]
    fn log_keeps_only_the_bounded_tail() {
        let dir = tempdir().unwrap();
        for index in 0..510 {
            append_local_log(dir.path(), "info", &format!("line {index}")).unwrap();
        }
        assert_eq!(log_line_count(dir.path()), MAX_LOG_LINES);
        let tail = read_log_lines(dir.path(), 2);
        assert_eq!(tail.len(), 2);
        assert!(tail[0].ends_with("info line 508"));
        assert!(tail[1].ends_with("info line 509"));
    }

    #[test]
    fn export_bundle_is_redacted_and_contains_markers() {
        let dir = tempdir().unwrap();
        let data = dir.path().join("data");
        fs::create_dir_all(hang_reports_dir(&data)).unwrap();
        append_local_log(
            &data,
            "error",
            "failed at C:\\Users\\Acer\\secret.txt token=sk-abc123",
        )
        .unwrap();
        fs::write(
            hang_reports_dir(&data).join("ui-hang-1.txt"),
            "PulseCode UI hang\ndump: C:\\Users\\Acer\\secret.dmp\n",
        )
        .unwrap();
        let summary = DiagnosticsSummary {
            app_version: "1.0.0".into(),
            generated_at: 1,
            os: "Windows NT 10.0".into(),
            arch: "x86_64".into(),
            cpu_count: 8,
            gpu: Some("Test GPU".into()),
            webview: Some("WebView2".into()),
            user_agent: Some("UA".into()),
            language: Some("en".into()),
            session_count: 2,
            project_count: 1,
            log_line_count: 1,
            crash_marker_count: 1,
        };
        let out = dir.path().join("diag.zip");
        let result = build_export_bundle(&out, &data, &summary).unwrap();
        assert!(result.bytes > 0);
        let mut archive = zip::ZipArchive::new(fs::File::open(&out).unwrap()).unwrap();
        let mut summary_txt = String::new();
        archive
            .by_name("summary.txt")
            .unwrap()
            .read_to_string(&mut summary_txt)
            .unwrap();
        assert!(summary_txt.contains("Sessions: 2"));
        assert!(summary_txt.contains("Test GPU"));
        let mut log = String::new();
        archive
            .by_name("logs/app.log")
            .unwrap()
            .read_to_string(&mut log)
            .unwrap();
        assert!(!log.contains("Acer"));
        assert!(!log.contains("sk-abc123"));
        let mut crash = String::new();
        archive
            .by_name("crashes/ui-hang-1.txt")
            .unwrap()
            .read_to_string(&mut crash)
            .unwrap();
        assert!(!crash.contains("Acer"));
    }
}
