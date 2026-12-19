//! Executes a parsed CLI command against the daemon.
use serde_json::{json, Value};

use crate::args::Call;

fn print_response(response: Value) -> i32 {
    let ok = response.get("ok").and_then(Value::as_bool) == Some(true);
    crate::write_stdout(&response.to_string());
    if ok {
        0
    } else {
        1
    }
}

/// Calls the daemon and prints exactly one JSON line.
pub fn execute(call: &Call) -> i32 {
    match pulsecode_daemon::ctl::call_blocking_with_data_dir(
        &call.method,
        &call.params,
        &call.request_id,
        call.timeout,
        call.data_dir.clone(),
    ) {
        Ok(response) => print_response(response),
        Err(error) => print_response(json!({
            "ok": false,
            "error": error,
            "requestId": call.request_id,
        })),
    }
}
