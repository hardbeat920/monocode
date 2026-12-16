# Mobile approvals and diff review — test record

Date: 2026-12-17

## Scope

- Push notification on `approval.requested` with `sessionId`, `taskId`,
  `requestId`, `command`, and `expiresAt` (plus optional `projectId`, `monoId`).
- Tapping an approval notification opens the approval screen; Allow requires
  Face ID / fingerprint confirmation; Deny answers directly.
- Allowance and denial use the existing E2EE relay (`session.respondApproval`).
- Session review shows changed files, each file's unified diff, and review
  comments sent to the session. No terminal is exposed.

## Automated verification

| Check | Result |
|---|---|
| Desktop payload tests (`mobileWorkspace.test.ts`, `useMobileWorkspace.test.ts`) | 2 files, 12 tests passed |
| Desktop `npm run check:web` | 571 files, 5844 tests passed, 13 skipped; `tsc --noEmit` passed |
| Mobile Vitest suite (`cd mobile && npx vitest run`) | 40 files, 265 tests passed |
| Mobile TypeScript (`cd mobile && npx tsc --noEmit`) | passed |
| `cargo test -p pulsecode --lib mobile_access::tests` | 10 passed |
| `cargo test -p pulsecode-daemon --lib` | 20 passed |
| `cargo check --workspace` | passed |
| `cargo fmt --check` | passed |
| `nativePermissions.test.ts` (Expo config introspect) | passed — notification and Face ID permission strings present |

The mobile tests cover the approval payload fields, tap routing, Allow/Deny
notification behavior, expiry, biometric gating, cold-launch payload handling,
diff rendering, file switching, and review comments.

## Physical Android device check

Status: **not run — no Android device attached** (`adb devices` returned no
devices in this environment).

Run this checklist after an APK build with `expo-local-authentication` and
notification push credentials (Android `googleServicesFile` + Expo project
configured) and a paired desktop:

1. Pair the phone over the E2EE relay and allow notification permission.
2. Put PulseCode mobile in the background (or close it), then trigger a tool
   approval on desktop.
3. Confirm the push arrives and its data includes `sessionId`, `taskId`,
   `requestId`, `command`, and `expiresAt`.
4. Tap the notification; confirm the Approval screen shows the command, task,
   request id, session, and expiry.
5. Tap **Allow**; confirm Face ID / fingerprint is requested. Cancel or fail
   biometrics and confirm no approval is sent. Confirm success completes the
   tool call on desktop.
6. Trigger another approval and tap **Deny**; confirm it resolves without a
   biometric prompt.
7. Trigger an approval, wait past `expiresAt`, and confirm actions are disabled
   and a message explains the expiry.
8. Open a session with changed files → **Session actions → Review changes**;
   confirm the file list, unified diff, add-comment flow, and **Send to
   session** work without any terminal.

## Notes

- Local polling alerts still work on devices without push credentials; they
  carry the same approval fields.
- The desktop validates the approval payload shape before sending, and the
  daemon validates mobile `session.respondApproval` RPCs (conversation id,
  integer request id, `allow`/`deny` decision).
