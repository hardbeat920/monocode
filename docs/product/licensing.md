# Offline licensing and entitlements

PulseCode is free during beta. Existing features stay free, and local data is
never locked. Pro, Team, and Enterprise pricing will be announced with the Team
release.

## License format

A license is a compact token:

```text
pc1.<payload_base64url>.<signature_base64url>
```

The payload is JSON signed as canonical JSON with Ed25519:

```json
{
  "v": 1,
  "plan": "pro",
  "seats": 1,
  "expires": "2027-12-15",
  "features": ["audit_export"],
  "licensee": "Acme",
  "keyId": "k_3607d3f4a6c7b3e2"
}
```

Verification happens locally with the public key embedded in
`crates/pulsecode-core/src/license.rs`. The matching private key is **not** in
the repository; it is kept in the owner's `~/.tauri/pulsecode-license.key`
file (base64url Ed25519 seed and `keyId`). Only use it from the upcoming
license issuance tooling.

## Rules

- No license means Free.
- Invalid or tampered licenses fall back to Free. The Settings UI shows the
  reason and lets the user remove the stored key.
- A valid license is active until the end of its `expires` date (UTC). After
  that it gets a 14-day grace period with the remaining days shown in Settings;
  after grace it falls back to Free.
- Plan mapping: `pro`, `team`, and `enterprise` grant `audit_export`; `free`
  grants no paid features.
- Feature keys are allowlisted. Unknown plans, unknown features, duplicate
  fields, invalid dates, or zero seats are rejected.
- Deactivating a license removes only the stored license token; local sessions,
  audit log, and settings stay untouched.

## Founder claim

Founder claims are local and require no account. An install whose oldest
session or first-seen timestamp predates `2027-01-01T00:00:00Z` can claim 12
months of Pro once from **Settings → Providers → License & plan**. The claim is
recorded in the app's preferences database. Because it is an offline local
claim, it is intentionally trust-based; a future billing flow can replace it
with a server-issued signed license.

Update `FOUNDER_CUTOFF_MS` in `crates/pulsecode-core/src/license.rs` before the
public announcement if the launch date moves.

## Audit log export policy

`audit_export` shipped in v0.2.4 as a free feature. It stays available to
everyone, including Free users. The entitlement model reserves
`audit_export` for future paid plans without removing the existing free export
button; the founder promise forbids locking an already-shipped Free feature.
