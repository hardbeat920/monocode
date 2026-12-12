//! Read the CLI's documented status-line JSON, without reading OAuth secrets or
//! changing saved settings or sending a model prompt.
//! https://antigravity.google/docs/cli/statusline
use super::{FetchError, Snapshot};
#[cfg(any(unix, test))]
use super::{QuotaGroup, Window};
#[cfg(any(unix, test))]
use serde_json::Value;

/// The CLI reports independent Gemini and third-party subscription buckets.
pub fn quota_group(model: Option<&str>) -> &'static str {
    let model = model.unwrap_or("").trim_start_matches("antigravity:");
    if model == "3p" || model.starts_with("claude-") || model.starts_with("gpt-") {
        "3p"
    } else {
        "gemini"
    }
}

#[cfg(any(unix, test))]
fn parse(value: &Value, model: Option<&str>, now: i64) -> Option<Snapshot> {
    let windows = |group: &str| -> Vec<Window> {
        [("5h", 300), ("weekly", 10_080)]
            .into_iter()
            .filter_map(|(suffix, minutes)| {
                let bucket = &value["quota"][format!("{group}-{suffix}")];
                if bucket["disabled"] == true {
                    return None;
                }
                let remaining = bucket["remaining_fraction"].as_f64()?;
                if !remaining.is_finite() || !(0. ..=1.).contains(&remaining) {
                    return None;
                }
                let resets_at = super::timestamp(&bucket["reset_time"])
                    .filter(|at| *at > 0)
                    .or_else(|| {
                        bucket["reset_in_seconds"]
                            .as_i64()
                            .filter(|n| *n > 0)
                            .map(|n| now.saturating_add(n.saturating_mul(1000)))
                    });
                Some(Window {
                    used_percent: (1. - remaining) * 100.,
                    minutes,
                    resets_at,
                })
            })
            .collect()
    };
    let groups: Vec<_> = [("gemini", "Gemini models"), ("3p", "Claude & GPT models")]
        .into_iter()
        .filter_map(|(id, label)| {
            let windows = windows(id);
            (!windows.is_empty()).then(|| QuotaGroup {
                id: id.into(),
                label: label.into(),
                windows,
            })
        })
        .collect();
    if groups.is_empty() {
        return None;
    }
    let windows = groups
        .iter()
        .find(|g| g.id == quota_group(model))
        .map(|g| g.windows.clone())
        .unwrap_or_default();
    Some(Snapshot {
        windows,
        groups,
        updated_at: now,
        identity: Some(crate::accounts::Identity {
            email: value["email"].as_str().map(str::to_owned),
            plan: value["plan_tier"].as_str().map(str::to_owned),
            ..Default::default()
        }),
        ..Default::default()
    })
}

#[cfg(not(unix))]
pub(super) fn fetch(_: Option<&str>) -> Result<Snapshot, FetchError> {
    Err(FetchError::failed(
        "Antigravity quota monitoring is not available on this platform.",
    ))
}

#[cfg(unix)]
pub(super) fn fetch(model: Option<&str>) -> Result<Snapshot, FetchError> {
    use crate::{process, provider};
    use std::{
        fs::File,
        io::{Read, Write},
        os::fd::{AsRawFd, FromRawFd},
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    let resolved = provider::resolve(provider::Kind::Antigravity).ok_or_else(|| {
        FetchError::unavailable(
            "Install and sign in to the Antigravity CLI (agy), then refresh usage.",
        )
    })?;
    let binary = if resolved.file_name().is_some_and(|name| name == "agy") {
        resolved
    } else {
        crate::scm::shell::resolve_gui_binary("agy").ok_or_else(|| {
            FetchError::failed("Antigravity usage monitoring requires the agy CLI; the legacy ACP server does not expose quotas.")
        })?
    };
    let dir = tempfile::tempdir()
        .map_err(|_| FetchError::failed("Could not prepare Antigravity usage monitoring."))?;
    let path = dir.path().join("status.json");
    let path_text = path.to_string_lossy();
    let quoted = shlex::try_quote(&path_text)
        .map_err(|_| FetchError::failed("Invalid usage capture path."))?;
    let settings = serde_json::json!({"statusLine":{"type":"command","command":format!("/bin/cat > {quoted}"),"enabled":true}});
    let (mut master_fd, mut slave_fd) = (-1, -1);
    let mut size = libc::winsize {
        ws_row: 50,
        ws_col: 160,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    // Both descriptors become owned Files immediately after a successful open.
    if unsafe {
        libc::openpty(
            &mut master_fd,
            &mut slave_fd,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        )
    } != 0
    {
        return Err(FetchError::failed(
            "Could not open the Antigravity usage terminal.",
        ));
    }
    let mut master = unsafe { File::from_raw_fd(master_fd) };
    let slave = unsafe { File::from_raw_fd(slave_fd) };
    let prepare_error = |_| FetchError::failed("Could not prepare the Antigravity usage terminal.");
    let mut command = Command::new(binary);
    crate::scm::shell::apply_gui_env(&mut command);
    command
        .args(["--settings", &settings.to_string()])
        .current_dir(dir.path())
        .env("TERM", "xterm-256color")
        .stdin(Stdio::from(slave.try_clone().map_err(prepare_error)?))
        .stdout(Stdio::from(slave.try_clone().map_err(prepare_error)?))
        .stderr(Stdio::from(slave));
    let flags = unsafe { libc::fcntl(master.as_raw_fd(), libc::F_GETFL) };
    if flags < 0
        || unsafe { libc::fcntl(master.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
    {
        return Err(FetchError::failed(
            "Could not configure the Antigravity usage terminal.",
        ));
    }
    process::isolate(&mut command);
    let mut child = command
        .spawn()
        .map_err(|_| FetchError::failed("Could not start Antigravity to refresh usage."))?;
    let registration = process::register(child.id());
    let result = (|| {
        let started = Instant::now();
        let mut terminal = Vec::new();
        while started.elapsed() < Duration::from_secs(25) {
            let mut buffer = [0_u8; 8192];
            for _ in 0..16 {
                match master.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(n) => {
                        terminal.extend_from_slice(&buffer[..n]);
                        if terminal.windows(4).any(|b| b == b"\x1b[6n") {
                            let _ = master.write_all(b"\x1b[1;1R");
                            terminal.clear();
                        }
                        if terminal.len() > 8192 {
                            terminal.drain(..terminal.len() - 1024);
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(_) => break,
                }
            }
            if let Ok(file) = File::open(&path) {
                let mut body = Vec::new();
                if file.take(262_145).read_to_end(&mut body).is_ok() && body.len() <= 262_144 {
                    if let Ok(value) = serde_json::from_slice::<Value>(&body) {
                        if let Some(snapshot) = parse(&value, model, super::now_ms()) {
                            return Ok(snapshot);
                        }
                    }
                }
            }
            if child
                .try_wait()
                .map_err(|_| FetchError::failed("Could not check Antigravity usage."))?
                .is_some()
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err(FetchError::failed(
            "Antigravity did not report subscription quotas. Open agy and check /usage, then refresh.",
        ))
    })();
    // Closing the terminal lets the CLI finish any credential refresh itself.
    drop(master);
    process::retire(child);
    drop(registration);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn quota_groups_keep_third_party_limits_separate_from_gemini() {
        let data = json!({"quota":{
            "gemini-5h":{"remaining_fraction":0.8,"reset_time":"2026-11-24T09:10:22Z"},
            "gemini-weekly":{"remaining_fraction":0.25,"reset_in_seconds":60},
            "3p-5h":{"remaining_fraction":0.1,"reset_time":"1970-01-01T00:00:00Z"},
            "3p-weekly":{"remaining_fraction":0.0}
        }});
        let gemini = parse(&data, Some("antigravity:gemini-pro-orchestrator"), 1000).unwrap();
        assert_eq!(
            gemini.groups.len(),
            2,
            "details must retain both quota groups"
        );
        assert_eq!(gemini.groups[1].label, "Claude & GPT models");
        assert_eq!(gemini.groups[1].windows[0].used_percent, 90.);
        assert!((gemini.windows[0].used_percent - 20.).abs() < 0.001);
        assert_eq!(gemini.windows[1].used_percent, 75.);
        assert_eq!(gemini.windows[1].resets_at, Some(61_000));
        let third_party = parse(&data, Some("claude-opus-5-5-high"), 1000).unwrap();
        assert_eq!(third_party.windows[0].used_percent, 90.);
        assert_eq!(third_party.windows[0].resets_at, None);
        assert_eq!(third_party.windows[1].used_percent, 100.);
        assert_eq!(quota_group(Some("3p")), "3p");
        assert_eq!(quota_group(Some("gpt-oss-120b-medium")), "3p");
    }

    #[test]
    fn missing_disabled_or_malformed_quotas_are_never_reported_as_unused() {
        for bucket in [
            json!({}),
            json!({"remaining_fraction":2}),
            json!({"remaining_amount":10}),
            json!({"remaining_fraction":0.9,"disabled":true}),
        ] {
            assert!(parse(&json!({"quota":{"gemini-5h":bucket}}), None, 1000).is_none());
        }
        let partial = parse(
            &json!({"quota":{"3p-5h":{"remaining_fraction":1}}}),
            None,
            1000,
        )
        .unwrap();
        assert!(partial.windows.is_empty());
        assert_eq!(partial.groups.len(), 1);
    }
}
