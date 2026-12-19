//! Command parsing for the public `pulsecode` CLI.
//!
//! The CLI is intentionally a thin JSON-RPC client: every command maps to one
//! daemon method and prints the daemon's `{ok,result}` / `{ok,error}` reply.
use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Value};

pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(40);

#[derive(Debug, Clone)]
pub struct Call {
    pub method: String,
    pub params: Value,
    pub request_id: String,
    pub timeout: Duration,
    pub data_dir: Option<PathBuf>,
}

#[derive(Debug, Clone)]
pub enum Command {
    Help(String),
    Call(Call),
}

const HELP: &str = r#"PulseCode CLI — control a running PulseCode daemon.

Usage: pulsecode-cli <command> [options]

Commands:
  status                              daemon health
  sessions list                       project sessions
  sessions read <id>                  read a conversation
  sessions send <id> <text>           send a follow-up message
  worktrees list                      working copies in --cwd
  worktrees create <branch>           create a working copy (--base, --existing)
  approvals list                      Pulse tasks waiting for a decision
  approvals respond <id> <request> allow|deny
  preview open <url>                  open the embedded App Preview
  mcp                                 MCP stdio server
  call <method> [--json JSON]         raw daemon JSON-RPC method

Options:
  --cwd PATH          project directory for worktrees (default: current directory)
  --base REF          base branch/ref for worktrees create
  --existing          use an existing branch for worktrees create
  --data-dir PATH     daemon data directory; defaults to the live lock file
  --request-id ID     reuse an id when retrying an uncertain mutation
  --timeout SECS      daemon reply timeout (default: 40)
  --help              this help

Examples:
  pulsecode-cli status
  pulsecode-cli sessions list
  pulsecode-cli sessions read session_123
  pulsecode-cli sessions send session_123 "Run the focused tests"
  pulsecode-cli worktrees create feature/login --base HEAD
  pulsecode-cli approvals respond pulse_1 7 allow
  pulsecode-cli preview open http://localhost:4100

Output is one JSON line. Exit code 0 means "ok":true.
"#;

fn current_dir() -> Result<PathBuf, String> {
    std::env::current_dir().map_err(|e| format!("Cannot read current directory: {e}"))
}

fn new_request_id() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("cli-{}-{nanos}", std::process::id())
}

fn unknown(command: &str) -> String {
    format!("Unknown command: {command}. Run `pulsecode-cli --help` for usage.")
}

/// Parses CLI arguments into a daemon call or help text.
pub fn parse(args: Vec<String>) -> Result<Command, String> {
    let mut positional = Vec::new();
    let mut data_dir: Option<PathBuf> = None;
    let mut cwd: Option<PathBuf> = None;
    let mut base: Option<String> = None;
    let mut existing = false;
    let mut request_id: Option<String> = None;
    let mut timeout = DEFAULT_TIMEOUT;
    let mut raw_json: Option<String> = None;
    let mut index = 0usize;

    while index < args.len() {
        let arg = args[index].as_str();
        match arg {
            "--help" | "-h" | "help" => return Ok(Command::Help(HELP.to_string())),
            "--data-dir" => {
                let value = args.get(index + 1).ok_or("--data-dir needs a value")?;
                data_dir = Some(PathBuf::from(value));
                index += 2;
            }
            "--cwd" => {
                let value = args.get(index + 1).ok_or("--cwd needs a value")?;
                cwd = Some(PathBuf::from(value));
                index += 2;
            }
            "--base" => {
                let value = args.get(index + 1).ok_or("--base needs a value")?;
                base = Some(value.clone());
                index += 2;
            }
            "--request-id" => {
                let value = args.get(index + 1).ok_or("--request-id needs a value")?;
                request_id = Some(value.clone());
                index += 2;
            }
            "--timeout" => {
                let value = args.get(index + 1).ok_or("--timeout needs a value")?;
                let seconds: u64 = value
                    .parse()
                    .map_err(|_| "--timeout must be a number of seconds")?;
                if !(1..=300).contains(&seconds) {
                    return Err("--timeout must be between 1 and 300 seconds".into());
                }
                timeout = Duration::from_secs(seconds);
                index += 2;
            }
            "--json" => {
                let value = args.get(index + 1).ok_or("--json needs a JSON object")?;
                raw_json = Some(value.clone());
                index += 2;
            }
            "--existing" => {
                existing = true;
                index += 1;
            }
            value if value.starts_with("--") => {
                return Err(format!("Unknown option: {value}"));
            }
            value => {
                positional.push(value.to_string());
                index += 1;
            }
        }
    }

    if positional.is_empty() {
        return Ok(Command::Help(HELP.to_string()));
    }

    let request_id = request_id.unwrap_or_else(new_request_id);
    let project_dir = || cwd.clone().map(Ok).unwrap_or_else(current_dir);
    let call = |method: &'static str, params: Value| -> Result<Command, String> {
        Ok(Command::Call(Call {
            method: method.to_string(),
            params,
            request_id: request_id.clone(),
            timeout,
            data_dir: data_dir.clone(),
        }))
    };

    match positional[0].as_str() {
        "status" if positional.len() == 1 => call("system.health", json!({})),
        "sessions" => match positional.get(1).map(String::as_str) {
            Some("list") if positional.len() == 2 => call("sessions.list", json!({})),
            Some("read") if positional.len() == 3 => call(
                "conversation.read",
                json!({ "conversationId": positional[2] }),
            ),
            Some("send") if positional.len() >= 4 => {
                let text = positional[3..].join(" ");
                if text.trim().is_empty() {
                    return Err("sessions send needs a non-empty message".into());
                }
                call(
                    "conversation.send",
                    json!({ "conversationId": positional[2], "text": text }),
                )
            }
            Some(other) => Err(unknown(&format!("sessions {other}"))),
            None => Err("sessions needs list, read or send".into()),
        },
        "worktrees" => match positional.get(1).map(String::as_str) {
            Some("list") if positional.len() == 2 => call(
                "worktrees.list",
                json!({ "cwd": project_dir()?.to_string_lossy() }),
            ),
            Some("create") if positional.len() == 3 => {
                let mut params = json!({
                    "cwd": project_dir()?.to_string_lossy(),
                    "branch": positional[2],
                    "existing": existing,
                });
                if let Some(base) = &base {
                    params["base"] = json!(base);
                }
                call("worktrees.create", params)
            }
            Some(other) => Err(unknown(&format!("worktrees {other}"))),
            None => Err("worktrees needs list or create".into()),
        },
        "approvals" => match positional.get(1).map(String::as_str) {
            Some("list") if positional.len() == 2 => call("pulses.list", json!({})),
            Some("respond") if positional.len() == 5 => {
                let decision = positional[4].as_str();
                if decision != "allow" && decision != "deny" {
                    return Err("approvals respond needs allow or deny".into());
                }
                call(
                    "pulses.respond",
                    json!({
                        "pulseId": positional[2],
                        "requestId": positional[3],
                        "decision": decision,
                    }),
                )
            }
            Some(other) => Err(unknown(&format!("approvals {other}"))),
            None => Err("approvals needs list or respond".into()),
        },
        "preview" => match positional.get(1).map(String::as_str) {
            Some("open") if positional.len() == 3 => {
                call("preview.open", json!({ "url": positional[2] }))
            }
            Some(other) => Err(unknown(&format!("preview {other}"))),
            None => Err("preview needs open".into()),
        },
        "call" if positional.len() >= 2 => {
            let params = match raw_json {
                Some(raw) => {
                    let parsed: Value =
                        serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON: {e}"))?;
                    if !parsed.is_object() {
                        return Err("--json must be a JSON object".into());
                    }
                    parsed
                }
                None => json!({}),
            };
            Ok(Command::Call(Call {
                method: positional[1].clone(),
                params,
                request_id,
                timeout,
                data_dir,
            }))
        }
        other => Err(unknown(other)),
    }
}
