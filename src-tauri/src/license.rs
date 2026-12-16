//! Offline license activation, founder claim, and entitlement status commands.

use std::sync::MutexGuard;

use pulsecode_core::license::{
    self as core_license, date_from_ms, founder_expiry_ms, free_status, plan_features,
    LicenseStatus, Plan, FOUNDER_CUTOFF_MS,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::audit;
use crate::session_store::{ensure_kv_preferences_table, now_millis, SessionStore};

const TOKEN_KEY: &str = "pulsecode.license.token";
const INSTALL_KEY: &str = "pulsecode.license.install";
const FOUNDER_KEY: &str = "pulsecode.license.founder";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallRecord {
    install_id: String,
    first_seen_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FounderRecord {
    version: u32,
    install_id: String,
    claimed_at: i64,
    expires_at: i64,
}

/// Core license status plus local-source metadata for the Settings UI.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitlementView {
    #[serde(flatten)]
    pub status: LicenseStatus,
    /// `none`, `license`, or `founder`.
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub founder_cutoff: String,
    pub founder_claimed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub founder_expires: Option<String>,
    pub founder_eligible: bool,
    pub has_stored_license: bool,
}

fn ensure_table(conn: &Connection) -> Result<(), String> {
    ensure_kv_preferences_table(conn).map_err(|error| error.to_string())
}

fn read_pref(conn: &Connection, key: &str) -> Result<Option<Value>, String> {
    ensure_table(conn)?;
    let raw: Option<String> = conn
        .query_row(
            "SELECT value_json FROM kv_preferences WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    match raw {
        Some(value) => serde_json::from_str(&value)
            .map(Some)
            .map_err(|error| format!("Stored preference {key} is invalid: {error}")),
        None => Ok(None),
    }
}

fn write_pref(conn: &Connection, key: &str, value: &Value) -> Result<(), String> {
    ensure_table(conn)?;
    let value_json = serde_json::to_string(value).map_err(|error| error.to_string())?;
    conn.execute(
        "INSERT INTO kv_preferences (key, value_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at",
        params![key, value_json, now_millis()],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn delete_pref(conn: &Connection, key: &str) -> Result<(), String> {
    ensure_table(conn)?;
    conn.execute("DELETE FROM kv_preferences WHERE key = ?1", params![key])
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn normalize_timestamp(value: i64) -> Option<i64> {
    if value <= 0 {
        None
    } else if value < 100_000_000_000 {
        Some(value.saturating_mul(1000))
    } else {
        Some(value)
    }
}

fn ensure_install(conn: &Connection, now_ms: i64) -> Result<InstallRecord, String> {
    if let Some(value) = read_pref(conn, INSTALL_KEY)? {
        if let Ok(record) = serde_json::from_value::<InstallRecord>(value) {
            if !record.install_id.trim().is_empty() && record.first_seen_at > 0 {
                return Ok(record);
            }
        }
    }
    // Existing installs that predate the license feature should still count as
    // founder installs. Use the oldest session timestamp when available.
    let oldest: Option<i64> = conn
        .query_row(
            "SELECT COALESCE(MIN(created_at), 0) FROM sessions WHERE created_at > 0",
            [],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .ok()
        .flatten()
        .and_then(normalize_timestamp);
    let first_seen_at = oldest.map(|value| value.min(now_ms)).unwrap_or(now_ms);
    let record = InstallRecord {
        install_id: Uuid::new_v4().to_string(),
        first_seen_at,
    };
    write_pref(
        conn,
        INSTALL_KEY,
        &serde_json::to_value(&record).map_err(|error| error.to_string())?,
    )?;
    Ok(record)
}

fn load_founder(conn: &Connection) -> Result<Option<FounderRecord>, String> {
    let Some(value) = read_pref(conn, FOUNDER_KEY)? else {
        return Ok(None);
    };
    let record: FounderRecord = serde_json::from_value(value)
        .map_err(|error| format!("Stored founder claim is invalid: {error}"))?;
    if record.version != 1 || record.expires_at <= 0 {
        return Err("Stored founder claim is invalid".into());
    }
    Ok(Some(record))
}

fn founder_status(record: &FounderRecord, now_ms: i64) -> Option<LicenseStatus> {
    if record.expires_at <= now_ms {
        return None;
    }
    Some(LicenseStatus {
        plan: Plan::Pro,
        active: true,
        valid: true,
        seats: 1,
        expires: Some(date_from_ms(record.expires_at)),
        licensee: Some("Founder".into()),
        key_id: None,
        features: plan_features(Plan::Pro),
        grace_days_remaining: 0,
        expired: false,
    })
}

fn stored_token(conn: &Connection) -> Result<Option<String>, String> {
    let Some(value) = read_pref(conn, TOKEN_KEY)? else {
        return Ok(None);
    };
    let token = match value {
        Value::String(token) => token.trim().to_string(),
        _ => return Err("Stored license token is invalid".into()),
    };
    if token.is_empty() {
        Ok(None)
    } else {
        Ok(Some(token))
    }
}

fn view(
    status: LicenseStatus,
    source: &str,
    error: Option<String>,
    install: &InstallRecord,
    founder: Option<&FounderRecord>,
    has_stored_license: bool,
) -> EntitlementView {
    EntitlementView {
        status,
        source: source.into(),
        error,
        founder_cutoff: date_from_ms(FOUNDER_CUTOFF_MS),
        founder_claimed: founder.is_some(),
        founder_expires: founder.map(|record| date_from_ms(record.expires_at)),
        founder_eligible: founder.is_none() && install.first_seen_at < FOUNDER_CUTOFF_MS,
        has_stored_license,
    }
}

fn current_status(conn: &Connection, now_ms: i64) -> Result<EntitlementView, String> {
    let install = ensure_install(conn, now_ms)?;
    let founder = match load_founder(conn) {
        Ok(record) => record,
        Err(_) => None,
    };
    let token = stored_token(conn)?;

    if let Some(token) = token {
        return match core_license::verify_license(&token, now_ms) {
            Ok(status) if status.active => Ok(view(
                status,
                "license",
                None,
                &install,
                founder.as_ref(),
                true,
            )),
            Ok(status) => {
                if let Some(record) = founder.as_ref() {
                    if let Some(founder_status) = founder_status(record, now_ms) {
                        return Ok(view(
                            founder_status,
                            "founder",
                            None,
                            &install,
                            founder.as_ref(),
                            true,
                        ));
                    }
                }
                Ok(view(status, "none", None, &install, founder.as_ref(), true))
            }
            Err(error) => Ok(view(
                free_status(false),
                "none",
                Some(error),
                &install,
                founder.as_ref(),
                true,
            )),
        };
    }

    if let Some(record) = founder.as_ref() {
        if let Some(status) = founder_status(record, now_ms) {
            return Ok(view(
                status,
                "founder",
                None,
                &install,
                founder.as_ref(),
                false,
            ));
        }
    }

    Ok(view(
        free_status(true),
        "none",
        None,
        &install,
        founder.as_ref(),
        false,
    ))
}

fn activate(conn: &Connection, token: &str, now_ms: i64) -> Result<EntitlementView, String> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err("Paste a license key first".into());
    }
    let status = core_license::verify_license(trimmed, now_ms)?;
    if status.expired {
        return Err("This license has expired past its grace period".into());
    }
    write_pref(conn, TOKEN_KEY, &Value::String(trimmed.to_string()))?;
    audit::record(
        conn,
        "user",
        None,
        "license.activated",
        json!({
            "plan": status.plan.as_str(),
            "seats": status.seats,
            "expires": status.expires,
            "keyId": status.key_id,
            "licensee": status.licensee,
        }),
    );
    current_status(conn, now_ms)
}

fn deactivate(conn: &Connection, now_ms: i64) -> Result<EntitlementView, String> {
    delete_pref(conn, TOKEN_KEY)?;
    audit::record(conn, "user", None, "license.deactivated", json!({}));
    current_status(conn, now_ms)
}

fn founder_claim(conn: &Connection, now_ms: i64) -> Result<EntitlementView, String> {
    let install = ensure_install(conn, now_ms)?;
    if load_founder(conn)?.is_some() {
        return Err("Founder license already claimed on this device".into());
    }
    if install.first_seen_at >= FOUNDER_CUTOFF_MS {
        return Err(
            "Founder claim is only available for installs before the public announcement".into(),
        );
    }
    let record = FounderRecord {
        version: 1,
        install_id: install.install_id.clone(),
        claimed_at: now_ms,
        expires_at: founder_expiry_ms(now_ms),
    };
    write_pref(
        conn,
        FOUNDER_KEY,
        &serde_json::to_value(&record).map_err(|error| error.to_string())?,
    )?;
    audit::record(
        conn,
        "user",
        None,
        "license.founder_claimed",
        json!({
            "plan": "pro",
            "expires": date_from_ms(record.expires_at),
        }),
    );
    current_status(conn, now_ms)
}

fn lock<'a>(store: &'a State<'_, SessionStore>) -> Result<MutexGuard<'a, Connection>, String> {
    store.lock_conn()
}

#[tauri::command(async)]
pub fn license_status(store: State<'_, SessionStore>) -> Result<EntitlementView, String> {
    let conn = lock(&store)?;
    current_status(&conn, now_millis())
}

#[tauri::command(async)]
pub fn license_activate(
    store: State<'_, SessionStore>,
    license: String,
) -> Result<EntitlementView, String> {
    let conn = lock(&store)?;
    activate(&conn, &license, now_millis())
}

#[tauri::command(async)]
pub fn license_deactivate(store: State<'_, SessionStore>) -> Result<EntitlementView, String> {
    let conn = lock(&store)?;
    deactivate(&conn, now_millis())
}

#[tauri::command(async)]
pub fn license_founder_claim(store: State<'_, SessionStore>) -> Result<EntitlementView, String> {
    let conn = lock(&store)?;
    founder_claim(&conn, now_millis())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_kv_preferences_table(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);",
        )
        .unwrap();
        conn
    }

    #[test]
    fn no_license_is_free_and_founder_claim_unlocks_pro_once() {
        let conn = open_db();
        let now = 1_797_000_000_000i64;
        let status = current_status(&conn, now).unwrap();
        assert_eq!(status.status.plan, Plan::Free);
        assert!(!status.status.active);
        assert!(status.founder_eligible);
        assert_eq!(status.source, "none");

        let claimed = founder_claim(&conn, now).unwrap();
        assert_eq!(claimed.status.plan, Plan::Pro);
        assert!(claimed.status.active);
        assert_eq!(claimed.source, "founder");
        assert!(claimed.founder_claimed);
        assert!(!claimed.founder_eligible);

        assert!(founder_claim(&conn, now + 1).is_err());
        let after = current_status(&conn, now + 1).unwrap();
        assert_eq!(after.status.plan, Plan::Pro);
        assert_eq!(after.source, "founder");
    }

    #[test]
    fn existing_session_date_counts_as_install_date_for_founder() {
        let conn = open_db();
        let old = 1_700_000_000_000i64;
        conn.execute(
            "INSERT INTO sessions (id, created_at) VALUES ('s1', ?1)",
            params![old],
        )
        .unwrap();
        let status = current_status(&conn, FOUNDER_CUTOFF_MS + 10_000).unwrap();
        assert!(status.founder_eligible);
        let claimed = founder_claim(&conn, FOUNDER_CUTOFF_MS + 10_000).unwrap();
        assert_eq!(claimed.status.plan, Plan::Pro);
    }

    #[test]
    fn new_install_after_cutoff_cannot_claim_founder() {
        let conn = open_db();
        let now = FOUNDER_CUTOFF_MS + 10_000;
        let status = current_status(&conn, now).unwrap();
        assert!(!status.founder_eligible);
        assert!(founder_claim(&conn, now).is_err());
    }

    #[test]
    fn invalid_license_falls_back_to_free_and_can_be_cleared() {
        let conn = open_db();
        let now = 1_797_000_000_000i64;
        assert!(activate(&conn, "not-a-license", now).is_err());
        write_pref(&conn, TOKEN_KEY, &Value::String("pc1.bad.value".into())).unwrap();
        let status = current_status(&conn, now).unwrap();
        assert_eq!(status.status.plan, Plan::Free);
        assert!(!status.status.valid);
        assert!(status.error.is_some());
        assert!(status.has_stored_license);
        let cleared = deactivate(&conn, now).unwrap();
        assert_eq!(cleared.status.plan, Plan::Free);
        assert!(!cleared.has_stored_license);
        assert!(cleared.error.is_none());
    }
}
