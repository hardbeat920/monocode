use std::sync::Mutex;

use pulsecode_cli::mcp::{handle_message, PROTOCOL_VERSION, TOOL_NAMES};
use serde_json::{json, Value};

fn request(id: u64, method: &str, params: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
}

fn fake_call() -> impl Fn(&str, &Value) -> Result<Value, String> {
    |method, params| Ok(json!({ "ok": true, "method": method, "params": params }))
}

#[test]
fn initialize_identifies_the_server_and_exposes_all_tools() {
    let call = fake_call();
    let init = handle_message(&request(1, "initialize", json!({})), &call).unwrap();
    assert_eq!(init["result"]["protocolVersion"], PROTOCOL_VERSION);
    assert_eq!(init["result"]["serverInfo"]["name"], "pulsecode");

    let list = handle_message(&request(2, "tools/list", json!({})), &call).unwrap();
    let names: Vec<&str> = list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, TOOL_NAMES);
}

#[test]
fn tools_call_maps_to_the_daemon_contract() {
    let seen = Mutex::new(Vec::<(String, Value)>::new());
    let call = |method: &str, params: &Value| {
        seen.lock()
            .unwrap()
            .push((method.to_string(), params.clone()));
        Ok(json!({ "ok": true, "result": "done" }))
    };

    let response = handle_message(
        &request(
            3,
            "tools/call",
            json!({
                "name": "pulsecode_sessions_send",
                "arguments": { "sessionId": "abc", "text": "hello" }
            }),
        ),
        &call,
    )
    .unwrap();
    assert_eq!(response["result"]["isError"], false);
    assert_eq!(
        seen.lock().unwrap().as_slice(),
        &[(
            "conversation.send".to_string(),
            json!({ "conversationId": "abc", "text": "hello" }),
        )]
    );
}

#[test]
fn tools_call_validates_approval_decisions() {
    let call = fake_call();
    let response = handle_message(
        &request(
            4,
            "tools/call",
            json!({
                "name": "pulsecode_approvals_respond",
                "arguments": { "taskId": "p", "requestId": "1", "decision": "maybe" }
            }),
        ),
        &call,
    )
    .unwrap();
    assert_eq!(response["result"]["isError"], true);
    assert!(response["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("allow or deny"));
}

#[test]
fn notifications_do_not_get_a_response_and_unknown_methods_do() {
    let call = fake_call();
    assert!(handle_message(
        &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        &call
    )
    .is_none());
    let response = handle_message(&request(5, "nope", json!({})), &call).unwrap();
    assert_eq!(response["error"]["code"], -32601);
}
