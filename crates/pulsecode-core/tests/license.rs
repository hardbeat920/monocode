use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use pulsecode_core::audit::canonical_json;
use pulsecode_core::license::{
    date_from_ms, founder_expiry_ms, free_status, has_feature, plan_features, verify_license,
    verify_license_with_key, Plan, DAY_MS, FOUNDER_TERM_DAYS,
};
use ring::signature::Ed25519KeyPair;
use serde_json::{json, Value};

// Test-only Ed25519 key pair. Production verification uses the embedded key.
const TEST_PUBLIC_KEY_B64: &str = "EwoV1nXlilnk_lFjL8xSRrYPNGBpg7pFrz_YSmBWx6k";
const TEST_SEED_B64: &str = "nhwmm91N8A6z-o3tIcW6y0QjlBj35H9s92iN1Owm4bA";

fn sign(payload: &Value) -> String {
    let seed = URL_SAFE_NO_PAD.decode(TEST_SEED_B64).unwrap();
    let public = URL_SAFE_NO_PAD.decode(TEST_PUBLIC_KEY_B64).unwrap();
    let keypair = Ed25519KeyPair::from_seed_and_public_key(&seed, &public).unwrap();
    let canonical = canonical_json(payload);
    let signature = keypair.sign(canonical.as_bytes());
    format!(
        "pc1.{}.{}",
        URL_SAFE_NO_PAD.encode(canonical.as_bytes()),
        URL_SAFE_NO_PAD.encode(signature.as_ref())
    )
}

fn payload(plan: &str, expires: &str) -> Value {
    json!({
        "v": 1,
        "plan": plan,
        "seats": 2,
        "expires": expires,
        "features": ["audit_export"],
        "licensee": "Acme",
        "keyId": "k_test01"
    })
}

fn verify(token: &str, now_ms: i64) -> Result<pulsecode_core::license::LicenseStatus, String> {
    verify_license_with_key(token, now_ms, TEST_PUBLIC_KEY_B64)
}

fn ms(date: &str) -> i64 {
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .unwrap()
        .and_hms_opt(0, 0, 0)
        .unwrap()
        .and_utc()
        .timestamp_millis()
}

#[test]
fn valid_signed_license_unlocks_audit_export() {
    let token = sign(&payload("pro", "2027-12-15"));
    let status = verify(&token, ms("2026-12-16")).unwrap();
    assert_eq!(status.plan, Plan::Pro);
    assert!(status.active);
    assert!(status.valid);
    assert_eq!(status.seats, 2);
    assert_eq!(status.expires.as_deref(), Some("2027-12-15"));
    assert_eq!(status.licensee.as_deref(), Some("Acme"));
    assert_eq!(status.key_id.as_deref(), Some("k_test01"));
    assert!(status.features.contains(&"audit_export".to_string()));
    assert_eq!(status.grace_days_remaining, 0);
    assert!(!status.expired);
    assert!(has_feature(&status, "audit_export"));
}

#[test]
fn one_byte_payload_change_fails_signature() {
    let token = sign(&payload("pro", "2027-12-15"));
    let parts: Vec<&str> = token.split('.').collect();
    let payload_bytes = URL_SAFE_NO_PAD.decode(parts[1]).unwrap();
    let mut changed = payload_bytes.clone();
    let needle = b"Acme";
    let index = changed
        .windows(needle.len())
        .position(|window| window == needle)
        .unwrap();
    changed[index + 3] = b'f';
    let tampered = format!("pc1.{}.{}", URL_SAFE_NO_PAD.encode(&changed), parts[2]);
    assert!(verify(&tampered, ms("2026-12-16")).is_err());
}

#[test]
fn expired_license_has_fourteen_day_grace_then_falls_back_to_free() {
    let token = sign(&payload("pro", "2026-01-01"));
    let expires_end = ms("2026-01-02") - 1000; // 2026-01-01T23:59:59Z
    let grace_start = verify(&token, expires_end + 1).unwrap();
    assert_eq!(grace_start.plan, Plan::Pro);
    assert!(grace_start.active);
    assert_eq!(grace_start.grace_days_remaining, 14);
    assert!(!grace_start.expired);

    let last_grace_day = verify(&token, expires_end + 13 * DAY_MS).unwrap();
    assert_eq!(last_grace_day.grace_days_remaining, 1);
    assert!(last_grace_day.active);

    let after_grace = verify(&token, expires_end + 14 * DAY_MS).unwrap();
    assert_eq!(after_grace.plan, Plan::Free);
    assert!(!after_grace.active);
    assert!(after_grace.valid);
    assert!(after_grace.expired);
    assert_eq!(after_grace.grace_days_remaining, 0);
    assert!(after_grace.features.is_empty());
    assert!(!has_feature(&after_grace, "audit_export"));
}

#[test]
fn no_license_is_free_and_invalid_tokens_do_not_unlock() {
    assert_eq!(verify("", ms("2026-12-16")).unwrap(), free_status(true));
    assert!(verify("pc1.bad.signature", ms("2026-12-16")).is_err());
    let token = sign(&payload("pro", "2027-12-15"));
    let parts: Vec<&str> = token.split('.').collect();
    let bad_sig = format!("pc1.{}.{}", parts[1], URL_SAFE_NO_PAD.encode([0u8; 64]));
    assert!(verify(&bad_sig, ms("2026-12-16")).is_err());
    // The production key must not accept a license signed by the test key.
    assert!(verify_license(&token, ms("2026-12-16")).is_err());
}

#[test]
fn invalid_payload_shapes_are_rejected() {
    assert!(verify(&sign(&payload("gold", "2027-12-15")), 0).is_err());
    assert!(verify(&sign(&payload("pro", "2027-2-5")), 0).is_err());
    assert!(verify(&sign(&payload("pro", "not-a-date")), 0).is_err());
    let mut bad = payload("pro", "2027-12-15");
    bad["seats"] = json!(0);
    assert!(verify(&sign(&bad), 0).is_err());
    let mut bad_feature = payload("pro", "2027-12-15");
    bad_feature["features"] = json!(["unknown_feature"]);
    assert!(verify(&sign(&bad_feature), 0).is_err());
    let mut free_features = payload("free", "2027-12-15");
    free_features["features"] = json!(["audit_export"]);
    assert!(verify(&sign(&free_features), 0).is_err());
    let mut unknown = payload("pro", "2027-12-15");
    unknown["admin"] = json!(true);
    assert!(verify(&sign(&unknown), 0).is_err());

    let seed = URL_SAFE_NO_PAD.decode(TEST_SEED_B64).unwrap();
    let public = URL_SAFE_NO_PAD.decode(TEST_PUBLIC_KEY_B64).unwrap();
    let keypair = Ed25519KeyPair::from_seed_and_public_key(&seed, &public).unwrap();
    let duplicate = br#"{"v":1,"plan":"pro","plan":"pro","seats":2,"expires":"2027-12-15","features":["audit_export"],"licensee":"Acme","keyId":"k_test01"}"#;
    let duplicate_token = format!(
        "pc1.{}.{}",
        URL_SAFE_NO_PAD.encode(duplicate),
        URL_SAFE_NO_PAD.encode(keypair.sign(duplicate).as_ref())
    );
    assert!(verify(&duplicate_token, 0).is_err());
}

#[test]
fn plan_entitlements_and_founder_helpers() {
    assert!(plan_features(Plan::Free).is_empty());
    for plan in [Plan::Pro, Plan::Team, Plan::Enterprise] {
        assert!(plan_features(plan).contains(&"audit_export".to_string()));
        assert!(plan.is_paid());
    }
    let now = 1_800_000_000_000;
    assert_eq!(founder_expiry_ms(now), now + FOUNDER_TERM_DAYS * DAY_MS);
    assert_eq!(date_from_ms(ms("2026-12-16")), "2026-12-16");
}
