# Android & Web Companion over Zero-Knowledge E2EE Relay Design

**Date:** 2026-12-11
**Status:** Proposed Design (Pending User Approval)
**Applies to:** `crates/monocode-daemon`, `crates/mobile-link`, `src-tauri`, `src/features/mobile`, `src/platform/daemon`, `mobile/`

## Intent & Why

PulseCode's companion ecosystem currently sits split in two incomplete halves:
1. **Desktop <-> Mobile (`crates/mobile-link` + [mobile_access.rs](../../src-tauri/src/mobile_access.rs) + `mobile/`)**: Pairs via direct QUIC + mTLS 1.3 on UDP port `38416` (requiring same Wi-Fi, UPnP/NAT-PMP port forwarding, or VPN away from home). Crucially:
   - Desktop generates **`pulsecode://pair?i=...`**, while [invitation.ts](../../mobile/src/features/connection/invitation.ts) still rejects anything other than **`monocode://pair`** — breaking pairing!
   - `mobile/` ALREADY contains a complete Rust/JNI Android build ([MonocodeLinkModule.kt](../../mobile/modules/monocode-link/android/src/main/java/expo/modules/monocodelink/MonocodeLinkModule.kt)) and extensive Android UI components, yet `mobile/app.json` lacks `android.package`, EAS lacks Android release profiles, and 4 UI flows unconditionally invoke iOS-only `Alert.prompt`, `ActionSheetIOS`, or `@expo/ui` `BottomSheet`.
   - [MobileSettings.tsx](../../src/features/mobile/ui/MobileSettings.tsx) still advertises `"The iPhone app currently requires a TestFlight invitation"` with no Android APK or Web access path.
2. **Daemon Zero-Knowledge E2EE WebSocket Relay ([relay_server.rs](../../crates/monocode-daemon/src/relay_server.rs), [relay_e2ee.rs](../../crates/monocode-daemon/src/relay_e2ee.rs), [relay_client.rs](../../crates/monocode-daemon/src/relay_client.rs), [relayClient.ts](../../src/platform/daemon/relayClient.ts))**: Already implements wire-compatible `HKDF-SHA256` + `AES-256-GCM` E2EE envelopes and browser Web Crypto (`SubtleCrypto`) + `?relay=` bootstrap in [transport.ts](../../src/platform/daemon/transport.ts) — **but is completely unwired** from `MobileSettings.tsx`, `mobile/`, and workspace/session RPCs (`conversation.watch/send`, `workspace.list`, etc.).

Unifying both halves unlocks Paseo-grade **zero-config Android + iPhone + Any-Browser Web Companion**, working both when Tauri Desktop is open **and** headlessly when only `monocode-daemon` is running (`service_mode`), without ever exposing plaintext prompts or code to the relay server.

## Goals, Non-Goals & Anti-Goals

- **Goals:**
  - Fix the `pulsecode://` vs `monocode://` pairing URI mismatch immediately (accept both, emit `pulsecode://`).
  - Ship Android as a first-class native companion (`android.package`, crash-free Android UI parity, EAS/APK build & download surface in Settings).
  - Activate the existing **Zero-Knowledge E2EE WebSocket Relay** (`relay_server.rs` + `relay_e2ee.rs`) across desktop, `monocode-daemon`, `mobile/` (Android + iOS), and **Web Companion** (`mobile/` Expo static web export or companion web bundle using `CompanionRelayClient`), with automatic LAN QUIC preference when on the same Wi-Fi (native apps) and seamless E2EE Relay fallback away from home / behind CGNAT / in web browsers!
  - Work in **both** Tauri desktop mode (full live streaming, approvals, file/diff inspection, Pulse views) and **headless `monocode-daemon` mode** (direct SQLite sessions, Pulses, PTYs, diffs/files when GUI window is closed).
  - Self-hostable relay + zero-knowledge guarantee: end-to-end keys live only on paired devices (`HKDF-SHA256` + `AES-256-GCM`); URL hash fragments (`#relay=...`) prevent pairing secrets from leaking into HTTP access logs or Referrer headers.
- **Non-Goals:**
  - Building a cloud account/login backend — zero accounts required; cryptographic QR/link pairing + persistent device trust remains local-first.
  - Implementing Android FCM push credentials inside the repo itself (keep local notifications working; expose optional user-supplied Firebase / ntfy / Expo push config cleanly).
- **Anti-Goals:**
  - Running a second custom crypto protocol alongside `relay_e2ee.rs`: reuse `crates/monocode-daemon/src/relay_e2ee.rs` + `src/platform/daemon/relayClient.ts` unchanged cleanly on the wire.
  - Putting unencrypted pairing secrets inside URL query parameters (`?relay=...` / `?secret=...`) on `https://` URLs.

## Constraints

- **Wire Compatibility (`relay_e2ee.rs` <-> `relayClient.ts`):** Both sides already agree on `RELAY_HKDF_INFO = "monocode-relay-e2ee-v1"`, version `1`, `AES-256-GCM` with 12-byte nonce and AAD `1:{roomId}:{senderId}:{seq}`. Maintain exact wire compatibility while adding replay/sequence monotonicity guards (`lastRxSeq` per `senderId`) and P-256 ECDH session key ratcheting on top of initial pairing secret.
- **Browser Capabilities:** Web browsers cannot speak raw UDP/QUIC (`crates/mobile-link` port `38416`) or use `expo-sqlite` / `expo-secure-store` native bindings without web-safe storage fallbacks (IndexedDB / `localStorage` encrypted or session-scoped Web Crypto keys, plus `SubtleCrypto` availability requiring HTTPS or `localhost`).
- **Tauri Dual-Host Architecture:** When Tauri is running, live in-memory agent streams and unsaved editor state live in the Tauri frontend (`useMobileWorkspace.ts`), while persisted DB/git/daemon Pulses live in `monocode-daemon` + `pulsecode.db`. The companion RPC router must route cleanly to Tauri when attached and fall back to `monocode-daemon` when GUI is absent.
- **Android Native Safety:** `mobile/` currently triggers build/runtime crashes on Android if `@expo/ui/swift-ui`, `Alert.prompt`, `ActionSheetIOS`, or missing `android.package` are hit.

## Approaches Considered

1. **Approach A — Unified E2EE Relay + Dual-Adapter Daemon Bridge + Cross-Platform `mobile/` (iOS + Android + Static Web) (Selected):**
   - *How:*
     - **Single Pairing Flow (`MobileSettings.tsx` + `monocode-daemon`):**
       - QR/pairing link upgrades cleanly to carry both **Direct QUIC LAN addresses** (optional, skipped on Web) **and** an **E2EE Relay descriptor** (`url`, `room`, `secret`, `desktopFingerprint`) encoded in the `pulsecode://pair?...` / web URL hash fragment (`https://<companion-host>/#p=<base64url>`).
       - `monocode-daemon` runs an attached **GUI Live Multiplexer** (`companion.registerGuiHost` over its local authenticated WebSocket): when Tauri desktop is open, Tauri connects to `monocode-daemon` and handles live streaming RPCs (`conversation.watch`, interactive approvals, `preview.snapshot`); when Tauri exits (`service_mode`), `monocode-daemon` automatically routes `workspace.list`, `sessions.list`, `conversation.read/watch/send`, `pulses.*`, `project.*`, and `pty.*` directly against `pulsecode.db` + Track 1's `PulseSupervisor`!
     - **Android + Web Inside Existing `mobile/` Expo Codebase:**
       - Fix `invitation.ts` (`pulsecode:` + `monocode:` compatibility), configure `android.package` + EAS Android APK build in `mobile/app.json` / `mobile/eas.json`.
       - Replace the 4 unguarded iOS-only UI calls (`useSessionActions.ts`, `CommitSheet.tsx`, `PairingLinkSheet.tsx`, `SessionErrorSheet.tsx`) with platform-safe React Native `Modal` / `ModalSheet` components (zero `@expo/ui` imports in shared files).
       - Add a WebSocket E2EE Relay transport implementation in `mobile/src/features/connection/` (`relayTransport.ts`, sharing the exact `relay_e2ee.rs` crypto contract via `@noble/ciphers` / `@noble/hashes` on React Native Hermes and native `crypto.subtle` on Web!). Add transport selector / auto-failover in `ConnectionProvider`: try QUIC LAN (mobile native, fast path ~500ms connect) -> automatically connect over E2EE Relay WebSocket (away-from-home & always on Web!).
       - Add `.web.ts` / platform guards in `mobile/` storage (`kv-store` -> `localStorage`, `SecureStore` -> IndexedDB/WebCrypto wrapper) and build `mobile` with `expo export -p web` (`"web": { "output": "static" }` is ALREADY configured in `mobile/app.json`!). Serve that static Web Companion bundle from either a user-chosen domain / GitHub Pages / OR built right into `monocode-daemon` local HTTP port on LAN (`http://<desktop-lan-ip>:<port>/#p=...`) so any Android/Desktop/iPad browser pairs in 1 scan without installing anything!
   - *Trade-off:* Requires cross-platform hardening in `mobile/` and wiring live-session proxy into `monocode-daemon`, but reuses 85%+ of existing UI/tests in `mobile/` and existing crypto in `monocode-daemon`.
2. **Approach B — Build a Separate Brand-New Web App in `website/` or `src/` + Ignore `mobile/` for Web:**
   - *Trade-off:* Duplicates all companion screens (Projects, Sessions, Transcript, Diffs, Approvals, File Tree, Models, Worktrees) in two codebases and still leaves Android broken. Rejected.
3. **Approach C — Keep Direct QUIC Only & Tell Users to Install Tailscale:**
   - *Trade-off:* Fails on Web browsers entirely (browsers cannot open UDP QUIC mTLS with raw P-256 client certs) and creates high friction for non-Tailscale users behind CGNAT. Rejected.

## Architectural Decisions (Made Calls)

1. **Pairing Security Hardening:**
   - **Never put secrets in HTTP query strings:** Upgrade [transport.ts](../../src/platform/daemon/transport.ts) `bootstrapDaemonTransportFromLocation()` to read `#relay=` / `#p=` from `window.location.hash` first (falling back to `?relay=` only for backward dev compatibility), immediately strip the hash via `window.history.replaceState`, and perform an in-channel `companion.ecdhHello` handshake encrypted under the QR secret inside existing `v: 1` `EncryptedEnvelope` frames so both endpoints rotate to an `EphemeralP256Pair` (`relay_e2ee.rs`) session key with forward secrecy without changing the zero-knowledge relay wire format!
   - **Separate Origins for Web Companion HTTP vs Track 2 Preview Proxy:** When `monocode-daemon` serves exported `mobile/dist` static Web Companion assets (`--companion-dist` / LAN HTTP port), it binds a dedicated static HTTP server with strict CSP (`frame-src 'none'`, `default-src 'self'`), never co-hosting Track 2's proxied app preview on the same origin.
   - **Replay Protection:** Enforce strict monotonically increasing `seq` tracking per `senderId` on both `relay_client.rs` and `CompanionRelayClient` (drop/reject duplicate or out-of-window sequence numbers).
2. **Relay Architecture & Hosting:**
   - Reuse `monocode-daemon relay --bind <addr>` (`relay_server.rs`) cleanly, add optional `--tls-cert` / TLS termination docs (Caddy/Cloudflare Tunnel/Fly.io), plus an integrated `--companion-dist` static HTTP handler on `monocode-daemon` for instant same-LAN zero-install browser pairing (`http://<lan-ip>:<port>/#p=...`) and configurable Relay URL in Settings -> Connections (`Auto / Built-in LAN Web`, `Public/Custom Relay WSS URL`, `Direct QUIC`).
3. **Unified Companion RPC Surface (`daemon <-> Tauri <-> Mobile/Web`):**
   - Standardize the companion method protocol (used identically by QUIC `mobile-link` and WebSocket `EncryptedEnvelope`):
     - Existing methods (`workspace.list`, `sessions.list`, `conversation.read`, `conversation.older`, `conversation.watch`, `conversation.send`, `session.start`, `session.stop`, `session.rename`, `session.delete`, `session.respond`, `session.answer`, `models.list`, `accounts.usage`, `project.*`) + Track 1's **`pulses.*`** (so mobile & web can monitor/steer autonomous Pulses, approve `blocked` Pulses, and view `needsInput`!) + Track 2's **`preview.snapshot`** (view latest app preview screenshot on phone!).
4. **Android Native & Web Cleanups (`mobile/`):**
   - Remove iOS-only TestFlight lock copy in `MobileSettings.tsx` (lines 151-162) and `crates/monocode-gpui/src/settings/pages/mobile.rs`; replace with platform tabs: **Mobile App (iOS / Android APK)** + **Web Browser (Instant QR)**, plus Connection transport badge (`Direct LAN`, `E2EE Relay`).
   - Add Web-safe shims (`mobile/src/platform/storage.ts`, `storage.web.ts`, `dictation.ts`, `dictation.web.ts` -> Web Speech API / Whisper fallback) and update `.github/workflows/ci.yml` to typecheck + export `mobile` Web (`npx expo export -p web`) + compile/lint Android Kotlin module on CI.

## Resolved Implementation Details

- **TLS & Reconnect on Daemon Relay (`crates/monocode-daemon/Cargo.toml` & `relay_client.rs`):** Enable `features = ["rustls-tls-webpki-roots"]` on `tokio-tungstenite = "0.26"` (reusing `rustls` and `webpki-roots` already in `Cargo.lock`) so `wss://` public relay connections work out of the box, and wrap `DaemonRelayHost::connect` in an exponential-backoff reconnect loop with per-sender `seq` monotonicity checks.
- **Native Hermes E2EE Crypto FFI (`crates/mobile-link/`):** Add `ring = "0.17"` directly to `crates/mobile-link/Cargo.toml` and expose `relayDeriveKey`, `relayEncrypt`, `relayDecrypt` through `MonocodeLink.execute` (`ffi.rs`, Android JNI, iOS Swift). React Native iOS/Android uses native Rust crypto (zero JS crypto deps, byte-for-byte identical to `monocode-daemon`), while `.web.ts` uses browser `window.crypto.subtle` via `CompanionRelayClient`.
- **Relay Hosting Default:** Support configurable `wss://` relay URL in Settings -> Connections, plus built-in local LAN Web Companion HTTP serving from `monocode-daemon` (serving exported `mobile/dist` static bundle with `Content-Security-Policy` headers) when no external relay URL is set.
