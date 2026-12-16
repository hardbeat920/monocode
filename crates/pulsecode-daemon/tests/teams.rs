use pulsecode_daemon::{dispatch_rpc_text_async, start_daemon, DaemonConfig, DaemonState};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::sync::{mpsc, Arc};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn rpc(state: &Arc<DaemonState>, method: &str, params: Value) -> Value {
    let request = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params,
    });
    let response = dispatch_rpc_text_async(state, &request.to_string()).await;
    if let Some(error) = response.get("error") {
        panic!("{method} failed: {error}");
    }
    response.get("result").cloned().unwrap_or(Value::Null)
}

fn receive_webhook(listener: std::net::TcpListener) -> Value {
    let (mut stream, _) = listener.accept().expect("webhook connection");
    let mut request = Vec::new();
    let mut chunk = [0u8; 2048];
    loop {
        let read = stream.read(&mut chunk).expect("read webhook request");
        if read == 0 {
            break;
        }
        request.extend_from_slice(&chunk[..read]);
        let Some(end) = request.windows(4).position(|window| window == b"\r\n\r\n") else {
            continue;
        };
        let head_end = end + 4;
        let headers = String::from_utf8_lossy(&request[..head_end]);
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
        if request.len() >= head_end + content_length {
            let body = &request[head_end..head_end + content_length];
            let value: Value = serde_json::from_slice(body).expect("json webhook body");
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
            );
            return value;
        }
    }
    panic!("webhook request did not contain a complete body");
}

#[tokio::test]
async fn gate_request_sends_signed_card_and_callback_resolves_the_gate() {
    let state = Arc::new(
        DaemonState::open_in_memory(DaemonConfig {
            bind: "127.0.0.1".into(),
            port: 0,
            auth_token: "test-token".into(),
            ..DaemonConfig::default()
        })
        .unwrap(),
    );
    let daemon = start_daemon(Arc::clone(&state)).await.unwrap();
    let callback_base = format!("http://{}", daemon.addr);

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let webhook_url = format!("http://{}/workflows", listener.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    let webhook_thread = std::thread::spawn(move || {
        tx.send(receive_webhook(listener)).unwrap();
    });

    let secret = rpc(&state, "teams.generateSecret", json!({}))
        .await
        .as_str()
        .unwrap()
        .to_string();
    assert!(secret.starts_with("tsec_"));
    let saved = rpc(
        &state,
        "teams.save",
        json!({
            "enabled": true,
            "webhookUrl": webhook_url,
            "callbackBaseUrl": callback_base,
        }),
    )
    .await;
    assert_eq!(saved["enabled"], true);
    assert_eq!(saved["secretSet"], true);

    let task = rpc(
        &state,
        "orchestrator.enqueue",
        json!({
            "repoPath": "C:/work/repo",
            "prompt": "Ship billing fix",
            "tasks": [],
        }),
    )
    .await;
    let task_id = task["id"].as_str().unwrap().to_string();
    let gated = rpc(
        &state,
        "orchestrator.requestGate",
        json!({
            "id": task_id,
            "kind": "before_shell",
            "action": "git push origin main",
        }),
    )
    .await;
    assert_eq!(gated["status"], "awaiting_approval");
    assert_eq!(gated["gate"]["status"], "pending");

    let message = rx
        .recv_timeout(Duration::from_secs(10))
        .expect("Teams webhook request");
    webhook_thread.join().unwrap();
    assert_eq!(message["type"], "message");
    let card = &message["attachments"][0]["content"];
    assert_eq!(card["type"], "AdaptiveCard");
    let rendered = card.to_string();
    assert!(rendered.contains("Ship billing fix"));
    assert!(rendered.contains("git push origin main"));
    let actions = card["actions"].as_array().unwrap();
    assert_eq!(actions.len(), 2);
    assert_eq!(actions[0]["title"], "Approve");
    assert_eq!(actions[1]["title"], "Deny");
    let approve_url = actions[0]["url"].as_str().unwrap();
    assert!(approve_url.contains("/teams/approval?token="));

    let target = approve_url
        .strip_prefix(&callback_base)
        .expect("callback URL points at daemon");
    let mut stream = tokio::net::TcpStream::connect(daemon.addr).await.unwrap();
    stream
        .write_all(
            format!(
                "GET {target} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
                daemon.addr
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).await.unwrap();
    assert!(
        response.starts_with("HTTP/1.1 200 OK"),
        "unexpected callback response: {response}"
    );
    assert!(response.contains("Approval recorded"));

    let task = rpc(&state, "orchestrator.get", json!({ "id": task_id })).await;
    assert_eq!(task["status"], "running");
    assert_eq!(task["gate"]["status"], "allowed");

    // Replaying the same signed link must not resolve a second time.
    let mut replay = tokio::net::TcpStream::connect(daemon.addr).await.unwrap();
    replay
        .write_all(
            format!(
                "GET {target} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
                daemon.addr
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    let mut replay_response = String::new();
    replay.read_to_string(&mut replay_response).await.unwrap();
    assert!(
        replay_response.starts_with("HTTP/1.1 400"),
        "unexpected replay response: {replay_response}"
    );

    daemon.shutdown().await;
}
