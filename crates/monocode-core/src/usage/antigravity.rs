//! Subscription quota from Google's Antigravity CLI.
//!
//! `agy -p /usage --output-format json` answers from the CLI's own sign-in
//! without starting a model turn or spending quota, so MonoCode never reads
//! or refreshes Google credentials.
//!
//! Antigravity meters model groups separately (e.g. "Gemini", "Claude and GPT",
//! "Gemini 4 Argon"), each with its own 5-hour and/or weekly window.

use super::{now_ms, timestamp, FetchError, Snapshot, Window, WindowGroup};
use crate::{
    accounts::{Identity, Profile},
    process,
    provider::{self, Kind},
};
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

pub(super) fn fetch(profile: &Profile) -> Result<Snapshot, FetchError> {
    let Some(binary) = provider::resolve(Kind::Antigravity) else {
        return Err(FetchError::unavailable("Antigravity CLI not found."));
    };
    if provider::is_legacy_antigravity_par(&binary) {
        return Err(FetchError::unavailable(
            "Upgrade to the Antigravity CLI (`agy`) for usage details.",
        ));
    }

    let output = run_usage_command(&binary, profile)?;
    let Some(json) = parse_json_payload(&output.stdout) else {
        return Err(classify_failure(&output, None));
    };

    if !output.success || json["status"].as_str() != Some("SUCCESS") {
        return Err(classify_failure(&output, Some(&json)));
    }

    let data = &json["command"]["data"];
    parse_usage(data, now_ms())
}

struct CommandOutput {
    success: bool,
    status_code: Option<i32>,
    stdout: String,
    stderr: String,
}

fn probe_work_dir() -> Option<PathBuf> {
    let dir = std::env::temp_dir().join("monocode-agy-probe");
    if std::fs::create_dir_all(&dir).is_ok() {
        return Some(dir);
    }
    crate::accounts::home()
}

fn run_usage_command(binary: &PathBuf, profile: &Profile) -> Result<CommandOutput, FetchError> {
    let mut command = Command::new(binary);
    crate::scm::shell::apply_gui_env(&mut command);
    if let Ok(Some(dir)) = profile.directory(Kind::Antigravity) {
        command.env("GEMINI_HOME", dir);
    }
    command
        .args(["-p", "/usage", "--output-format", "json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(work_dir) = probe_work_dir() {
        command.current_dir(work_dir);
    }
    process::isolate(&mut command);

    let mut child = command
        .spawn()
        .map_err(|error| FetchError::failed(format!("Could not run Antigravity CLI: {error}")))?;
    let _registration = process::register(child.id());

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
                process::terminate(&mut child);
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(FetchError::failed(format!(
                    "Antigravity usage probe failed: {error}"
                )));
            }
        }
    }

    let Some(status) = exited else {
        process::terminate(&mut child);
        let _ = stdout_reader.join();
        let _ = stderr_reader.join();
        return Err(FetchError::failed("Antigravity usage probe timed out."));
    };

    let stdout_bytes = stdout_rx
        .recv_timeout(Duration::from_secs(2))
        .map_err(|_| FetchError::failed("Antigravity usage output was incomplete."))?
        .map_err(|error| {
            FetchError::failed(format!("Could not read Antigravity output: {error}"))
        })?;
    let stderr_bytes = stderr_rx
        .recv_timeout(Duration::from_secs(2))
        .unwrap_or_default();
    let _ = stdout_reader.join();
    let _ = stderr_reader.join();

    if stdout_bytes.len() > MAX_STDOUT_BYTES {
        return Err(FetchError::failed(
            "Antigravity usage output exceeded its size limit.",
        ));
    }

    Ok(CommandOutput {
        success: status.success(),
        status_code: status.code(),
        stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
    })
}

/// Parses stdout as JSON, tolerating leading non-JSON CLI warning lines before the JSON object.
pub(crate) fn parse_json_payload(stdout: &str) -> Option<Value> {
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

fn classify_failure(output: &CommandOutput, json: Option<&Value>) -> FetchError {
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
    if !output.stderr.trim().is_empty() {
        parts.push(output.stderr.trim());
    }
    if parts.is_empty() && !output.stdout.trim().is_empty() {
        parts.push(output.stdout.trim());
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
        return FetchError::unavailable(
            "Antigravity not signed in. Run `agy` in a terminal to sign in.",
        );
    }

    if lower.contains("429") || lower.contains("rate limit") || lower.contains("too many requests")
    {
        return FetchError::failed(
            "Antigravity usage request was rate-limited. Try again shortly.",
        );
    }

    let detail = combined
        .lines()
        .rfind(|line| !line.trim().is_empty())
        .map(str::trim)
        .unwrap_or("");
    if !detail.is_empty() {
        let short: String = detail.chars().take(180).collect();
        return FetchError::failed(format!("Antigravity usage unavailable: {short}"));
    }

    match output.status_code {
        Some(code) => FetchError::failed(format!("Antigravity usage command exited ({code}).")),
        None => FetchError::failed("Antigravity usage response was unexpected."),
    }
}

/// Parses `command.data` from `agy -p /usage --output-format json`.
pub(crate) fn parse_usage(data: &Value, updated_at: i64) -> Result<Snapshot, FetchError> {
    let mut groups = Vec::new();
    for group in data["groups"].as_array().into_iter().flatten() {
        let Some(raw_name) = group["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let name = clean_group_name(raw_name);
        let description = group["description"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        let mut windows: Vec<Window> = group["buckets"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|bucket| {
                let remaining = bucket["remaining_fraction"]
                    .as_f64()
                    .filter(|n| n.is_finite())?;
                let minutes = parse_window_minutes(bucket["window"].as_str()?)?;
                let resets_at = timestamp(&bucket["reset_time"]);
                Some(Window {
                    used_percent: ((1.0 - remaining) * 100.0).clamp(0.0, 100.0),
                    minutes,
                    resets_at,
                })
            })
            .collect();

        if windows.is_empty() {
            continue;
        }
        windows.sort_by_key(|w| w.minutes);
        groups.push(WindowGroup {
            name,
            description,
            windows,
        });
    }

    if groups.is_empty() {
        return Err(FetchError::unavailable(
            "No Antigravity usage quota reported for this account.",
        ));
    }

    let primary_windows = most_constrained_group(&groups, updated_at)
        .map(|g| g.windows.clone())
        .unwrap_or_default();

    let identity = parse_inline_plan(data).map(|plan| Identity {
        plan: Some(plan),
        ..Default::default()
    });

    Ok(Snapshot {
        windows: primary_windows,
        groups,
        updated_at,
        identity,
        ..Default::default()
    })
}

/// Strip trailing " models" / " Models" suffix to match GlassUsage labels.
pub(crate) fn clean_group_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() > 7 && trimmed[trimmed.len() - 7..].eq_ignore_ascii_case(" models") {
        let stripped = trimmed[..trimmed.len() - 7].trim_end();
        if !stripped.is_empty() {
            return stripped.to_owned();
        }
    }
    trimmed.to_owned()
}

/// Parses Antigravity bucket window strings: "5h", "24h", "7d", "daily", "weekly", "monthly".
pub(crate) fn parse_window_minutes(window: &str) -> Option<u64> {
    let normalized = window.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "" => None,
        "daily" => Some(1_440),
        "weekly" => Some(10_080),
        "monthly" => Some(43_200),
        other => {
            let unit = other.chars().last()?;
            let digits = other[..other.len() - unit.len_utf8()].trim();
            let count: u64 = digits.parse().ok().filter(|&n| n > 0)?;
            match unit {
                'm' => Some(count),
                'h' => count.checked_mul(60),
                'd' => count.checked_mul(1_440),
                _ => None,
            }
        }
    }
}

/// Reads an inline tier/plan field if `agy /usage` includes one directly.
fn parse_inline_plan(data: &Value) -> Option<String> {
    let name = data["tier"]["name"]
        .as_str()
        .or_else(|| data["tier"].as_str())
        .or_else(|| data["plan"].as_str());
    let id = data["tier"]["id"]
        .as_str()
        .or_else(|| data["tier_id"].as_str());
    format_plan_name(name, id)
}

pub(crate) fn format_plan_name(name: Option<&str>, id: Option<&str>) -> Option<String> {
    let raw_name = name.map(str::trim).unwrap_or("");
    let raw_id = id
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();

    if !raw_name.is_empty() {
        let lower = raw_name.to_ascii_lowercase();
        if lower == "free" || lower.ends_with(" free") || lower.contains("for individuals") {
            return Some("Free".into());
        }
        let mut cleaned = raw_name.to_owned();
        for prefix in [
            "google one ",
            "google ",
            "gemini code assist ",
            "gemini ",
            "antigravity ",
        ] {
            if cleaned.len() >= prefix.len() && cleaned[..prefix.len()].eq_ignore_ascii_case(prefix)
            {
                cleaned = cleaned[prefix.len()..].trim_start().to_owned();
            }
        }
        for suffix in [" tier", " plan"] {
            if cleaned.len() >= suffix.len()
                && cleaned[cleaned.len() - suffix.len()..].eq_ignore_ascii_case(suffix)
            {
                cleaned = cleaned[..cleaned.len() - suffix.len()]
                    .trim_end()
                    .to_owned();
            }
        }
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
    }

    if raw_id.is_empty() {
        return None;
    }
    if raw_id.contains("ultra") {
        return Some("AI Ultra".into());
    }
    if raw_id.contains("g1-pro") {
        return Some("AI Pro".into());
    }
    if raw_id.contains("g1-plus") {
        return Some("AI Plus".into());
    }
    if raw_id.contains("enterprise") {
        return Some("Enterprise".into());
    }
    if raw_id.contains("standard") {
        return Some("Standard".into());
    }
    if raw_id.contains("free") || raw_id.contains("legacy") {
        return Some("Free".into());
    }
    None
}

fn effective_used_percent(window: &Window, now: i64) -> f64 {
    if window.resets_at.is_some_and(|at| at <= now) {
        0.0
    } else {
        window.used_percent.clamp(0.0, 100.0)
    }
}

pub(super) fn most_constrained_group(groups: &[WindowGroup], now: i64) -> Option<&WindowGroup> {
    let mut best: Option<(&WindowGroup, f64)> = None;
    for group in groups {
        let Some(peak) = group
            .windows
            .iter()
            .map(|w| effective_used_percent(w, now))
            .reduce(f64::max)
        else {
            continue;
        };
        if best.is_none_or(|(_, best_peak)| peak > best_peak) {
            best = Some((group, peak));
        }
    }
    best.map(|(group, _)| group)
}

fn tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            current.push(ch.to_ascii_lowercase());
        } else if !current.is_empty() {
            tokens.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn all_tokens_present(haystack: &[String], needle: &[String]) -> bool {
    !needle.is_empty() && needle.iter().all(|tok| haystack.iter().any(|h| h == tok))
}

/// Match an active model id (e.g. `gemini-4-neon-high`, `claude-opus-5-5-high`,
/// `gemini-pro-orchestrator-argon`) to its Antigravity quota group.
pub(super) fn match_group_for_model<'a>(
    groups: &'a [WindowGroup],
    model: &str,
) -> Option<&'a WindowGroup> {
    let model_tokens = tokenize(model);
    if model_tokens.is_empty() {
        return None;
    }

    // Pass 1: Match against the explicit model list in each group's description
    // (e.g. "Models within this group: Gemini 4 Neon, ..., Orchestrator (Argon)").
    // Pick the longest token match so "Orchestrator (Argon)" beats a shorter fallback.
    let mut best_desc: Option<(&WindowGroup, usize)> = None;
    for group in groups {
        let Some(desc) = group.description.as_deref() else {
            continue;
        };
        let list = desc.split_once(':').map(|(_, rest)| rest).unwrap_or(desc);
        for entry in list.split(',') {
            let entry_tokens = tokenize(entry);
            if all_tokens_present(&model_tokens, &entry_tokens)
                && best_desc.is_none_or(|(_, best_len)| entry_tokens.len() > best_len)
            {
                best_desc = Some((group, entry_tokens.len()));
            }
        }
    }
    if let Some((group, _)) = best_desc {
        return Some(group);
    }

    // Pass 2: Match all tokens of a group's name (most specific group wins, e.g.
    // "Gemini 4 Argon" beats "Gemini" for "gemini-4-argon-high").
    let mut best_name: Option<(&WindowGroup, usize)> = None;
    for group in groups {
        let name_tokens = tokenize(&group.name);
        if all_tokens_present(&model_tokens, &name_tokens)
            && best_name.is_none_or(|(_, best_len)| name_tokens.len() > best_len)
        {
            best_name = Some((group, name_tokens.len()));
        }
    }
    if let Some((group, _)) = best_name {
        return Some(group);
    }

    // Pass 3: Family-level fallback for third-party or future Gemini models.
    let is_third_party = model_tokens.iter().any(|t| {
        matches!(
            t.as_str(),
            "claude"
                | "gpt"
                | "openai"
                | "codex"
                | "o1"
                | "o3"
                | "o4"
                | "sonnet"
                | "opus"
                | "haiku"
        )
    });
    if is_third_party {
        return groups.iter().find(|g| {
            let lower = g.name.to_ascii_lowercase();
            lower.contains("claude") || lower.contains("gpt")
        });
    }
    let is_gemini = model_tokens
        .iter()
        .any(|t| matches!(t.as_str(), "gemini" | "orchestrator"));
    if is_gemini {
        return groups
            .iter()
            .find(|g| g.name.to_ascii_lowercase().contains("gemini"));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_payload() -> Value {
        json!({
            "description": "Within each group, models share a weekly limit and a 5-hour limit.",
            "groups": [
                {
                    "name": "Gemini Models",
                    "description": "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator (Carbon), Orchestrator (Argon)",
                    "buckets": [
                        {
                            "id": "gemini-weekly",
                            "window": "weekly",
                            "remaining_fraction": 0.25,
                            "reset_time": "2026-12-13T06:05:52Z"
                        },
                        {
                            "id": "gemini-5h",
                            "window": "5h",
                            "remaining_fraction": 0.9,
                            "reset_time": "2026-12-09T07:56:28Z"
                        }
                    ]
                },
                {
                    "name": "Claude and GPT models",
                    "description": "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
                    "buckets": [
                        {
                            "id": "3p-weekly",
                            "window": "weekly",
                            "remaining_fraction": 0.89,
                            "reset_time": "2026-12-15T04:50:00Z"
                        },
                        {
                            "id": "3p-5h",
                            "window": "5h",
                            "remaining_fraction": 1.0,
                            "reset_time": "1970-01-01T00:00:00Z"
                        }
                    ]
                },
                {
                    "name": "Gemini 4 Argon",
                    "buckets": [
                        {
                            "id": "gemini-argon-wtu-weekly",
                            "window": "weekly",
                            "remaining_fraction": 0.5,
                            "reset_time": "2026-12-13T06:05:52Z"
                        }
                    ]
                }
            ]
        })
    }

    #[test]
    fn parses_grouped_windows_sorts_shortest_first_and_ignores_epoch_zero_reset() {
        let now = 1_796_800_000_000;
        let snapshot = parse_usage(&sample_payload(), now).unwrap();

        assert_eq!(snapshot.groups.len(), 3);
        assert_eq!(snapshot.groups[0].name, "Gemini");
        assert_eq!(snapshot.groups[1].name, "Claude and GPT");
        assert_eq!(snapshot.groups[2].name, "Gemini 4 Argon");

        let gemini = &snapshot.groups[0].windows;
        assert_eq!(gemini.len(), 2);
        assert_eq!(gemini[0].minutes, 300);
        assert!((gemini[0].used_percent - 10.0).abs() < 1e-6);
        assert_eq!(gemini[1].minutes, 10_080);
        assert!((gemini[1].used_percent - 75.0).abs() < 1e-6);

        let third_party = &snapshot.groups[1].windows;
        assert_eq!(third_party[0].minutes, 300);
        assert!((third_party[0].used_percent - 0.0).abs() < 1e-6);
        assert_eq!(
            third_party[0].resets_at, None,
            "epoch zero 1970-01-01T00:00:00Z means untouched bucket, not already-reset"
        );
        assert!(third_party[1].resets_at.is_some());

        // Primary snapshot.windows picks the most constrained group (Gemini at 75%).
        assert_eq!(snapshot.windows, snapshot.groups[0].windows);
    }

    #[test]
    fn matches_models_to_correct_antigravity_groups() {
        let now = 1_796_800_000_000;
        let snapshot = parse_usage(&sample_payload(), now).unwrap();

        assert_eq!(
            snapshot
                .active_group(Some("gemini-4-neon-high"), now)
                .map(|g| g.name.as_str()),
            Some("Gemini")
        );
        assert_eq!(
            snapshot
                .active_group(Some("gemini-pro-orchestrator-argon"), now)
                .map(|g| g.name.as_str()),
            Some("Gemini")
        );
        assert_eq!(
            snapshot
                .active_group(Some("gemini-4-argon-high"), now)
                .map(|g| g.name.as_str()),
            Some("Gemini 4 Argon")
        );
        assert_eq!(
            snapshot
                .active_group(Some("claude-opus-5-5-high"), now)
                .map(|g| g.name.as_str()),
            Some("Claude and GPT")
        );
        assert_eq!(
            snapshot
                .active_group(Some("gpt-5.3"), now)
                .map(|g| g.name.as_str()),
            Some("Claude and GPT")
        );
        // No model -> most constrained group.
        assert_eq!(
            snapshot.active_group(None, now).map(|g| g.name.as_str()),
            Some("Gemini")
        );
    }

    #[test]
    fn tolerates_leading_warning_lines_before_json_and_empty_groups() {
        let wrapped = "warning: something benign\n{\"status\":\"SUCCESS\",\"command\":{\"data\":{\"groups\":[]}}}";
        let parsed = parse_json_payload(wrapped).unwrap();
        assert_eq!(parsed["status"], "SUCCESS");
        let err = parse_usage(&parsed["command"]["data"], 1_796_800_000_000).unwrap_err();
        assert!(err.unavailable);
    }

    #[test]
    fn parses_window_durations_and_inline_plan_names() {
        assert_eq!(parse_window_minutes("5h"), Some(300));
        assert_eq!(parse_window_minutes("daily"), Some(1_440));
        assert_eq!(parse_window_minutes("weekly"), Some(10_080));
        assert_eq!(parse_window_minutes("monthly"), Some(43_200));
        assert_eq!(parse_window_minutes("24h"), Some(1_440));
        assert_eq!(parse_window_minutes("7d"), Some(10_080));
        assert_eq!(parse_window_minutes("30m"), Some(30));
        assert_eq!(parse_window_minutes("0h"), None);

        assert_eq!(
            format_plan_name(Some("Google AI Ultra"), Some("g1-ultra-lite-tier")).as_deref(),
            Some("AI Ultra")
        );
        assert_eq!(
            format_plan_name(Some("Google One AI Pro"), Some("g1-pro-tier")).as_deref(),
            Some("AI Pro")
        );
        assert_eq!(
            format_plan_name(Some("Gemini Code Assist Enterprise"), None).as_deref(),
            Some("Enterprise")
        );
        assert_eq!(
            format_plan_name(
                Some("Gemini Code Assist for individuals"),
                Some("free-tier")
            )
            .as_deref(),
            Some("Free")
        );
        assert_eq!(
            format_plan_name(None, Some("g1-pro-tier")).as_deref(),
            Some("AI Pro")
        );
    }

    #[test]
    fn classifies_signed_out_and_rate_limit_failures() {
        let auth_err = classify_failure(
            &CommandOutput {
                success: false,
                status_code: Some(1),
                stdout: String::new(),
                stderr: "Error: not authenticated. Please log in with agy.".into(),
            },
            None,
        );
        assert!(auth_err.unavailable);

        let limit_err = classify_failure(
            &CommandOutput {
                success: false,
                status_code: Some(1),
                stdout: String::new(),
                stderr: "HTTP 429 Too Many Requests".into(),
            },
            None,
        );
        assert!(!limit_err.unavailable);
        assert!(limit_err.message.contains("rate-limited"));
    }

    #[test]
    #[ignore = "requires local agy CLI sign-in"]
    fn live_agy_usage_probe_returns_grouped_windows() {
        let snapshot = super::super::fetch(Kind::Antigravity).expect("live agy usage fetch failed");
        assert!(
            !snapshot.groups.is_empty(),
            "expected at least one quota group"
        );
        assert!(!snapshot.windows.is_empty(), "expected primary windows");
        for group in &snapshot.groups {
            assert!(!group.name.is_empty());
            assert!(!group.windows.is_empty());
        }
    }
}
