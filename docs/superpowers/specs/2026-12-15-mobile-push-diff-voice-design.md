# Design Doc — Project 1A: Mobile Background Push, Lockscreen Approvals, Hunk Diff Review & Voice Loop

**Date:** 2026-12-15  
**Phase:** Phase 1 ("Sabse Bada Moat — 10x Unique Strength") — Sub-project 1A  
**Status:** Ready for Review (updated after 2-pass builder check; awaiting user approval)

---

## 1. Intent

Make PulseCode's Android & iOS companion a complete "code from your pocket" loop:
1. When an agent requests tool approval, asks a question, finishes a turn, or receives a Pulse message while the phone is locked or backgrounded/killed, the desktop Tauri host dispatches an actionable Expo Push notification—allowing the user to tap **Allow** or **Deny** straight from the notification shade or jump into the session.
2. In the mobile diff viewer (`DiffScreen`), developers can inspect both unstaged and partly-staged files, **Stage**, **Unstage**, or **Discard** individual hunks, and **Ask agent** about any hunk directly inside the linked session.
3. Re-enable Android microphone permissions (`RECORD_AUDIO`) with both zero-config native Android `SpeechRecognizer` and desktop Whisper fallback (`voice.transcribe`) tuned to fit inside E2EE Relay frames.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Authenticated Push Registration & Persistence (LAN QUIC + E2EE Relay):** Persist `PushRegistration` on QUIC-paired devices and relay-paired devices (`relay_room_id` + secret persisted in keyring until disabled/reset), blocking untrusted Web Companion or non-relay callers from tampering with push registrations.
- **Zero-Breakage Auto-Activating Android FCM:** Compile Android cleanly without `mobile/google-services.json`, automatically attaching `googleServicesFile` and `EXPO_PUBLIC_EAS_PROJECT_ID` via `mobile/app.config.ts` when present, and keeping local polling notifications active whenever push isn't registered.
- **Reliable Quick-Actions (`Allow` / `Deny`):** Register an `"approval"` notification category with **Allow** and **Deny** actions wired reliably through foreground wake (`opensAppToForeground: true`) + `SessionNotifications.tsx` to `session.respondApproval`.
- **Hunk-by-Hunk Diff Actions & Partly-Staged Support:** Upgrade `DiffScreen.tsx` and desktop `mobileWorkspace.ts` to switch cleanly between `Unstaged` and `Staged` views on partly-staged files and run per-hunk **Stage**, **Unstage**, **Discard**, and **Ask agent**.
- **Android Voice Dictation:** Re-enable `RECORD_AUDIO` in `mobile/app.json`, provide a native Kotlin `SpeechRecognizer` module for zero-config dictation, and add speech-compressed `voice.transcribe` RPC routing to desktop Whisper when configured.

### Non-Goals
- Operating a custom FCM/APNs server (uses `https://exp.host/--/api/v2/push/send` already implemented in `crates/pulsecode-core/src/mobile/notify.rs`).
- Raising `MAX_RELAY_FRAME_BYTES` or adding chunked binary uploads to `relay_server.rs` (mobile Whisper recordings use speech AAC encoding capped well under 2 MiB).
- Building a headless background TaskManager networking stack (`opensAppToForeground: true` wakes the app reliably across Android OEM battery savers without `expo-task-manager`).
- Adding a dedicated mobile screen for background `daemonPulsesStore` runs (1A scopes Pulse push alerts to `PulseAgent` `mono:` chats/habits routed via `/mono/[monoId]`).

### Anti-Goals
- Never fail `scripts/push-gate.mjs` or local Gradle/Expo builds when `mobile/google-services.json` or `EXPO_PUBLIC_EAS_PROJECT_ID` is not yet configured.
- Never allow Web Companion browser tabs or spoofed `_relay*` RPC params to register or erase push tokens.
- Never silently drop lockscreen **Allow**/**Deny** actions under background Doze restrictions.
- Never duplicate brittle diff/hunk patch math when desktop already has `editorGit.ts` (`stageChunkText`, `revertChunkText`) + `git_stage_contents`.

---

## 3. Architecture & Exact Changes

### 3.1 Desktop, Daemon & Relay: Authenticated Push Registration and Delivery

#### A. Trusted Relay Origin Tagging (`relay_client.rs`, `companion_router.rs`)
1. **Unblock & Authenticate `device.push`:**
   - Remove the `"device.push" => Ok(json!({ "ok": true }))` stub in `crates/pulsecode-daemon/src/relay_client.rs`.
   - Split trusted vs external ingestion in `crates/pulsecode-daemon/src/companion_router.rs`:
     - In `dispatch_companion_rpc` (shared untrusted ingress): strip any client-supplied keys beginning with `"_relay"` from `params` before forwarding. Reject `"device.push"` on non-relay local companion sockets unless coming from the trusted relay path.
     - Add `dispatch_relay_rpc(&state, sender_id: &str, room_id: &str, method: &str, params: Value)`: validates method (`"device.push"` + existing forwarded methods), attaches `{ _relaySenderId: sender_id, _relayRoomId: room_id }` (after AEAD decryption & replay verification in `relay_client.rs`), and forwards to GUI via `forward_to_gui`.
2. **Persist `relay_room_id` & `relay_push` (`src-tauri/src/mobile_access.rs`):**
   - Extend `Device` with `#[serde(default, skip_serializing_if = "Option::is_none")] pub push: Option<pulsecode_core::mobile::PushRegistration>`.
   - Extend `Config` with:
     - `#[serde(default)] pub relay_room_id: String`
     - `#[serde(default)] pub relay_push: HashMap<String, pulsecode_core::mobile::PushRegistration>` (keyed by verified `_relaySenderId`).
   - Store/load the E2EE `relay_secret` in the OS keyring (`keyring::Entry::new("com.pulsecode.mobile", &format!("relay:{}", host.path.display()))`) alongside `desktop:` identity. In `sync_daemon_companion`, pass persisted `relay_room_id` and `relay_secret` into `relay.connect` so paired relay phones and their `relay_push` tokens survive desktop restarts until `relay_enabled` is turned off or `relay_url` changes.
   - Whenever `mobile_configure` disables relay (`relay_enabled == false`) or changes `relay_url`, wipe `config.relay_room_id`, `config.relay_push`, and the keyring secret (no new UI button or extra Tauri command required), then persist via `save`.
   - On mobile (`mobile/src/features/connection/ConnectionProvider.tsx`): for native (`Platform.OS !== "web"`) Relay-only pairings that do not enroll over QUIC, derive a persistent per-device ID from the phone's own TLS identity (`"relay-" + fingerprint(identity).slice(0, 12)`) instead of the shared `companion-${room.slice(0, 12)}`. Web Companion (`Platform.OS === "web"`) continues using its browser ID and never registers push tokens. This prevents multi-phone `ReplayGuard` collisions and keeps iOS and Android `relay_push` entries distinct.
   - Handle `"device.push"`:
     - **`handle_request` (QUIC peer):** authenticates peer fingerprint as today and updates matching `device.push`, persisting `Config`.
     - **`handle_forwarded`:** requires verified `_relayRoomId == inner.relay_room_id` and non-empty `_relaySenderId`; rejects calls missing verified relay metadata (blocking Web Companion spoof attempts). Validates token (`ExponentPushToken[` / `ExpoPushToken[` prefix, `<= 256` chars, `disabled <= 16` items) and inserts/removes into `config.relay_push[_relaySenderId]`, persisting `Config`.
   - In `merged_catalog` (`src-tauri/src/mobile_access.rs`):
     - Always emit `"push": true`.
     - Propagate `"voiceWhisperConfigured": catalogs.values().any(|c| c["voiceWhisperConfigured"] == true)` and `"voiceWhisperPreferred": catalogs.values().any(|c| c["voiceWhisperPreferred"] == true)` so multi-window catalogs never get stripped.
     - Add `voiceWhisperConfigured?: boolean` and `voiceWhisperPreferred?: boolean` to `Catalog` in `mobile/src/features/connection/ConnectionProvider.tsx` (`push?: boolean` is already defined there).

#### B. Dispatch Command (`mobile_notify`) & Trigger Scope
1. **Command (`src-tauri/src/mobile_access.rs` + `lib.rs`):**
   - Add `#[tauri::command] pub async fn mobile_notify(host: State<'_, MobileHost>, category: String, title: String, subtitle: Option<String>, body: String, data: Value) -> Result<(), String>`.
   - Collect enabled deduplicated tokens from BOTH `config.devices` (`device.push`) AND `config.relay_push.values()`, filtering out registrations whose `disabled` contains `category` (treating legacy `"monoMessages"` toggle in `disabled` as disabling `"pulseMessages"`).
   - Send off-thread (`spawn_blocking`) via `pulsecode_core::mobile::notify::send(&tokens, &Notice { title, subtitle, body, data })`.
   - Extend `crates/pulsecode-core/src/mobile/notify.rs` to forward `categoryId` at top level of the Expo Push payload object when `notice.data["categoryId"]` is a non-empty string.
   - Prune any `DeviceNotRegistered` (`gone`) tokens returned by Expo from both `config.devices` and `config.relay_push` and persist via `save`.
2. **Desktop Notification Triggers (`src/features/mobile/hooks/useMobileWorkspace.ts` + `mobileWorkspace.ts`):**
   - Keep `mobileSessionWaiting(session)` unchanged (`{ waiting: "approval", approval: { requestId, title } }` or `{ waiting: "question" }`) so `mobileWorkspace.test.ts` stays untouched; read `pendingApprovalForSession(session)?.requestId` directly in `useMobileWorkspace.ts`.
   - Keep two distinct ID namespaces clear:
     - `notificationProjectId = knownNotificationProject(cwd)?.id` (used strictly with `allowsProjectNotification` for desktop mute checks), and
     - `routeProjectId = mobileProjectId(cwd)` (`encodeURIComponent(cwd)`, used in notification `data.projectId` so mobile routes resolve `useWorkspace().allProjects`).
   - Identify `PulseAgent` sessions cleanly using `listPulseAgents()` + `monoSpawnedSessions` (`pulseAgent.sessionId === session.id` for a Pulse's own chat; `monoSpawnedSessions` match for habit-spawned project sub-sessions), and **skip** `session.ephemeral`, `session.sidebarHidden`, `session.inboxAsk`, and `session.orchestrationLeadId` sessions so ephemeral habit runs never emit duplicate or unroutable notifications.
   - Export `isNotificationWindowFocused()` (or `windowFocused` getter) from `src/features/notifications/model/notifications.ts` and pass `activeSessionId` from `App.tsx` into `useMobileWorkspace` so focus/visibility checks have exact live inputs.
   - Project-mute resolution:
     - Normal workspace sessions & habit sub-sessions: if `knownNotificationProject(session.cwd)` resolves to `notificationProjectId`, require `allowsProjectNotification({ projectId: notificationProjectId, category: desktopMuteCategory })` (where `"pulseMessages"` maps to desktop's `"agentFinished"` category for mute lookup; note: ignores desktop Windows-toast opt-in `loadNotificationsEnabled()`, because mobile opt-in is managed independently via `device.push.disabled`).
     - `PulseAgent` chat sessions (`cwd === "~"`, where `knownNotificationProject` is `undefined`): allow if `pulseAgent.projects.length === 0`; when non-empty, allow unless **every** project in `pulseAgent.projects` is muted (`pulseAgent.projects.some(p => { const kp = knownNotificationProject(p); return !kp || allowsProjectNotification({ projectId: kp.id, category: desktopMuteCategory }); })`).
   - Trigger `mobile_notify` when desktop window is unfocused OR the target session is not currently visible in the focused desktop tab, strictly on state transitions:
     - `waiting === "approval"` (new `requestId`): `category: "agentInput"`, body `"Needs your approval"`, `data`: for `PulseAgent` chat -> `{ monoId: pulseAgent.id, conversationId: "mono:" + pulseAgent.id, requestId, categoryId: "approval" }`; for normal/habit session -> `{ projectId: routeProjectId, sessionId: session.id, conversationId: session.id, requestId, categoryId: "approval", ...(habitMonoId ? { monoId: habitMonoId } : {}) }`.
     - `waiting === "question"`: `category: "agentInput"`, body `"Has a question for you"`, `data`: `{ monoId: pulseAgent.id }` for `PulseAgent` chat; `{ projectId: routeProjectId, sessionId: session.id, ...(habitMonoId ? { monoId: habitMonoId } : {}) }` otherwise.
     - `wasBusy && !busy && !waiting`:
       - For `PulseAgent` chat: if the turn ended with an unseen assistant reply, emit **only** `category: "pulseMessages"` (`data: { monoId: pulseAgent.id }`, omitting `projectId`/`sessionId` so tapping opens `/mono/[monoId]` cleanly); otherwise (no assistant reply text) emit `category: "agentFinished"` with `{ monoId: pulseAgent.id }`. Never double-notify a single `PulseAgent` turn completion.
       - For normal workspace sessions & habit sub-sessions: emit `category: "agentFinished"` with `{ projectId: routeProjectId, sessionId: session.id, ...(habitMonoId ? { monoId: habitMonoId } : {}) }`.

---

### 3.2 Mobile: Auto-Activating FCM, Notification Actions & Routing

1. **`mobile/app.config.ts`:**
   - Extend `require("./app.json").expo`:
     - If `fs.existsSync(path.join(__dirname, "google-services.json"))`, attach `config.android.googleServicesFile = "./google-services.json"`. Otherwise omit it cleanly.
     - If `process.env.EXPO_PUBLIC_EAS_PROJECT_ID` is set and `config.extra?.eas?.projectId` is unset, inject `config.extra.eas.projectId`.
   - `scripts/push-gate.mjs` remains green whether or not `google-services.json` or `EXPO_PUBLIC_EAS_PROJECT_ID` is present locally.
2. **`mobile/src/features/notifications/SessionNotifications.tsx`:**
   - Read `projectId = Constants.expoConfig?.extra?.eas?.projectId`.
   - `hasNativePushCreds = Platform.OS === "ios" || Boolean(Constants.expoConfig?.android?.googleServicesFile)`.
   - `push = connection.catalog.push === true && hasNativePushCreds && Boolean(projectId)` (gating `getExpoPushTokenAsync` cleanly on `projectId` avoids Expo SDK token lookup failures when unconfigured while falling back automatically to local polling notifications).
   - Register Android channel `"sessions"` with `AndroidImportance.HIGH`.
   - Register notification category `"approval"` (`setNotificationCategoryAsync`):
     - `ALLOW`: `"Allow"`, `{ opensAppToForeground: true }`
     - `DENY`: `"Deny"`, `{ opensAppToForeground: true, isDestructive: true }`
   - Handle `"ALLOW"` / `"DENY"` responses via `useLastNotificationResponse()` + live response listener: enqueue pending action (20s TTL) -> once `connection.connected` is `true`, send `session.respondApproval` (`allow` / `deny`), dismiss notification, clear response, and navigate into the session (showing an alert if expired/failed).
   - Default notification tap preserves existing route behavior (`/session`, `/mono/[monoId]`, or `/project/[projectId]/session/[sessionId]`).

---

### 3.3 Mobile Hunk-by-Hunk Diff Review & Partly-Staged Support

1. **Desktop Diff Payload (`src/features/mobile/model/mobileWorkspace.ts` + `mobile/src/features/workspace/types.ts`):**
   - Remember `buildUnifiedFile(diff.original, diff.current).lines` uses `LINE_DIFF_CONFIG` and emits `"del" | "add" | "context"` lines (never `kind: "hunk"`), attaching `pos: chunk.fromB` on changed lines. Preserve `pos` in the wire JSON and add optional `pos?: number` on `DiffLine`, plus optional `stagedLines?: DiffLine[]` and `stagedPalette?: string[]` on `ChangedFile` (`mobile/src/features/workspace/types.ts`).
   - For purely unstaged or purely staged files, populate `lines` + `palette` as today.
   - For **partly-staged** files (`file.staged && file.unstaged`), fetch both `gitFileDiff(path, relative, "unstaged")` (`lines`, `palette`) and `gitFileDiff(path, relative, "staged")` (`stagedLines`, `stagedPalette`) under the shared byte budget. (In `ChangesView.tsx`, allow opening a file whenever `file.lines.length > 0 || (file.stagedLines?.length ?? 0) > 0`.)
2. **Desktop Hunk Mutations (`mobileProjectGitAction` + `editorGit.ts` + `src-tauri/src/fs.rs`):**
   - Update `revertChunkText` (`src/features/files/editor/editorGit.ts`) to accept optional `diffConfig: DiffConfig = DIFF_CONFIG` (matching `stageChunkText`), and pass `LINE_DIFF_CONFIG` (`src/features/source-control/model/lineDiff.ts`) explicitly in both `stageChunkText` and `revertChunkText` calls so chunk positions match `buildUnifiedFile` identically.
   - Add `git_write_worktree_file(cwd: String, relative: String, contents: String)` in `src-tauri/src/fs.rs` using `resolve_repo_path` so path confinement is enforced in Rust, preserving staged index hunks untouched when discarding unstaged worktree hunks.
   - Extend `mobileProjectGitAction` with `stageHunk`, `unstageHunk`, and `discardHunk` (`{ relative: string, pos: number }`):
     - Verify file status first (`gitDiffFiles(cwd)` entry matching `relative`) and compute via `"unstaged"` / `"staged"` `gitFileDiff` string modes (`src/platform/tauri/fs.ts`):
     - `stageHunk`: `diff = gitFileDiff(cwd, relative, "unstaged")` -> `nextIndex = stageChunkText(diff.original, diff.current, pos, null, LINE_DIFF_CONFIG)` -> throw actionable stale error if `null` -> if `file.status === "deleted"` & `nextIndex === ""`, handle via `gitStageFile`; otherwise `gitStageContents(cwd, relative, nextIndex)`.
     - `unstageHunk`: `diff = gitFileDiff(cwd, relative, "staged")` -> `nextIndex = revertChunkText(diff.original, diff.current, pos, null, LINE_DIFF_CONFIG)` -> throw actionable stale error if `null` -> if `diff.status === "added"` and `diff.original === ""` and `nextIndex === ""` (note checking `diff.status`, not `file.status`, so `AD` staged+deleted files are handled accurately), call `gitUnstageFile(cwd, relative)` rather than leaving a 0-byte staged file; otherwise `gitStageContents(cwd, relative, nextIndex)`.
     - `discardHunk`: `diff = gitFileDiff(cwd, relative, "unstaged")` -> `nextWorktree = revertChunkText(diff.original, diff.current, pos, null, LINE_DIFF_CONFIG)` -> throw actionable stale error if `null` -> if `file.status === "untracked"` and `diff.original === ""` and `nextWorktree === ""`, call `gitDiscardFile(cwd, relative)` (deletes the untracked file instead of leaving a 0-byte file); otherwise `git_write_worktree_file(cwd, relative, nextWorktree)`.
   - Return actionable errors on binary/oversized files or stale `pos` (`null` from `stageChunkText`/`revertChunkText`).
3. **Mobile Hunk Model & `DiffScreen.tsx` (`mobile/src/features/changes/`):**
   - Pass `{ id, projectId, worktreePath, harness, sessionId? }` when navigating from `ChangesView` to `/diff` (`mobile/src/app/diff.tsx`), and forward optional `sessionId` when opening `/changes` from `SessionToolbar.tsx` (`ProjectScreen.tsx` opens `/changes` without `sessionId`).
   - Add pure helper `mobile/src/features/changes/diffHunks.ts` that groups `ChangedFile.lines` (or `stagedLines`) into hunk sections using `line.kind === "hunk"` if present OR contiguous changed/`pos` runs with `UNIFIED_CONTEXT_DEFAULT = 3` context padding and synthetic `@@ -a,b +c,d @@` headers (retaining the chunk's `pos` on each hunk section).
   - In `DiffScreen.tsx`:
     - Show `Unstaged | Staged` segmented switch whenever `file.staged && file.unstaged && file.stagedLines?.length`.
     - Render per-hunk header action pills (`CodeView` hunk rows + compact overlay/header bar): **Stage** + **Discard** (with confirm alert) + **Ask agent** in unstaged mode; **Unstage** + **Ask agent** in staged mode.
     - **Ask agent** target rule (no ambiguity): format a fenced diff block `"Regarding `<relative>` (<header>):\n```diff\n...\n```\n\n"` into a tiny in-memory `pendingDiffPrompt` store (`setPendingDiffPrompt(targetKey, snippet)`), dismiss `/diff` + `/changes` modals (`router.dismissAll()` or back stack), and if `sessionId` was passed (opened from an active/habit session) append/insert it directly into that session's composer; otherwise (opened from `ProjectScreen` new-session screen) insert it into that project's `/project/[projectId]` new-session composer.
     - After `stageHunk`/`unstageHunk`/`discardHunk`, call desktop `project.changes` directly via `ConnectionProvider` and update `shownDiffs` + trigger a lightweight `notifyChangesMutated()` listener so both `DiffScreen` and `ChangesView` stay synced (closing `/diff` cleanly when 0 hunks remain).

---

### 3.4 Mobile Android Voice Dictation (`mobile/` + `voice.transcribe`)

1. **Permissions & Checked-In Android Manifest (`mobile/app.json`, `mobile/android/`, `mobile/tests/nativePermissions.test.ts`):**
   - Remove `"android.permission.RECORD_AUDIO"` from `android.blockedPermissions` in `mobile/app.json`.
   - Set `"recordAudioAndroid": true` on `"expo-audio"` (keep `"expo-camera"` `recordAudioAndroid: false`).
   - Update the checked-in `mobile/android/app/src/main/AndroidManifest.xml` (via `npx expo prebuild --platform android` or synchronized manifest + Kotlin plugin output) so Gradle release builds include `RECORD_AUDIO`.
   - Update `mobile/tests/nativePermissions.test.ts`: remove `"RECORD_AUDIO"` from the removed-permissions loop and add an explicit positive assertion that `android.permission.RECORD_AUDIO` IS present (without `tools:node="remove"`), while keeping checks ensuring storage/foreground-service permissions remain stripped.
2. **Dual-Path Android Transcription + 2 MiB Relay Budget:**
   - **Desktop Config Advertising (`mobileCatalog`):** Reuse desktop's exact Whisper readiness rule (`canUseWhisperFallback` in `useVoiceDictation.ts`, since `loadVoiceWhisperEndpoint()` defaults to Groq even when no API key is set):
     - `voiceWhisperConfigured = Boolean(loadVoiceWhisperApiKey().trim() || isLocalWhisperEndpoint(loadVoiceWhisperEndpoint()))`
     - `voiceWhisperPreferred = loadVoiceEngine() === "whisper" && voiceWhisperConfigured`
   - **Desktop RPC (`voice.transcribe`) Routing & Schema:**
     - **Schema:** request `{ audioBase64: string, mimeType?: string, language?: string }` -> response `{ text: string }`.
     - **Gates:** add `"voice.transcribe"` to:
       1. `ALLOWED_MOBILE_APP_METHODS` + `resolve_mobile_request_owner` global-method bypass (`src-tauri/src/mobile_access.rs:336-340`),
       2. `supports_gui_forward` in `crates/pulsecode-daemon/src/companion_router.rs:321-364`,
       3. forwarded method match arm in `crates/pulsecode-daemon/src/relay_client.rs`, and
       4. allowed WebSocket RPC whitelist in `crates/pulsecode-daemon/src/lib.rs:806-841`.
     - **Timeout parity:** add an optional `timeoutMs` / internal 18s Whisper HTTP timeout inside `voice.transcribe` (`voice_dictation.rs` helper parameterized by timeout) so slow Whisper requests fail cleanly *inside* the existing 20s Relay, 20s/25s `mobile_access.rs`, and 30s QUIC timeouts with zero transport-layer timeout changes.
     - Handler in `useMobileWorkspace.ts` verifies Whisper readiness (`loadVoiceWhisperApiKey()` or `isLocalWhisperEndpoint`) and invokes the 18s-bounded Whisper command using desktop's configured Whisper settings (failing fast with an actionable setup message if unconfigured).
   - **Mobile Recording Budget (`DictationBar.tsx`):** When recording audio for `voice.transcribe` (Whisper), use a compact speech AAC recording profile (`sampleRate: 16000, numberOfChannels: 1, bitRate: 32000`), cap Whisper recording at `90` seconds (~360 KB raw / ~480 KB base64), and enforce a `< 1.5 MiB` preflight guard so every payload fits cleanly inside `relay_server.rs`'s `2 MiB` frame limit without protocol changes.
   - **Mobile Routing (`dictation.ts`, `DictationBar.tsx`, `mobile/plugins/with-android-speech.js`):**
     - Add Expo config plugin `mobile/plugins/with-android-speech.js` generating `PulseSpeechModule.kt` (`android.speech.SpeechRecognizer` with live `onRmsChanged` waveform levels and partial/final transcripts) AND injecting `<intent><action android:name="android.speech.RecognitionService" /></intent>` into Android 11+ `<queries>` in `AndroidManifest.xml` (plus updating checked-in `mobile/android/app/src/main/AndroidManifest.xml`).
     - Pass optional `whisperConfigured` / `whisperPreferred` flags safely from `useOptionalConnection()` (so `Composer.test.tsx` without `<ConnectionProvider>` never breaks) into `canDictate({ whisperConfigured })` and `DictationBar`:
       - Android: use native `PulseSpeech` by default when `SpeechRecognizer.isRecognitionAvailable` is `true` and `whisperPreferred` is `false`; use `expo-audio` + `voice.transcribe` when `whisperPreferred` is `true` OR OS speech recognition is unavailable and `whisperConfigured` is `true`. Skip `prepareDictation()` unless using iOS `@react-native-ai/apple`.
       - iOS < 26 (where `AppleTranscription.isAvailable()` is `false`): fall back to `expo-audio` + `voice.transcribe` when `whisperConfigured` is `true`.
       - Web: keep `createWebSpeechRecognizer()` primary; only enable `MediaRecorder` -> `voice.transcribe` fallback when `navigator.mediaDevices?.getUserMedia` is available and `whisperConfigured` is `true`.

---

## 4. Constraints & Invariants

1. `relay_push` and `relay_room_id` remain isolated from Web Companion and QUIC `devices` lists; disabling or rotating Relay immediately wipes persisted relay credentials and push tokens.
2. Public copy, notification text, and Diff labels use **PulseCode** / **Pulse** only (keeping `"monoMessages"` solely as an internal compatibility key when matching existing mobile settings).
3. `mobile/` compiles via Gradle/prebuild cleanly with zero manual secrets required at build time; adding `mobile/google-services.json` + `EXPO_PUBLIC_EAS_PROJECT_ID` enables FCM pushes automatically.

---

## 5. What's Left to the Builder

- Idempotent Expo config plugin implementation (`mobile/plugins/with-android-speech.js`) registering `PulseSpeechPackage` in `MainApplication.kt`.
- Visual layout/styling details of hunk action bars and `Unstaged | Staged` switch in `DiffScreen.tsx`.
- Session composer prefill mechanism for **Ask agent** handoff from `DiffScreen.tsx`.
- Rust, Vitest, and TypeScript verification suite (`cargo check --workspace`, Rust unit tests for `mobile_access` / `notify` / `fs`, Vitest tests for `useMobileWorkspace` & hunk actions, `npm run check:web`, `cd mobile && npx tsc --noEmit`).
