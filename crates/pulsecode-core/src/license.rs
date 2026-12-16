//! Offline license verification and plan entitlements.
//!
//! A license is a `pc1.<payload>.<signature>` token. The payload is base64url
//! encoded JSON, and the signature is an Ed25519 signature over the canonical
//! JSON representation of the payload. Verification happens locally with the
//! embedded public key; no network or account is required.
//!
//! Free is always available without a license. Invalid licenses fall back to
//! Free, and expired licenses have a 14-day grace period before falling back
//! to Free. Local data is never locked.

use std::collections::BTreeSet;
use std::str::FromStr;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use chrono::{NaiveDate, TimeZone, Utc};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};

use crate::audit::canonical_json;

pub const TOKEN_PREFIX: &str = "pc1";
pub const TOKEN_MAX_BYTES: usize = 16 * 1024;
pub const PAYLOAD_MAX_BYTES: usize = 8 * 1024;
pub const GRACE_DAYS: i64 = 14;
pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// 12 months of founder Pro from the claim date (365 days).
pub const FOUNDER_TERM_DAYS: i64 = 365;
/// Founder claims are open until the public pricing announcement. Update this
/// date before the public announcement if the launch date changes.
pub const FOUNDER_CUTOFF_MS: i64 = 1_798_761_600_000; // 2027-01-01T00:00:00Z

/// Public half of the offline license signing key. Generated 2026-12-16; the
/// private key is kept outside the repository (see docs/product/licensing.md).
pub const PRODUCTION_PUBLIC_KEY: &str = "QKlGgXG9knVOiXNmThAWbsF5rj7XgyKDU46u2hCvcdE";

/// Feature names that v1 licenses may grant.
pub const KNOWN_FEATURES: &[&str] = &["audit_export"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Plan {
    Free,
    Pro,
    Team,
    Enterprise,
}

impl Plan {
    pub fn as_str(self) -> &'static str {
        match self {
            Plan::Free => "free",
            Plan::Pro => "pro",
            Plan::Team => "team",
            Plan::Enterprise => "enterprise",
        }
    }

    pub fn is_paid(self) -> bool {
        !matches!(self, Plan::Free)
    }
}

impl FromStr for Plan {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "free" => Ok(Plan::Free),
            "pro" => Ok(Plan::Pro),
            "team" => Ok(Plan::Team),
            "enterprise" => Ok(Plan::Enterprise),
            _ => Err(format!("Unknown license plan: {value}")),
        }
    }
}

/// Verified plan and feature state. Serialized camelCase for the desktop UI.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseStatus {
    pub plan: Plan,
    /// True when the plan is paid and currently usable (including grace).
    pub active: bool,
    /// Signature/schema validity. A valid but expired-after-grace license has
    /// `valid = true`, `active = false`, `expired = true`.
    pub valid: bool,
    pub seats: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub licensee: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_id: Option<String>,
    pub features: Vec<String>,
    pub grace_days_remaining: u32,
    pub expired: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawPayload {
    v: u32,
    plan: String,
    seats: u32,
    expires: String,
    features: Vec<String>,
    licensee: String,
    #[serde(rename = "keyId")]
    key_id: String,
}

/// Plan-granted features. The payload may grant additional known features.
pub fn plan_features(plan: Plan) -> Vec<String> {
    match plan {
        Plan::Free => Vec::new(),
        Plan::Pro | Plan::Team | Plan::Enterprise => vec!["audit_export".to_string()],
    }
}

pub fn free_status(valid: bool) -> LicenseStatus {
    LicenseStatus {
        plan: Plan::Free,
        active: false,
        valid,
        seats: 1,
        expires: None,
        licensee: None,
        key_id: None,
        features: Vec::new(),
        grace_days_remaining: 0,
        expired: false,
    }
}

pub fn has_feature(status: &LicenseStatus, feature: &str) -> bool {
    status.active && status.features.iter().any(|item| item == feature)
}

/// Verify a token against the embedded production public key.
pub fn verify_license(token: &str, now_ms: i64) -> Result<LicenseStatus, String> {
    verify_license_with_key(token, now_ms, PRODUCTION_PUBLIC_KEY)
}

/// Verify a token with an explicit base64url public key. Tests use this with a
/// test key; production uses [`verify_license`].
pub fn verify_license_with_key(
    token: &str,
    now_ms: i64,
    public_key_b64url: &str,
) -> Result<LicenseStatus, String> {
    let token = token.trim();
    if token.is_empty() {
        return Ok(free_status(true));
    }
    if token.len() > TOKEN_MAX_BYTES {
        return Err("License token is too large".into());
    }
    let mut parts = token.split('.');
    let prefix = parts.next().unwrap_or_default();
    let payload_part = parts
        .next()
        .ok_or_else(|| "License token is missing a payload".to_string())?;
    let signature_part = parts
        .next()
        .ok_or_else(|| "License token is missing a signature".to_string())?;
    if parts.next().is_some() {
        return Err("License token has too many parts".into());
    }
    if prefix != TOKEN_PREFIX {
        return Err("Unsupported license token version".into());
    }
    if payload_part.is_empty() || signature_part.is_empty() {
        return Err("License token is incomplete".into());
    }

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload_part)
        .map_err(|_| "License payload is not valid base64url".to_string())?;
    if payload_bytes.len() > PAYLOAD_MAX_BYTES {
        return Err("License payload is too large".into());
    }
    let raw: RawPayload = serde_json::from_slice(&payload_bytes)
        .map_err(|error| format!("License payload is invalid: {error}"))?;
    if raw.v != 1 {
        return Err(format!("Unsupported license version: {}", raw.v));
    }
    let plan = Plan::from_str(&raw.plan)?;
    if raw.seats == 0 || raw.seats > 1_000_000 {
        return Err("License seats must be between 1 and 1000000".into());
    }
    let licensee = raw.licensee.trim();
    if licensee.is_empty() || licensee.chars().count() > 200 {
        return Err("License licensee is missing or too long".into());
    }
    let key_id = raw.key_id.trim();
    if key_id.is_empty() || key_id.len() > 128 {
        return Err("License keyId is missing or too long".into());
    }
    let expires_date = parse_date(&raw.expires)?;

    let mut feature_set = BTreeSet::new();
    for feature in &raw.features {
        if !KNOWN_FEATURES.contains(&feature.as_str()) {
            return Err(format!("Unknown license feature: {feature}"));
        }
        if !feature_set.insert(feature.clone()) {
            return Err(format!("Duplicate license feature: {feature}"));
        }
    }
    if plan == Plan::Free && !feature_set.is_empty() {
        return Err("Free licenses cannot include paid features".into());
    }

    let canonical = canonical_json(&serde_json::json!({
        "v": raw.v,
        "plan": plan.as_str(),
        "seats": raw.seats,
        "expires": raw.expires,
        "features": raw.features,
        "licensee": licensee,
        "keyId": key_id,
    }));
    let public_key = URL_SAFE_NO_PAD
        .decode(public_key_b64url.trim())
        .map_err(|_| "Embedded license public key is invalid".to_string())?;
    let signature = URL_SAFE_NO_PAD
        .decode(signature_part)
        .map_err(|_| "License signature is not valid base64url".to_string())?;
    if signature.len() != 64 {
        return Err("License signature has the wrong length".into());
    }
    UnparsedPublicKey::new(&ED25519, &public_key)
        .verify(canonical.as_bytes(), &signature)
        .map_err(|_| "License signature is invalid".to_string())?;

    let expires_end_ms = expires_date
        .and_hms_opt(23, 59, 59)
        .expect("valid time")
        .and_utc()
        .timestamp_millis();
    let grace_end_ms = expires_end_ms.saturating_add(GRACE_DAYS * DAY_MS);
    let mut features = plan_features(plan);
    for feature in feature_set {
        if !features.contains(&feature) {
            features.push(feature);
        }
    }
    features.sort();

    let (active, expired, grace_days_remaining) = if now_ms < expires_end_ms {
        (plan.is_paid(), false, 0)
    } else if now_ms < grace_end_ms {
        let remaining = grace_end_ms.saturating_sub(now_ms);
        let days = ((remaining + DAY_MS - 1) / DAY_MS) as u32;
        (plan.is_paid(), false, days.clamp(1, GRACE_DAYS as u32))
    } else {
        (false, true, 0)
    };

    if !active {
        return Ok(LicenseStatus {
            plan: Plan::Free,
            active: false,
            valid: true,
            seats: 1,
            expires: Some(raw.expires.clone()),
            licensee: Some(licensee.to_string()),
            key_id: Some(key_id.to_string()),
            features: Vec::new(),
            grace_days_remaining: 0,
            expired,
        });
    }

    Ok(LicenseStatus {
        plan,
        active: true,
        valid: true,
        seats: raw.seats,
        expires: Some(raw.expires.clone()),
        licensee: Some(licensee.to_string()),
        key_id: Some(key_id.to_string()),
        features,
        grace_days_remaining,
        expired: false,
    })
}

/// Expiry timestamp (Unix ms) for a founder claim made at `claimed_at_ms`.
pub fn founder_expiry_ms(claimed_at_ms: i64) -> i64 {
    claimed_at_ms.saturating_add(FOUNDER_TERM_DAYS * DAY_MS)
}

pub fn parse_date(value: &str) -> Result<NaiveDate, String> {
    let date = NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| "License expires must be a YYYY-MM-DD date".to_string())?;
    if date.format("%Y-%m-%d").to_string() != value {
        return Err("License expires must be a YYYY-MM-DD date".into());
    }
    Ok(date)
}

/// Format a Unix ms timestamp as a UTC YYYY-MM-DD date.
pub fn date_from_ms(ms: i64) -> String {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|time| time.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "1970-01-01".to_string())
}
