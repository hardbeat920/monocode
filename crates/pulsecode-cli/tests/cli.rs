use pulsecode_cli::{parse, Call, Command};

fn call(args: &[&str]) -> Call {
    let parsed = parse(args.iter().map(|arg| (*arg).to_string()).collect()).expect("parse");
    match parsed {
        Command::Call(call) => call,
        Command::Help(_) => panic!("expected a call, got help"),
    }
}

#[test]
fn sessions_send_maps_to_the_daemon_conversation_contract() {
    let call = call(&["sessions", "send", "abc", "hello", "world"]);
    assert_eq!(call.method, "conversation.send");
    assert_eq!(
        call.params,
        serde_json::json!({ "conversationId": "abc", "text": "hello world" })
    );
}

#[test]
fn sessions_read_and_list_map_to_real_methods() {
    let read = call(&["sessions", "read", "abc"]);
    assert_eq!(read.method, "conversation.read");
    assert_eq!(read.params, serde_json::json!({ "conversationId": "abc" }));

    let list = call(&["sessions", "list"]);
    assert_eq!(list.method, "sessions.list");
    assert_eq!(list.params, serde_json::json!({}));
}

#[test]
fn worktrees_use_cwd_base_and_existing_flags() {
    let created = call(&[
        "worktrees",
        "create",
        "feature/login",
        "--cwd",
        "C:/repo",
        "--base",
        "main",
        "--existing",
    ]);
    assert_eq!(created.method, "worktrees.create");
    assert_eq!(
        created.params,
        serde_json::json!({
            "cwd": "C:/repo",
            "branch": "feature/login",
            "base": "main",
            "existing": true,
        })
    );

    let listed = call(&["worktrees", "list", "--cwd", "C:/repo"]);
    assert_eq!(listed.method, "worktrees.list");
    assert_eq!(listed.params, serde_json::json!({ "cwd": "C:/repo" }));
}

#[test]
fn approval_response_requires_allow_or_deny() {
    let call = call(&[
        "approvals",
        "respond",
        "pulse_1",
        "7",
        "allow",
        "--request-id",
        "retry-1",
    ]);
    assert_eq!(call.method, "pulses.respond");
    assert_eq!(
        call.params,
        serde_json::json!({
            "pulseId": "pulse_1",
            "requestId": "7",
            "decision": "allow",
        })
    );
    assert_eq!(call.request_id, "retry-1");

    assert!(parse(vec![
        "approvals".into(),
        "respond".into(),
        "p".into(),
        "1".into(),
        "maybe".into(),
    ])
    .is_err());
}

#[test]
fn preview_and_status_map_to_daemon_methods() {
    let preview = call(&["preview", "open", "http://localhost:4100"]);
    assert_eq!(preview.method, "preview.open");
    assert_eq!(
        preview.params,
        serde_json::json!({ "url": "http://localhost:4100" })
    );

    let status = call(&["status"]);
    assert_eq!(status.method, "system.health");
    assert_eq!(status.params, serde_json::json!({}));
}

#[test]
fn data_dir_timeout_and_raw_call_are_supported() {
    let call = call(&[
        "call",
        "system.capabilities",
        "--json",
        "{\"detail\":true}",
        "--data-dir",
        "C:/data",
        "--timeout",
        "5",
    ]);
    assert_eq!(call.method, "system.capabilities");
    assert_eq!(call.params, serde_json::json!({ "detail": true }));
    assert_eq!(call.data_dir, Some("C:/data".into()));
    assert_eq!(call.timeout.as_secs(), 5);
}

#[test]
fn help_and_unknown_commands_are_explicit() {
    assert!(matches!(
        parse(vec!["--help".into()]).unwrap(),
        Command::Help(_)
    ));
    let error = parse(vec!["nope".into()]).unwrap_err();
    assert!(error.contains("Unknown command"));
}
