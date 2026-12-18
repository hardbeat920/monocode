//! Signed outbound webhooks for local workflow events.
//!
//! The secret and delivery log stay on this machine. No PulseCode service is
//! contacted: the only outbound request is the URL the user configures.
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use tauri::{AppHandle, Manager, State};

pub const EVENT_TYPES: [&str; 5] = [
    "session.finished",
    "approval.requested",
    "approval.resolved",
    "pr.created",
    "ci.failed",
];
const MAX_DELIVERIES: usize = 50;
const MAX_ATTEMPTS: u32 = 4;
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const CONFIG_FILE: &str = "webhooks.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebhookConfig {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    url: String,
    #[serde(default)]
    secret: String,
    #[serde(default = "all_events")]
    events: Vec<String>,
}

impl Default for WebhookConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            url: String::new(),
            secret: String::new(),
            events: all_events(),
        }
    }
}

fn all_events() -> Vec<String> {
    EVENT_TYPES.iter().map(|kind| (*kind).to_string()).collect()
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookConfigView {
    pub enabled: bool,
    pub url: String,
    pub secret_set: bool,
    pub events: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookConfigInput {
    pub enabled: bool,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub events: Option<Vec<String>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    pub id: String,
    pub event: String,
    pub url: String,
    pub status: String,
    pub attempts: u32,
    pub status_code: Option<u16>,
    pub error: Option<String>,
    pub at: i64,
}

#[derive(Clone, Debug)]
pub struct WebhookEvent {
    pub kind: String,
    pub data: Value,
}

impl WebhookEvent {
    pub fn new(kind: impl Into<String>, data: Value) -> Self {
        Self {
            kind: kind.into(),
            data,
        }
    }
}

struct Inner {
    config: WebhookConfig,
    log: VecDeque<Delivery>,
    file: Option<PathBuf>,
    audit_path: Option<PathBuf>,
}

pub struct WebhookState {
    inner: Arc<Mutex<Inner>>,
}

impl Default for WebhookState {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner {
                config: WebhookConfig::default(),
                log: VecDeque::new(),
                file: None,
                audit_path: None,
            })),
        }
    }
}

impl WebhookState {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn record(&self, delivery: Delivery) {
        let mut inner = self.lock();
        inner.log.push_front(delivery);
        inner.log.truncate(MAX_DELIVERIES);
    }
}

pub fn init(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<WebhookState>();
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(CONFIG_FILE);
    let config = if file.is_file() {
        serde_json::from_slice(&fs::read(&file).map_err(|e| e.to_string())?)
            .map_err(|e| format!("Invalid webhooks.json: {e}"))?
    } else {
        WebhookConfig::default()
    };
    let mut inner = state.lock();
    inner.config = config;
    inner.file = Some(file);
    inner.audit_path = Some(dir.join("pulsecode.db"));
    Ok(())
}

fn validate_url(raw: &str) -> Result<(), String> {
    let url = url::Url::parse(raw.trim()).map_err(|_| "Webhook URL is not valid".to_string())?;
    if url.host_str().is_none() {
        return Err("Webhook URL needs a host".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Webhook URL cannot contain credentials".into());
    }
    let local = matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "::1" | "[::1]")
    );
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err("Webhook URL must use https (http is allowed only for localhost)".into());
    }
    Ok(())
}

fn normalize_events(events: Option<Vec<String>>) -> Result<Vec<String>, String> {
    let events = events.unwrap_or_else(all_events);
    let allowed: HashSet<&str> = EVENT_TYPES.iter().copied().collect();
    let mut seen = HashSet::new();
    let mut next = Vec::new();
    for kind in events {
        let kind = kind.trim().to_string();
        if kind.is_empty() || !allowed.contains(kind.as_str()) {
            return Err(format!("Unknown webhook event '{kind}'"));
        }
        if seen.insert(kind.clone()) {
            next.push(kind);
        }
    }
    if next.is_empty() {
        return Err("Select at least one webhook event".into());
    }
    Ok(next)
}

fn normalize_secret(secret: Option<&str>) -> Option<String> {
    secret
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn view(config: &WebhookConfig) -> WebhookConfigView {
    WebhookConfigView {
        enabled: config.enabled,
        url: config.url.clone(),
        secret_set: !config.secret.is_empty(),
        events: config.events.clone(),
    }
}

fn save_config(inner: &mut Inner) -> Result<(), String> {
    let Some(file) = inner.file.clone() else {
        return Err("Webhook state is not initialized".into());
    };
    let body = serde_json::to_vec_pretty(&inner.config).map_err(|e| e.to_string())?;
    fs::write(&file, body).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn hmac_signature(secret: &str, body: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key");
    mac.update(body);
    let bytes = mac.finalize().into_bytes();
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn event_body(event: &WebhookEvent) -> Vec<u8> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    serde_json::to_vec(&json!({
        "id": format!("evt_{}", uuid::Uuid::new_v4().simple()),
        "type": event.kind,
        "createdAt": now,
        "data": event.data,
    }))
    .expect("serializing a webhook event cannot fail")
}

fn redact_url(raw: &str) -> String {
    match url::Url::parse(raw) {
        Ok(url) => format!("{}://{}", url.scheme(), url.host_str().unwrap_or("invalid")),
        Err(_) => "invalid-url".into(),
    }
}

type Poster<'a> = dyn Fn(&str, &[u8], &str) -> Result<u16, String> + 'a;

fn deliver_with(
    config: &WebhookConfig,
    event: &WebhookEvent,
    poster: &Poster<'_>,
) -> Option<Delivery> {
    if config.url.trim().is_empty() || config.secret.is_empty() {
        return None;
    }
    if event.kind != "webhook.test" && !config.events.iter().any(|kind| kind == &event.kind) {
        return None;
    }
    let body = event_body(event);
    let signature = format!("sha256={}", hmac_signature(&config.secret, &body));
    let mut status_code = None;
    let mut error = None;
    let mut attempts = 0;
    for attempt in 1..=MAX_ATTEMPTS {
        attempts = attempt;
        match poster(config.url.trim(), &body, &signature) {
            Ok(code) if (200..300).contains(&code) => {
                status_code = Some(code);
                error = None;
                break;
            }
            Ok(code) => {
                status_code = Some(code);
                error = Some(format!("HTTP {code}"));
            }
            Err(message) => {
                status_code = None;
                error = Some(message);
            }
        }
        if attempt < MAX_ATTEMPTS {
            std::thread::sleep(Duration::from_millis(250 * u64::from(attempt)));
        }
    }
    let delivered = status_code.is_some_and(|code| (200..300).contains(&code)) && error.is_none();
    Some(Delivery {
        id: uuid::Uuid::new_v4().simple().to_string(),
        event: event.kind.clone(),
        url: redact_url(config.url.trim()),
        status: if delivered { "delivered" } else { "failed" }.into(),
        attempts,
        status_code,
        error,
        at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64,
    })
}

fn post_with_ureq(url: &str, body: &[u8], signature: &str) -> Result<u16, String> {
    pulsecode_core::ensure_tls_provider();
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(HTTP_TIMEOUT))
        .max_redirects(0)
        .build()
        .new_agent();
    match agent
        .post(url)
        .header_raw("Content-Type", b"application/json")
        .header_raw("User-Agent", b"PulseCode-Webhooks/1")
        .header_raw("X-PulseCode-Signature", signature.as_bytes())
        .send(body)
    {
        Ok(response) => Ok(response.status().as_u16()),
        Err(ureq::Error::StatusCode(status)) => Ok(status),
        Err(error) => Err(error.to_string()),
    }
}

fn deliver(config: &WebhookConfig, event: &WebhookEvent) -> Option<Delivery> {
    deliver_with(config, event, &post_with_ureq)
}

fn audit_delivery(path: Option<&PathBuf>, delivery: &Delivery) {
    let Some(path) = path else {
        return;
    };
    let Ok(conn) = rusqlite::Connection::open(path) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_secs(5));
    if let Err(error) = pulsecode_core::audit::ensure_schema(&conn) {
        eprintln!("[audit] cannot prepare webhook audit: {error}");
        return;
    }
    let event = if delivery.status == "delivered" {
        "webhook.delivered"
    } else {
        "webhook.failed"
    };
    crate::audit::record(
        &conn,
        "system",
        None,
        event,
        json!({
            "event": delivery.event,
            "deliveryId": delivery.id,
            "status": delivery.status,
            "attempts": delivery.attempts,
            "statusCode": delivery.status_code,
            "error": delivery.error,
            "url": delivery.url,
            "at": delivery.at,
        }),
    );
}

pub fn dispatch(state: &WebhookState, event: WebhookEvent) {
    let (enabled, config, audit_path) = {
        let inner = state.lock();
        (
            inner.config.enabled,
            inner.config.clone(),
            inner.audit_path.clone(),
        )
    };
    if !enabled {
        return;
    }
    let inner = Arc::clone(&state.inner);
    std::thread::spawn(move || {
        if let Some(delivery) = deliver(&config, &event) {
            audit_delivery(audit_path.as_ref(), &delivery);
            let mut guard = inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.log.push_front(delivery);
            guard.log.truncate(MAX_DELIVERIES);
        }
    });
}

#[tauri::command]
pub fn webhooks_get(state: State<'_, WebhookState>) -> WebhookConfigView {
    view(&state.lock().config)
}

#[tauri::command]
pub fn webhooks_save(
    state: State<'_, WebhookState>,
    config: WebhookConfigInput,
) -> Result<WebhookConfigView, String> {
    let events = normalize_events(config.events)?;
    let mut inner = state.lock();
    let mut next = inner.config.clone();
    next.enabled = config.enabled;
    next.url = config.url.trim().to_string();
    next.events = events;
    if let Some(secret) = normalize_secret(config.secret.as_deref()) {
        if secret.len() < 16 {
            return Err("Webhook secret must be at least 16 characters".into());
        }
        next.secret = secret;
    }
    if next.enabled && next.url.trim().is_empty() {
        return Err("Enter a webhook URL before enabling webhooks".into());
    }
    if !next.url.trim().is_empty() {
        validate_url(&next.url)?;
    }
    if next.enabled && next.secret.is_empty() {
        return Err("Generate a webhook secret before enabling webhooks".into());
    }
    inner.config = next.clone();
    save_config(&mut inner)?;
    Ok(view(&next))
}

#[tauri::command]
pub fn webhooks_generate_secret(state: State<'_, WebhookState>) -> Result<String, String> {
    let secret = format!("whsec_{}", uuid::Uuid::new_v4().simple());
    let mut inner = state.lock();
    inner.config.secret = secret.clone();
    save_config(&mut inner)?;
    Ok(secret)
}

#[tauri::command]
pub fn webhooks_log(state: State<'_, WebhookState>) -> Vec<Delivery> {
    state.lock().log.iter().cloned().collect()
}

#[tauri::command]
pub fn webhooks_test(state: State<'_, WebhookState>) -> Result<Delivery, String> {
    let config = state.lock().config.clone();
    if config.url.trim().is_empty() {
        return Err("Enter a webhook URL first".into());
    }
    if config.secret.is_empty() {
        return Err("Generate a webhook secret first".into());
    }
    let delivery = deliver(
        &config,
        &WebhookEvent::new(
            "webhook.test",
            json!({ "message": "PulseCode webhook test" }),
        ),
    )
    .ok_or_else(|| "Webhook is not configured".to_string())?;
    let audit_path = state.lock().audit_path.clone();
    audit_delivery(audit_path.as_ref(), &delivery);
    state.record(delivery.clone());
    Ok(delivery)
}

#[tauri::command]
pub fn webhooks_dispatch(state: State<'_, WebhookState>, kind: String, data: Value) {
    if !EVENT_TYPES.contains(&kind.as_str()) {
        return;
    }
    dispatch(&state, WebhookEvent::new(kind, data));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> WebhookConfig {
        WebhookConfig {
            enabled: true,
            url: "https://example.com/hook".into(),
            secret: "whsec_test_secret_value".into(),
            events: all_events(),
        }
    }

    #[test]
    fn signature_matches_the_known_hmac_sha256_vector() {
        let signature = hmac_signature("key", b"The quick brown fox jumps over the lazy dog");
        assert_eq!(
            signature,
            "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
        );
        assert_ne!(signature, hmac_signature("key", b"tampered"));
    }

    #[test]
    fn signature_is_prefixed_and_body_is_signed_as_sent() {
        let event = WebhookEvent::new("session.finished", json!({"sessionId":"s1"}));
        let body = event_body(&event);
        let signature = format!("sha256={}", hmac_signature(&config().secret, &body));
        assert!(signature.starts_with("sha256="));
        assert_ne!(
            signature,
            format!("sha256={}", hmac_signature(&config().secret, b"{}"))
        );
    }

    #[test]
    fn delivery_retries_then_succeeds() {
        let attempts = std::sync::atomic::AtomicU32::new(0);
        let poster = |_url: &str, _body: &[u8], _sig: &str| {
            let n = attempts.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            if n < 3 {
                Err("temporary".into())
            } else {
                Ok(204)
            }
        };
        let delivery = deliver_with(
            &config(),
            &WebhookEvent::new("session.finished", json!({})),
            &poster,
        )
        .unwrap();
        assert_eq!(delivery.status, "delivered");
        assert_eq!(delivery.attempts, 3);
    }

    #[test]
    fn delivery_reports_http_failures() {
        let poster = |_url: &str, _body: &[u8], _sig: &str| Ok(500);
        let delivery = deliver_with(
            &config(),
            &WebhookEvent::new("approval.requested", json!({})),
            &poster,
        )
        .unwrap();
        assert_eq!(delivery.status, "failed");
        assert_eq!(delivery.attempts, 4);
        assert_eq!(delivery.status_code, Some(500));
    }

    #[test]
    fn delivery_respects_event_selection_and_missing_config() {
        let mut config = config();
        config.events = vec!["session.finished".into()];
        let poster = |_url: &str, _body: &[u8], _sig: &str| Ok(200);
        assert!(deliver_with(
            &config,
            &WebhookEvent::new("pr.created", json!({})),
            &poster
        )
        .is_none());
        config.url.clear();
        assert!(deliver_with(
            &config,
            &WebhookEvent::new("session.finished", json!({})),
            &poster
        )
        .is_none());
    }

    #[test]
    fn config_validation_rejects_unsafe_urls_and_unknown_events() {
        assert!(validate_url("https://example.com/hook").is_ok());
        assert!(validate_url("http://localhost:8787/hook").is_ok());
        assert!(validate_url("http://example.com/hook").is_err());
        assert!(validate_url("not a url").is_err());
        assert!(normalize_events(Some(vec!["nope".into()])).is_err());
        assert!(normalize_events(Some(vec![])).is_err());
        assert_eq!(
            normalize_events(Some(vec![
                "session.finished".into(),
                "session.finished".into()
            ]))
            .unwrap(),
            vec!["session.finished"]
        );
    }

    #[test]
    fn post_sends_the_signature_and_exact_body() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 1024];
            loop {
                let read = stream.read(&mut buffer).unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
                if request.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            let header_end = request
                .windows(4)
                .position(|window| window == b"\r\n\r\n")
                .map(|index| index + 4)
                .unwrap_or(request.len());
            let headers = String::from_utf8_lossy(&request[..header_end]);
            let content_length = headers
                .lines()
                .find_map(|line| {
                    line.split_once(':').and_then(|(name, value)| {
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())
                            .flatten()
                    })
                })
                .unwrap_or(0);
            while request.len() < header_end + content_length {
                let read = stream.read(&mut buffer).unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
            }
            stream
                .write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n")
                .unwrap();
            String::from_utf8_lossy(&request).into_owned()
        });

        let body = b"{\"type\":\"webhook.test\"}";
        assert_eq!(
            post_with_ureq(&format!("http://{address}/hook"), body, "sha256=deadbeef").unwrap(),
            204
        );
        let request = server.join().unwrap();
        assert!(request.contains("X-PulseCode-Signature: sha256=deadbeef"));
        assert!(request.ends_with("{\"type\":\"webhook.test\"}"));
    }

    #[test]
    fn delivery_log_redacts_query_secrets() {
        assert_eq!(
            redact_url("https://example.com/hook?token=secret#x"),
            "https://example.com"
        );
        assert!(validate_url("https://user:pass@example.com/hook").is_err());
    }
}
