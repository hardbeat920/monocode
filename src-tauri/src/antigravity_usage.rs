use serde::Serialize;
use serde_json::Value;
use std::{
    io::Read,
    path::PathBuf,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_STDOUT_BYTES: usize = 1_048_576;
const MAX_STDERR_BYTES: usize = 65_536;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityUsageFetch {
    pub status: String,
    pub body: Option<String>,
    pub error: Option<String>,
}

fn result(status: &str, body: Option<String>, error: Option<String>) -> AntigravityUsageFetch {
    AntigravityUsageFetch {
        status: status.into(),
        body,
        error,
    }
}

/// Fetch Antigravity plan limits via `agy -p /usage --output-format json`.
/// Print mode answers from the CLI's own sign-in without starting a model turn
/// or spending quota.
#[tauri::command]
pub async fn fetch_antigravity_usage() -> Result<AntigravityUsageFetch, String> {
    tauri::async_runtime::spawn_blocking(fetch_sync)
        .await
        .map_err(|e| e.to_string())
}

fn probe_work_dir() -> Option<PathBuf> {
    let dir = std::env::temp_dir().join("monocode-agy-probe");
    if std::fs::create_dir_all(&dir).is_ok() {
        return Some(dir);
    }
    crate::dirs_home().map(PathBuf::from)
}

fn fetch_sync() -> AntigravityUsageFetch {
    let Some(binary) = crate::harness::resolve_antigravity() else {
        return result(
            "unavailable",
            None,
            Some("Antigravity CLI not found.".into()),
        );
    };
    if crate::harness::is_legacy_antigravity_par(&binary) {
        return result(
            "unavailable",
            None,
            Some("Upgrade to the Antigravity CLI (`agy`) for usage details.".into()),
        );
    }

    let mut command = Command::new(&binary);
    crate::harness::apply_gui_env(&mut command);
    command
        .args(["-p", "/usage", "--output-format", "json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(work_dir) = probe_work_dir() {
        command.current_dir(work_dir);
    }
    crate::background_work::configure_child(&mut command);

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return result(
                "error",
                None,
                Some(format!("Could not run Antigravity CLI: {error}")),
            );
        }
    };

    let stdout_pipe = child.stdout.take().unwrap();
    let stderr_pipe = child.stderr.take().unwrap();

    let (stdout_tx, stdout_rx) = mpsc::sync_channel(1);
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let res = stdout_pipe
            .take((MAX_STDOUT_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map(|_| bytes);
        let _ = stdout_tx.send(res);
    });

    let (stderr_tx, stderr_rx) = mpsc::sync_channel(1);
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stderr_pipe
            .take(MAX_STDERR_BYTES as u64)
            .read_to_end(&mut bytes);
        let _ = stderr_tx.send(bytes);
    });

    let deadline = Instant::now() + PROBE_TIMEOUT;
    let mut exited = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                exited = Some(status);
                break;
            }
            Ok(None) if Instant::now() >= deadline => break,
            Ok(None) => thread::sleep(Duration::from_millis(25)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return result(
                    "error",
                    None,
                    Some(format!("Antigravity usage probe failed: {error}")),
                );
            }
        }
    }

    let Some(status) = exited else {
        let _ = child.kill();
        let _ = child.wait();
        let _ = stdout_reader.join();
        let _ = stderr_reader.join();
        return result(
            "error",
            None,
            Some("Antigravity usage probe timed out.".into()),
        );
    };

    let stdout_bytes = match stdout_rx.recv_timeout(Duration::from_secs(2)) {
        Ok(Ok(bytes)) => bytes,
        _ => {
            let _ = stdout_reader.join();
            let _ = stderr_reader.join();
            return result(
                "error",
                None,
                Some("Antigravity usage output was incomplete.".into()),
            );
        }
    };
    let stderr_bytes = stderr_rx
        .recv_timeout(Duration::from_secs(2))
        .unwrap_or_default();
    let _ = stdout_reader.join();
    let _ = stderr_reader.join();

    if stdout_bytes.len() > MAX_STDOUT_BYTES {
        return result(
            "error",
            None,
            Some("Antigravity usage output exceeded its size limit.".into()),
        );
    }

    let stdout = String::from_utf8_lossy(&stdout_bytes).into_owned();
    let stderr = String::from_utf8_lossy(&stderr_bytes).into_owned();

    let json = parse_json_payload(&stdout);
    if status.success() {
        if let Some(ref parsed) = json {
            if parsed["status"].as_str() == Some("SUCCESS") {
                return result("ok", Some(parsed.to_string()), None);
            }
        }
    }

    classify_failure(status.code(), &stdout, &stderr, json.as_ref())
}

fn parse_json_payload(stdout: &str) -> Option<Value> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        return Some(value);
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if start >= end {
        return None;
    }
    serde_json::from_str::<Value>(&trimmed[start..=end]).ok()
}

fn classify_failure(
    code: Option<i32>,
    stdout: &str,
    stderr: &str,
    json: Option<&Value>,
) -> AntigravityUsageFetch {
    let mut parts = Vec::new();
    if let Some(json) = json {
        for candidate in [
            json["error"].as_str(),
            json["error"]["message"].as_str(),
            json["message"].as_str(),
            json["response"].as_str(),
        ]
        .into_iter()
        .flatten()
        {
            let trimmed = candidate.trim();
            if !trimmed.is_empty() {
                parts.push(trimmed);
            }
        }
    }
    if !stderr.trim().is_empty() {
        parts.push(stderr.trim());
    }
    if parts.is_empty() && !stdout.trim().is_empty() {
        parts.push(stdout.trim());
    }
    let combined = parts.join(" ");
    let lower = combined.to_lowercase();

    if [
        "not signed in",
        "not logged in",
        "not authenticated",
        "authentication required",
        "login required",
        "please log in",
        "please login",
        "sign in",
        "no credentials",
        "unauthenticated",
        "unauthorized",
        "invalid_grant",
        "token expired",
        "401",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
    {
        return result(
            "unavailable",
            None,
            Some("Antigravity not signed in. Run `agy` in a terminal to sign in.".into()),
        );
    }

    if lower.contains("429") || lower.contains("rate limit") || lower.contains("too many requests")
    {
        return result(
            "error",
            None,
            Some("Antigravity usage request was rate-limited. Try again shortly.".into()),
        );
    }

    let detail = combined
        .lines()
        .rfind(|line| !line.trim().is_empty())
        .map(str::trim)
        .unwrap_or("");
    if !detail.is_empty() {
        let short: String = detail.chars().take(180).collect();
        return result(
            "error",
            None,
            Some(format!("Antigravity usage unavailable: {short}")),
        );
    }

    let message = match code {
        Some(code) => format!("Antigravity usage command exited ({code})."),
        None => "Antigravity usage response was unexpected.".into(),
    };
    result("error", None, Some(message))
}
