use std::path::PathBuf;

use pulsecode_core::audit::{
    append, canonical_json, ensure_schema, export_jsonl, list, verify, AuditFilter, AuditInput,
    GENESIS_HASH,
};
use rusqlite::Connection;
use serde_json::json;
use tempfile::tempdir;

fn input(actor: &str, event: &str, payload: serde_json::Value) -> AuditInput {
    AuditInput {
        actor: actor.into(),
        session_id: None,
        event: event.into(),
        payload,
    }
}

fn open_db(path: &PathBuf) -> Connection {
    let conn = Connection::open(path).unwrap();
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    ensure_schema(&conn).unwrap();
    conn
}

#[test]
fn three_events_chain_and_verify() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("audit.db");
    let conn = open_db(&path);

    let first = append(&conn, input("user", "session.created", json!({"id": "s1"}))).unwrap();
    let second = append(
        &conn,
        AuditInput {
            actor: "system".into(),
            session_id: Some("s1".into()),
            event: "permission.changed".into(),
            payload: json!({"harness": "claude", "profile": "safe"}),
        },
    )
    .unwrap();
    let third = append(
        &conn,
        input("daemon", "run.started", json!({"runId": "r1"})),
    )
    .unwrap();

    assert_eq!(first.id, 1);
    assert_eq!(first.prev_hash, GENESIS_HASH);
    assert_eq!(second.id, 2);
    assert_eq!(second.prev_hash, first.hash);
    assert_eq!(third.id, 3);
    assert_eq!(third.prev_hash, second.hash);

    let verified = verify(&conn).unwrap();
    assert!(verified.valid);
    assert_eq!(verified.count, 3);
    assert_eq!(verified.broken_at, None);

    let rows = list(
        &conn,
        AuditFilter {
            event: Some("permission.changed".into()),
            ..AuditFilter::default()
        },
    )
    .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].event, "permission.changed");
    assert_eq!(rows[0].session_id.as_deref(), Some("s1"));

    let export_path = dir.path().join("audit.jsonl");
    let exported = export_jsonl(&conn, &export_path).unwrap();
    assert_eq!(exported.count, 3);
    assert!(exported.verification.valid);
    let body = std::fs::read_to_string(&export_path).unwrap();
    let lines: Vec<&str> = body.lines().collect();
    assert_eq!(lines.len(), 3);
    let last: serde_json::Value = serde_json::from_str(lines[2]).unwrap();
    assert_eq!(last["event"], "run.started");
    assert_eq!(last["prevHash"], second.hash);
}

#[test]
fn mutating_middle_event_breaks_verification() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("audit.db");
    let conn = open_db(&path);
    append(&conn, input("user", "session.created", json!({"id": "s1"}))).unwrap();
    append(
        &conn,
        input("user", "approval.requested", json!({"tool": "bash"})),
    )
    .unwrap();
    append(
        &conn,
        input("user", "approval.resolved", json!({"decision": "allow"})),
    )
    .unwrap();

    // Normal SQL cannot tamper with the log because of the append-only triggers.
    let update = conn.execute(
        "UPDATE audit_events SET payload_json = '{\"tampered\":true}' WHERE id = 2",
        [],
    );
    assert!(update.is_err());

    // Simulate an offline database edit that removes the guard first.
    conn.execute("DROP TRIGGER audit_events_append_only_update", [])
        .unwrap();
    conn.execute(
        "UPDATE audit_events SET payload_json = '{\"tampered\":true}' WHERE id = 2",
        [],
    )
    .unwrap();

    let verified = verify(&conn).unwrap();
    assert!(!verified.valid);
    assert_eq!(verified.broken_at, Some(2));
    assert_eq!(verified.reason.as_deref(), Some("event hash mismatch"));
}

#[test]
fn append_only_triggers_block_update_and_delete() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("audit.db");
    let conn = open_db(&path);
    append(&conn, input("user", "session.created", json!({}))).unwrap();

    let update = conn.execute("UPDATE audit_events SET actor = 'other' WHERE id = 1", []);
    assert!(update.is_err());
    let delete = conn.execute("DELETE FROM audit_events WHERE id = 1", []);
    assert!(delete.is_err());
    let verified = verify(&conn).unwrap();
    assert!(verified.valid);
    assert_eq!(verified.count, 1);
}

#[test]
fn rejects_empty_fields_and_oversized_payload() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("audit.db");
    let conn = open_db(&path);

    assert!(append(&conn, input("", "session.created", json!({}))).is_err());
    assert!(append(&conn, input("user", "", json!({}))).is_err());
    assert!(append(
        &conn,
        input(
            "user",
            "session.created",
            json!({"blob": "x".repeat(20_000)})
        ),
    )
    .is_err());
    assert_eq!(verify(&conn).unwrap().count, 0);
}

#[test]
fn concurrent_connections_extend_one_chain() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("audit.db");
    open_db(&path);
    let mut handles = Vec::new();
    for worker in 0..2 {
        let path = path.clone();
        handles.push(std::thread::spawn(move || {
            let conn = open_db(&path);
            for index in 0..8 {
                append(
                    &conn,
                    input(
                        "daemon",
                        "run.finished",
                        json!({"worker": worker, "index": index}),
                    ),
                )
                .unwrap();
            }
        }));
    }
    for handle in handles {
        handle.join().unwrap();
    }
    let conn = open_db(&path);
    let verified = verify(&conn).unwrap();
    assert!(verified.valid, "{verified:?}");
    assert_eq!(verified.count, 16);
}

#[test]
fn canonical_json_is_key_order_independent() {
    assert_eq!(
        canonical_json(&json!({"b": 2, "a": {"d": true, "c": [1, "x"]}})),
        r#"{"a":{"c":[1,"x"],"d":true},"b":2}"#
    );
}
