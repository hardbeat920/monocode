//! Antigravity-specific session store recovery.
//!
//! Antigravity persists each conversation in an on-disk SQLite database whose
//! `steps` table tracks background command/subagent tasks (`task_details IS NOT
//! NULL`). If a previous process was killed, ran out of disk space, or closed
//! before flushing a cancellation, a step can remain stuck at
//! `CORTEX_STEP_STATUS_RUNNING` (`2`) in both `steps.status` and the serialized
//! `step_payload` protobuf. On resume, Antigravity's harness waits forever for
//! that dead task to finish (`STATE_WAITING_FOR_TASKS`), so `session/prompt`
//! never returns.
use super::*;
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};

const STEP_STATUS_RUNNING: u64 = 2;
const STEP_STATUS_CANCELED: u64 = 6;
const STEP_STATUS_FIELD: u64 = 4;

/// Best-effort cleanup of orphaned running background tasks before cold-resuming
/// an Antigravity conversation. Never touches healthy DBs or other sessions.
pub(super) fn repair_orphaned_tasks(request: &Request) {
    let Some(db_path) = conversation_db_path(request) else {
        return;
    };
    let _ = repair_orphaned_tasks_in_db(&db_path);
}

fn conversation_db_path(request: &Request) -> Option<PathBuf> {
    if request.kind != Kind::Antigravity {
        return None;
    }
    let session_id = request.provider_id.as_deref()?;
    if session_id.is_empty()
        || !session_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return None;
    }
    let home = request
        .settings
        .environment
        .get("HOME")
        .or_else(|| request.settings.environment.get("USERPROFILE"))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        })?;
    let app_data_dir = if is_legacy_antigravity_par(&request.binary) {
        "antigravity-acp"
    } else {
        "antigravity-cli"
    };
    Some(
        home.join(".gemini")
            .join(app_data_dir)
            .join("conversations")
            .join(format!("{session_id}.db")),
    )
}

fn repair_orphaned_tasks_in_db(db_path: &Path) -> Result<usize, String> {
    if !db_path.is_file() {
        return Ok(0);
    }
    let mut conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| error.to_string())?;
    let _ = conn.busy_timeout(Duration::from_millis(500));

    let stuck: Vec<(i64, Vec<u8>)> = {
        let Ok(mut stmt) = conn.prepare(
            "SELECT idx, step_payload FROM steps WHERE status = ?1 AND task_details IS NOT NULL",
        ) else {
            return Ok(0);
        };
        let Ok(rows) = stmt.query_map([STEP_STATUS_RUNNING as i64], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
        }) else {
            return Ok(0);
        };
        rows.flatten().collect()
    };
    if stuck.is_empty() {
        return Ok(0);
    }

    let patches: Vec<(i64, Vec<u8>)> = stuck
        .into_iter()
        .filter_map(|(idx, payload)| {
            patch_step_payload_status(&payload, STEP_STATUS_RUNNING, STEP_STATUS_CANCELED)
                .map(|patched| (idx, patched))
        })
        .collect();
    if patches.is_empty() {
        return Ok(0);
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let mut repaired = 0;
    for (idx, payload) in patches {
        repaired += tx
            .execute(
                "UPDATE steps SET status = ?1, step_payload = ?2 WHERE idx = ?3 AND status = ?4 AND task_details IS NOT NULL",
                params![
                    STEP_STATUS_CANCELED as i64,
                    payload,
                    idx,
                    STEP_STATUS_RUNNING as i64
                ],
            )
            .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(repaired)
}

/// Patch top-level protobuf field 4 (`CortexStep.status`) from `expected` to
/// `replacement`. Validates the entire wire framing before mutating bytes so a
/// corrupted or unexpected payload is left untouched.
fn patch_step_payload_status(payload: &[u8], expected: u64, replacement: u64) -> Option<Vec<u8>> {
    let mut pos = 0;
    let mut status_fields = Vec::new();
    while pos < payload.len() {
        let (tag, next) = read_varint(payload, pos)?;
        let field_number = tag >> 3;
        let wire_type = tag & 0x07;
        if field_number == 0 {
            return None;
        }
        pos = next;
        match wire_type {
            0 => {
                let value_start = pos;
                let (value, value_end) = read_varint(payload, pos)?;
                if field_number == STEP_STATUS_FIELD {
                    status_fields.push((value_start, value_end, value));
                }
                pos = value_end;
            }
            1 => {
                pos = pos.checked_add(8)?;
                if pos > payload.len() {
                    return None;
                }
            }
            2 => {
                let (len, data_start) = read_varint(payload, pos)?;
                let len = usize::try_from(len).ok()?;
                pos = data_start.checked_add(len)?;
                if pos > payload.len() {
                    return None;
                }
            }
            5 => {
                pos = pos.checked_add(4)?;
                if pos > payload.len() {
                    return None;
                }
            }
            _ => return None,
        }
    }

    let &(_, _, last_value) = status_fields.last()?;
    if last_value != expected {
        return None;
    }

    let encoded = encode_varint(replacement);
    let mut patched = payload.to_vec();
    for (start, end, value) in status_fields.into_iter().rev() {
        if value == expected {
            patched.splice(start..end, encoded.iter().copied());
        }
    }
    Some(patched)
}

fn read_varint(bytes: &[u8], start: usize) -> Option<(u64, usize)> {
    let mut value = 0u64;
    let mut shift = 0u32;
    let mut pos = start;
    while pos < bytes.len() && shift < 64 {
        let byte = bytes[pos];
        pos += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some((value, pos));
        }
        shift += 7;
    }
    None
}

fn encode_varint(mut value: u64) -> Vec<u8> {
    let mut out = Vec::with_capacity(10);
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            return out;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proto_step(step_type: u64, status: u64, body: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        // Field 1 (varint): step_type
        out.extend(encode_varint(1 << 3));
        out.extend(encode_varint(step_type));
        // Field 2 (length-delimited): arbitrary nested bytes
        out.extend(encode_varint((2 << 3) | 2));
        out.extend(encode_varint(body.len() as u64));
        out.extend(body);
        // Field 4 (varint): status
        out.extend(encode_varint(STEP_STATUS_FIELD << 3));
        out.extend(encode_varint(status));
        // Field 6 (64-bit) + Field 7 (32-bit) trailing fields to verify skip logic
        out.extend(encode_varint((6 << 3) | 1));
        out.extend([1, 2, 3, 4, 5, 6, 7, 8]);
        out.extend(encode_varint((7 << 3) | 5));
        out.extend([9, 10, 11, 12]);
        out
    }

    #[test]
    fn conversation_db_path_maps_legacy_par_and_native_cli_and_rejects_traversal() {
        let mut req = Request {
            kind: Kind::Antigravity,
            binary: PathBuf::from("/usr/local/bin/agy"),
            cwd: PathBuf::from("/tmp"),
            prompt: String::new(),
            provider_id: Some("9e0c2912-4454-4ab5-b840-fe3488538558".into()),
            model: None,
            settings: Settings {
                environment: HashMap::from([("HOME".into(), "/fake/home".into())]),
                ..Default::default()
            },
        };
        assert_eq!(
            conversation_db_path(&req),
            Some(PathBuf::from(
                "/fake/home/.gemini/antigravity-cli/conversations/9e0c2912-4454-4ab5-b840-fe3488538558.db"
            ))
        );

        req.binary = PathBuf::from("/opt/agy/agy_acp_server.par");
        assert_eq!(
            conversation_db_path(&req),
            Some(PathBuf::from(
                "/fake/home/.gemini/antigravity-acp/conversations/9e0c2912-4454-4ab5-b840-fe3488538558.db"
            ))
        );

        req.provider_id = Some("../escape".into());
        assert_eq!(conversation_db_path(&req), None);

        req.provider_id = Some("valid-id".into());
        req.kind = Kind::Codex;
        assert_eq!(conversation_db_path(&req), None);
    }

    #[test]
    fn patch_step_payload_status_updates_only_valid_running_status() {
        let payload = proto_step(21, STEP_STATUS_RUNNING, b"\x20\x02hello");
        let patched =
            patch_step_payload_status(&payload, STEP_STATUS_RUNNING, STEP_STATUS_CANCELED)
                .expect("valid running step payload should patch");
        assert_eq!(
            patched,
            proto_step(21, STEP_STATUS_CANCELED, b"\x20\x02hello")
        );

        // Already completed or canceled: do not touch.
        assert!(patch_step_payload_status(
            &proto_step(21, 3, b"done"),
            STEP_STATUS_RUNNING,
            STEP_STATUS_CANCELED
        )
        .is_none());

        // Missing field 4: do not touch.
        let no_status = vec![0x08, 21];
        assert!(
            patch_step_payload_status(&no_status, STEP_STATUS_RUNNING, STEP_STATUS_CANCELED)
                .is_none()
        );

        // Truncated length-delimited field: reject safely.
        let truncated = vec![0x12, 0x05, b'a', b'b'];
        assert!(
            patch_step_payload_status(&truncated, STEP_STATUS_RUNNING, STEP_STATUS_CANCELED)
                .is_none()
        );

        // Unsupported wire type (3 = start group): reject safely.
        let invalid_wire = vec![0x20, 0x02, 0x1b];
        assert!(patch_step_payload_status(
            &invalid_wire,
            STEP_STATUS_RUNNING,
            STEP_STATUS_CANCELED
        )
        .is_none());
    }

    #[test]
    fn repair_orphaned_tasks_only_patches_running_task_steps() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("session.db");

        // Missing file does not error and does not create a DB.
        assert_eq!(repair_orphaned_tasks_in_db(&db_path).unwrap(), 0);
        assert!(!db_path.exists());

        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE steps (
                idx INTEGER PRIMARY KEY,
                step_type INTEGER NOT NULL,
                status INTEGER NOT NULL,
                step_payload BLOB NOT NULL,
                task_details BLOB
            );",
        )
        .unwrap();

        let stuck_payload = proto_step(21, STEP_STATUS_RUNNING, b"bg-cmd");
        let non_task_payload = proto_step(33, STEP_STATUS_RUNNING, b"planner");
        let done_task_payload = proto_step(21, 3, b"done-cmd");
        let corrupt_task_payload = vec![0x12, 0x10, 0x01]; // truncated

        conn.execute(
            "INSERT INTO steps (idx, step_type, status, step_payload, task_details) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![240, 21, 2, &stuck_payload, b"task-blob".as_slice()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO steps (idx, step_type, status, step_payload, task_details) VALUES (?1, ?2, ?3, ?4, NULL)",
            params![241, 33, 2, &non_task_payload],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO steps (idx, step_type, status, step_payload, task_details) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![242, 21, 3, &done_task_payload, b"done-blob".as_slice()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO steps (idx, step_type, status, step_payload, task_details) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![243, 21, 2, &corrupt_task_payload, b"bad-blob".as_slice()],
        )
        .unwrap();
        drop(conn);

        assert_eq!(repair_orphaned_tasks_in_db(&db_path).unwrap(), 1);
        // Second pass leaves everything untouched (idempotent for valid rows).
        assert_eq!(repair_orphaned_tasks_in_db(&db_path).unwrap(), 0);

        let conn = Connection::open(&db_path).unwrap();
        let row = |idx: i64| -> (i64, Vec<u8>) {
            conn.query_row(
                "SELECT status, step_payload FROM steps WHERE idx = ?1",
                [idx],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        };

        assert_eq!(
            row(240),
            (
                STEP_STATUS_CANCELED as i64,
                proto_step(21, STEP_STATUS_CANCELED, b"bg-cmd")
            )
        );
        assert_eq!(row(241), (STEP_STATUS_RUNNING as i64, non_task_payload));
        assert_eq!(row(242), (3, done_task_payload));
        assert_eq!(row(243), (STEP_STATUS_RUNNING as i64, corrupt_task_payload));
    }

    #[test]
    fn repair_orphaned_tasks_ignores_databases_without_steps_table() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("other.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute("CREATE TABLE meta (k TEXT)", []).unwrap();
        drop(conn);

        assert_eq!(repair_orphaned_tasks_in_db(&db_path).unwrap(), 0);
    }
}
