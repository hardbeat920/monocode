# PulseCode — Full Audit Bugs & Fix Backlog

Generated from full audit across Windows `.exe` (Desktop UI + Rust/Tauri + NSIS), Android `.apk`, Web Companion, Website (`https://pulsecode-one.vercel.app`), and Release / Push Gate.

---

## Already Fixed Locally (Uncommitted, 19 files under `mobile/src/`)

- [x] Drawer/modal overlap & navigation guards (`WorkspaceDrawer.tsx`, `ScenePager.tsx`, `SceneFade.tsx`, `SessionScreen.tsx`)
- [x] Android transparent header top/bottom insets via `useHeaderHeight()` (`mono-new.tsx`, `MonoHome.tsx`, `FileScreen.tsx`, `DocumentScreen.tsx`, `CodeView.tsx`, `DiffScreen.tsx`)
- [x] Android header actions & `androidBackHeader` (`mono/[monoId].tsx`, `settings/models.tsx`, `mono-profile/[monoId]/habit.tsx`, `mono-profile/[monoId]/file.tsx`)
- [x] User-facing `"Mono(s)"` -> `"Pulse(s)"` branding (`WorkspacePicker.tsx`, `MonoMenu.tsx`, `notifications.ts`, `mono-profile/[monoId]/edit.tsx`, `mono-profile/[monoId]/projects.tsx`)

---

## A. Windows `.exe` — Desktop UI (`src/`), Rust/Tauri (`src-tauri/`, `crates/`), NSIS

### Critical / High

- [x] **A1. NSIS flattens `companion-dist/` -> installed Web Companion returns 404 blank screen**
  - **Where:** `src-tauri/tauri.companion.conf.json:1`
  - **Issue:** `{"bundle":{"resources":{"companion-dist/**/*":"companion-dist"}}}` flattens `_expo/static/js/web/entry-*.js` and `assets/*` into `$INSTDIR\companion-dist\`.
  - **Fix:** Map directory (`{"companion-dist/": "companion-dist/"}` or `["companion-dist"]`) so subdirectories are preserved in NSIS.

- [x] **A2. Top-right toasts overlap Windows `WindowControls` + `ApprovalToasts`/`WorktreeHookStatusBanner` collide**
  - **Where:** `src/app/App.tsx:15659-15709`, `src/features/reminders/ui/ReminderNotices.tsx:77-78`
  - **Issue:** Toasts start at `top: 12px, right: 12px` (`LAYER.toast = 100`), blocking Minimize/Maximize/Close (`top: 0..40, right: 0..120`). `ApprovalToasts` and `WorktreeHookStatusBanner` also receive the same `topOffset` (missing `approvalToastsHeight`).
  - **Fix:** On non-Mac (Windows), start base top offset below the 40px titlebar (e.g., `48` or `52`), and add `approvalToastsHeight` to `WorktreeHookStatusBanner`'s `topOffset`.

- [x] **A3. Windows `WindowControls` vanish in Focused (`inset`) layout when viewing a Pulse**
  - **Where:** `src/app/App.tsx:14624`, `src/app/App.tsx:14847`
  - **Issue:** `windowControls={monoCovers && !IS_MAC ? ...}` and `hideWindowControls={monoCovers && monoOverviewOpen && !!monoOverviewPanel}` omit `&& !insetLayout`.
  - **Fix:** Guard both conditions with `&& !insetLayout`.

- [x] **A4. Auto-Updater Dialog state machine bugs**
  - **Where:** `src/app/shell/UpdateDialog.tsx:56, 262-322`, `src/app/model/updater.ts:320-324, 511-520, 570-580`
  - **Issues:**
    1. Failed check (`phase: "error"`, `pendingUpdate === null`) shows `"Retry Download"` -> calls `stagePendingUpdate()` -> resets to `"idle"` -> displays `"Up to date"`.
    2. While `isChecking` is true, `isCurrent` becomes false and shows `"Later"` + disabled `"Download Update"` instead of `"Checking…"`.
    3. `updater.ts:516` pops native `message()` modal on top of an already-open `UpdateDialog`.
  - **Fix:** Show `"Retry Check"` when no `availableVersion`/`pendingUpdate`, `"Retry Install"` when staged install fails, `"Checking…"` during `isChecking`, and guard native `message()` with `dialogOpenListeners.size === 0`.

- [x] **A5. Windows Alt `MenuBar` interaction & visibility bugs**
  - **Where:** `src/app/shell/MenuBar.tsx:100-112, 134-137, 446-482`, `src/app/App.tsx:15106-15174`
  - **Issue:** Toggle-clicking an active top-level menu closes and re-opens it; click-outside/`Escape` never dismisses `open`; `<MenuBar>` is hidden on Settings/Inbox/Notes/Search/Automations screens and placed inside `.inset-card` below `TitleBar` in `insetLayout`.
  - **Fix:** Fix toggle/outside-click/`Escape` dismissal and mount `<MenuBar>` consistently across all views and layouts.

- [x] **A6. Tauri `harness_spawn` & `exec_output` don't unwrap Windows npm `.cmd`/`.bat` shims**
  - **Where:** `src-tauri/src/harness.rs:989, 1599, 2811, 2907, 2970`
  - **Issue:** Spawns `.cmd` directly via `Command::new` instead of unwrapping to `node.exe <entry.js>` like `crates/monocode-core/src/provider.rs:262-313`.
  - **Fix:** Reuse the `.cmd`/`.bat` -> `node.exe <entry.js>` unwrapping helper.

- [x] **A7. Windows Voice Dictation drops error messages & leaks orphan `powershell.exe`**
  - **Where:** `src-tauri/src/voice_dictation.rs:86, 136, 186-193, 211-220`
  - **Issue:** Emits `{"type":"error","text":"..."}` while parser reads `val.get("message")`. Uses raw `cmd.spawn()` instead of `crate::windows::spawn_managed(&mut cmd)`.
  - **Fix:** Align JSON error key (`text` / `message`) and spawn via `spawn_managed`.

- [x] **A8. Binary ships as `monocode.exe` & lowercase `"pulsecode"` publisher**
  - **Where:** `src-tauri/Cargo.toml:2`, `src-tauri/tauri.conf.json:3-5`
  - **Fix:** Set `mainBinaryName` (or bin name) to `PulseCode` / `pulsecode` and `bundle.publisher: "PulseCode"`.

### Medium / Polish

- [x] **A9. `web_companion_url()` LAN QR picks WAN IP or Windows APIPA `169.254.x.x` + inaccurate `relayConnected`**
  - **Where:** `src-tauri/src/mobile_access.rs:186-214, 239, 341-360`, `crates/monocode-daemon/src/relay_client.rs:438-451`
  - **Issue:** Prepends `router_address`/`remote_address` before LAN IPv4s, doesn't filter `Ipv4Addr::is_link_local()`, and sets `relayConnected: inner.relay_pairing_uri.is_some()` instead of checking actual relay `connected` atomic.
  - **Fix:** Prefer non-link-local LAN IPv4s first and read real relay `connected` state.

- [x] **A10. Cursor CLI `agent` detection fails on Windows**
  - **Where:** `src-tauri/src/harness.rs:2157-2178, 3012-3028`, `crates/monocode-core/src/provider/discovery.rs:11-20`
  - **Issue:** Requires `fs::read_link`, which fails on Windows `.cmd`/`.bat` regular files.
  - **Fix:** Handle non-symlink `.cmd`/`.bat` shims on Windows.

- [x] **A11. Modal clipping, missing close button, and native occlusion**
  - **Where:**
    - `src/features/mobile/ui/PairPhoneDialog.tsx:88-95, 144` (`hideClose` with no Close button + hardcoded `size-96` clips on narrow windows)
    - `src/features/source-control/ui/WorktreeHookTrustDialog.tsx:22-27` & `CreateWorktreeDialog.tsx:75-81` (missing `fitViewport`)
    - `src/features/connections/ui/AddRemoteProjectDialog.tsx:49-58, 109-125` & `src/features/projects/ui/RemoveProjectDialog.tsx:47-59` (missing `useReportNativeOverlayOcclusion(true)`; `AddRemoteProjectDialog` capture-phase `Escape` ignores `[data-dialog-popover]`)

- [x] **A12. Raw RFC 3339 date in `UpdateDialog` & broken `0.1.8` markdown**
  - **Where:** `src/app/model/releaseNotes.ts:96-102, 331-337`
  - **Issue:** Date formatter rejects `YYYY-MM-DDTHH:mm:ssZ` timestamps; inline code sanitizer strips `` `GET /api/latest` `` because `inner.includes("/")`.

- [x] **A13. Remaining user-facing `"Mono"` / `"Monos"` / `"monocode"` strings & host path leaks**
  - **Frontend (`src/`):** `SearchableProjectPicker.tsx:408, 447`, `AgentTranscript.tsx:4799`, `FloatingMonoChat.tsx:308`, `MonoSidebar.tsx:60`, `monoFiles.ts:341, 348, 350`, `App.tsx:5446, 9591, 9600, 9608, 9647, 9652`, `floatingMono.ts:125, 163`, `monoHabits.ts:231`, `mobileMono.ts:52, 60, 155, 186, 196`, `mobileWorkspace.ts:290`, `codex.ts:720`, `codexStore.ts:147, 189`, `agentApp.ts:287, 333, 539, 626, 754, 771, 867, 989`.
  - **Rust/Daemon:** `mobile_access.rs:314`, `remote.rs:241`, `remote_ssh.rs:404-415, 434`, `remote_bootstrap.{ps1,sh}`, `mono_chat.rs`, `codex_mono_store.rs`, `harness.rs:1016`, `mono.rs:198`, `mono_transcript.rs:425`, `control_cli.rs`, `crates/monocode-core/src/mono.rs:154, 442`, `checkpoint.rs`, `pi_usage.rs:218`, `notifications.rs:459`.
  - **Host local path leaks:**
    - `crates/monocode-daemon/src/companion_router.rs:141-146, 224-233` exposes `distDir` to remote clients.
    - `src-tauri/src/daemon.rs:157-164` embeds `option_env!("CARGO_MANIFEST_DIR")` into release `.exe` (gate with `#[cfg(debug_assertions)]`).
  - **Minor desktop polish:**
    - `src/app/model/updater.ts:48-49, 135-139` (scrub `githubusercontent.com` & `Xenonesis`)
    - `src/app/shell/UpdateDialog.tsx:250` & `SettingsView.tsx:2094` (dynamic auto-download copy)
    - `MobileSettings.tsx:67-84` (clear `error` on successful poll)
    - `SearchView.tsx:398-413` (`data-tauri-drag-region="false"` on `<label>`)

---

## B. Android `.apk` & Web Companion (`mobile/`)

### Critical / High

- [x] **B1. Android `AdaptiveBottomSheet` missing keyboard avoidance & bottom safe-area inset**
  - **Where:** `mobile/src/ui/AdaptiveBottomSheet.tsx:25-54` + `CommitSheet.tsx`, `PairingLinkSheet.tsx`, `PulsesSheet.tsx`, `SessionActionDialogs.tsx:220`
  - **Issue:** Soft keyboard covers inputs/CTA buttons inside `<Modal>` and edge-to-edge nav bar clips bottom buttons.
  - **Fix:** Add `KeyboardAvoidingView` and bottom safe-area inset padding.

- [x] **B2. Android APK updater retains partial failed downloads >= 1 MB**
  - **Where:** `mobile/src/features/updates/installer.ts:119-132, 179-187`
  - **Issue:** `catch` block only deletes when size `< MIN_VALID_APK_BYTES` (1 MB).
  - **Fix:** Download to `.part` temp file and rename on success, or always delete destination on error/cancel.

- [x] **B3. Android `versionCode` drift (`7` vs `8`)**
  - **Where:** `mobile/app.json:24` (`7`), `mobile/android/app/build.gradle:95` (`8`)
  - **Fix:** Sync both and ensure `scripts/bump-version.mjs` keeps them in lockstep.

- [x] **B4. Web Companion black bars (`MaskedView.web.js` drops children)**
  - **Where:** `mobile/src/ui/GradualBlur.tsx:37`, `mobile/src/ui/Ticker.tsx:234-268`
  - **Fix:** Change `Platform.OS === "android"` to `Platform.OS !== "ios"` in `GradualBlur.tsx` and bypass `MaskedView` on web in `Ticker.tsx`.

- [x] **B5. Web Companion `WorkspaceMenu` is dead (`null`)**
  - **Where:** `mobile/src/features/workspace/WorkspaceMenu.tsx:69-350`
  - **Issue:** Resolves to SwiftUI fallback on web.
  - **Fix:** Unify with `WorkspaceMenu.android.tsx` (`ChoiceMenu`) for `Platform.OS !== "ios"`.

- [x] **B6. Web Companion raw route names in headers & transparent-header content overlap**
  - **Where:**
    - `mobile/src/ui/AndroidHeader.tsx:9-10` (returns `{}` on web, leaving `ProjectScreen.tsx:454-459` & `mono/[monoId].tsx:259-265` with raw route paths)
    - `SessionToolbar.tsx:65` (checks `=== "android"` instead of `!== "ios"`)
    - `SettingsUI.tsx:39`, `mono-new.tsx:41`, `DiffScreen.tsx:30`, `WorkspacePicker.tsx:52`, `CodeView.tsx:131`, `DocumentScreen.tsx:46`, `FileScreen.tsx:55`, `MonoHome.tsx:62` (gate `useHeaderHeight()` padding on `Platform.OS === "android"` instead of `Platform.OS !== "ios"`).

### Medium / Polish

- [x] **B7. 9 direct `Alert.alert(...)` calls no-op on Web Companion**
  - **Where:** `edit.tsx:49`, `file.tsx:87, 113`, `projects.tsx:29`, `subsessions.tsx:31`, `ChangesView.tsx:129`, `sessionChoice.ts:49`, `LaunchedSessionCard.tsx:28`, `LiveSessions.tsx:237`, `MonoCards.tsx:28`
  - **Fix:** Replace with `showAlert` from `mobile/src/ui/alert.ts`.

- [x] **B8. 3 remaining user-facing `"Mono(s)"` strings**
  - **Where:** `mobile/src/app/index.tsx:49`, `mobile/src/app/settings/appearance.tsx:241`, `mobile/src/features/workspace/WorkspaceSidebar.tsx:73, 78`

- [x] **B9. Unhandled `Linking.openURL` rejections**
  - **Where:** `mobile/src/features/updates/updateStore.ts:335, 364, 455`, `mobile/src/features/updates/AppUpdateModal.tsx:365`

- [x] **B10. APK manifest cleanup**
  - **Where:** `mobile/android/app/src/main/AndroidManifest.xml:10` (debug-only `SYSTEM_ALERT_WINDOW` permission) and `:37` (legacy `exp+monocode-mobile` scheme; `mobile/app.json:4` slug).

- [x] **B11. Rename modals `KeyboardAvoidingView` + Web Settings footer**
  - **Where:** `SessionToolbar.tsx:257-301`, `SessionActionDialogs.tsx:31-79`, `mobile/src/app/settings/index.tsx:337` (show `"Web Companion"` on web).

---

## C. Website, Changelogs & Release / Push Gate (`website/`, `CHANGELOG.md`, `scripts/`)

### Critical / High

- [x] **C1. `publish-release.mjs` regex empties all GitHub release notes (live bug on `v0.1.8`)**
  - **Where:** `scripts/publish-release.mjs:29`
  - **Issue:** Uses `(?=^## \\[|$)` with `"m"` flag (`$` matches first EOL -> empty match -> fallback `"PulseCode vX.Y.Z release"`).
  - **Fix:** Use `(?![\s\S])` (matching `push-gate.mjs:78`), sanitize notes, and update notes when reusing a draft.

- [x] **C2. `CHANGELOG.md:108-1680` retains 1,570 lines of legacy upstream MonoCode history**
  - **Where:** `CHANGELOG.md:108-1680`
  - **Issue:** Causes duplicate version headings (`0.1.1`–`0.1.8`), bypasses `push-gate` for `0.1.10+`, and leaks 48 `MonoCode` / 109 `Mono` / 307 PRs / `@handles` into the shipped desktop JS bundle (`releaseNotes.ts:1` `?raw` import).
  - **Fix:** Trim `CHANGELOG.md` to PulseCode releases (`0.1.1+`) only.

- [x] **C3. Closed-source privacy & private-repo download/updater readiness**
  - **Where:** `website/src/lib/release.ts:27-71, 125-128`, `website/src/app/api/download/route.ts:22-56`, `src-tauri/tauri.conf.json:76`, `scripts/push-gate.mjs:110-124`
  - **Issue:**
    - `302` to `release-assets.githubusercontent.com/.../1446056535/...` leaks numeric GitHub repo ID; missing `Authorization: Bearer ${GITHUB_TOKEN}` on GitHub API asset endpoint (`api.github.com/repos/.../releases/assets/{id}` with `Accept: application/octet-stream`) means making repo private breaks website & Android downloads.
    - Desktop updater (`tauri.conf.json:76`) points directly to `github.com/Xenonesis/monocode/releases/latest/download/latest.json` (can be proxied via `/api/updater/latest.json` on `https://pulsecode-one.vercel.app` if aligned with `push-gate.mjs`).

- [x] **C4. Website mobile navbar overflow (<384px) & missing `aria-label` on Download icon**
  - **Where:** `website/src/components/Navbar.tsx:34-94`

- [x] **C5. Release script & push-gate hardening**
  - **Where:** `scripts/bump-version.mjs:81-110`, `scripts/push-gate.mjs`, `AGENTS.md`
  - **Fixes:**
    - Guard `existsSync("mobile/android/app/build.gradle")`, sync `versionCode` to `Math.max(appJson, gradle) + 1`, don't skip `build.gradle` when `app.json` already matches.
    - Check `versionCode` parity between `app.json` and `build.gradle` in `push-gate.mjs`.
    - Run privacy/branding checks on `main` push too across `website/src/`.
    - Require non-empty `pub_date`/`notes` in `latest.json`.
    - Include `scripts/android-release-key.test.mjs` in gate tests.

### Medium / Polish

- [x] **C6. Legacy `monocode-daemon`/`monocode-host` & source-build instructions on website**
  - **Where:** `website/src/app/docs/page.tsx:26-88, 113, 126`, `website/src/components/BentoShowcase.tsx:41-55`, `website/src/components/DownloadSelector.tsx:29-61`

- [x] **C7. Website changelog page fixes**
  - **Where:** `website/src/app/changelog/page.tsx:28, 50-59, 225`
  - **Fix:** Fix `v0.1.7` download links (currently point to latest `v0.1.8`), remove internal dev wording (`"release-key tooling, Play Store listing draft"`), remove `target="_blank"` on internal `/api/download` links.

- [x] **C8. Missing `robots.ts` and `sitemap.ts` (404)**
  - **Where:** Add `website/src/app/robots.ts` and `website/src/app/sitemap.ts`.

- [x] **C9. `SiteLoader` blocks LCP for 2.4s & ignores `prefers-reduced-motion`**
  - **Where:** `website/src/components/SiteLoader.tsx:14, 48-55`, `website/src/app/globals.css:334-347`

- [x] **C10. Website API & hero polish**
  - **Where:** `website/src/lib/release.ts:163-166` (harden `sanitizePublicNotes()`), `website/src/app/page.tsx:81-87` (disable unavailable Android hero CTA), `website/src/app/api/latest/route.ts:33-44` (omit version/downloadUrl when `available: false`).
