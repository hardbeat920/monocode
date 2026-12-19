//! Lightweight, runtime-agnostic bridge for `pulsecode-gpui` to discover a live
//! `pulsecode-daemon` instance via `daemon-lock.json` and run one-time `.bak`-guarded
//! unified storage migration before opening `pulsecode.db`.
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use pulsecode_core::store::kv_board::{UnifiedMigrationReport, migrate_legacy_gpui_store};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonLockEndpoint {
    pub pid: u32,
    pub port: u16,
    pub ws_url: String,
    pub token: String,
    pub service_mode: bool,
}

/// Discovers an active `pulsecode-daemon` in `data_dir` and verifies its TCP port is reachable.
pub fn discover_live_daemon(data_dir: &Path) -> Option<DaemonLockEndpoint> {
    let lock_path = data_dir.join("daemon-lock.json");
    let raw = std::fs::read_to_string(lock_path).ok()?;
    let info: DaemonLockEndpoint = serde_json::from_str(&raw).ok()?;
    let addr: SocketAddr = ([127, 0, 0, 1], info.port).into();
    if TcpStream::connect_timeout(&addr, Duration::from_millis(120)).is_ok() {
        Some(info)
    } else {
        None
    }
}

/// Runs the one-time `.bak`-guarded legacy `.gpui.sqlite3` -> unified `pulsecode.db` migration
/// when opening a file-backed database.
pub fn prepare_unified_store(database: &Path) -> Option<UnifiedMigrationReport> {
    match migrate_legacy_gpui_store(database) {
        Ok(report) if report.performed => {
            log::info!(
                "Migrated legacy GPUI store into {} (backup: {:?}, kv: {}, board: {}, sessions: {}, notes: {})",
                database.display(),
                report.backup_path,
                report.merged_kv,
                report.merged_board,
                report.merged_sessions,
                report.merged_notes
            );
            Some(report)
        }
        Ok(report) => Some(report),
        Err(err) => {
            log::warn!("Unified store migration skipped: {err}");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn discovers_reachable_daemon_lock_and_skips_dead_port() {
        let dir =
            std::env::temp_dir().join(format!("monocode-gpui-daemon-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let lock = DaemonLockEndpoint {
            pid: std::process::id(),
            port,
            ws_url: format!("ws://127.0.0.1:{port}"),
            token: "tok".to_string(),
            service_mode: false,
        };
        std::fs::write(
            dir.join("daemon-lock.json"),
            serde_json::to_string(&lock).unwrap(),
        )
        .unwrap();

        assert_eq!(discover_live_daemon(&dir), Some(lock));
        drop(listener);
        assert_eq!(discover_live_daemon(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
