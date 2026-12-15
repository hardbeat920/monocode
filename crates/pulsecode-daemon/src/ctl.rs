//! Shared WebSocket JSON-RPC 2.0 client for `pulsecode-daemon ctl` and
//! `monocode control / app` headless fallback & `pulses.*` routing.
use std::path::PathBuf;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

use crate::{default_data_dir, read_live_daemon_lock};

pub struct DaemonEndpoint {
    pub ws_url: String,
    pub token: String,
}

pub fn resolve_endpoint(data_dir: Option<PathBuf>) -> Result<DaemonEndpoint, String> {
    if let (Ok(ws_url), Ok(token)) = (
        std::env::var("PULSECODE_DAEMON_URL"),
        std::env::var("PULSECODE_DAEMON_TOKEN"),
    ) {
        if !ws_url.trim().is_empty() && !token.trim().is_empty() {
            return Ok(DaemonEndpoint {
                ws_url: ws_url.trim().to_string(),
                token: token.trim().to_string(),
            });
        }
    }

    let dir = data_dir.unwrap_or_else(default_data_dir);
    let lock = read_live_daemon_lock(&dir).ok_or_else(|| {
        format!(
            "No live PulseCode daemon found in {} (and PULSECODE_DAEMON_URL/TOKEN not set)",
            dir.display()
        )
    })?;
    Ok(DaemonEndpoint {
        ws_url: lock.ws_url,
        token: lock.token,
    })
}

pub async fn call_async(
    endpoint: &DaemonEndpoint,
    method: &str,
    params: &Value,
    request_id: &str,
    timeout: Duration,
) -> Result<Value, String> {
    let mut req = endpoint
        .ws_url
        .as_str()
        .into_client_request()
        .map_err(|e| format!("Invalid daemon WebSocket URL '{}': {e}", endpoint.ws_url))?;
    let auth_value = HeaderValue::from_str(&format!("Bearer {}", endpoint.token))
        .map_err(|e| format!("Invalid daemon bearer token: {e}"))?;
    req.headers_mut().insert(AUTHORIZATION, auth_value);

    let (mut ws, _) = tokio::time::timeout(
        Duration::from_secs(5),
        tokio_tungstenite::connect_async(req),
    )
    .await
    .map_err(|_| "Timed out connecting to PulseCode daemon".to_string())?
    .map_err(|e| format!("Failed connecting to PulseCode daemon: {e}"))?;

    let rpc_req = json!({
        "jsonrpc": "2.0",
        "id": request_id,
        "method": method,
        "params": params,
    });
    ws.send(Message::Text(rpc_req.to_string().into()))
        .await
        .map_err(|e| format!("Failed sending daemon RPC '{method}': {e}"))?;

    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            let _ = ws.close(None).await;
            return Err(format!("Timed out waiting for daemon reply to '{method}'"));
        }
        let next = tokio::time::timeout(remaining, ws.next())
            .await
            .map_err(|_| format!("Timed out waiting for daemon reply to '{method}'"))?;
        let Some(frame) = next else {
            return Err(format!(
                "Daemon closed connection before answering '{method}'"
            ));
        };
        let msg = frame.map_err(|e| format!("Daemon socket error: {e}"))?;
        let Message::Text(text) = msg else {
            continue;
        };
        let parsed: Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => continue,
        };
        // Skip broadcast notifications on this socket and wait for our matching id.
        if parsed.get("id").and_then(Value::as_str) != Some(request_id) {
            continue;
        }
        let _ = ws.close(None).await;
        if let Some(error) = parsed.get("error") {
            let message = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Daemon RPC error");
            return Ok(json!({ "ok": false, "error": message }));
        }
        let result = parsed.get("result").cloned().unwrap_or(Value::Null);
        return Ok(json!({ "ok": true, "result": result }));
    }
}

pub fn call_blocking(
    method: &str,
    params: &Value,
    request_id: &str,
    timeout: Duration,
) -> Result<Value, String> {
    call_blocking_with_data_dir(method, params, request_id, timeout, None)
}

pub fn call_blocking_with_data_dir(
    method: &str,
    params: &Value,
    request_id: &str,
    timeout: Duration,
    data_dir: Option<PathBuf>,
) -> Result<Value, String> {
    let endpoint = resolve_endpoint(data_dir)?;
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("Failed starting async runtime: {e}"))?;
    rt.block_on(call_async(&endpoint, method, params, request_id, timeout))
}

pub async fn run_cli(args: Vec<String>) -> i32 {
    if args.is_empty() || matches!(args[0].as_str(), "--help" | "-h" | "help") {
        println!(
            "Usage: pulsecode-daemon ctl METHOD [--json JSON | --input FILE|-] [--request-id ID] [--data-dir PATH]\n\
             Examples:\n  \
             pulsecode-daemon ctl system.health\n  \
             pulsecode-daemon ctl pulses.spawn --json '{{\"role\":\"api\",\"cwd\":\".\",\"prompt\":\"Run tests\"}}'\n  \
             pulsecode-daemon ctl pulses.gate --json '{{\"pulseIds\":[\"pulse_1\"],\"mode\":\"all\"}}'"
        );
        return 0;
    }

    let method = args[0].clone();
    let mut input = json!({});
    let mut request_id = Uuid::new_v4().to_string();
    let mut data_dir: Option<PathBuf> = None;
    let mut index = 1usize;

    while index < args.len() {
        let flag = args[index].as_str();
        let Some(val) = args.get(index + 1) else {
            println!(
                "{}",
                json!({"ok": false, "error": format!("Missing value for {flag}")})
            );
            return 1;
        };
        match flag {
            "--json" => match serde_json::from_str::<Value>(val) {
                Ok(v) if v.is_object() => input = v,
                Ok(_) => {
                    println!(
                        "{}",
                        json!({"ok": false, "error": "Input must be a JSON object"})
                    );
                    return 1;
                }
                Err(e) => {
                    println!(
                        "{}",
                        json!({"ok": false, "error": format!("Invalid JSON: {e}")})
                    );
                    return 1;
                }
            },
            "--input" => {
                let raw = if val == "-" {
                    use std::io::Read;
                    let mut buf = String::new();
                    if let Err(e) = std::io::stdin().read_to_string(&mut buf) {
                        println!("{}", json!({"ok": false, "error": e.to_string()}));
                        return 1;
                    }
                    buf
                } else {
                    match std::fs::read_to_string(val) {
                        Ok(s) => s,
                        Err(e) => {
                            println!("{}", json!({"ok": false, "error": e.to_string()}));
                            return 1;
                        }
                    }
                };
                match serde_json::from_str::<Value>(&raw) {
                    Ok(v) if v.is_object() => input = v,
                    Ok(_) => {
                        println!(
                            "{}",
                            json!({"ok": false, "error": "Input must be a JSON object"})
                        );
                        return 1;
                    }
                    Err(e) => {
                        println!(
                            "{}",
                            json!({"ok": false, "error": format!("Invalid JSON: {e}")})
                        );
                        return 1;
                    }
                }
            }
            "--request-id" => request_id = val.clone(),
            "--data-dir" => data_dir = Some(PathBuf::from(val)),
            other => {
                println!(
                    "{}",
                    json!({"ok": false, "error": format!("Unknown flag: {other}")})
                );
                return 1;
            }
        }
        index += 2;
    }

    let endpoint = match resolve_endpoint(data_dir) {
        Ok(ep) => ep,
        Err(err) => {
            println!("{}", json!({"ok": false, "error": err}));
            return 1;
        }
    };

    match call_async(
        &endpoint,
        &method,
        &input,
        &request_id,
        Duration::from_secs(40),
    )
    .await
    {
        Ok(resp) => {
            let ok = resp.get("ok").and_then(Value::as_bool) == Some(true);
            println!("{resp}");
            if ok {
                0
            } else {
                1
            }
        }
        Err(err) => {
            println!(
                "{}",
                json!({"ok": false, "error": err, "requestId": request_id})
            );
            1
        }
    }
}
