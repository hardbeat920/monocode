# PulseCode Rebrand and Agent Reminders — Design

**Date:** 2026-12-13
**Status:** Approved in principle; pending spec review before plan execution
**Scope owner:** PulseCode desktop (Tauri), Rust workspace crates, companion mobile, website/docs strings

## 1. Why

Two connected problems:

1. **Reminders are not agent-driven.** A normal session cannot schedule one. The app CLI is installed for every session
   (`PULSECODE_APP_*`), but the control host rejects the app namespace unless the turn was opted in with `/operator`
   (or the session is a Pulse, which always has app access). The model also has no reason to know the capability exists.
   Users ask for a reminder, the agent says it cannot set one.
2. **Legacy naming leaks.** The product is PulseCode and its agents are Pulses, but code, prompts, CLI help, events,
   storage and some UI copy still say `monocode`/`Mono`. Agent-visible leaks (`<monocode_app>`, tool name
   `monocode_app`, help text "A Mono") make the product look unfinished and teach the model the wrong vocabulary.

The reminder work must land on the final vocabulary, so branding is split into a visible pass first and a deep internal
pass last.

## 2. Goals

- Any saved, regular session can set, list and clear its own one-time reminder without `/operator`.
- The agent clears another chat's reminder only after a native confirmation dialog; a declined dialog is reported back.
- Every harness (Codex, Claude, ACP-based, etc.) gets the capability through one app-context injection point, no per-adapter
  work.
- Non-reminder app actions stay unavailable outside `/operator` and Pulse chats (least privilege).
- Recurring schedules stay out of this feature; the agent tells the user to create an Automation (a later capability).
- User/agent-visible text says PulseCode/Pulse/Pulses everywhere, with no "Mono" in user-facing copy.
- Internal identifiers, binaries, events, tables and folders are renamed to `pulse*` with a migration that never loses
  user data and an explicit set of frozen external contracts so installs, updates, the companion app and release assets
  keep working.

## 3. Non-goals

- No new recurring-reminder engine; Automations cover recurrence.
- No MCP server injection for desktop harness sessions (Approach 2 rejected; CLI app-context is the delivery path).
- No GitHub repository rename, no store-identity changes (see §8).
- No redesign of reminder notifications; this spec fixes one dispatch bug (§6.6).
- No mobile native-module rename in this program; JS/bridge layer accepts both names (§7.10).

## 4. Terminology (final)

| Term | Meaning | Code (after Phase 3) |
|---|---|---|
| PulseCode | Product | `PulseCode` |
| Pulse / Pulses | An agent persona a user chats with (formerly Mono) | `PulseAgent`, `pulse_agents` UI, `pulses/` data dir |
| Session | One chat with a provider harness | unchanged |
| Pulse run (daemon) | Autonomous child spawned by `pulses.spawn` | unchanged `Pulse*` daemon types |
| Reminder | One-shot alert on a saved session | unchanged |
| Automation | Recurring scheduled run | unchanged |

`PulseAgent` is chosen over `Pulse` for the persona domain because daemon supervision already owns `Pulse`, `PulseId`
and the `pulses.*` actions in `crates/monocode-core` and `crates/monocode-daemon`. Product copy still says "Pulse".

## 5. Program structure

Three phases, each its own branch/PR, each independently shippable, run in order:

| Phase | Deliverable | Risk |
|---|---|---|
| 1. Visible rebrand | Prompt tags, CLI help, agent/UI copy, docs/website strings | Low |
| 2. Agent reminders | Reminders capability in every session + prompt block + confirmation | Medium |
| 3. Internal rename | Crates, binaries, symbols, events, commands, tables, dirs, migration | High |

Phase 1 first so Phase 2 writes final strings. Phase 3 last because it touches every file.

## 6. Phase 2 — Agent reminders (detailed design)

### 6.1 Capability model

`control.rs` currently stores `ActiveTurn { window, cwd, app_allowed }` and `control_authorize_turn` sets
`app_allowed = app_access && eligible`. `request_grant` rejects app requests unless `app_allowed`.

New model:

```rust
#[derive(Clone, Copy, PartialEq, Eq)]
enum AppScope { Reminders, Operator }

struct ActiveTurn {
    window: String,
    cwd: String,
    app_allowed: bool,      // eligibility only (not the token), unchanged meaning: grant is usable
    scope: AppScope,        // Operator when /operator, Pulse chat, or an inherited operator turn
}
```

- `control_authorize_turn` keeps `let eligible = inner.prepare_app_grant(...)`.
- `app_allowed = eligible` (no longer requires `app_access`).
- `scope = if app_access && eligible { Operator } else { Reminders }`.
- `request_grant` for namespace `app` keeps rejecting when the turn is inactive, belongs to another window, is a
  worker, or `app_allowed` is false.
- Dispatch (in `serve`, after parsing the request, before forwarding the event to the window) rejects when
  `scope == Reminders && !action.starts_with("reminders.")` with:
  `"This chat can only set reminders. Use /operator to enable other app actions."`
- Lead orchestration grants (`controlsAgents`) still use the separate `control` namespace and are unaffected.

Why not gate inside the frontend only: the host is the trust boundary; a compromised or confused model must not reach
notes, sessions or worktrees from an ordinary chat.

### 6.2 CLI surface

`src-tauri/src/control_cli.rs` `APP_USAGE` gains three actions and its header changes from
"use in a thread enabled by /operator" to:

```text
PulseCode app access — reminders work in any saved chat; /operator enables the rest.
```

New actions (arg names are camelCase in JSON, matching existing actions):

```text
reminders.list   {}
                 Every reminder the user has, newest due first, with the session
                 it belongs to: {sessionId,title,cwd,harness,dueAt,firedAt}.
reminders.set    {"sessionId":"<optional>","dueAt":"2026-12-14T18:00:00+05:30"}
                 One-time reminder. sessionId defaults to and must equal the
                 calling session. dueAt is ISO-8601 with an offset; it must be in
                 the future. Replaces an existing reminder on that session.
reminders.clear  {"sessionId":"...","expectedDueAt":1234567890000}
                 Remove one reminder. expectedDueAt is optional and prevents
                 clearing a reminder the user rescheduled after you listed it.
                 Clearing another session's reminder opens a confirmation dialog
                 for the user; a decline is returned as an error.
```

The CLI forwards `action` verbatim; no CLI-side validation beyond existing JSON-object rules.

### 6.3 Frontend host contract

`src/features/agent-app/model/agentApp.ts`:

```ts
export type Reminder = {
  sessionId: string;
  dueAt: number;
  firedAt: number | null;
  title: string;
  harness: HarnessId;
  cwd: string;
};

export type AgentAppHost = {
  // ...existing fields
  reminders?: {
    list(): Promise<Reminder[]>;
    set(sessionIds: readonly string[], dueAt: number): Promise<void>;
    clear(sessionIds: readonly string[], expectedDueAt?: number): Promise<void>;
  };
  /** Native confirmation; resolves false when the user declines or dismisses. */
  confirm?(options: { title: string; message: string }): Promise<boolean>;
};
```

`App.tsx` implements them with the existing services:

```ts
reminders: {
  list: listReminders,
  set: setReminders,
  clear: clearReminders,
},
confirm: ({ title, message }) => ask(message, { title, kind: "warning" }),
```

`ask` is already imported from `@tauri-apps/plugin-dialog` (App.tsx:101). No new dependency.

### 6.4 Handler behavior

In `handleAgentApp`, before the generic switch:

- `reminders.list`: require `host.reminders`; return `{ reminders }` sorted by `dueAt` ascending, capped at 200.
  Includes fired reminders so the agent can distinguish "already delivered".
- `reminders.set`:
  - `sessionId` defaults to `source.id`; any other value throws
    `"A reminder can only be set on the conversation you are in; ask the user to set it in the other chat."`
  - `dueAt` must be a string parseable by `Date.parse` or a number of milliseconds. Invalid → `"dueAt must be an ISO-8601 date-time"`.
  - `dueAt <= Date.now()` → `"Choose a reminder time in the future."`
  - There is no arbitrary year cap; the host's own upper bound still applies. (A cap the help text and capability block never mention is surprising and adds no safety.)
  - Calls `host.reminders.set([source.id], dueAt)`; returns `{ sessionId, dueAt, created: true }`.
  - A revived session must already be saved; the host returns its existing error, which propagates unchanged.
- `reminders.clear`:
  - Accept `{ sessionId }` or `{ sessionIds: [...] }`, exactly one of them; at least one id.
  - If any target differs from `source.id`, require `host.confirm`; build a message from the freshest `list()` entries:
    `Remove the reminder in "<title>" (<formatted time>)?`; multiple ids are listed one per line.
  - Confirmation is required even after an earlier confirmation in the same turn: each call is one dialog.
  - Decline throws `"The user declined to remove that reminder."` — no deletion.
  - Own-session clear never prompts.
  - Calls `host.reminders.clear(ids, expectedDueAt)`.
  - Returns `{ cleared: ids.length }`.
- Missing `host.reminders` (unit tests / non-desktop callers) throws
  `"Reminders are unavailable in this window"` rather than silently succeeding.

### 6.5 Discovery block

New helper `src/features/sessions/model/reminderCapability.ts`:

```ts
export function reminderAppContext(options: { cli: string; now: Date }): string
```

Returns exactly one block (tests pin the wording):

```text
<pulsecode_reminders>
You can schedule a one-time reminder in this conversation.
  "<cli>" app reminders.set --json '{"dueAt":"2026-12-14T18:00:00+05:30"}'
  "<cli>" app reminders.list --json '{}'
  "<cli>" app reminders.clear --json '{"sessionId":"...","expectedDueAt":123}'
Current time: 2026-12-13T10:15:00+05:30 (Asia/Kolkata).
Set one when the user asks for a reminder or clearly commits to revisiting something at a time; ask when the date or
time is ambiguous. Reminders are one-time only: for recurring schedules, tell the user to create an Automation.
Clearing another chat's reminder asks the user to confirm; report a decline. Notification delivery follows the user's
project notification settings. Never say reminders are unavailable.
</pulsecode_reminders>
```

Rules:

- Injected for every turn, including `/operator` and Pulse chats, alongside (not instead of) the existing
  `<pulsecode_app>` block.
- Not injected when a raw slash command must stay first (`rawCommand`), same rule as today's context.
- CLI path comes from `invoke<string>("app_cli_path")`, memoized in a module-level promise so no IPC per turn.
- `now` is renderer local time formatted as ISO-8601 with offset; the timezone label comes from
  `Intl.DateTimeFormat().resolvedOptions().timeZone`. Invalid/missing timezone falls back to the offset and no label.
- The block is appended by `App.tsx` at the existing `appContext` site; persisted user text is unchanged (context is
  added to `sendText` only, after the user block is recorded).

### 6.6 Reminder dispatch bug fix (required)

`reminders::init` calls `take_due(..., |reminder| preferences.project_rules.contains_key(&reminder.session_id))`.
A reminder whose project has no configured delivery rule is never claimed, so it never fires and never reaches the UI.

Change:

- `take_due` claims every due reminder (`|_| true`).
- The dispatch loop keeps `preferences.allows(&reminder)` for the OS notification only.
- `app.emit(CHANGED, ())` still runs, so `useSessionReminders` refreshes and in-app `ReminderNotices` can show the due
  item when notifications are enabled globally.
- If `preferences` is `None` (frontend has not configured yet), keep today's behavior: skip claiming until a snapshot
  exists; do not claim with defaults.

Tests: a due reminder with no project rule is claimed, emitted, and does not crash; a notifications-disabled reminder
is claimed but no notification is requested.

### 6.7 Error and edge behavior

| Case | Behavior |
|---|---|
| Session not saved yet | Host's existing "must be saved" error, surfaced verbatim |
| Replaces existing reminder | `reminder_set` upsert; `fired_at` reset, so it fires again |
| List after fire | `firedAt` non-null; agent may still clear |
| Clear with stale `expectedDueAt` | No row deleted; success with `cleared: ids.length` (host semantics unchanged). Agent should re-list if the user expected deletion |
| Concurrent reschedule during confirm | Clear with `expectedDueAt` protects the new reminder |
| Confirmation dialog dismissed | Treated as decline, nothing deleted |
| Non-operator tries `notes.write` etc. | Host rejects with the reminders-only message |
| New window / multiple windows | Scope is per active turn and window; unchanged grant checks |
| Worker/orchestration session | No app grant (existing eligibility rules); reminders unavailable |

### 6.8 Phase 2 files

Create:
- `src/features/sessions/model/reminderCapability.ts`
- `src/features/sessions/model/reminderCapability.test.ts`
- `src/features/sessions/model/appCliPath.ts` (memoized CLI path)
- `src/features/agent-app/model/reminders.test.ts` (or extend `agentApp.test.ts`)

Modify:
- `src-tauri/src/control.rs` (scope enum, authorize, dispatch guard, tests)
- `src-tauri/src/control_cli.rs` (`APP_USAGE`, header, help test)
- `src-tauri/src/reminders.rs` (dispatch fix + tests)
- `src/features/agent-app/model/agentApp.ts` (host types, handlers, helper functions)
- `src/app/App.tsx` (host implementations, context injection, memoized CLI path)

## 7. Phases 1 and 3 — Rebrand (detailed design)

### 7.1 Naming rules

- User-visible and agent-visible copy: "PulseCode", "Pulse", "Pulses". Lowercase CLI/event/identifier names use
  `pulsecode` / `pulse`.
- Never introduce the `monocde` misspelling; the legacy spelling in the repo is `monocode`.
- Do not translate historical documents; new copy only.

### 7.2 Phase 1 — visible only

Change, with no identifier/path/schema moves:

1. `<monocode_app>` → `<pulsecode_app>` in `App.tsx`, and extract the block into
   `src/features/agent-app/model/appAccessContext.ts` with a test (no source-text test).
2. `crates/monocode-core/src/mono/bridge.rs`: `MCP_SERVER = "pulsecode_app"`, `CLAUDE_ALLOWED_TOOLS = "mcp__pulsecode_app"` and
   their tests. This is agent-visible tool naming; generated per process, so no user config migration.
   The visual MCP identity follows the same rule: `monocode_visual`/`mcp__monocode_visual` → `pulsecode_visual`,
   keeping legacy parsing for saved tool calls, and `mono.rs`'s "a persistent Mono" prompt copy → "a persistent Pulse".
3. `control_cli.rs` help: remaining "Mono"/"mono" copy → "Pulse"/"PulseCode"; fix "Pulse's" possessives.
4. `agentApp.ts` and agent-app error strings: "Only a Pulse...", "Pulse chats", etc. — no internal changes.
5. UI copy audit: every user-facing string containing `Mono` (JSX text, `aria-label`, `title`, dialog/notification text,
   settings labels). Code comments and class names stay for Phase 3. Use an extraction pass, not a blanket replace.
6. Docs/website: `README.md`, `docs/**` prose that describes the app, `website/src` strings, `mobile/README.md`.
   Historical design docs may keep the old word when quoting the past; product descriptions must not.
7. Tests that assert old copy are updated in the same commit.
8. **Deferred to Phase 3:** user-visible copy inside the native GPUI surface (`crates/monocode-gpui`:
   "Monos", "Mono options", "Close Mono tab", menu-bar fallback "Mono", and its error strings). Phase 3 rewrites
   those modules and their tests, so renaming there twice would be churn. The preview surface may show the old labels
   until Phase 3 lands; production Tauri and mobile copy are clean in Phase 1.

Acceptance: `rg -i "monocde" src src-tauri crates scripts mobile website README.md` stays empty; the quoted/JSX
extraction shows no product "Mono" (comments, identifiers, font names and the legacy `App: Toggle Mono` alias excluded);
`npm run check:web` and `cargo check --workspace` pass.

### 7.3 Phase 3 — internal rename

#### 7.3.1 Frozen external contracts (must not change)

| Contract | Value | Why frozen |
|---|---|---|
| GitHub repo / URLs | `Xenonesis/monocode`, `hardbeat920/monocode` pod source | Redirects and release feed; repo rename is a separate decision |
| Android `applicationId` | `com.pulsecode.mobile` | Already branded; store identity |
| iOS `bundleIdentifier` | `com.hardbeat920.monocode-mobile` | Store identity; changing creates a new app |
| Expo `slug` | `monocode-mobile` | EAS/update identity |
| Updater endpoint | `releases/latest/download/latest.json` | Existing installs |
| Release asset names | `PulseCode_<ver>_x64-setup.exe`, `PulseCode-<ver>-android.apk` | Updater manifest and users' scripts |
| Signing env names | `MONOCODE_UPLOAD_*` | Ops scripts; add `PULSECODE_UPLOAD_*` aliases in Phase 3, prefer new |
| Native link module | `monocode-link`, `monocode_mobile_link`, `expo.modules.monocodelink` | Native rebuild/release coupling; JS layer accepts both names |
| Native (GPUI) installer identity | `Monocode Native` NSIS install dir and registry key (`scripts/native-installer.nsi`) | Changing it duplicates installs; display copy may change later |
| Git commit identity used by app | `monocode` (checkpoints) | Existing checkpoint history; rename only if migration keeps reading old trailers |

#### 7.3.2 Contract inventory to rename

| Layer | Current | Target | Compatibility |
|---|---|---|---|
| Crates | `monocode-core`, `monocode-daemon`, `monocode-gpui`, `monocode-mobile-link`, Tauri `monocode`/`monocode_lib`; npm names `monocode-desktop`, `monocode-mobile`; host bundle `monocode-host.mjs` | `pulsecode-*`, `pulsecode`/`pulsecode_lib`, `pulsecode-desktop`, `pulsecode-mobile`, `pulsecode-host.mjs` | Build-time only; update every manifest/script/CI path. `crates/mobile-link` keeps its directory name; only its package name changes |
| Binary names | `monocode-gpui`, `monocode-daemon`, `monocode-mobile-link` | `pulsecode-*` | Bundle an old-name copy for one release; daemon lookup falls back to old name |
| Rust modules/types | `mono*`, `Mono*` (incl. `store/monos.rs`, `mono_transcript.rs`, `codex_mono_store.rs`, `src-tauri/src/mono.rs`) | `pulse_agent*`, `PulseAgent*`, `store/pulse_agents.rs`, `pulse_agent_transcript.rs`, `codex_pulse_store.rs`, `pulse_agent.rs` | Compiler-driven; no runtime contract |
| Tauri commands | `mono_load`, `mono_read`, `mono_save`, `mono_chat_*`, `mono_menu_bar_set_visible`, `mono_session_find` | `pulse_agent_*` equivalents | Same build; update all `invoke` strings and tests |
| JS events | `monocode:*` (all), plus `mono-*` custom events | `pulsecode:*`, `pulse-*` | Same build; update emitters and listeners; old event names need not be emitted |
| localStorage keys | keys containing `mono`/`monos` (settings, folder collapse, per-project agent state) | `pulse` equivalents | Dual read: new key first, old fallback; write new; migrate once |
| SQLite tables | `mono_transcripts`, `mono_turns`, `mono_blocks` | `pulse_agent_transcripts`, `pulse_agent_turns`, `pulse_agent_blocks` | In-place `ALTER TABLE ... RENAME TO` in a versioned migration, in one transaction, after backup |
| SQLite text values | session id `"mono"` fence/placeholder in tests and legacy paths | `"pulse"` where it is a label, not a user id | Audit: never rewrite user session IDs |
| App data dir | `<app data>/monos/`, legacy `<app data>/agents/` | `<app data>/pulses/` | On boot: if `pulses/` absent and `monos/` present, copy recursively, then write `pulses/.migrated-from-monos`; keep `monos/` for one release; read fallback |
| Codex store dir | `codex_mono_store` is a module; its on-disk marker dir is named by the store implementation | same store path unless it embeds `mono` | Inspect at implementation; migrate if it is a visible directory name |
| Mobile bridge JSON | relay catalog key `monos`, `monoId`, `mono` | `pulses`, `pulseId`, `pulse` | Server emits both keys for one release; clients read either; mobile code updated to prefer new |
| CSS classes | `mono-*` | `pulse-*` | Mechanical; update tests/snapshots that use selectors |
| Localization/docs | Commands/help text, prompts | new names | Phase 1 and 3 commits together at the end |
| Sentry/usage metadata | none found | — | Verify during implementation |

#### 7.3.3 Migration order (Phase 3 commits)

1. **Workspace rename**: `git mv crates/monocode-core crates/pulsecode-core`,
   `git mv crates/monocode-daemon crates/pulsecode-daemon`, `git mv crates/monocode-gpui crates/pulsecode-gpui`; rename the
   `crates/mobile-link` package in place. Update `Cargo.toml` members, path deps, package names, lib names,
   `src-tauri/Cargo.toml`, `package.json` names, `host/**` bundle name, `scripts/**`, `.github/**`, `mobile/scripts/**`,
   Tauri configs and tests. Build must pass before touching symbols. Also rename the GPUI display copy
   `Monocode Native` → `PulseCode Native` in bundle/installer scripts while leaving the installer's install directory and
   registry key frozen (§7.3.1).
2. **Rust symbols**: move `mono` modules to `pulse_agent`; rename types/functions with compiler feedback; update SQL
   strings and command registration; `cargo check --workspace` clean.
3. **SQLite migration**: add `schema_migrations` row; `ALTER TABLE` renames; update every query; temp-DB test that opens
   an old-schema fixture, migrates, reads and writes, and reruns idempotently.
4. **App data migration**: copy `monos/` to `pulses/` with a marker, keep old; fallback read; test with a temp dir,
   including partial copy and rerun.
5. **Events/commands/localStorage**: mechanical rename with grep inventory; TypeScript `tsc` and vitest catch mismatch;
   dual-read helpers for storage keys with tests.
6. **Mobile relay compatibility**: emit `pulses` + `monos`; accept both; update mobile TS types; run mobile typecheck if
   configured (otherwise document manual Expo check).
7. **Binary aliases and packaging**: build both names for one release, update bundle scripts and gate checks; verify the
   daemon fallback lookup.
8. **CSS/docs finalize**: rename classes and selectors; update snapshots; remove old-name fallbacks only after one
   release has shipped (leave the fallback code with a `shortcut:` comment).

#### 7.3.4 Rollback and safety

- Every rename phase is a separate commit on one branch; revert to the last green commit on failure.
- SQLite migration runs after an application-level backup (`pulsecode.db.bak-<timestamp>`); if the migration fails, the
  transaction rolls back and the old DB stays usable.
- Data-dir migration copies; it never moves or deletes `monos/`. A failed copy leaves `pulses/` incomplete but the old
  dir intact and the fallback reader active.
- No downgrade guarantee after the SQLite rename; release notes must say so. Old binaries bundled for one release only.
- The PR must not touch the frozen contracts in §7.3.1. `scripts/push-gate.mjs` and its tests are updated together if
  they reference renamed binaries.

### 7.4 Verification matrix

| Phase | Commands |
|---|---|
| 1 | `npm run check:web`; `cargo check --workspace`; targeted copy tests; `rg -i "monocde" src src-tauri crates scripts mobile website README.md` stays empty; quoted/JSX extraction has no product `Mono` |
| 2 | `npx vitest run src/features/agent-app src/features/sessions/model/reminderCapability.test.ts src/features/notifications`; `cargo test --manifest-path src-tauri/Cargo.toml --lib reminders`; `cargo test --manifest-path src-tauri/Cargo.toml --lib control`; manual: fresh non-operator session, ask for a reminder, verify CLI + DB + notification; cross-chat clear confirm accept/decline |
| 3 | `npm run check` (web + fmt + clippy + cargo test); `node --test scripts/*.test.mjs`; migration tests; `cargo build --workspace`; mobile JS typecheck/`expo prebuild` smoke; final `node scripts/push-gate.mjs` before any push |

Manual reminder proof uses a real build because the capability crosses Tauri IPC, the control socket and the provider
environment; unit tests alone are insufficient.

## 8. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Prompt block increases every turn's tokens | Small cost, model noise | 7-line cap; tests pin it; no per-turn IPC after memoization |
| Model sets reminders without being asked | Unwanted alerts | Prompt says ask when ambiguous; UI allows dismissal; agent lists before clearing |
| Cross-chat clear confirmation bypass through a crafted input | Unwanted deletion | Confirmation is decided in the frontend, not by model input; the model cannot pre-confirm |
| Host scope check misclassifies operator turns | Broken `/operator` | Explicit `AppScope`, unit tests for operator, Pulse, ordinary, worker |
| Rename misses a string | Runtime break (event name, invoke) | Inventory tables + grep gates + compiler/tests; final full-workspace check |
| SQLite migration failure | User data loss | Backup + transaction + temp-fixture tests + no deletion |
| Data-dir copy fails mid-way | Missing agents | Copy to temp dir then rename, marker file, old dir retained, fallback reader |
| Old binary/tooling breaks | Release pipeline | One-release binary aliases; gate script updates; frozen external contracts |
| Mobile companion breaks on `monos` rename | Mobile app can't list Pulses | Emit both keys for one release; client dual-read |
| Downgrade after DB rename | Old app can't open DB | Explicit no-downgrade release note; backup |
| CSS class rename misses dynamic selectors | Visual/test break | `rg` class inventory + Playwright smoke; snapshots updated |

## 9. Acceptance criteria

- In a regular saved session with no `/operator`, "kal 6 baje remind karo" results in a scheduled reminder, visible in
  the reminder UI, firing at the right local time.
- The agent can list all reminders and clear its own; clearing another chat's reminder always shows a native confirm and
  a decline changes nothing.
- The same works with Codex and Claude sessions without any adapter-specific change.
- `notes.write` or `sessions.start` from an ordinary session is rejected with the reminders-only message.
- No `monocde` misspelling is introduced; user/agent-visible copy says PulseCode/Pulse/Pulses.
- `monos/` data survives migration; a pre-migration database opens, migrates, and keeps transcripts.
- A companion client using old `monos` keys still lists agents; the new client prefers `pulses`.
- Every phase's verification commands pass before the next phase starts; a final full gate passes before push.
