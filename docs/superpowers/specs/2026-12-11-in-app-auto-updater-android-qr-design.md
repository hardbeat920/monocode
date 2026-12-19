# In-App Auto-Updater & Android Companion QR Experience Design

**Date:** 2026-12-11
**Status:** Ready for Approval (builder check completed; open decisions settled as recommended calls)
**Supersedes / Extends:** [2026-12-09-pulsecode-github-autoupdater-design.md](./2026-12-09-pulsecode-github-autoupdater-design.md)

## 1. Intent & Why
PulseCode's `.exe` auto-updater (`tauri-plugin-updater` against GitHub Releases `latest.json`) now detects, downloads, and verifies signed NSIS updates, but the in-app experience has four friction points:
1. Checks only run once when the sidebar mounts (`SidebarUpdateFooter`), so a long-running desktop session misses newly published releases.
2. When an update is found, it does not download ahead of time; clicking the sidebar button or confirming the native OS `ask("Install now?")` dialog downloads on the spot and immediately restarts the app, interrupting active coding agent or Pulse sessions.
3. `SidebarUpdateFooter` and `SettingsView` hold separate `useState<UpdaterSnapshot>` copies, so status, progress, and pending updates fall out of sync.
4. Android Companion `.apk` releases exist alongside desktop releases (`PulseCode-<version>-android.apk`), but desktop users have no in-app QR code to scan and update their phone when a new version lands.

## 2. Goals, Non-Goals & Anti-Goals
- **Goals:**
  - Automatically check for updates on launch, periodically while the app runs in the background, and on window focus (with cooldown).
  - Automatically download and verify new desktop installers in the background (`update.download()`) without restarting or interrupting active sessions, then clearly offer **Restart & Update** when ready.
  - Unify updater state across Sidebar, Settings, App Menu, and a dedicated in-app **Update Modal** (`Modal` + `AgentMarkdown` + `QRCode`) instead of native OS `ask()` dialogs for available updates.
  - Surface a scannable **Android Companion APK QR code** directly inside the Update Modal (and keep it accessible in Mobile Settings) whenever the release manifest includes Android APK metadata.
  - Provide a persisted **Auto-download updates** setting (enabled by default).
- **Non-Goals:**
  - Building a custom Rust daemon LAN HTTP APK cache or changing the mobile companion network protocol to report installed APK versions to the desktop.
  - Replacing Windows NSIS with a non-NSIS installer or attempting hot-swapping `.exe` binaries without restarting.
- **Anti-Goals:**
  - Never auto-restart the desktop app while the user hasn't explicitly clicked **Restart & Update** (or triggered install manually), because running agent/Pulse turns would be killed.
  - Never pop blocking error modals for failed background update checks or failed silent downloads (e.g., offline laptops).
  - Never commit private signing keys or bypass Tauri's Minisign signature verification (`tauri-plugin-updater` enforces signature verification inside `download()`).

## 3. Constraints & Codebase Grounding
- **Tauri Updater API (`@tauri-apps/plugin-updater` v2 / `tauri-plugin-updater` 2.13.0):**
  - Exposes separate `update.download(onEvent)` and `update.install()` methods on `Update`, in addition to `downloadAndInstall(onEvent)`.
  - Verified in `tauri-plugin-updater-2.13.0/src/updater.rs`: `Update::install_inner` extracts and launches the NSIS installer with `/UPDATE` and immediately exits the desktop process (`std::process::exit(0)`), which then relaunches PulseCode. Therefore `download()` stages safely in the background without closing the app, whereas `install()` must only run on explicit user action.
  - Verified in `tauri-plugin-updater-2.13.0/src/updater.rs` & `commands.rs`: `RemoteRelease` / `RemoteReleaseInner` deserialize `latest.json` without `deny_unknown_fields` and pass the entire JSON object through as `update.rawJson` on the frontend. Adding a top-level `android` object to `latest.json` is safe and readable directly without extra HTTP fetches in the happy path.
- **Existing UI & Storage Primitives:**
  - `src/shared/ui/Modal.tsx`, `src/features/sessions/ui/AgentMarkdown.tsx`, and `qrcode` (`QRCode.toDataURL` used in `PairPhoneDialog.tsx` and `MobileSettings.tsx`) are already installed and bundled.
  - Boolean settings flags live in `src/features/settings/model/storageFlags.ts` (`readStorageFlag` / `writeStorageFlag` under `pulsecode.*` keys).
  - `src/app/model/updateNotice.ts` (`rememberInstalledUpdate` / `consumeInstalledUpdate`) and `UpdateRailCard.tsx` + `WhatsNewDialog.tsx` already handle post-restart "What's new" notices.
  - Linux `.deb` / `.rpm` package-managed installs must continue to return early with `packageManagedInstall()` guidance without self-installing.

## 4. Approaches Considered
1. **Approach A (Selected) — Shared Store + Silent Background `download()` + In-App Update Modal with Android QR:**
   - Centralize updater state in `src/app/model/updater.ts`, automatically pre-download via `update.download()`, replace OS `ask()` confirmation with an in-app `UpdateDialog` showing release notes + Restart button + Android APK QR code (via `latest.json` `android` metadata).
   - *Trade-off:* Zero session interruption, cohesive UI, minimal backend/CI risk; requires clicking **Restart & Update** to execute the NSIS installer.
2. **Approach B — Minimal Background Download Only:**
   - Add background `update.download()` and keep existing sidebar button + OS `ask()` popups, placing Android QR only inside `MobileSettings` / `UpdateRailCard`.
   - *Trade-off:* Faster to build, but misses in-context release notes and makes Android APK updates hard to discover.
3. **Approach C — Full Companion Sync & Local LAN APK Server:**
   - Extend Rust daemon + mobile handshake to report each paired phone's APK version and cache/serve `.apk` files over LAN HTTP.
   - *Trade-off:* Touches Rust daemon, mobile app protocol, and Windows firewall/LAN issues; disproportionate complexity for delivering update QR codes.

## 5. Architecture & Detailed Design

### 5.1 Shared Reactive Updater Store (`src/app/model/updater.ts`)
Convert the module-scoped singleton variables into a reactive store so `SidebarUpdateFooter`, `SettingsView`, `MenuBar` / `App.tsx`, and `UpdateDialog` stay synchronized:

- **Phases (`UpdaterPhase`):**
  `"idle" | "checking" | "current" | "available" | "downloading" | "ready" | "error"`
  - `"ready"` means `update.download()` succeeded and signature verification passed; the update is staged in memory/temp and waiting for `update.install()`.
- **Snapshot (`UpdaterSnapshot`):**
  - `phase`, `currentVersion`, `availableVersion`, `progress?: number`, `error?: string`, `packageManaged?: PackageManagedInstall`
  - `notes?: string` (trimmed `update.body`)
  - `pubDate?: string` (from `update.date`)
  - `android?: AndroidUpdateMetadata | null`, where:
    ```ts
    export type AndroidUpdateMetadata = {
      version: string;
      url: string;
    };
    ```
  - Extracted defensively from `update.rawJson?.android` (requiring non-empty string `url`, defaulting `version` to `update.version` if omitted).
- **Subscription API:**
  - `getUpdaterSnapshot()`, `subscribeUpdater(listener)` -> unsubscribe, and React hook `useUpdaterSnapshot()` (using `useSyncExternalStore`).
- **Auto-Download Preference (`src/features/settings/model/storageFlags.ts` or `updater.ts`):**
  - Key: `pulsecode.autoDownloadUpdates` (default `true`).
  - Helper functions: `loadAutoDownloadUpdates(): boolean`, `saveAutoDownloadUpdates(enabled: boolean): void`.

### 5.2 Background Lifecycle, Coalescing & Staged Download Flow
1. **Single-Flight Concurrency & Idempotency:**
   - Maintain in-flight promises for `checkInFlight` and `downloadInFlight`. Overlapping checks (e.g., startup + manual click + focus) join the active promise instead of issuing duplicate requests.
   - Track `stagedVersion: string | null` for the currently downloaded `Update`. If a subsequent background check resolves the *same* `version` as `stagedVersion` while already `"ready"`, close the newly returned duplicate `Update` resource (`next.close?.()`) and preserve `"ready"` without re-downloading.
   - If a *newer* version (`> stagedVersion`) is returned while `"ready"`, dispose the older `pendingUpdate` (`close?.()`) before switching to the new `Update`.
2. **Automatic Polling Coordinator (mounted once at app shell root, e.g. `App.tsx`):**
   - Runs an initial background check on startup (short non-blocking delay after mount, or immediately on mount alongside removing the duplicate mount `useEffect` from `SidebarUpdateFooter` so Sidebar becomes a pure subscriber).
   - Schedules a background interval every 30 minutes (`1_800_000 ms`) while open.
   - Listens to `window` `focus` and `document` `visibilitychange` (when visible): triggers a background check only if at least 15 minutes (`900_000 ms`) elapsed since the last check attempt.
   - Skips automatic polling cleanly on package-managed `.deb`/`.rpm` installs and unconfigured endpoints.
3. **Auto-Download Execution (`stagePendingUpdate`):**
   - When an update is discovered in automatic or manual mode and `loadAutoDownloadUpdates()` is `true` (and `typeof update.download === "function"`):
     - Immediately enter `"downloading"` and call `await update.download(...)`, updating `progress` (`0–100`) in the shared snapshot.
     - On success -> transition to `"ready"` and call `announceUpdateAvailable(update.version)` (if not already announced for that version).
     - On failure during an *automatic* background download -> return silently to `"available"` (not `"error"`), preserving the manual **Download** action without showing an error popup.
   - If `loadAutoDownloadUpdates()` is `false` -> stop at `"available"` and announce once.
4. **Safe Quit Persistence & Install Execution (`installPendingUpdate` + `appLifecycle.ts` — *Our Call*):**
   - Because `update.install()` on Windows launches NSIS `/UPDATE` and immediately calls `std::process::exit(0)`, bypassing the normal `CloseRequested` / `handleQuitRequested` flow would drop `persistQuitState()` (unsaved `workspaceSnapshot` and interrupted turn markers).
   - **Call:** Wire an optional pre-install persistence hook from `App.tsx` / `appLifecycle.ts` into `installPendingUpdate()`:
     - When `hasInFlightSessions()` is true, `UpdateDialog` shows a clear inline warning banner (`"An active AI session is running — Restart & Update will interrupt it."`) while keeping **"Restart & Update"** and **"Later"** explicit so there is no surprise process exit.
     - On explicit **Restart & Update** / manual **Install**:
       - If not yet downloaded (`phase === "available"` or `"error"`, or test mock lacking split `download`/`install`), first download with progress (`download()` + `install()`, or `downloadAndInstall()` fallback).
       - Run the registered pre-install persistence callback (flushing `liveWorkspace` + calling `persistQuitState(...)`) *before* calling `rememberInstalledUpdate(update.version)` -> `update.install()` (or `downloadAndInstall`) -> `relaunch()` (preserving backward compatibility when no lifecycle hook is registered in unit tests).
       - If download or install throws during explicit user action, transition to `"error"` without calling `rememberInstalledUpdate` or `relaunch`.

### 5.3 In-App Update UI (`UpdateDialog`, `SidebarUpdate`, `SettingsView`, `MobileSettings`)
1. **`UpdateDialog` (`src/app/shell/UpdateDialog.tsx`):**
   - Rendered via `Modal` (`size={snapshot.android ? "lg" : "md"}`) from `App.tsx`, controlled by `updateDialogOpen` state (opened via custom store event / callback from Menu `check_for_updates`, `SidebarUpdate`, or Settings).
   - **Layout:**
     - **Desktop Update Column:**
       - Status pill: e.g. `Ready to install`, `Downloading 64%`, `Update available`, or `Up to date`.
       - Heading: `PulseCode v{availableVersion}` (with `Current: v{currentVersion}` and optional formatted `pubDate`).
       - Progress bar while `phase === "downloading"`.
       - Release notes body rendered with `AgentMarkdown` (`snapshot.notes`, or bundled changelog fallback via `releaseNotesForVersion(availableVersion)` if present, or concise default text).
       - Inline error banner if `phase === "error"` with a **Retry** button.
       - Footer actions:
         - `"ready"` -> Primary button **"Restart & Update"** + Secondary **"Later"**
         - `"available"` / `"error"` -> Primary button **"Download Update"** + Secondary **"Later"**
         - `"downloading"` -> Disabled button **"Downloading X%…"** + **"Hide"** (lets download continue in background)
     - **Android Companion QR Column (shown when `snapshot.android?.url` is present):**
       - Generated asynchronously via `QRCode.toDataURL(snapshot.android.url, { width: 512, margin: 2, errorCorrectionLevel: "M" })` (remembering dark/light crisp contrast frame, white quiet zone around QR so phone cameras scan reliably in dark mode).
       - Shows `Android Companion v{snapshot.android.version}`, short scan instruction (`"Scan with your phone camera to download the latest APK"`), a **Copy APK link** button, and an **Open link** fallback.
   - Manual `runUpdateFlow(true)` behavior:
     - When an update exists (`"available"`, `"downloading"`, `"ready"`), opens `UpdateDialog` instead of calling OS `ask()`.
     - Package-managed Linux (`deb`/`rpm`), unconfigured endpoints, and target-missing cases keep their existing informational guidance.
     - Already on latest (`"current"`): Settings updates inline description (`"You're on the latest version."`); Menu bar manual trigger still informs the user cleanly (via `UpdateDialog` `"current"` view or existing `message()` — keeping `UpdateDialog` usable for manual check status avoids OS popups altogether if `onOpenUpdateDialog()` is wired).

2. **`SidebarUpdateFooter` & `SidebarUpdate` (`src/app/shell/SidebarUpdate.tsx`):**
   - Consumes `useUpdaterSnapshot()` instead of running an independent mount probe.
   - `isSidebarUpdateActionable(snapshot)` returns `true` for `"available"`, `"downloading"`, and `"ready"`.
   - Button text & behavior:
     - `"ready"` -> `Restart to update {availableVersion}` (accent highlight; clicking opens `UpdateDialog` so user sees release notes + Android QR and confirms restart without accidentally killing an active turn on a stray sidebar click).
     - `"downloading"` -> `Downloading {progress}%` (clicking opens `UpdateDialog` to monitor or scan Android QR while desktop downloads).
     - `"available"` -> `Update to {availableVersion}` (clicking starts download if needed and opens `UpdateDialog`).

3. **`SettingsView` (`General` Update row + `MobileSettings`):**
   - `UpdateRow` subscribes to `useUpdaterSnapshot()`.
   - Status copy covers `"ready"` (`Version X.Y.Z is downloaded and ready to install.`), `"downloading"`, `"available"`, `"checking"`, `"current"`, `"error"`, and adds a toggle row/control for **"Automatically download updates in the background"**.
   - Action button changes by phase: `"ready"` -> **"Restart & update"** (opens `UpdateDialog` or installs), `"available"` -> **"Download"**, otherwise **"Check for updates"**.
   - `MobileSettings.tsx` Companion APK QR (*Our Call*):
     - Because `tauri-plugin-updater` `check()` returns `null` when desktop is already on the latest version, and `tauri.conf.json` CSP (`connect-src`) blocks direct webview `fetch()` to GitHub, add a tiny Rust command (`fetch_latest_android_manifest` using the existing `ureq` crate in `src-tauri/Cargo.toml`) that reads `latest.json` from the configured updater endpoint (cached in memory for the session, ignoring errors silently).
     - When `snapshot.android?.url` or `fetch_latest_android_manifest` returns a verified `android` entry, `MobileSettings.tsx` displays a compact **"Get Android APK (QR)"** card with the direct `.apk` download QR code and version. If unavailable or offline, it falls back to a QR/link for `https://github.com/Xenonesis/monocode/releases/latest` (never fabricating a versioned `.apk` URL that could 404).

### 5.4 Release Manifest (`latest.json`), Version Sync & CI Workflows (*Our Call*)
- **Authoritative Version Sync (`scripts/bump-version.mjs`):**
  - Extend `scripts/bump-version.mjs` so `npm run set-version -- <X.Y.Z>` also updates `mobile/app.json` (`expo.version` and increments `expo.android.versionCode`) and `mobile/package.json` (`version`), keeping desktop and Android releases locked to the same version.
- **CI Build & Manifest Publishing (`.github/workflows/windows-release.yml`):**
  - Keep `build-windows` (Windows NSIS + `.sig`) and add a parallel `build-android` job on `ubuntu-latest` (cross-compiling `libmonocode_mobile_link.so` via `npm run native:android` + `npx expo prebuild --platform android --no-install` + `./gradlew assembleRelease` using the repo's existing release signing config -> outputs `PulseCode-<version>-android.apk`).
  - Add a final `publish-release` job (`needs: [build-windows, build-android]`, runs whenever `build-windows` succeeds even if `build-android` fails so desktop auto-updates are never blocked):
    1. Creates/updates the GitHub Release and uploads `.exe`, `.exe.sig`, and (if produced) `PulseCode-<version>-android.apk`.
    2. Inspects the release assets (or freshly uploaded APK) and generates BOM-free UTF-8 `latest.json` via `[System.IO.File]::WriteAllText(..., [System.Text.UTF8Encoding]::new($false))`, including the optional top-level `android` object **only when** an `.apk` asset actually exists on the release:
       ```json
       {
         "version": "0.1.4",
         "notes": "PulseCode 0.1.4 ...",
         "pub_date": "2026-12-11T14:00:00Z",
         "platforms": {
           "windows-x86_64": {
             "signature": "...",
             "url": "https://github.com/.../PulseCode_0.1.4_x64-setup.exe"
           }
         },
         "android": {
           "version": "0.1.4",
           "url": "https://github.com/.../PulseCode-0.1.4-android.apk"
         }
       }
       ```
    3. Support `workflow_dispatch` so re-running the workflow after a manual local `.apk` upload also refreshes `latest.json` cleanly.
  - Verified in `tauri-plugin-updater` 2.13.0 (`RemoteRelease` / `RemoteReleaseInner`): serde has no `deny_unknown_fields`, and `UpdateMetadata.raw_json` exposes the full JSON object via `update.rawJson` on the frontend.

## 6. Verification & Testing Strategy
- **Unit tests (`vitest`):**
  - `src/app/model/updater.test.ts`: test shared snapshot subscriptions, single-flight coalescing, startup/interval/focus cooldown checks, `autoDownloadUpdates` enabled vs disabled, silent background download transition `"available" -> "downloading" -> "ready"`, silent fallback to `"available"` on background download failure, duplicate-version `"ready"` preservation, `android` metadata parsing from `rawJson`, and `installPendingUpdate` split (`install()` + `rememberInstalledUpdate()` + `relaunch()`) plus `downloadAndInstall()` fallback.
  - `src/app/shell/SidebarUpdate.test.ts`: update `isSidebarUpdateActionable` expectations for `["available", "downloading", "ready"]` and test `"ready"` rendering (`Restart to update ...`).
  - `src/app/shell/UpdateDialog.test.ts`: test `"ready"`, `"downloading"`, `"available"`, `"error"` renders, presence/absence of Android QR panel when `android` metadata is provided vs omitted, and action button callbacks.
- **Typecheck:** `.\node_modules\.bin\tsc.cmd --noEmit`.
- **Manual/Desktop smoke test (before next release):** verify with a local/test `latest.json` or mocked `Update` resource that background check transitions to `"ready"` without interrupting an active tab, shows `Restart to update` in sidebar + `UpdateDialog` with crisp white-bordered QR code, and installs cleanly on click.

## 7. Left to the Builder
- Exact Tailwind styling, spacing, and responsive breakpoints inside `UpdateDialog.tsx`.
- Exact timing constants (recommended defaults: startup check after 3s, interval 30 min, focus cooldown 15 min) and cleanup of interval/window listeners in `App.tsx`.
- Whether `SidebarUpdate` clicking `"available"` immediately kicks off `stagePendingUpdate()` alongside opening `UpdateDialog`, or lets `UpdateDialog` trigger download.
