//! Microsoft Teams approval cards over a Workflows / Incoming Webhook URL.
//!
//! Cards carry signed, expiring callback URLs. The callback handler resolves
//! orchestrator decision gates through the same `respond_gate` path as the
//! desktop UI. No Teams SDK or bot registration is required.
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine as _;
use ring::hmac;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use url::Url;

use crate::orchestrator::{respond_gate, OrchestratorTaskRecord, RespondGateParams};
use crate::{audit_event, DaemonState};

const CONFIG_KEY: &str = "integration.teams";
const MIN_SECRET_LEN: usize = 16;
const MAX_ATTEMPTS: u32 = 3;
const HTTP_TIMEOUT: Duration = Duration::from_secs(8);
pub const TOKEN_TTL_MS: i64 = 24 * 60 * 60 * 1000;
const CALLBACK_PATH: &str = "/teams/approval";

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct TeamsConfig {
    pub enabled: bool,
    pub webhook_url: String,
    pub shared_secret: String,
    pub callback_base_url: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamsConfigView {
    pub enabled: bool,
    pub webhook_url: String,
    pub secret_set: bool,
    pub callback_base_url: String,
}

impl TeamsConfig {
    pub fn view(&self) -> TeamsConfigView {
        TeamsConfigView {
            enabled: self.enabled,
            webhook_url: self.webhook_url.clone(),
            secret_set: !self.shared_secret.is_empty(),
            callback_base_url: self.callback_base_url.clone(),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TeamsConfigInput {
    pub enabled: bool,
    pub webhook_url: String,
    pub shared_secret: Option<String>,
    pub callback_base_url: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    pub status: String,
    pub status_code: Option<u16>,
    pub attempts: u32,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CallbackPayload {
    pub task_id: String,
    pub gate_id: String,
    pub decision: String,
    pub exp: i64,
}

pub struct ApprovalRequest<'a> {
    pub task_id: &'a str,
    pub gate_id: &'a str,
    pub title: &'a str,
    pub action: &'a str,
    pub kind: &'a str,
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub fn validate_url(raw: &str, label: &str) -> Result<(), String> {
    let url = Url::parse(raw.trim()).map_err(|_| format!("{label} is not valid"))?;
    let Some(host) = url.host_str() else {
        return Err(format!("{label} needs a host"));
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Err(format!("{label} cannot contain credentials"));
    }
    let local = matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]");
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err(format!(
            "{label} must use https (http is allowed only for localhost)"
        ));
    }
    Ok(())
}

pub fn load_config(conn: &Connection) -> Result<TeamsConfig, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value_json FROM kv_preferences WHERE key = ?1",
            params![CONFIG_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match raw {
        Some(value) => {
            serde_json::from_str(&value).map_err(|e| format!("Invalid Teams config: {e}"))
        }
        None => Ok(TeamsConfig::default()),
    }
}

pub fn save_config(conn: &Connection, config: &TeamsConfig) -> Result<(), String> {
    let value = serde_json::to_string(config).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO kv_preferences (key, value_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        params![CONFIG_KEY, value, now_millis()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn generate_secret() -> String {
    format!("tsec_{}", uuid::Uuid::new_v4().simple())
}

pub fn apply_config_input(
    current: &TeamsConfig,
    input: &TeamsConfigInput,
) -> Result<TeamsConfig, String> {
    let mut next = current.clone();
    next.enabled = input.enabled;
    next.webhook_url = input.webhook_url.trim().to_string();
    next.callback_base_url = input.callback_base_url.trim().to_string();
    if let Some(secret) = input.shared_secret.as_deref().map(str::trim) {
        if !secret.is_empty() {
            if secret.len() < MIN_SECRET_LEN {
                return Err(format!(
                    "Teams shared secret must be at least {MIN_SECRET_LEN} characters"
                ));
            }
            next.shared_secret = secret.to_string();
        }
    }
    if !next.webhook_url.is_empty() {
        validate_url(&next.webhook_url, "Teams webhook URL")?;
    }
    if !next.callback_base_url.is_empty() {
        validate_url(&next.callback_base_url, "Teams callback base URL")?;
    }
    if next.enabled && next.webhook_url.is_empty() {
        return Err("Enter a Teams webhook URL before enabling Teams approvals".into());
    }
    if next.enabled && next.shared_secret.is_empty() {
        return Err("Generate a Teams shared secret before enabling Teams approvals".into());
    }
    Ok(next)
}

fn sign(secret: &str, data: &[u8]) -> Vec<u8> {
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    hmac::sign(&key, data).as_ref().to_vec()
}

fn verify_signature(secret: &str, data: &[u8], signature: &[u8]) -> bool {
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    hmac::verify(&key, data, signature).is_ok()
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn hex_decode(raw: &str) -> Option<Vec<u8>> {
    if !raw.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Vec::with_capacity(raw.len() / 2);
    let bytes = raw.as_bytes();
    for pair in bytes.as_chunks::<2>().0 {
        let high = (pair[0] as char).to_digit(16)?;
        let low = (pair[1] as char).to_digit(16)?;
        out.push(((high << 4) | low) as u8);
    }
    Some(out)
}

pub fn create_callback_token(secret: &str, payload: &CallbackPayload) -> Result<String, String> {
    if secret.len() < MIN_SECRET_LEN {
        return Err(format!(
            "Teams shared secret must be at least {MIN_SECRET_LEN} characters"
        ));
    }
    let encoded_payload = B64.encode(serde_json::to_vec(payload).map_err(|e| e.to_string())?);
    let signature = sign(secret, encoded_payload.as_bytes());
    Ok(format!("{encoded_payload}.{}", hex_encode(&signature)))
}

pub fn verify_callback_token(
    secret: &str,
    token: &str,
    now_ms: i64,
) -> Result<CallbackPayload, String> {
    if secret.len() < MIN_SECRET_LEN {
        return Err("Teams approvals are not configured with a shared secret".into());
    }
    let (encoded_payload, signature_hex) = token
        .split_once('.')
        .ok_or_else(|| "Malformed Teams approval token".to_string())?;
    let signature =
        hex_decode(signature_hex).ok_or_else(|| "Malformed Teams signature".to_string())?;
    if !verify_signature(secret, encoded_payload.as_bytes(), &signature) {
        return Err("Invalid Teams approval signature".into());
    }
    let raw = B64
        .decode(encoded_payload)
        .map_err(|_| "Malformed Teams approval payload".to_string())?;
    let payload: CallbackPayload =
        serde_json::from_slice(&raw).map_err(|_| "Malformed Teams approval payload".to_string())?;
    if payload.task_id.trim().is_empty() || payload.gate_id.trim().is_empty() {
        return Err("Teams approval token is missing a gate reference".into());
    }
    if payload.decision != "allow" && payload.decision != "deny" {
        return Err("Teams approval decision must be allow or deny".into());
    }
    if payload.exp <= now_ms {
        return Err("Teams approval link has expired".into());
    }
    Ok(payload)
}

fn callback_url(base_url: &str, token: &str) -> String {
    format!(
        "{}{}?token={}",
        base_url.trim_end_matches('/'),
        CALLBACK_PATH,
        token
    )
}

pub fn build_approval_card(
    request: &ApprovalRequest<'_>,
    callback_base_url: &str,
    secret: &str,
    now_ms: i64,
) -> Result<Value, String> {
    if callback_base_url.trim().is_empty() {
        return Err("Teams callback base URL is required".into());
    }
    let exp = now_ms.saturating_add(TOKEN_TTL_MS);
    let allow = CallbackPayload {
        task_id: request.task_id.to_string(),
        gate_id: request.gate_id.to_string(),
        decision: "allow".to_string(),
        exp,
    };
    let deny = CallbackPayload {
        task_id: request.task_id.to_string(),
        gate_id: request.gate_id.to_string(),
        decision: "deny".to_string(),
        exp,
    };
    let allow_url = callback_url(callback_base_url, &create_callback_token(secret, &allow)?);
    let deny_url = callback_url(callback_base_url, &create_callback_token(secret, &deny)?);
    Ok(json!({
        "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
        "type": "AdaptiveCard",
        "version": "1.4",
        "body": [
            {
                "type": "TextBlock",
                "weight": "Bolder",
                "size": "Medium",
                "wrap": true,
                "text": request.title
            },
            {
                "type": "TextBlock",
                "isSubtle": true,
                "wrap": true,
                "text": "PulseCode approval request"
            },
            {
                "type": "FactSet",
                "facts": [
                    { "title": "Task", "value": request.task_id },
                    { "title": "Gate", "value": request.kind },
                    { "title": "Action", "value": request.action }
                ]
            }
        ],
        "actions": [
            {
                "type": "Action.OpenUrl",
                "title": "Approve",
                "style": "positive",
                "url": allow_url
            },
            {
                "type": "Action.OpenUrl",
                "title": "Deny",
                "style": "destructive",
                "url": deny_url
            }
        ]
    }))
}

pub fn card_message(card: &Value) -> Value {
    json!({
        "type": "message",
        "attachments": [
            {
                "contentType": "application/vnd.microsoft.card.adaptive",
                "content": card
            }
        ]
    })
}

pub fn test_message() -> Value {
    json!({
        "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
        "type": "AdaptiveCard",
        "version": "1.4",
        "body": [
            {
                "type": "TextBlock",
                "weight": "Bolder",
                "text": "PulseCode Teams approvals"
            },
            {
                "type": "TextBlock",
                "wrap": true,
                "text": "Teams approval cards are connected. Pending decision gates will appear here."
            }
        ]
    })
}

type Poster<'a> = dyn Fn(&str, &[u8]) -> Result<u16, String> + 'a;

pub fn deliver_with(
    config: &TeamsConfig,
    payload: &Value,
    poster: &Poster<'_>,
) -> Result<Delivery, String> {
    if config.webhook_url.trim().is_empty() {
        return Err("Enter a Teams webhook URL first".into());
    }
    let body = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let mut last_status = None;
    let mut last_error = None;
    for attempt in 1..=MAX_ATTEMPTS {
        match poster(config.webhook_url.trim(), &body) {
            Ok(code) if (200..300).contains(&code) => {
                return Ok(Delivery {
                    status: "delivered".into(),
                    status_code: Some(code),
                    attempts: attempt,
                    error: None,
                });
            }
            Ok(code) => {
                last_status = Some(code);
                last_error = Some(format!("HTTP {code}"));
            }
            Err(err) => {
                last_status = None;
                last_error = Some(err);
            }
        }
        if attempt < MAX_ATTEMPTS {
            std::thread::sleep(Duration::from_millis(250 * u64::from(attempt)));
        }
    }
    Ok(Delivery {
        status: "failed".into(),
        status_code: last_status,
        attempts: MAX_ATTEMPTS,
        error: last_error,
    })
}

pub fn send_test(config: &TeamsConfig) -> Result<Delivery, String> {
    if config.webhook_url.trim().is_empty() {
        return Err("Enter a Teams webhook URL first".into());
    }
    let payload = card_message(&test_message());
    deliver_with(config, &payload, &post_with_ureq)
}

fn post_with_ureq(url: &str, body: &[u8]) -> Result<u16, String> {
    pulsecode_core::ensure_tls_provider();
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(HTTP_TIMEOUT))
        .max_redirects(0)
        .build()
        .new_agent();
    match agent
        .post(url)
        .header_raw("Content-Type", b"application/json")
        .header_raw("User-Agent", b"PulseCode-Teams/1")
        .send(body)
    {
        Ok(response) => Ok(response.status().as_u16()),
        Err(ureq::Error::StatusCode(status)) => Ok(status),
        Err(error) => Err(error.to_string()),
    }
}

fn summarize_prompt(prompt: &str) -> String {
    let line = prompt
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("Approval requested");
    let summary: String = line.chars().take(120).collect();
    if summary.is_empty() {
        "Approval requested".to_string()
    } else {
        summary
    }
}

fn callback_base_url(state: &DaemonState, config: &TeamsConfig) -> String {
    if !config.callback_base_url.trim().is_empty() {
        return config
            .callback_base_url
            .trim()
            .trim_end_matches('/')
            .to_string();
    }
    let host = if state.config.bind == "0.0.0.0" || state.config.bind == "::" {
        "127.0.0.1"
    } else {
        state.config.bind.as_str()
    };
    format!("http://{host}:{}", state.bound_port())
}

/// Queue a Teams card for a newly requested orchestrator gate. The network
/// call runs off the RPC thread and failures are recorded in the audit log.
pub fn dispatch_gate(state: &Arc<DaemonState>, task: &OrchestratorTaskRecord) {
    let Some(gate) = task.gate.as_ref() else {
        return;
    };
    if gate.status != "pending" {
        return;
    }
    let config = {
        let Ok(conn) = state.conn.lock() else {
            return;
        };
        match load_config(&conn) {
            Ok(config) => config,
            Err(error) => {
                eprintln!("[teams] cannot read Teams config: {error}");
                return;
            }
        }
    };
    if !config.enabled || config.webhook_url.trim().is_empty() || config.shared_secret.is_empty() {
        return;
    }
    let base = callback_base_url(state, &config);
    let title = summarize_prompt(&task.prompt);
    let request = ApprovalRequest {
        task_id: &task.id,
        gate_id: &gate.id,
        title: &title,
        action: &gate.action,
        kind: gate.kind.as_str(),
    };
    let now = now_millis();
    let card = match build_approval_card(&request, &base, &config.shared_secret, now) {
        Ok(card) => card,
        Err(error) => {
            eprintln!("[teams] cannot build approval card: {error}");
            return;
        }
    };
    let payload = card_message(&card);
    let state = Arc::clone(state);
    let task_id = task.id.clone();
    let gate_id = gate.id.clone();
    let kind = gate.kind.as_str().to_string();
    std::thread::spawn(move || {
        let delivery = deliver_with(&config, &payload, &post_with_ureq);
        let (event, payload) = match delivery {
            Ok(delivery) if delivery.status == "delivered" => (
                "teams.delivered",
                json!({
                    "taskId": task_id,
                    "gateId": gate_id,
                    "kind": kind,
                    "attempts": delivery.attempts,
                    "statusCode": delivery.status_code,
                }),
            ),
            Ok(delivery) => (
                "teams.failed",
                json!({
                    "taskId": task_id,
                    "gateId": gate_id,
                    "kind": kind,
                    "attempts": delivery.attempts,
                    "statusCode": delivery.status_code,
                    "error": delivery.error,
                }),
            ),
            Err(error) => (
                "teams.failed",
                json!({
                    "taskId": task_id,
                    "gateId": gate_id,
                    "kind": kind,
                    "error": error,
                }),
            ),
        };
        if let Ok(conn) = state.conn.lock() {
            audit_event(&conn, "daemon", Some(&task_id), event, payload);
        }
    });
}

pub fn handle_callback(
    state: &Arc<DaemonState>,
    token: &str,
    now_ms: i64,
) -> Result<Value, String> {
    let config = {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Daemon store is locked".to_string())?;
        load_config(&conn)?
    };
    let payload = verify_callback_token(&config.shared_secret, token, now_ms)?;
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Daemon store is locked".to_string())?;
    let task = respond_gate(
        &conn,
        &state.events,
        RespondGateParams {
            id: payload.task_id.clone(),
            gate_id: payload.gate_id.clone(),
            decision: payload.decision.clone(),
        },
    )?;
    audit_event(
        &conn,
        "teams",
        Some(&task.id),
        "teams.approval_resolved",
        json!({
            "taskId": payload.task_id,
            "gateId": payload.gate_id,
            "decision": payload.decision,
            "status": task.status.as_str(),
        }),
    );
    Ok(json!({
        "ok": true,
        "taskId": payload.task_id,
        "gateId": payload.gate_id,
        "decision": payload.decision,
        "status": task.status.as_str(),
    }))
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                out.push(((high << 4) | low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn query_token(target: &str) -> Option<String> {
    let query = target.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((key, value)) = pair.split_once('=') {
            if key == "token" {
                return Some(percent_decode(value));
            }
        }
    }
    None
}

fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Peek at a newly accepted daemon connection to detect the plain HTTP Teams
/// callback without consuming bytes needed by the WebSocket handshake.
pub async fn is_callback_request(stream: &mut TcpStream) -> bool {
    for _ in 0..20 {
        let mut buffer = [0u8; 64];
        match stream.peek(&mut buffer).await {
            Ok(0) => return false,
            Ok(read) => {
                let head = String::from_utf8_lossy(&buffer[..read]);
                if head.starts_with("GET /teams/approval") {
                    return true;
                }
                if read >= 11 || head.contains('\n') {
                    return false;
                }
            }
            Err(_) => return false,
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    false
}

async fn write_html_response(
    stream: &mut TcpStream,
    status: &str,
    title: &str,
    message: &str,
) -> Result<(), String> {
    let body = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>PulseCode</title></head><body style=\"font-family:system-ui,sans-serif;padding:24px\"><h1>{}</h1><p>{}</p></body></html>",
        html_escape(title),
        html_escape(message)
    );
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(response.as_bytes())
        .await
        .map_err(|e| e.to_string())
}

/// Serve the Teams approval callback URL from the daemon's TCP listener.
pub async fn handle_http(mut stream: TcpStream, state: Arc<DaemonState>) -> Result<(), String> {
    let mut request = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        let read = stream.read(&mut chunk).await.map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        request.extend_from_slice(&chunk[..read]);
        if request.windows(4).any(|window| window == b"\r\n\r\n") || request.len() >= 16 * 1024 {
            break;
        }
    }
    let head = String::from_utf8_lossy(&request);
    let request_line = head.lines().next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method != "GET" {
        let _ = write_html_response(
            &mut stream,
            "405 Method Not Allowed",
            "Method not allowed",
            "Use the Approve or Deny button from the Teams card.",
        )
        .await;
        return Ok(());
    }
    if !target.starts_with(CALLBACK_PATH) {
        let _ = write_html_response(
            &mut stream,
            "404 Not Found",
            "Not found",
            "This callback URL is not valid.",
        )
        .await;
        return Ok(());
    }
    let Some(token) = query_token(target) else {
        let _ = write_html_response(
            &mut stream,
            "400 Bad Request",
            "Missing approval token",
            "This callback URL is incomplete.",
        )
        .await;
        return Ok(());
    };
    match handle_callback(&state, &token, now_millis()) {
        Ok(result) => {
            let decision = result
                .get("decision")
                .and_then(Value::as_str)
                .unwrap_or("recorded");
            let _ = write_html_response(
                &mut stream,
                "200 OK",
                "Approval recorded",
                &format!(
                    "Your decision ({decision}) was sent to PulseCode. You can close this window."
                ),
            )
            .await;
        }
        Err(error) => {
            let _ = write_html_response(
                &mut stream,
                "400 Bad Request",
                "Approval could not be recorded",
                &error,
            )
            .await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> TeamsConfig {
        TeamsConfig {
            enabled: true,
            webhook_url: "https://example.com/teams".into(),
            shared_secret: "tsec_test_secret_value".into(),
            callback_base_url: "https://pulsecode.example.com".into(),
        }
    }

    #[test]
    fn approval_card_has_title_action_and_two_signed_actions() {
        let now = 1_700_000_000_000;
        let request = ApprovalRequest {
            task_id: "task-1",
            gate_id: "gate-1",
            title: "Ship billing fix",
            action: "git push origin main",
            kind: "before_shell",
        };
        let card = build_approval_card(
            &request,
            "https://pulsecode.example.com",
            &config().shared_secret,
            now,
        )
        .unwrap();
        assert_eq!(card["type"], "AdaptiveCard");
        let body = card["body"].to_string();
        assert!(body.contains("Ship billing fix"));
        assert!(body.contains("git push origin main"));
        let actions = card["actions"].as_array().unwrap();
        assert_eq!(actions.len(), 2);
        assert_eq!(actions[0]["title"], "Approve");
        assert_eq!(actions[1]["title"], "Deny");
        let allow_url = actions[0]["url"].as_str().unwrap();
        let deny_url = actions[1]["url"].as_str().unwrap();
        assert!(allow_url.contains("/teams/approval?token="));
        assert_ne!(allow_url, deny_url);
        let allow_token = allow_url.split("token=").nth(1).unwrap();
        let payload = verify_callback_token(&config().shared_secret, allow_token, now).unwrap();
        assert_eq!(payload.task_id, "task-1");
        assert_eq!(payload.gate_id, "gate-1");
        assert_eq!(payload.decision, "allow");
    }

    #[test]
    fn callback_token_rejects_tampering_wrong_secret_and_expiry() {
        let now = 1_700_000_000_000;
        let payload = CallbackPayload {
            task_id: "task-1".into(),
            gate_id: "gate-1".into(),
            decision: "deny".into(),
            exp: now + 1000,
        };
        let token = create_callback_token(&config().shared_secret, &payload).unwrap();
        assert_eq!(
            verify_callback_token(&config().shared_secret, &token, now).unwrap(),
            payload
        );
        let mut tampered = token.clone();
        tampered.push('0');
        assert!(verify_callback_token(&config().shared_secret, &tampered, now).is_err());
        assert!(verify_callback_token("tsec_other_secret_value", &token, now).is_err());
        assert!(verify_callback_token(&config().shared_secret, &token, now + 1000).is_err());
    }

    #[test]
    fn delivery_retries_then_succeeds_and_reports_failure() {
        let attempts = std::sync::atomic::AtomicU32::new(0);
        let poster = |_url: &str, _body: &[u8]| {
            let count = attempts.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            if count < 2 {
                Err("temporary".into())
            } else {
                Ok(202)
            }
        };
        let delivery = deliver_with(&config(), &test_message(), &poster).unwrap();
        assert_eq!(delivery.status, "delivered");
        assert_eq!(delivery.attempts, 2);
        let failing = |_url: &str, _body: &[u8]| Ok(500);
        let delivery = deliver_with(&config(), &test_message(), &failing).unwrap();
        assert_eq!(delivery.status, "failed");
        assert_eq!(delivery.attempts, 3);
        assert_eq!(delivery.status_code, Some(500));
    }

    #[test]
    fn config_validation_requires_https_except_localhost() {
        assert!(validate_url("https://example.com/webhook", "URL").is_ok());
        assert!(validate_url("http://localhost:8787/hook", "URL").is_ok());
        assert!(validate_url("http://example.com/webhook", "URL").is_err());
        let input = TeamsConfigInput {
            enabled: true,
            webhook_url: "https://example.com/webhook".into(),
            shared_secret: Some("short".into()),
            callback_base_url: String::new(),
        };
        assert!(apply_config_input(&TeamsConfig::default(), &input).is_err());
    }

    #[test]
    fn config_round_trips_through_kv_preferences() {
        let conn = Connection::open_in_memory().unwrap();
        pulsecode_core::store::kv_board::ensure_kv_preferences_table(&conn).unwrap();
        let saved = config();
        save_config(&conn, &saved).unwrap();
        assert_eq!(load_config(&conn).unwrap(), saved);
    }
}
