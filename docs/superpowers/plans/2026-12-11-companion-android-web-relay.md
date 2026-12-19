# Android & Web Companion over Zero-Knowledge E2EE Relay Implementation Plan

> **For agentic workers:** Implement task-by-task following strict TDD where applicable. Every step lists exact files, crypto contracts, Android/Web fallbacks, and CI checks.

**Goal:** Turn PulseCode's companion system into a unified, zero-config Android + iOS + Any-Browser Web Companion that works on LAN (direct QUIC) and anywhere in the world (zero-knowledge E2EE WebSocket relay), both when Tauri Desktop is running and when `monocode-daemon` runs headlessly in `service_mode`.

**Architecture:** Fix the broken `pulsecode://` vs `monocode://` URI scheme mismatch; harden `mobile/` for Android packaging (`android.package`, EAS profiles) and replace the 4 unguarded iOS-only UI sheets/alerts; add `rustls-tls-webpki-roots` + replay protection + reconnect to `monocode-daemon`'s `relay_client.rs`; expose `relayDeriveKey/Encrypt/Decrypt` via `crates/mobile-link` FFI (`ring` direct dep) for Hermes mobile apps while `.web.ts` uses `crypto.subtle`; add a GUI Live Multiplexer in `monocode-daemon` so attached Tauri windows serve live streaming/approvals/preview snapshots and headless `monocode-daemon` falls back cleanly to SQLite + Track 1 `PulseSupervisor`; export static Web Companion via `expo export -p web` (`mobile/dist`) with URL hash-fragment `#p=` secret delivery on a separate origin from any preview proxy.

**Tech Stack:** Rust (`monocode-mobile-link`, `monocode-daemon`, `ring`, `tokio-tungstenite`), Tauri 2, Expo SDK 57 / React Native / React Native Web, Web Crypto API, Vitest.

**Design Spec:** `docs/superpowers/specs/2026-12-11-companion-android-web-relay-design.md`

---

### Task 1: Fix `pulsecode://` URI Bug & Ship Android UI/Packaging Parity (`mobile/`)

**Files:**
- Modify: `mobile/src/features/connection/invitation.ts` (accept **both** `pulsecode:` and `monocode:` for `pair` and new `relay` links; extend `Invitation` type with optional `relay?: { url, room, secret }` and optional `lan?: Address[]`)
- Modify: `mobile/app.json` (set `"scheme": "pulsecode"`, add `"android": { "package": "com.pulsecode.mobile", "versionCode": 1, ... }`)
- Modify: `mobile/eas.json` (add `preview.android` APK build profile `buildType: "apk"` and `production.android` AAB profile)
- Modify: `mobile/package.json` (add `build:android`, `build:android:apk`, `build:web` (`expo export -p web`), `submit:android`)
- Modify: `mobile/src/features/sessions/useSessionActions.ts` (replace unguarded `Alert.prompt` + `ActionSheetIOS` with cross-platform `Modal` rename input + `ChoiceMenu` / Android sheet!)
- Modify: `mobile/src/features/changes/CommitSheet.tsx` (add React Native `ModalSheet` fallback on non-iOS instead of top-level `@expo/ui` `BottomSheet`/`RNHostView`!)
- Modify: `mobile/src/features/connection/PairingLinkSheet.tsx` (replace `@expo/ui` `BottomSheet` with cross-platform `ModalSheet`, update placeholder to `pulsecode://pair…` and help text `"Settings -> Connections"`)
- Modify: `mobile/src/features/sessions/SessionErrorSheet.tsx` (add non-iOS `ModalSheet` fallback instead of `@expo/ui` `BottomSheet`)

- [ ] **Step 1:** Fix `invitation.ts` + add Vitest tests in `mobile/tests/connection.test.ts` verifying both `pulsecode://pair?...`, `monocode://pair?...`, and `pulsecode://relay?...` (plus hybrid LAN+relay invitation payloads) parse and validate strictly.
- [ ] **Step 2:** Replace direct `@expo/ui` imports on shared mobile screens (`CommitSheet.tsx`, `PairingLinkSheet.tsx`, `SessionErrorSheet.tsx`) using lazy platform-gated iOS wrappers (`Platform.OS === "ios"`) or unified `ModalSheet` from `mobile/src/ui/ModalSheet.tsx`, and replace `Alert.prompt` / `ActionSheetIOS` in `useSessionActions.ts`.
- [ ] **Step 3:** Add `android.package`, EAS APK profile, and `npm` scripts in `mobile/app.json`, `mobile/eas.json`, `mobile/package.json`. Add Android smoke tests in `mobile/tests/` verifying `CommitSheet`, `SessionErrorSheet`, `PairingLinkSheet`, and `useSessionActions` render cleanly under `Platform.OS = "android"` AND `Platform.OS = "web"`.
- [ ] **Verify:** `cd mobile && npm run lint && npx tsc --noEmit && npx vitest run --config mobile/vitest.config.ts`

---

### Task 2: Harden E2EE Relay, Replay Guard, ECDH Ratchet & Native FFI Crypto (`crates/monocode-daemon` + `crates/mobile-link`)

**Files:**
- Modify: `crates/monocode-daemon/Cargo.toml` (enable `features = ["rustls-tls-webpki-roots"]` on `tokio-tungstenite = "0.26"`)
- Modify: `crates/monocode-daemon/src/relay_e2ee.rs` (add `ReplayGuard` per `sender_id` monotonic `seq` checker + `ecdh_hello` payload helpers using `EphemeralP256Pair`)
- Modify: `crates/monocode-daemon/src/relay_client.rs` (integrate `ReplayGuard`, exponential backoff reconnect, and in-channel `companion.ecdhHello` session key rotation inside `v: 1` envelopes)
- Modify: `src/platform/daemon/relayClient.ts` & `src/platform/daemon/transport.ts` (add `ReplayGuard`, `companion.ecdhHello` ECDH P-256 via `crypto.subtle`, prefer `window.location.hash` `#relay=`/`#p=` over query params, and immediately strip hash via `window.history.replaceState`)
- Modify: `crates/mobile-link/Cargo.toml` (add `ring = "0.17"`)
- Modify: `crates/mobile-link/src/ffi.rs` & `crates/mobile-link/src/lib.rs` (expose `relayDeriveKey`, `relayEncrypt`, `relayDecrypt`, `relayEcdhKeypair`, `relayEcdhAgree` operations on `MonocodeLink` FFI + Android JNI + iOS module)

- [ ] **Step 1:** Enable `rustls-tls-webpki-roots` on `tokio-tungstenite` in `crates/monocode-daemon/Cargo.toml` and verify TLS handshake support compiles on Windows/macOS/Linux.
- [ ] **Step 2:** Implement `ReplayGuard` + backoff reconnect loop + `companion.ecdhHello` forward-secrecy handshake cleanly inside `relay_e2ee.rs` / `relay_client.rs` (daemon) and `src/platform/daemon/relayClient.ts` (browser).
- [ ] **Step 3:** Add matching `ring`-backed `relayDeriveKey`, `relayEncrypt`, `relayDecrypt` FFI ops to `crates/mobile-link/src/ffi.rs` with cross-language test vector verifying identical ciphertext/AAD/tag output against `crates/monocode-daemon/src/relay_e2ee.rs`!
- [ ] **Step 4:** Harden `src/platform/daemon/transport.ts` so `bootstrapDaemonTransportFromLocation()` reads `#p=` / `#relay=` from `window.location.hash` first and strips `window.location.hash` immediately with `window.history.replaceState`.
- [ ] **Verify:** `cargo test -p monocode-daemon relay && cargo test -p monocode-mobile-link && npm test`

---

### Task 3: Unified Daemon Companion Router & Dual-Mode Proxy (`crates/monocode-daemon` + `src-tauri/`)

**Files:**
- Create: `crates/monocode-daemon/src/companion_router.rs`
- Modify: `crates/monocode-daemon/src/lib.rs` (register `companion.registerGuiHost`, `companion.unregisterGuiHost`, and companion RPC dispatch `companion.*` / `workspace.list` / `conversation.*` / `session.*` / `models.list` / `accounts.usage` / `project.*` / `pulses.*` / `preview.snapshot`)
- Modify: `crates/monocode-daemon/src/main.rs` (add optional `--companion-dist PATH --web-bind 0.0.0.0:0` isolated static HTTP server strictly for the static Web Companion bundle, separate from WebSocket RPC & any preview proxy!)
- Modify: `src-tauri/src/mobile_access.rs` (connect Tauri's live `MobileHost` to `monocode-daemon` via `companion.registerGuiHost` on startup and relay config changes; emit unified `pulsecode://pair?...` payload containing LAN QUIC hints **plus** E2EE Relay room/secret when relay enabled!)
- Modify: `src/features/mobile/hooks/useMobileWorkspace.ts` (support requests arriving either from local QUIC `mobile-link` OR forwarded from `monocode-daemon`'s E2EE Relay when desktop GUI is active, plus add handlers for `pulses.*` and `preview.snapshot`!)

- [ ] **Step 1:** Build `companion_router.rs` in `crates/monocode-daemon`:
  - Checks if an attached Tauri GUI connection has registered via `companion.registerGuiHost`.
  - When attached: forwards live workspace RPCs (`conversation.watch/send`, approvals, `preview.snapshot`, active session state) to Tauri GUI and pipes watch frames back to QUIC or E2EE Relay room!
  - When headless (Tauri window closed in `service_mode`): serves `workspace.list`, `sessions.list`, `conversation.read/send/watch`, `pulses.*`, `project.files/changes/git` directly against `pulsecode.db`, local git/files, and Track 1's `PulseSupervisor`!
- [ ] **Step 2:** Wire optional `--companion-dist` isolated HTTP server in `crates/monocode-daemon` (`Cache-Control: no-store`, strict CSP `default-src 'self'; connect-src 'self' ws: wss:; frame-src 'none'`, distinct port from any preview proxy) and expose `companion.webInfo` RPC for QR URL generation (`http://<lan-ip>:<web-port>/#p=...`).
- [ ] **Step 3:** Wire Tauri startup registration + `mobile_configure` relay settings in `src-tauri/src/mobile_access.rs` and `src/features/mobile/hooks/useMobileWorkspace.ts`.
- [ ] **Verify:** `cargo test -p monocode-daemon && cargo test -p monocode mobile_access && npm test`

---

### Task 4: Mobile Relay Transport, Web Storage/Dictation Shims, Settings UI, & CI (`mobile/` + `src/features/mobile/` + `.github/`)

**Files:**
- Create: `mobile/src/features/connection/relayTransport.ts` & `relayTransport.web.ts` (WebSocket E2EE Relay client sharing `ConnectionProvider` interface alongside QUIC `nativeLink.ts`, auto-failing over LAN QUIC -> E2EE Relay!)
- Create: `mobile/src/platform/storage.ts` & `storage.web.ts` (wraps `expo-sqlite/kv-store` + `expo-secure-store` on native; IndexedDB/WebCrypto/localStorage on Web)
- Create: `mobile/src/features/sessions/dictation.web.ts` (Web Speech API / optional Whisper fallback for browsers)
- Modify: `mobile/src/features/connection/ConnectionProvider.tsx` & `ConnectScreen.tsx` (auto-connect LAN QUIC then E2EE Relay; show live transport badge `Direct Wi-Fi` / `E2EE Relay`; add `Pulses` status/approval view)
- Modify: `src/features/mobile/ui/MobileSettings.tsx` & `crates/monocode-gpui/src/settings/pages/mobile.rs` (remove TestFlight-only bottleneck copy; add **Mobile (iOS / Android APK)** + **Web Browser (Instant QR)** tabs, custom `wss://` Relay URL setting, E2EE LAN Web server toggle, and transport diagnostics)
- Modify: `.github/workflows/ci.yml` (`mobile` job runs `npx expo export -p web` alongside `lint`, `tsc`, `vitest`, ensuring static Web Companion never silently regresses)

- [ ] **Step 1:** Create `storage.ts`/`storage.web.ts`, `relayTransport.ts`/`relayTransport.web.ts`, and `dictation.web.ts` in `mobile/`, migrating `ConnectionProvider` & `kv-store` imports cleanly to the shared `storage` facade.
- [ ] **Step 2:** Wire dual-transport connection manager (`tryQuicThenRelay` on native, `connectRelayOnly` on Web) inside `mobile/src/features/connection/ConnectionProvider.tsx` + expose live transport status pill.
- [ ] **Step 3:** Update `MobileSettings.tsx` (keep `Invite-only beta` removed or clearly scoped per platform: `iOS (TestFlight)` / `Android (APK)` / `Web Browser (LAN or E2EE Relay)`), wire `mobile_configure` relay URL + LAN web companion toggle, and mirror strings cleanly in `mobile.rs`.
- [ ] **Step 4:** Run full verification across desktop + daemon + mobile Web export:
  `cd mobile && npm run lint && npx tsc --noEmit && npx vitest run --config mobile/vitest.config.ts && npx expo export -p web`
  `npm test && npx tsc --noEmit && cargo fmt --check && cargo clippy --workspace --exclude monocode-gpui --all-targets -- -D warnings && cargo test --workspace --exclude monocode-gpui`
