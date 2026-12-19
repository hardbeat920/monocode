# Launch readiness: mobile approvals, signed distribution, one sharp story

Date: 2026-12-12
Status: in progress

## Why

The product's engine and cockpit are strong, but four things stand between it and a
credible launch:

1. An Android user still cannot install a trusted build (store track missing, store
   listing missing, only `--verify-apk` guards the pipeline).
2. The site sells breadth ("26 agents") instead of the one thing nobody can copy:
   self-hosted relay plus Pulse orchestration.
3. The phone can send prompts, dictate, stop a run and answer questions, but it
   cannot approve a tool call. Claude Code's first-party remote control can, so this
   is table stakes now, not a nice-to-have.
4. There is no public proof that three agents side by side under PulseCode is better
   than running them in three terminals.

## Verified starting point

- Desktop approvals arrive as `Session.blocks[].approval` (`pendingApprovalForSession`
  in `src/features/notifications/model/approvalToast.ts`). The phone's
  `SessionSummary.waiting` is set for live sessions by `mobileCatalog` in
  `src/features/mobile/model/mobileWorkspace.ts`, but the payload carries no
  request id, so the phone can only show a passive transcript line, not answer it.
- The phone allowlist lives twice: `APP_METHODS` in
  `crates/monocode-core/src/mobile/host.rs` and `ALLOWED_MOBILE_APP_METHODS` in
  `src-tauri/src/mobile_access.rs`. Both carry `session.answerQuestion` but no
  approval method.
- Mobile method dispatch is one block in `src/app/App.tsx` (`session.answerQuestion`
  / `session.keepQuestionOpen`), so a new method has exactly one handler site.
- `PulsesSheet` already does allow/deny for orchestration workers; the interactive
  session path is the gap.
- No agent CLIs or emulators exist in this environment.

## Work

### A. Mobile approvals (code, unblocked)

A1. **Desktop payload.** When the app serialises sessions for the mobile catalog, add
`waiting` ("approval" | "question" | absent) and a compact `approval`
`{requestId, title, detail}` from the same helper the desktop toast uses, so the
phone never re-derives approval state.

A2. **Answer path.** Add `session.respondApproval` to both allowlists and handle it in
the `App.tsx` mobile dispatch: find the live session, reject when
`requestId` no longer matches (`"This approval was already answered"`), refuse for a
remote session with no open tab (same rule as questions), then call the same
`onApproval(sessionId, requestId, decision)` the desktop prompt uses.

A3. **Phone UI.** New `mobile/src/features/sessions/ApprovalCard.tsx` pinned above the
composer while the open session reports `waiting === "approval"`: tool title, detail,
Allow / Deny, haptics, inline error on failure, optimistic disable while sending.
Workspace provider gains `respondApproval`; `relayCore` gains the method name.

A4. **Tests.** Rust: allowlist tests for both files and a catalog test that `waiting`
survives `recent_sessions`. TS: `ApprovalCard.test.tsx` (renders label, sends allow,
sends deny, surfaces error, hides once resolved) and the existing notification test
path keeps passing now that `waiting` is real.

### B. Signed distribution (partly blocked)

B1. `scripts/android-release-key.mjs`: generate an upload keystore outside the repo,
print the four `MONOCODE_UPLOAD_*` exports and the `gh secret set` commands. Never
writes secrets into the tree; refuses to overwrite an existing key.
B2. Play needs an `.aab`: add `bundleRelease` to the release checklist and extend
`scripts/push-gate.mjs --verify-apk` to accept an AAB (same signer check).
B3. `mobile/store/listing.md`: title, short description, full description, category,
contact, and the exact screenshot list to capture on device.

Blocked on the user: Play Console account, service-account JSON, running
`bundleRelease`, capturing device screenshots.

### C. One sharp story (code, unblocked)

C1. Hero: headline becomes the differentiator ("Your agents. Your machine. Your
relay.") with the 26 providers demoted to a supporting strip instead of the pitch.
C2. Architecture strip leads with the self-hosted relay and Pulse orchestration;
drop the version-chip claim that the site "ships" a GPUI preview.
C3. Metadata (`title`, `description`, OG) follows the same line.
C4. Verify by rendering at 1440 and 390 and checking contrast on the primary CTA.

### D. Public proof (done)

`scripts/demo/side-by-side.mjs` runs one prompt through several agent CLIs, each in
its own detached Git worktree of this repo, in parallel, and records every output line
with its arrival time, the exit code, the files changed and the file's content.
`scripts/demo/build-film.mjs` turns a recording into the film's two data scenes, so the
video replays the real run instead of a mock. The film is `demo/` (Hyperframes), 35 s,
1920×1080, rendered to `target/demo/pulsecode-demo.mp4`.

Recording: Pi 86.9 s, OpenCode 17.5 s, Antigravity 29.6 s, all exit 0, all three wrote
the same `DEMO.md` line. Three lessons are in the code: a Windows shell needs the prompt
quoted as one verbatim argument, CLIs need stdin closed or they wait for input, and
OpenCode writes to the directory it is given rather than its cwd.

## Verification

- `cargo fmt --all --check`, `cargo check -p monocode -p monocode-gpui -p monocode-mobile-link`
- `cargo test -p monocode mobile::` (catalog + host allowlist)
- root `tsc --noEmit`; targeted vitest for approval/toast paths
- mobile `tsc --noEmit`, `eslint`, mobile vitest for the new card
- website `tsc --noEmit`, rendered screenshots at 1440 and 390
- gate tests (`node --test scripts/*.test.mjs`) after the AAB change

## Risks

- A phone approval must never decide a stale request; the requestId check is the guard.
- Widening the mobile allowlist is a security surface: the new method resolves through
  the same owner check as every other session method, and it only answers an approval
  that is already pending.
- Store listing text without a real track is a promise; keep it out of the site until
  the track exists.
