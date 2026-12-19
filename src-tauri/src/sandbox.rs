use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::Path;
use std::process::{Command, Stdio};

const DEFAULT_IMAGE: &str = "node:22-bookworm-slim";
const DEFAULT_NETWORK_MODE: &str = "bridge";
const DEFAULT_MOUNT_MODE: &str = "rw";
const SANDBOX_LABEL: &str = "pulsecode.sandbox=true";

/// Common provider API keys forwarded into the container (via `-e KEY`, never
/// in argv values) when set in the host environment.
const DEFAULT_FORWARD_ENV_KEYS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "CODEX_ACCESS_TOKEN",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "XAI_API_KEY",
    "GROK_API_KEY",
    "OPENROUTER_API_KEY",
    "DEVIN_API_KEY",
    "TERM",
    "COLORTERM",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SandboxConfig {
    pub enabled: bool,
    #[serde(default = "default_image")]
    pub image: String,
    #[serde(default = "default_network_mode")]
    pub network_mode: String,
    #[serde(default = "default_mount_mode")]
    pub mount_mode: String,
    #[serde(default)]
    pub memory_mb: Option<u64>,
    #[serde(default)]
    pub cpus: Option<f64>,
    #[serde(default)]
    pub extra_env_keys: Vec<String>,
}

fn default_image() -> String {
    DEFAULT_IMAGE.to_string()
}

fn default_network_mode() -> String {
    DEFAULT_NETWORK_MODE.to_string()
}

fn default_mount_mode() -> String {
    DEFAULT_MOUNT_MODE.to_string()
}

impl Default for SandboxConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            image: default_image(),
            network_mode: default_network_mode(),
            mount_mode: default_mount_mode(),
            memory_mb: Some(4096),
            cpus: Some(2.0),
            extra_env_keys: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SandboxContainer {
    pub id: String,
    pub name: String,
    pub image: String,
    pub status: String,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DockerStatus {
    pub available: bool,
    pub daemon_running: bool,
    pub version: Option<String>,
    pub error: Option<String>,
    pub containers: Vec<SandboxContainer>,
}

pub fn validate_sandbox_config(config: &SandboxConfig) -> Result<(), String> {
    let image = config.image.trim();
    if image.is_empty() {
        return Err("Sandbox image must not be empty".to_string());
    }
    if image.chars().any(char::is_whitespace) {
        return Err("Sandbox image must not contain whitespace".to_string());
    }
    match config.network_mode.as_str() {
        "bridge" | "none" | "host" => {}
        other => {
            return Err(format!(
                "Unsupported sandbox network mode '{other}' (expected bridge, none, or host)"
            ));
        }
    }
    match config.mount_mode.as_str() {
        "rw" | "ro" => {}
        other => {
            return Err(format!(
                "Unsupported sandbox mount mode '{other}' (expected rw or ro)"
            ));
        }
    }
    if let Some(mem) = config.memory_mb {
        if mem < 128 {
            return Err("Sandbox memory limit must be at least 128 MB".to_string());
        }
    }
    if let Some(cpus) = config.cpus {
        if !cpus.is_finite() || cpus <= 0.0 {
            return Err("Sandbox CPU limit must be greater than 0".to_string());
        }
    }
    for key in &config.extra_env_keys {
        let trimmed = key.trim();
        if trimmed.is_empty() || trimmed.contains('=') || trimmed.chars().any(char::is_whitespace) {
            return Err(format!("Invalid sandbox environment variable key: '{key}'"));
        }
    }
    Ok(())
}

/// Derive a safe Docker container name from a session ID.
pub fn container_name_for_session(session_id: &str) -> String {
    let sanitized: String = session_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .take(36)
        .collect();
    let suffix = if sanitized.is_empty() {
        "session"
    } else {
        sanitized.as_str()
    };
    format!("pulsecode-sbx-{suffix}")
}

/// Extract the command name to execute inside a Linux container from a host
/// binary path (e.g. `C:\...\claude.exe` -> `claude`, `/usr/bin/codex` -> `codex`).
pub fn inner_command_name(host_command: &str) -> String {
    let file_name = host_command
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(host_command)
        .trim();
    let stripped = file_name
        .strip_suffix(".exe")
        .or_else(|| file_name.strip_suffix(".cmd"))
        .or_else(|| file_name.strip_suffix(".bat"))
        .or_else(|| file_name.strip_suffix(".EXE"))
        .unwrap_or(file_name);
    if stripped.is_empty() {
        host_command.to_string()
    } else {
        stripped.to_string()
    }
}

/// Build the `docker run` argument vector for a sandboxed harness spawn.
/// Environment variable names in `forwarded_env_keys` are passed as `-e KEY`
/// (without values) so secrets never appear in process arguments.
pub fn build_docker_run_args(
    config: &SandboxConfig,
    session_id: &str,
    workdir: &Path,
    inner_command: &str,
    inner_args: &[String],
    forwarded_env_keys: &[String],
) -> Result<Vec<String>, String> {
    validate_sandbox_config(config)?;
    let mut args = vec![
        "run".to_string(),
        "--rm".to_string(),
        "-i".to_string(),
        "--label".to_string(),
        SANDBOX_LABEL.to_string(),
        "--label".to_string(),
        format!("pulsecode.session_id={session_id}"),
        "--name".to_string(),
        container_name_for_session(session_id),
        "-w".to_string(),
        "/workspace".to_string(),
        "-v".to_string(),
        format!("{}:/workspace:{}", workdir.display(), config.mount_mode),
        "--network".to_string(),
        config.network_mode.clone(),
    ];

    if let Some(mem) = config.memory_mb {
        args.push("--memory".to_string());
        args.push(format!("{mem}m"));
    }
    if let Some(cpus) = config.cpus {
        args.push("--cpus".to_string());
        args.push(format!("{cpus}"));
    }

    let mut seen_keys = BTreeSet::new();
    for key in DEFAULT_FORWARD_ENV_KEYS
        .iter()
        .map(|s| s.to_string())
        .chain(config.extra_env_keys.iter().map(|s| s.trim().to_string()))
        .chain(forwarded_env_keys.iter().cloned())
    {
        if !key.is_empty() && std::env::var_os(&key).is_some() && seen_keys.insert(key.clone()) {
            args.push("-e".to_string());
            args.push(key);
        }
    }

    // Explicit keys provided by caller (e.g. lease env) might not be in process
    // env yet; caller sets them via `cmd.env(k, v)`, so ensure they are always
    // included in `-e KEY`.
    for key in forwarded_env_keys {
        if !key.is_empty() && seen_keys.insert(key.clone()) {
            args.push("-e".to_string());
            args.push(key.clone());
        }
    }

    args.push(config.image.trim().to_string());
    args.push(inner_command.to_string());
    args.extend(inner_args.iter().cloned());
    Ok(args)
}

/// Prepare a `Command` that executes the harness inside a Docker container.
pub fn build_docker_command(
    config: &SandboxConfig,
    session_id: &str,
    workdir: &Path,
    host_command: &str,
    inner_args: &[String],
    extra_env: &[(String, String)],
) -> Result<Command, String> {
    let forwarded_keys: Vec<String> = extra_env.iter().map(|(k, _)| k.clone()).collect();
    let inner_cmd = inner_command_name(host_command);
    let docker_args = build_docker_run_args(
        config,
        session_id,
        workdir,
        &inner_cmd,
        inner_args,
        &forwarded_keys,
    )?;

    let mut cmd = pulsecode_core::process::command_for_binary(Path::new("docker"));
    cmd.args(&docker_args)
        .current_dir(workdir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    for (key, value) in extra_env {
        cmd.env(key, value);
    }

    Ok(cmd)
}

fn docker_command() -> Command {
    pulsecode_core::process::command_for_binary(Path::new("docker"))
}

pub fn check_docker_daemon() -> Result<String, String> {
    let output = docker_command()
        .args(["info", "--format", "{{.ServerVersion}}"])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Docker CLI not found or failed to run: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "Docker daemon is not running".to_string()
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn list_sandbox_containers() -> Vec<SandboxContainer> {
    let Ok(output) = docker_command()
        .args([
            "ps",
            "--filter",
            &format!("label={SANDBOX_LABEL}"),
            "--format",
            "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Label \"pulsecode.session_id\"}}",
        ])
        .stdin(Stdio::null())
        .output()
    else {
        return Vec::new();
    };

    if !output.status.success() {
        return Vec::new();
    }

    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(5, '\t');
            let id = parts.next()?.trim().to_string();
            let name = parts.next()?.trim().to_string();
            let image = parts.next()?.trim().to_string();
            let status = parts.next()?.trim().to_string();
            let session_id = parts
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            if id.is_empty() {
                None
            } else {
                Some(SandboxContainer {
                    id,
                    name,
                    image,
                    status,
                    session_id,
                })
            }
        })
        .collect()
}

#[tauri::command]
pub async fn sandbox_status() -> Result<DockerStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let cli_check = docker_command()
            .arg("--version")
            .stdin(Stdio::null())
            .output();
        let available = cli_check.as_ref().is_ok_and(|o| o.status.success());
        if !available {
            return DockerStatus {
                available: false,
                daemon_running: false,
                version: None,
                error: Some(
                    cli_check
                        .err()
                        .map(|e| e.to_string())
                        .unwrap_or_else(|| "Docker CLI is not installed".to_string()),
                ),
                containers: Vec::new(),
            };
        }

        match check_docker_daemon() {
            Ok(version) => DockerStatus {
                available: true,
                daemon_running: true,
                version: if version.is_empty() {
                    None
                } else {
                    Some(version)
                },
                error: None,
                containers: list_sandbox_containers(),
            },
            Err(error) => DockerStatus {
                available: true,
                daemon_running: false,
                version: None,
                error: Some(error),
                containers: Vec::new(),
            },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sandbox_test_image(image: String) -> Result<String, String> {
    let trimmed = image.trim().to_string();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return Err("Invalid Docker image name".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        check_docker_daemon()?;
        let output = docker_command()
            .args(["run", "--rm", &trimmed, "echo", "pulsecode-sandbox-ok"])
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("Failed to execute docker run: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                format!("Image test failed for {trimmed}")
            } else {
                stderr
            });
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Best-effort synchronous removal of a sandbox container by name.
pub fn force_remove_container(container_name: &str) {
    let _ = docker_command()
        .args(["rm", "-f", container_name])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[tauri::command]
pub async fn sandbox_kill_container(container_id: String) -> Result<(), String> {
    let trimmed = container_id.trim().to_string();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return Err("Invalid container ID".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let output = docker_command()
            .args(["rm", "-f", &trimmed])
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("Failed to run docker rm: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                format!("Failed to stop container {trimmed}")
            } else {
                stderr
            });
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn validates_sandbox_config_bounds() {
        assert!(validate_sandbox_config(&SandboxConfig::default()).is_ok());

        let bad_net = SandboxConfig {
            network_mode: "invalid".into(),
            ..SandboxConfig::default()
        };
        assert!(validate_sandbox_config(&bad_net).is_err());

        let bad_mount = SandboxConfig {
            mount_mode: "rx".into(),
            ..SandboxConfig::default()
        };
        assert!(validate_sandbox_config(&bad_mount).is_err());

        let bad_mem = SandboxConfig {
            memory_mb: Some(64),
            ..SandboxConfig::default()
        };
        assert!(validate_sandbox_config(&bad_mem).is_err());

        let bad_env = SandboxConfig {
            extra_env_keys: vec!["FOO=bar".into()],
            ..SandboxConfig::default()
        };
        assert!(validate_sandbox_config(&bad_env).is_err());
    }

    #[test]
    fn extracts_inner_command_name_across_platforms() {
        assert_eq!(
            inner_command_name(r"C:\Users\dev\.local\bin\claude.exe"),
            "claude"
        );
        assert_eq!(inner_command_name("/usr/local/bin/codex"), "codex");
        assert_eq!(inner_command_name("opencode.cmd"), "opencode");
    }

    #[test]
    fn builds_docker_run_args_without_leaking_secret_values() {
        let config = SandboxConfig {
            enabled: true,
            image: "node:22-bookworm-slim".into(),
            network_mode: "none".into(),
            mount_mode: "ro".into(),
            memory_mb: Some(2048),
            cpus: Some(1.5),
            extra_env_keys: vec![],
        };
        let workdir = PathBuf::from("/repo/demo");
        let args = build_docker_run_args(
            &config,
            "sess/123",
            &workdir,
            "claude",
            &["acp".into()],
            &["PULSECODE_LEASE_TOKEN".into()],
        )
        .expect("valid docker run args");

        assert!(args.starts_with(&["run".to_string(), "--rm".to_string(), "-i".to_string(),]));
        assert!(args.contains(&"pulsecode-sbx-sess-123".to_string()));
        assert!(args.contains(&"none".to_string()));
        assert!(args.contains(&"/repo/demo:/workspace:ro".to_string()));
        assert!(args.contains(&"2048m".to_string()));
        assert!(args.contains(&"1.5".to_string()));
        assert!(args.contains(&"PULSECODE_LEASE_TOKEN".to_string()));
        // Never use `-t` TTY allocation or `KEY=VALUE` env args.
        assert!(!args.contains(&"-t".to_string()));
        assert!(!args.iter().any(|a| a.starts_with("PULSECODE_LEASE_TOKEN=")));
        assert_eq!(
            &args[args.len() - 3..],
            &["node:22-bookworm-slim", "claude", "acp"]
        );
    }
}
