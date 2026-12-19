# Implementation Plan — Project 1A: Mobile Background Push, Lockscreen Approvals, Hunk Diff Review & Voice Loop

**Spec:** [2026-12-15-mobile-push-diff-voice-design.md](file:///C:/Users/Acer/Desktop/monocode/docs/superpowers/specs/2026-12-15-mobile-push-diff-voice-design.md)

## Execution Steps

1. **Rust Crates (`pulsecode-core` + `pulsecode-daemon`):**
   - `crates/pulsecode-core/src/mobile/notify.rs`: Forward top-level `categoryId` when `notice.data["categoryId"]` is a non-empty string + unit test.
   - `crates/pulsecode-daemon/src/companion_router.rs`: Strip client-supplied `_relay*` keys at `dispatch_companion_rpc` ingress, add `dispatch_relay_companion_rpc` injecting trusted `_relaySenderId` + `_relayRoomId` for `"device.push"`, allow `"device.push"` & `"voice.transcribe"` in `supports_gui_forward`.
   - `crates/pulsecode-daemon/src/relay_client.rs`: Pass `envelope.sender_id` & `task_room_id` into `dispatch_relay_rpc`; route `"device.push"` and `"voice.transcribe"` through `companion_router::dispatch_relay_companion_rpc`.
   - `crates/pulsecode-daemon/src/lib.rs`: Allow `"voice.transcribe"` on `dispatch_companion_rpc`.

2. **Tauri Backend (`src-tauri/src/`):**
   - `mobile_access.rs`:
     - Add `push: Option<PushRegistration>` on `Device`; add `relay_room_id: String` & `relay_push: HashMap<String, PushRegistration>` on `Config`.
     - Persist/load `relay_secret` in OS keyring (`relay:{path}`); reuse `relay_room_id`/`relay_secret` in `sync_daemon_companion`; wipe `relay_room_id`, `relay_push`, and keyring secret when `relay_enabled == false` or `relay_url` changes.
     - Handle `"device.push"` in both `handle_request` (QUIC peer -> `device.push`) and `handle_forwarded` (verify `_relayRoomId == inner.relay_room_id` and non-empty `_relaySenderId` -> `relay_push[_relaySenderId]`).
     - Update `merged_catalog` (`push: true`, `voiceWhisperConfigured`, `voiceWhisperPreferred`).
     - Update `ALLOWED_MOBILE_APP_METHODS` & `resolve_mobile_request_owner` for `"voice.transcribe"`.
     - Add `#[tauri::command] pub async fn mobile_notify(...)` + prune `gone` tokens from both `devices` and `relay_push` + unit tests.
   - `voice_dictation.rs`: Add `transcribe_whisper_with_timeout(..., Duration::from_secs(18))` helper / optional `timeout_ms` param on `voice_dictation_transcribe_whisper`.
   - `fs.rs`: Add `#[tauri::command] pub async fn git_write_worktree_file(cwd, relative, contents)` using `resolve_repo_path`.
   - `lib.rs`: Register `mobile_access::mobile_notify` and `fs::git_write_worktree_file`.

3. **Desktop Frontend (`src/`):**
   - `src/features/files/editor/editorGit.ts`: Add optional `diffConfig: DiffConfig = DIFF_CONFIG` parameter to `revertChunkText`.
   - `src/features/notifications/model/notifications.ts`: Export `isNotificationWindowFocused()`.
   - `src/features/mobile/model/mobileWorkspace.ts`:
     - Pass `voiceWhisperConfigured` / `voiceWhisperPreferred` in `mobileCatalog`.
     - Extend `mobileProjectChanges` for partly-staged files (`stagedLines`, `stagedPalette`).
     - Extend `mobileProjectGitAction` with `"stageHunk"`, `"unstageHunk"`, `"discardHunk"` using `LINE_DIFF_CONFIG` and `"added"` / `"untracked"` empty-result guards.
     - Add `mobileTranscribeVoice(params)` invoking `voice_dictation_transcribe_whisper` with 18s timeout & Whisper readiness check.
   - `src/features/mobile/hooks/useMobileWorkspace.ts` + `src/app/App.tsx`: Accept `activeSessionId`, track per-session transitions, ignore desktop Windows toast opt-in, obey desktop per-project mute (`allowsProjectNotification`), skip ephemeral/hidden/inboxAsk/orchestration sessions, route `PulseAgent` chats (`mono:` + `{ monoId }`) vs habit/project sessions, handle `"voice.transcribe"`, add Vitest coverage.

4. **Mobile FCM Config, Per-Device Relay ID & Lockscreen Actions (`mobile/`):**
   - `mobile/app.config.ts`: Wrap `mobile/app.json`, conditionally inject `android.googleServicesFile` when `./google-services.json` exists, and inject `EXPO_PUBLIC_EAS_PROJECT_ID`.
   - `mobile/src/features/connection/ConnectionProvider.tsx`: Add `Catalog` voice flags, derive native Relay-only `deviceId` as `"relay-" + fingerprint(identity).slice(0, 12)`, add `useOptionalConnection()` hook for test-safe consumers.
   - `mobile/src/features/notifications/SessionNotifications.tsx`: Enable Android + iOS Expo push when `hasNativePushCreds && projectId`, Android `HIGH` importance channel, register `"approval"` category (`ALLOW`/`DENY`, `opensAppToForeground: true`), enqueue + flush `session.respondApproval` across cold-start reconnect (20s TTL).

5. **Mobile Hunk Diff Review & Android Voice Dictation (`mobile/`):**
   - `mobile/src/features/workspace/types.ts`: Add optional `pos?: number` on `DiffLine`, `stagedLines` / `stagedPalette` on `ChangedFile`.
   - `mobile/src/features/changes/diffHunks.ts` + `pendingDiffPrompt.ts` + `ChangesView.tsx` + `DiffScreen.tsx` + routes (`diff.tsx`, `changes.tsx`, `SessionToolbar.tsx`, `Composer.tsx`): Per-hunk `Stage`/`Unstage`/`Discard`/`Ask agent` controls + `Unstaged | Staged` switch + live changes refresh + `pendingDiffPrompt` consumption.
   - `mobile/app.json`, `mobile/plugins/with-android-speech.js`, `mobile/android/app/src/main/AndroidManifest.xml`, `mobile/tests/nativePermissions.test.ts`: Enable `RECORD_AUDIO`, add `RecognitionService` `<queries>`, implement native Kotlin `PulseSpeechModule` (`android.speech.SpeechRecognizer`) + speech AAC (`90s`, `<1.5 MiB`) `voice.transcribe` Whisper fallback across `dictation.ts` & `DictationBar.tsx`.

6. **Verification:**
   - Run `cargo test --workspace`, `cargo fmt --check`, `npm run check:web`, `npx vitest run` (relevant suites), and `cd mobile && npx tsc --noEmit`.
