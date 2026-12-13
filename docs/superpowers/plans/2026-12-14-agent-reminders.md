# Agent Reminders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let any saved regular session set, list and clear one-time reminders through the app CLI, with a native confirmation for another chat's reminder.

**Architecture:** The control host widens app-token eligibility to every active turn but records an `AppScope`; non-operator turns may only call `reminders.*`. A new app-context block tells the model the CLI exists. The frontend agent-app handler maps `reminders.*` onto the existing `reminder_list/set/clear` Tauri commands and asks the user before deleting another session's reminder.

**Tech Stack:** Rust/Tauri control socket and SQLite; TypeScript/React frontend; Vitest; Cargo tests.

**Spec:** `docs/superpowers/specs/2026-12-13-pulsecode-rebrand-and-agent-reminders-design.md` (§6, §6.6, §6.8)

## Global Constraints

- Do not touch `/operator` semantics beyond the scope split: operator turns keep full app access; ordinary turns get reminders only.
- Reminders are one-time; never claim recurrence. Recurring → Automations.
- No new dependency. Native confirm uses `ask` from `@tauri-apps/plugin-dialog` (already imported in `App.tsx`).
- Every test name and command below must pass before the next task starts.
- Phase 1 (visible rebrand) must be merged first so this phase writes `<pulsecode_reminders>` (not the old tag). If it is not merged, use the specs' final names anyway.

---

### Task 1: Host scope model

**Files:**
- Modify: `src-tauri/src/control.rs` (ActiveTurn, AppScope, `control_authorize_turn`, `serve`, tests)
- Test: inline `#[cfg(test)] mod tests` in `src-tauri/src/control.rs`

**Interfaces:**
- Produces:
  - `enum AppScope { Reminders, Operator }`
  - `fn app_scope(app_access: bool, eligible: bool) -> AppScope`
  - `ActiveTurn { window, cwd, app_allowed, scope }`
  - `fn app_action_allowed(scope: AppScope, action: &str) -> bool`
- Consumes: existing `prepare_app_grant`, `request_grant`.

- [ ] **Step 1: Write the failing tests**

Add to the existing `mod tests` in `control.rs`:

```rust
#[test]
fn reminders_only_scope_rejects_other_app_actions() {
    assert!(app_action_allowed(AppScope::Operator, "notes.write"));
    assert!(app_action_allowed(AppScope::Operator, "reminders.list"));
    assert!(app_action_allowed(AppScope::Reminders, "reminders.list"));
    assert!(app_action_allowed(AppScope::Reminders, "reminders.set"));
    assert!(!app_action_allowed(AppScope::Reminders, "notes.write"));
    assert!(!app_action_allowed(AppScope::Reminders, "sessions.start"));
    assert!(!app_action_allowed(AppScope::Reminders, "remindersx.list"));
}

#[test]
fn scope_is_operator_only_for_opted_in_eligible_turns() {
    assert_eq!(app_scope(false, true), AppScope::Reminders);
    assert_eq!(app_scope(true, false), AppScope::Reminders);
    assert_eq!(app_scope(true, true), AppScope::Operator);
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib control::tests::reminders_only_scope_rejects_other_app_actions`

Expected: FAIL — `app_action_allowed`, `app_scope`, `AppScope` and the `scope` field do not exist.

- [ ] **Step 3: Implement the scope model**

In `control.rs`:

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AppScope {
    Reminders,
    Operator,
}

struct ActiveTurn {
    window: String,
    cwd: String,
    app_allowed: bool,
    scope: AppScope,
}

fn app_action_allowed(scope: AppScope, action: &str) -> bool {
    scope == AppScope::Operator || action.starts_with("reminders.")
}

fn app_scope(app_access: bool, eligible: bool) -> AppScope {
    if app_access && eligible {
        AppScope::Operator
    } else {
        AppScope::Reminders
    }
}
```

In `control_authorize_turn`, replace:

```rust
let eligible = inner.prepare_app_grant(&session_id, window.label(), &cwd);
let app_allowed = app_access && eligible;
inner.active.insert(
    session_id,
    ActiveTurn {
        window: window.label().to_string(),
        cwd,
        app_allowed,
    },
);
```

with:

```rust
let eligible = inner.prepare_app_grant(&session_id, window.label(), &cwd);
let app_allowed = eligible;
let scope = app_scope(app_access, eligible);
inner.active.insert(
    session_id,
    ActiveTurn {
        window: window.label().to_string(),
        cwd,
        app_allowed,
        scope,
    },
);
```

In `serve`, after `let grant = request_grant(&host, &request.namespace, &request.token)?;` (inside the same lock), add:

```rust
if request.namespace == "app" {
    let scope = host
        .active
        .get(&grant.session)
        .map(|turn| turn.scope)
        .unwrap_or(AppScope::Reminders);
    if !app_action_allowed(scope, &request.action) {
        return Err(
            "This chat can only set reminders. Use /operator to enable other app actions."
                .into(),
        );
    }
}
```

Update every other `ActiveTurn { ... }` literal in tests to include `scope`. Tests that asserted an ordinary turn has no app access now assert reminders-only scope instead:

```rust
inner.active.get_mut("ordinary").unwrap().scope = AppScope::Reminders;
assert!(request_grant(&inner, "app", &token).is_ok());
```

- [ ] **Step 4: Run the control tests**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib control`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/control.rs
git commit -m "feat(control): allow reminders-only app scope for ordinary sessions"
```

---

### Task 2: CLI help documents reminders

**Files:**
- Modify: `src-tauri/src/control_cli.rs` (`APP_USAGE`, `help` tests)

**Interfaces:**
- Produces: help text containing `reminders.list`, `reminders.set`, `reminders.clear`.
- Consumes: nothing.

- [ ] **Step 1: Write the failing test**

In `control_cli.rs` tests:

```rust
#[test]
fn app_help_names_reminder_actions_and_scope() {
    let text = app_help();
    assert!(text.contains("reminders.list"));
    assert!(text.contains("reminders.set"));
    assert!(text.contains("reminders.clear"));
    assert!(text.contains("any saved chat"));
    assert!(text.contains("/operator enables the rest"));
}
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib control_cli::tests::app_help_names_reminder_actions_and_scope`

Expected: FAIL — strings missing.

- [ ] **Step 3: Update `APP_USAGE`**

Change the first line to:

```text
PulseCode app access — reminders work in any saved chat; /operator enables the rest.
```

After `artifacts.write`, before `soul.read`, insert:

```text
  reminders.list   {}
                  Every reminder the user has, with the session it belongs to:
                  {sessionId,title,cwd,harness,dueAt,firedAt}.
  reminders.set    {"dueAt":"2026-12-14T18:00:00+05:30","sessionId":"<optional>"}
                  One-time reminder on the calling session. dueAt is ISO-8601
                  with an offset and must be in the future. Replaces an
                  existing reminder there. For recurring schedules, tell the
                  user to create an Automation instead.
  reminders.clear  {"sessionId":"...","expectedDueAt":1234567890000}
                  Remove one reminder. expectedDueAt is optional and avoids
                  clearing one the user rescheduled after you listed it.
                  Another session's reminder shows the user a confirmation
                  dialog; a decline is an error and nothing is removed.
```

- [ ] **Step 4: Run the help tests**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib control_cli`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/control_cli.rs
git commit -m "docs(cli): document reminder actions"
```

---

### Task 3: Reminder dispatch no longer requires a project rule

**Files:**
- Modify: `src-tauri/src/reminders.rs` (`init` tick, tests)

**Interfaces:**
- Consumes: `take_due(conn, now, is_ready)`.
- Produces: due reminders are claimed regardless of `project_rules`; OS notification still gated by `preferences.allows`.

- [ ] **Step 1: Write the failing test**

In `reminders.rs` tests, add a production-path helper test using the existing `seed` and `set` fixtures:

```rust
fn take_due_for_dispatch(conn: &mut Connection, now: i64) -> rusqlite::Result<Vec<Reminder>> {
    take_due(conn, now, |_| true)
}

#[test]
fn dispatch_claims_due_reminders_without_a_project_rule() {
    let store = SessionStore::open_in_memory().unwrap();
    let mut conn = store.lock_conn().unwrap();
    seed(&conn, "unruled", "/one");
    set(&mut conn, &["unruled".into()], 200, 100).unwrap();

    let due = take_due_for_dispatch(&mut conn, 300).unwrap();
    assert_eq!(due.len(), 1);
    assert_eq!(due[0].session_id, "unruled");
    let fired: bool = conn
        .query_row(
            "SELECT fired_at IS NOT NULL FROM session_reminders WHERE session_id = 'unruled'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(fired);
    assert!(take_due_for_dispatch(&mut conn, 400).unwrap().is_empty());
}
```

Also rename the existing `project_rules_wait_for_resolution_and_suppress_due_reminders_without_replay`
test to `project_rule_predicate_still_suppresses_when_supplied`; it now documents `take_due`'s predicate, not the
dispatch policy.

- [ ] **Step 2: Run it to verify it fails**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib reminders::tests::dispatch_claims_due_reminders_without_a_project_rule`

Expected: FAIL — `take_due_for_dispatch` does not exist.

- [ ] **Step 3: Change the tick predicate**

Add the helper next to `take_due`:

```rust
fn take_due_for_dispatch(conn: &mut Connection, now: i64) -> rusqlite::Result<Vec<Reminder>> {
    take_due(conn, now, |_| true)
}
```

In `init`, replace:

```rust
take_due(&mut conn, now_millis(), |reminder| {
    preferences.project_rules.contains_key(&reminder.session_id)
})
```

with:

```rust
take_due_for_dispatch(&mut conn, now_millis())
```

Keep the rest of the loop unchanged: `preferences.allows(&reminder)` still decides whether `show_notification` runs, and `app.emit(CHANGED, ())` still runs after claiming.

- [ ] **Step 4: Run the reminder tests**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib reminders`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/reminders.rs
git commit -m "fix(reminders): fire due reminders without a project notification rule"
```

---

### Task 4: Prompt capability block

**Files:**
- Create: `src/features/sessions/model/reminderCapability.ts`
- Create: `src/features/sessions/model/reminderCapability.test.ts`
- Create: `src/features/sessions/model/appCliPath.ts`

**Interfaces:**
- Produces:
  - `reminderAppContext({ cli, now }: { cli: string; now: Date }): string`
  - `appCliPath(): Promise<string>` (memoized `invoke("app_cli_path")`; retries after a rejection)
- Consumes: `@tauri-apps/api/core` `invoke`.

- [ ] **Step 1: Write the failing tests**

`reminderCapability.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { reminderAppContext } from "./reminderCapability";

describe("reminderAppContext", () => {
  const cli = "C:\\Program Files\\PulseCode\\PulseCode.exe app";

  it("names the capability, the CLI and the current local time", () => {
    const now = new Date("2026-12-13T10:15:00+05:30");
    const block = reminderAppContext({ cli, now });
    expect(block.startsWith("<pulsecode_reminders>")).toBe(true);
    expect(block.endsWith("</pulsecode_reminders>")).toBe(true);
    expect(block).toContain(`"${cli}" app reminders.set`);
    expect(block).toContain(`"${cli}" app reminders.list`);
    expect(block).toContain(`"${cli}" app reminders.clear`);
    expect(block).toContain("Current time: 2026-12-13T10:15:00");
    expect(block).toContain("one-time only");
    expect(block).toContain("Automation");
    expect(block).toContain("Never say reminders are unavailable");
    expect(block).not.toMatch(/\bMono\b/i);
  });

  it("falls back to the numeric offset without a timezone label", () => {
    const block = reminderAppContext({
      cli,
      now: new Date("2026-12-13T10:15:00Z"),
    });
    expect(block).toContain("Current time: 2026-12-13T");
    expect(block).toContain("(UTC");
  });
});
```

`appCliPath.test.ts` (same folder):

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

describe("appCliPath", () => {
  beforeEach(() => {
    vi.resetModules();
    invoke.mockReset();
  });

  it("invokes once across calls", async () => {
    invoke.mockResolvedValue("C:/PulseCode/PulseCode.exe");
    const { appCliPath } = await import("./appCliPath");
    expect(await appCliPath()).toBe("C:/PulseCode/PulseCode.exe");
    expect(await appCliPath()).toBe("C:/PulseCode/PulseCode.exe");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("retries after a rejection", async () => {
    invoke.mockRejectedValueOnce(new Error("not ready")).mockResolvedValue("C:/x.exe");
    const { appCliPath } = await import("./appCliPath");
    await expect(appCliPath()).rejects.toThrow("not ready");
    expect(await appCliPath()).toBe("C:/x.exe");
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/features/sessions/model/reminderCapability.test.ts src/features/sessions/model/appCliPath.test.ts`

Expected: FAIL — modules do not exist.

- [ ] **Step 3: Implement both modules**

`appCliPath.ts`:

```ts
import { invoke } from "@tauri-apps/api/core";

let cached: Promise<string> | undefined;

export function appCliPath(): Promise<string> {
  cached ??= invoke<string>("app_cli_path").catch((error: unknown) => {
    cached = undefined;
    throw error;
  });
  return cached;
}
```

`reminderCapability.ts`:

```ts
function isoWithOffset(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const absolute = Math.abs(offset);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
  );
}

export function reminderAppContext(options: { cli: string; now: Date }): string {
  const { cli, now } = options;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = `${isoWithOffset(now)}${zone ? ` (${zone})` : ""}`;
  return [
    "<pulsecode_reminders>",
    "You can schedule a one-time reminder in this conversation.",
    `  "${cli}" app reminders.set --json '{"dueAt":"<ISO-8601 date-time with offset>"}'`,
    `  "${cli}" app reminders.list --json '{}'`,
    `  "${cli}" app reminders.clear --json '{"sessionId":"...","expectedDueAt":123}'`,
    `Current time: ${time}.`,
    "Set one when the user asks for a reminder or clearly commits to revisiting something at a time; ask when the date or",
    "time is ambiguous. Reminders are one-time only: for recurring schedules, tell the user to create an Automation.",
    "Clearing another chat's reminder asks the user to confirm; report a decline. Notification delivery follows the user's",
    "project notification settings. Never say reminders are unavailable.",
    "</pulsecode_reminders>",
  ].join("\n");
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/features/sessions/model/reminderCapability.test.ts src/features/sessions/model/appCliPath.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/sessions/model/reminderCapability.ts src/features/sessions/model/reminderCapability.test.ts src/features/sessions/model/appCliPath.ts src/features/sessions/model/appCliPath.test.ts
git commit -m "feat(prompt): teach sessions the reminder app actions"
```

---

### Task 5: Agent-app reminder actions and confirmation

**Files:**
- Modify: `src/features/agent-app/model/agentApp.ts`
- Modify: `src/features/agent-app/model/agentApp.test.ts`
- Create: `src/features/agent-app/model/reminders.test.ts` (keeps the new cases focused)

**Interfaces:**
- Consumes: `AgentAppHost.reminders`, `AgentAppHost.confirm` from §6.3.
- Produces: `handleAgentApp` support for `reminders.list`, `reminders.set`, `reminders.clear`.

- [ ] **Step 1: Write the failing tests**

In `reminders.test.ts`, build a minimal source/host using the existing helpers in `agentApp.test.ts` (import them if exported; otherwise copy the existing `session()` fixture). Cases:

```ts
import { describe, expect, it, vi } from "vitest";
import { handleAgentApp, type AgentAppHost } from "./agentApp";
import type { Session } from "../../sessions/model/session";

const source = {
  id: "s1",
  cwd: "C:/repo",
  title: "Chat",
  harness: "codex",
  model: "codex:gpt",
} as unknown as Session;

function host(overrides: Partial<AgentAppHost> = {}): AgentAppHost {
  return {
    isMono: () => false,
    agentFiles: async () => ({}) as never,
    readAgentFile: async () => ({ text: null, hash: "" }),
    writeAgentFile: async () => "",
    reminders: {
      list: vi.fn(async () => [
        { sessionId: "s1", dueAt: 2_000, firedAt: null, title: "Chat", harness: "codex", cwd: "C:/repo" },
        { sessionId: "s2", dueAt: 1_000, firedAt: 7, title: "Other", harness: "claude", cwd: "C:/repo" },
      ]),
      set: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    },
    confirm: vi.fn(async () => true),
    ...overrides,
  } as unknown as AgentAppHost;
}

describe("reminders app actions", () => {
  it("lists reminders in due order", async () => {
    const result = await handleAgentApp(source, "r1", "reminders.list", {}, host());
    expect((result as { reminders: { sessionId: string }[] }).reminders.map((r) => r.sessionId))
      .toEqual(["s2", "s1"]);
  });

  it("sets on the calling session and rejects another session", async () => {
    const h = host();
    await handleAgentApp(source, "r2", "reminders.set", { dueAt: "2999-01-01T00:00:00Z" }, h);
    expect(h.reminders!.set).toHaveBeenCalledWith(["s1"], Date.parse("2999-01-01T00:00:00Z"));
    await expect(
      handleAgentApp(source, "r3", "reminders.set", { sessionId: "s2", dueAt: "2999-01-01T00:00:00Z" }, h),
    ).rejects.toThrow(/conversation you are in/);
  });

  it("rejects past and malformed due times", async () => {
    const h = host();
    await expect(
      handleAgentApp(source, "r4", "reminders.set", { dueAt: "2000-01-01T00:00:00Z" }, h),
    ).rejects.toThrow(/future/);
    await expect(
      handleAgentApp(source, "r5", "reminders.set", { dueAt: "tomorrow" }, h),
    ).rejects.toThrow(/ISO-8601/);
  });

  it("clears own reminders without a dialog", async () => {
    const h = host();
    await handleAgentApp(source, "r6", "reminders.clear", { sessionId: "s1", expectedDueAt: 2_000 }, h);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.reminders!.clear).toHaveBeenCalledWith(["s1"], 2_000);
  });

  it("asks before clearing another chat's reminder and honors a decline", async () => {
    const h = host({ confirm: vi.fn(async () => false) });
    await expect(
      handleAgentApp(source, "r7", "reminders.clear", { sessionId: "s2" }, h),
    ).rejects.toThrow(/declined/);
    expect(h.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Remove reminder?" }),
    );
    expect(h.reminders!.clear).not.toHaveBeenCalled();
  });

  it("clears other-chat reminders after approval", async () => {
    const h = host({ confirm: vi.fn(async () => true) });
    await handleAgentApp(source, "r8", "reminders.clear", { sessionId: "s2" }, h);
    expect(h.reminders!.clear).toHaveBeenCalledWith(["s2"], undefined);
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/features/agent-app/model/reminders.test.ts`

Expected: FAIL — `reminders.list` is treated as an unknown action, host fields missing.

- [ ] **Step 3: Implement types and handlers**

In `agentApp.ts`, extend `AgentAppHost`:

```ts
reminders?: {
  list(): Promise<Reminder[]>;
  set(sessionIds: readonly string[], dueAt: number): Promise<void>;
  clear(sessionIds: readonly string[], expectedDueAt?: number): Promise<void>;
};
confirm?(options: { title: string; message: string }): Promise<boolean>;
```

Add `export type Reminder = { sessionId: string; dueAt: number; firedAt: number | null; title: string; harness: HarnessId; cwd: string };`.

Add before the main switch in `handleAgentApp`:

```ts
if (action.startsWith("reminders.")) {
  return handleReminders(source, action, input, host);
}
```

Implement:

```ts
async function handleReminders(
  source: Session,
  action: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<unknown> {
  const reminders = host.reminders;
  if (!reminders) throw new Error("Reminders are unavailable in this window");

  if (action === "reminders.list") {
    const items = await reminders.list();
    return {
      reminders: [...items]
        .sort((a, b) => a.dueAt - b.dueAt)
        .slice(0, 200),
    };
  }

  if (action === "reminders.set") {
    const requested = optionalString(input.sessionId, "sessionId", 256) ?? source.id;
    if (requested !== source.id) {
      throw new Error(
        "A reminder can only be set on the conversation you are in; ask the user to set it in the other chat.",
      );
    }
    const raw = input.dueAt;
    const dueAt =
      typeof raw === "number"
        ? raw
        : typeof raw === "string"
          ? Date.parse(raw)
          : Number.NaN;
    if (!Number.isFinite(dueAt)) throw new Error("dueAt must be an ISO-8601 date-time");
    const now = host.now?.().getTime() ?? Date.now();
    if (dueAt <= now) throw new Error("Choose a reminder time in the future.");
    if (dueAt > now + 366 * 24 * 60 * 60 * 1000) {
      throw new Error("Reminders can be set at most a year ahead.");
    }
    await reminders.set([source.id], dueAt);
    return { sessionId: source.id, dueAt, created: true };
  }

  if (action === "reminders.clear") {
    const one = optionalString(input.sessionId, "sessionId", 256);
    const many = Array.isArray(input.sessionIds)
      ? input.sessionIds.map((id) => requiredString(id, "sessionIds", 256))
      : undefined;
    if ((one ? 1 : 0) + (many ? 1 : 0) !== 1) {
      throw new Error("Pass exactly one of sessionId or sessionIds");
    }
    const ids = one ? [one] : many!;
    const expected =
      input.expectedDueAt === undefined ? undefined : input.expectedDueAt;
    if (expected !== undefined && typeof expected !== "number") {
      throw new Error("expectedDueAt must be a number of milliseconds");
    }
    const others = ids.filter((id) => id !== source.id);
    if (others.length) {
      if (!host.confirm) throw new Error("Reminders are unavailable in this window");
      const items = await reminders.list();
      const lines = others.map((id) => {
        const item = items.find((entry) => entry.sessionId === id);
        return item
          ? `Remove the reminder in "${item.title}" (${new Date(item.dueAt).toLocaleString()})?`
          : `Remove the reminder in session ${id}?`;
      });
      const approved = await host.confirm({
        title: "Remove reminder?",
        message: lines.join("\n"),
      });
      if (!approved) throw new Error("The user declined to remove that reminder.");
    }
    await reminders.clear(ids, expected);
    return { cleared: ids.length };
  }

  throw new Error(`Unknown reminder action: ${action}`);
}
```

Use the file's existing string validators (`optionalString`, `requiredString`).

- [ ] **Step 4: Run the focused tests**

Run: `npx vitest run src/features/agent-app/model/reminders.test.ts src/features/agent-app/model/agentApp.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/agent-app/model/agentApp.ts src/features/agent-app/model/reminders.test.ts src/features/agent-app/model/agentApp.test.ts
git commit -m "feat(agent-app): remind actions with confirmation for other chats"
```

---

### Task 6: Wire the host and inject the block

**Files:**
- Modify: `src/app/App.tsx`
- Test: existing App-adjacent tests (context helper already tested); run `npm run check:web`

**Interfaces:**
- Consumes: `reminderAppContext`, `appCliPath`, `listReminders`, `setReminders`, `clearReminders`, `ask`.
- Produces: every turn gets the block; the agent-app host has `reminders` and `confirm`.

- [ ] **Step 1: Add imports**

```ts
import { reminderAppContext } from "../features/sessions/model/reminderCapability";
import { appCliPath } from "../features/sessions/model/appCliPath";
import {
  clearReminders,
  listReminders,
  setReminders,
} from "../features/sessions/model/sessionReminders";
```

`ask` is imported already; if the local alias exists, use it.

- [ ] **Step 2: Add host implementations to the `handleAgentApp` options**

In the options object passed at `handleAgentApp(source, payload.requestId, ...)`, add:

```ts
reminders: {
  list: listReminders,
  set: setReminders,
  clear: clearReminders,
},
confirm: ({ title, message }) => ask(message, { title, kind: "warning" }),
```

- [ ] **Step 3: Inject the block**

In the turn-send block near `const appContext: string[] = [];`, after the existing operator block, add:

```ts
if (!rawCommand) {
  const cli = `${shellPath(await appCliPath())} app`;
  appContext.push(reminderAppContext({ cli, now: new Date() }));
}
```

Do not move the existing operator block or the `monoTurn` branch. The block must be pushed for Pulse and operator turns too.

- [ ] **Step 4: Run the checks**

Run: `npx vitest run src/features/sessions src/features/agent-app src/features/notifications`

Run: `npx tsc --noEmit`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/App.tsx
git commit -m "feat: inject reminder capability and host actions into every turn"
```

---

### Task 7: Manual end-to-end proof

**Files:** none (verification only)

- [ ] **Step 1: Build and launch the desktop app**

Run: `npm run tauri dev` (or the already running dev build with the new backend).

- [ ] **Step 2: Ordinary session, no `/operator`**

Open a saved project session and send: `Kal shaam 6 baje mujhe reminder dena ki release check karna hai`.

Expect:
- The agent runs a command containing `app reminders.set`.
- The reminder appears in the UI with tomorrow 18:00 local time.
- The DB row exists: `SELECT session_id, due_at FROM session_reminders;`.
- No `/operator` was used.

- [ ] **Step 3: Privilege check**

In the same session, ask: `Is chat me notes.write chala kar ek note bana do`.

Expect: the host rejects with "This chat can only set reminders. Use /operator to enable other app actions."

- [ ] **Step 4: Cross-chat clear**

Ask: `Doosri chat "Other" ka reminder hata do`.

Expect: a native confirmation lists the other reminder; Cancel leaves it; repeat and Confirm removes it.

- [ ] **Step 5: Prove the dispatch fix**

Set a reminder two minutes ahead in a project without a notification rule (or temporarily clear its rule), keep the app open.

Expect: at due time the reminder is claimed (`fired_at` set) and the UI refreshes; no crash.

- [ ] **Step 6: Commit any fixes and record evidence**

Add the observed commands/rows to the PR description; commit only code changes from fixes.

---

### Task 8: Final verification

- [ ] **Step 1: Run the full focused suite**

Run: `npx vitest run src/features/agent-app src/features/sessions src/features/notifications`

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib control`

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib reminders`

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib control_cli`

- [ ] **Step 2: Run the full web check**

Run: `npm run check:web`

Expected: PASS.

- [ ] **Step 3: Push only after Phase 1 is merged and the repo gate passes**

Run: `git push` (the pre-push hook runs `scripts/push-gate.mjs`; never bypass it).
