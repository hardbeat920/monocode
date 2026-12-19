# In-App Auto-Updater & Android Companion QR Implementation Plan

> **For agentic workers:** Implement task-by-task following TDD where applicable. Every step lists exact files, APIs, edge cases, and verification commands.

**Goal:** Upgrade PulseCode's desktop `.exe` auto-update flow so updates check automatically on startup, periodically, and on window focus; silently download and verify in the background (`update.download()`); sync state across Sidebar, Settings, and Menu; persist workspace state safely before restarting; and show a rich in-app `UpdateDialog` with release notes and a scannable Android Companion `.apk` QR code (plus always-accurate Android QR support in Mobile Settings and automated CI release manifests).

**Architecture:** Centralize updater state into a reactive store (`src/app/model/updater.ts`) backed by `useSyncExternalStore`; separate Tauri's `update.download()` from `update.install()` so running AI/Pulse sessions are never killed mid-turn; wire `appLifecycle.ts` pre-install flush/persistence before Windows NSIS `install()` exits; render a unified `UpdateDialog` (`Modal` + `AgentMarkdown` + `qrcode`) instead of OS `ask()` dialogs; expose a tiny `ureq`-backed `fetch_latest_android_manifest` Tauri command so `MobileSettings` shows verified APK QR codes even when desktop is already up to date; and sync `mobile/` versions + parallel Android CI builds + conditional `android` entries in `latest.json`.

**Tech Stack:** TypeScript, React 19, Vitest, Tauri 2 (`@tauri-apps/plugin-updater`, `tauri-plugin-updater`, `ureq`), `qrcode`, GitHub Actions.

**Design Spec:** `docs/superpowers/specs/2026-12-11-in-app-auto-updater-android-qr-design.md`

---

### Task 1: Rust Cached Android Manifest Command (`src-tauri/`)

**Files:**
- Create: `src-tauri/src/updater_manifest.rs`
- Modify: `src-tauri/src/lib.rs` (declare `mod updater_manifest;` and register `updater_manifest::fetch_latest_android_manifest` in `tauri::generate_handler![]`)

- [ ] **Step 1:** Create `src-tauri/src/updater_manifest.rs` with:
  - `AndroidManifestInfo` (`version: String`, `url: String`, `#[serde(rename_all = "camelCase")]`).
  - Pure parser `parse_android_manifest(raw_json: &str) -> Option<AndroidManifestInfo>` that strips an optional leading UTF-8 BOM (`\u{feff}`), parses `serde_json::Value`, extracts `android.url` (non-empty `http`/`https` string) and `android.version` (falling back to top-level `version`), returning `None` if missing or malformed.
  - Process-wide in-memory cache (`OnceLock<Mutex<Option<(Instant, Option<AndroidManifestInfo>)>>>`, 15-minute TTL) so opening Settings -> Mobile repeatedly avoids redundant GitHub fetches.
  - `#[tauri::command] pub async fn fetch_latest_android_manifest(app: tauri::AppHandle) -> Option<AndroidManifestInfo>`: reads the primary endpoint from `app.config().plugins.0.get("updater")` (`endpoints[0]`, defaulting to `https://github.com/Xenonesis/monocode/releases/latest/download/latest.json`), performs HTTP GET via `ureq` inside `tauri::async_runtime::spawn_blocking` with a short timeout, updates cache, and returns `Option<AndroidManifestInfo>` (silently returning `None` on network/parse error).
- [ ] **Step 2:** Add unit tests inside `src-tauri/src/updater_manifest.rs` verifying valid `latest.json` with `android`, BOM-prefixed JSON, missing `android`, and invalid/non-HTTP URL rejection.
- [ ] **Step 3:** Register `mod updater_manifest;` and add `updater_manifest::fetch_latest_android_manifest` to `tauri::generate_handler!` in `src-tauri/src/lib.rs`.
- [ ] **Verify:** `$env:CARGO_INCREMENTAL='0'; cargo test --manifest-path src-tauri/Cargo.toml updater_manifest`

---

### Task 2: Shared Reactive Updater Store, Background Polling & Pre-Install Quit Hook (`src/app/model/`)

**Files:**
- Modify: `src/app/model/updater.ts`
- Modify: `src/app/model/appLifecycle.ts`
- Modify: `src/app/model/updater.test.ts`
- Modify: `src/app/model/updaterConfig.test.ts`

- [ ] **Step 1:** Write failing unit tests in `src/app/model/updater.test.ts` for:
  - `subscribeUpdater` / `getUpdaterSnapshot` transitions across `"checking" -> "downloading" -> "ready"`.
  - Single-flight coalescing (concurrent checks invoke `check()` only once).
  - Auto-download enabled (`pulsecode.autoDownloadUpdates = "1"`, default) calls `update.download()` without calling `install()` or `relaunch()`; disabled stops at `"available"`.
  - Background download failure falls back silently to `"available"` (no `message()` dialog, no `"error"` phase).
  - Duplicate check returning the already-staged version preserves `"ready"`, skips re-downloading, and closes the duplicate `Update` resource (`close?.()`).
  - Parsing `android` (`{ version, url }`) from `update.rawJson.android` (ignoring invalid URLs / missing fields).
  - `installPendingUpdate()` when `"ready"` invokes registered pre-install persistence hook *before* `rememberInstalledUpdate()` -> `update.install()` -> `relaunch()`, plus backwards-compatible `downloadAndInstall()` fallback when `download`/`install` are absent.
- [ ] **Step 2:** Update `src/app/model/appLifecycle.ts`:
  - Export `prepareWorkspaceForUpdateInstall(): Promise<void>` (reusing `liveWorkspace.flush()` + `persistQuitState(...)` cleanly without setting `quitting` permanently if persistence throws, and safely no-oping if `liveWorkspace` is null).
  - Re-export/keep `hasInFlightSessions` accessible for `UpdateDialog`.
- [ ] **Step 3:** Refactor `src/app/model/updater.ts`:
  - Add `"ready"` to `UpdaterPhase`; extend `UpdaterSnapshot` with `notes?: string`, `pubDate?: string`, `android?: AndroidUpdateMetadata | null`.
  - Implement module store (`getUpdaterSnapshot`, `subscribeUpdater`, `useUpdaterSnapshot` via `useSyncExternalStore`) plus modal trigger bus (`subscribeUpdateDialogOpen`, `requestOpenUpdateDialog`).
  - Implement `loadAutoDownloadUpdates` / `saveAutoDownloadUpdates` using `readStorageFlag` / `writeStorageFlag` (`pulsecode.autoDownloadUpdates`, default `true`).
  - Implement `registerBeforeUpdateInstall(hook)` so `App.tsx` attaches `prepareWorkspaceForUpdateInstall` without introducing circular dependencies in tests.
  - Implement single-flight `runUpdateFlow`, `probeForUpdate`, `stagePendingUpdate`, `installPendingUpdate`, and `startUpdaterMonitor()` (startup check after 3s, 30-min `setInterval`, `focus`/`visibilitychange` check with 15-min cooldown, returning an unsubscribe/cleanup function).
- [ ] **Verify:** `npx vitest run src/app/model/updater.test.ts src/app/model/updaterConfig.test.ts`

---

### Task 3: In-App `UpdateDialog`, Sidebar Sync & Settings / Mobile Companion QR (`src/`)

**Files:**
- Create: `src/app/shell/UpdateDialog.tsx`
- Create: `src/app/shell/UpdateDialog.test.ts`
- Modify: `src/app/shell/SidebarUpdate.tsx`
- Modify: `src/app/shell/SidebarUpdate.test.ts`
- Modify: `src/app/shell/MenuBar.tsx`
- Modify: `src/app/App.tsx`
- Modify: `src/features/settings/ui/SettingsView.tsx`
- Modify: `src/features/mobile/ui/MobileSettings.tsx`

- [ ] **Step 1:** Update `src/app/shell/SidebarUpdate.test.ts` to assert `isSidebarUpdateActionable` includes `"ready"` (`["available", "downloading", "ready"]`), `"ready"` renders `"Restart to update <version>"`, and clicking `SidebarUpdate` opens the update dialog instead of immediately calling `installPendingUpdate` when an update dialog handler is wired (or triggers dialog/download cleanly).
- [ ] **Step 2:** Create `src/app/shell/UpdateDialog.tsx` using `Modal`, `AgentMarkdown`, `QRCode.toDataURL`, `useUpdaterSnapshot()`, and `hasInFlightSessions()`:
  - Left/main pane: status badge (`Ready to install`, `Downloading X%`, `Update available`, `Up to date`), version & formatted date, progress bar when downloading, release notes (`snapshot.notes` or `releaseNotesForVersion(version)?.markdown` fallback), inline busy-session warning if `hasInFlightSessions()` is true, inline error banner on failure, and **Restart & Update** / **Download Update** / **Later** buttons.
  - Right companion pane (rendered when `snapshot.android?.url` exists): high-contrast white-padded QR image, `Android Companion v{snapshot.android.version}`, Copy link button, and Open link action.
- [ ] **Step 3:** Add `src/app/shell/UpdateDialog.test.ts` verifying `"ready"`, `"downloading"`, `"available"`, `"error"` states and conditional rendering of the Android QR section.
- [ ] **Step 4:** Update `src/app/shell/SidebarUpdate.tsx`:
  - Replace local `useState` + mount `probeForUpdate()` effect in `SidebarUpdateFooter` with `useUpdaterSnapshot()`.
  - Add `"ready"` to `isSidebarUpdateActionable` and render `"Restart to update {availableVersion}"` / `"Downloading {progress}%"` / `"Update to {availableVersion}"`, opening `UpdateDialog` on click (`requestOpenUpdateDialog()`).
- [ ] **Step 5:** Wire `App.tsx` and `MenuBar.tsx`:
  - In `App.tsx`: mount `startUpdaterMonitor()`, register `prepareWorkspaceForUpdateInstall` with `registerBeforeUpdateInstall`, subscribe to `subscribeUpdateDialogOpen` to render `<UpdateDialog onClose={...} />`, and make `"check_for_updates"` call `runUpdateFlow(true)` (opening `UpdateDialog` automatically when an update is available/downloading/ready instead of OS `ask()`).
  - Ensure `MenuBar.tsx`'s `"check_for_updates"` invokes `runUpdateFlow(true)` cleanly (already calls `runUpdateFlow(true)`, which now opens `UpdateDialog`).
- [ ] **Step 6:** Update `SettingsView.tsx` (`UpdateRow`) and `MobileSettings.tsx`:
  - In `SettingsView.tsx`, subscribe `UpdateRow` to `useUpdaterSnapshot()`, add `"ready"` status text + `"Restart & update"` button (opening `UpdateDialog`), and add a toggle for `"Auto-download updates"`.
  - In `MobileSettings.tsx`, read `useUpdaterSnapshot().android` first, otherwise invoke `fetch_latest_android_manifest` once on mount to get `{ version, url }` (falling back safely to `https://github.com/Xenonesis/monocode/releases/latest`), and render a compact **"Android Companion APK (QR)"** card with scannable QR + Copy link.
- [ ] **Verify:** `.\node_modules\.bin\tsc.cmd --noEmit; npx vitest run src/app/shell/SidebarUpdate.test.ts src/app/shell/UpdateDialog.test.ts src/features/mobile/ui/MobileSettings.test.ts src/features/settings/ui/SettingsView.test.ts`

---

### Task 4: Version Sync & CI Multi-Platform Release Manifest (`scripts/` & `.github/workflows/`)

**Files:**
- Modify: `scripts/bump-version.mjs`
- Modify: `.github/workflows/windows-release.yml`

- [ ] **Step 1:** Extend `scripts/bump-version.mjs` to also update `mobile/package.json` (`"version"`) and `mobile/app.json` (`"version"` and increment numeric `"versionCode"` when bumping to a new version), preserving existing formatting/line endings.
- [ ] **Step 2:** Update `.github/workflows/windows-release.yml`:
  - Rename/split into `build-windows` (produces NSIS `.exe` + `.exe.sig` artifacts), `build-android` on `ubuntu-latest` (installs Android Rust targets, runs `npm run native:android`, `npx expo prebuild --platform android --no-install`, and `./gradlew assembleRelease` -> uploads `PulseCode-<version>-android.apk` artifact), and `publish-release` (`needs: [build-windows, build-android]`, runs whenever `build-windows` succeeds).
  - In `publish-release`, create/update the GitHub release, upload `.exe`, `.exe.sig`, and `.apk` (when present), inspect existing `.apk` release assets via `gh release view $tag --json assets`, and generate BOM-free UTF-8 `latest.json` (`[System.Text.UTF8Encoding]::new($false)`) adding `"android": { "version": ..., "url": ... }` **only if** an `.apk` asset exists on the release.
- [ ] **Verify:** Test `scripts/bump-version.mjs` dry/current version (`node scripts/bump-version.mjs 0.1.3` leaves git diff clean) and validate YAML syntax + full frontend/Rust test suites:
  - `.\node_modules\.bin\tsc.cmd --noEmit`
  - `npx vitest run src/app/model/updater.test.ts src/app/model/updaterConfig.test.ts src/app/shell/SidebarUpdate.test.ts src/app/shell/UpdateDialog.test.ts`
  - `$env:CARGO_INCREMENTAL='0'; cargo check --manifest-path src-tauri/Cargo.toml`
