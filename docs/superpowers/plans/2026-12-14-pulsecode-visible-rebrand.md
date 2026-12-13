# Visible Rebrand Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every agent- and user-visible string says PulseCode/Pulse/Pulses; no `monocode`/`Mono` leaks remain outside code identifiers and historical docs.

**Architecture:** String-only changes. No identifiers, paths, DB fields, binaries or package names move in this phase. Tests that pin the old prompt block or tool name change with the copy.

**Tech Stack:** React/TypeScript, Rust (prompt/CLI text), Vitest, Cargo tests.

**Spec:** `docs/superpowers/specs/2026-12-13-pulsecode-rebrand-and-agent-reminders-design.md` (§7.1, §7.2)

## Global Constraints

- Do not rename code identifiers, files, CSS classes, events, commands or data here; Phase 3 owns those.
- Do not change frozen external contracts (spec §7.3.1): repo URL, app IDs, release asset names, signing env names.
- Historical design docs keep the old word when they describe the past; product descriptions do not.
- `rg -i "monocde"` stays empty.
- The visual MCP identity (`monocode_visual`, `mcp__monocode_visual`) is agent-visible and is renamed in Task 2b, not Task 2.

---

### Task 1: Rename the app-context tag

**Files:**
- Create: `src/features/agent-app/model/appAccessContext.ts`
- Create: `src/features/agent-app/model/appAccessContext.test.ts`
- Modify: `src/app/App.tsx` (use the helper instead of the inline block)
- Modify: any test that asserts the tag: `rg -l "monocode_app" src`

**Interfaces:**
- Produces: `appAccessContext({ cli, always }): string` returning the `<pulsecode_app>` block.
- Consumes: nothing.

- [ ] **Step 1: Write the failing test**

`appAccessContext.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { appAccessContext } from "./appAccessContext";

describe("appAccessContext", () => {
  it("uses the PulseCode tag and the given CLI", () => {
    const block = appAccessContext({ cli: "C:/PulseCode.exe app", always: true });
    expect(block.startsWith("<pulsecode_app>")).toBe(true);
    expect(block.endsWith("</pulsecode_app>")).toBe(true);
    expect(block).toContain("C:/PulseCode.exe app");
    expect(block).toContain("App access is always enabled in this thread.");
    expect(block).not.toContain("monocode_app");
    expect(block).not.toMatch(/\bMono\b/);
  });

  it("explains the Operator command when access is not always on", () => {
    const block = appAccessContext({ cli: "C:/PulseCode.exe app", always: false });
    expect(block).toContain("Operator command enables app access");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run src/features/agent-app/model/appAccessContext.test.ts`

Expected: FAIL — the module does not exist.

- [ ] **Step 3: Extract the block**

Move the existing inline `<monocode_app>` text from `App.tsx` into:

```ts
export function appAccessContext(options: { cli: string; always: boolean }): string {
  const { cli, always } = options;
  return `<pulsecode_app>
${always
  ? "App access is always enabled in this thread."
  : "The user's Operator command enables app access in this thread, including later turns without the command."}
You can start sessions, spawn autonomous daemon Pulses (\`pulses.spawn\`), wait on DAG dependencies (\`pulses.gate\`), exchange peer messages (\`pulses.ask\`/\`pulses.reply\`/\`pulses.inbox\`), reserve collision-free worktree ports (\`worktrees.leasePort\`), open and screenshot embedded web app previews (\`preview.open\`/\`preview.snapshot\`), list and create project worktrees, choose a new session's checkout, read, continue, stop, archive or delete other project sessions, save unsent drafts, organize session folders, and read or write saved notes through:
  "${cli}" app <action> --json '<object>'
</pulsecode_app>`;
}
```

Copy the remainder of the current text verbatim from `App.tsx`; the only edits are the tag and any "Mono" prose.
Then replace the inline `appContext.push(...)` with
`appContext.push(appAccessContext({ cli, always: handAgent }))` (compute `cli` once as today).

- [ ] **Step 4: Run the test and the app tests**

Run: `npx vitest run src/app`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/App.tsx src/app/App.test.tsx
git commit -m "copy: label agent app context for PulseCode"
```

---

### Task 2: Rename the MCP tool identity

**Files:**
- Modify: `crates/monocode-core/src/mono/bridge.rs` (`MCP_SERVER`, `CLAUDE_ALLOWED_TOOLS`, doc comments, tests)
- Modify: `crates/monocode-core/src/mono.rs`, `crates/monocode-core/src/tool/presentation.rs`,
  `crates/monocode-gpui/src/transcript.rs` if they mention the tool name in agent-visible text
- Test: inline tests in `bridge.rs`

**Interfaces:**
- Produces: MCP server/tool name `pulsecode_app`; Claude allowlist `mcp__pulsecode_app`.
- Consumes: `mcp_server`, `acp_server`, `configure_codex`, existing tests.

- [ ] **Step 1: Update the existing test to demand the new name**

In `bridge.rs`, the existing `mcp_server_offers_one_app_tool_only_to_a_mono_with_app_access` test asserts the old
Codex override string. Change that assertion and add the constant checks:

```rust
assert_eq!(MCP_SERVER, "pulsecode_app");
assert_eq!(CLAUDE_ALLOWED_TOOLS, "mcp__pulsecode_app");
assert!(args.contains(
    &r#"mcp_servers.pulsecode_app.default_tools_approval_mode="approve""#.to_string()
));
```

Leave the rest of that test's fixture (`MonoContext { mono: Default::default(), root, executable }`) intact.

- [ ] **Step 2: Run it to verify it fails**

Run: `cargo test --manifest-path crates/monocode-core/Cargo.toml mcp_server_offers_one_app_tool_only_to_a_mono_with_app_access`

Expected: FAIL — constants and the Codex override still say `monocode_app`.

- [ ] **Step 3: Change the constants and tests**

```rust
pub const MCP_SERVER: &str = "pulsecode_app";
pub const CLAUDE_ALLOWED_TOOLS: &str = "mcp__pulsecode_app";
```

Update every old literal in `bridge.rs` and its tests (`configure_codex`, `acp_server` expectations, allowed-tool
strings). Then run:

```bash
rg -n "monocode_app|mcp__monocode_app" crates src-tauri src -g '!*target*'
```

Only `crates/monocode-core/src/mono/bridge.rs` may still mention the old name in a migration comment; agent-visible
strings must be gone.

- [ ] **Step 4: Run the core tests**

Run: `cargo test --manifest-path crates/monocode-core/Cargo.toml bridge`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/monocode-core/src/mono/bridge.rs crates/monocode-core/src/mono.rs crates/monocode-core/src/tool/presentation.rs crates/monocode-gpui/src/transcript.rs
git commit -m "copy: expose the app MCP tool as pulsecode_app"
```

---

### Task 2b: Rename the visual MCP identity

**Files:**
- Modify: `crates/monocode-core/src/visual_bridge.rs`, `provider.rs`, `tool/presentation.rs`
- Modify: `crates/monocode-core/src/mono.rs` (agent-visible self-description only)
- Test: inline tests

- Rename the visual MCP server/allowlist/Codex key and prompt copy to `pulsecode_visual` / `mcp__pulsecode_visual`.
- Keep parsing old `monocode_visual` tool-call spellings (saved transcripts).
- Keep `app_tool` parsing old `monocode_app` spellings too (saved transcripts).
- Change `mono.rs` prompt "a persistent Mono in PulseCode" → "a persistent Pulse in PulseCode".
- Verify: focused visual/presentation tests, `cargo check --workspace`.

### Task 3: CLI help copy

**Files:**
- Modify: `src-tauri/src/control_cli.rs` (`USAGE`, `APP_USAGE`, fallback executable name)
- Test: inline `control_cli` tests

**Interfaces:**
- Produces: help text with no `Mono`/`monocode` prose; fallback name `PulseCode`.
- Consumes: `help()`, `app_help()`.

- [ ] **Step 1: Write the failing test**

```rust
#[test]
fn help_has_no_legacy_product_words() {
    for text in [help(), app_help()] {
        assert!(!text.contains("Mono"), "{text}");
        assert!(!text.contains("monocode"), "{text}");
        assert!(text.contains("PulseCode"));
        assert!(text.contains("Pulse"));
    }
}
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib help_has_no_legacy_product_words`

Expected: FAIL — "A Mono", "monocode-daemon", fallback names.

- [ ] **Step 3: Edit the help text**

- `unwrap_or_else(|_| "monocode".into())` in both `help()` and `app_help()` → `"PulseCode"`.
- `pulses.spawn` description: `monocode-daemon` → `PulseCode's daemon`, or the final binary name from Phase 3 if it has landed.
- Any "A Mono"/"the Mono's" → "A Pulse"/"the Pulse's".
- Do not change action names, JSON keys or the frozen `MONOCODE_UPLOAD_*` mentions (none in this text).

- [ ] **Step 4: Run the CLI tests**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib control_cli`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/control_cli.rs
git commit -m "copy: remove legacy words from CLI help"
```

---

### Task 4: Agent-app error and help copy

**Files:**
- Modify: `src/features/agent-app/model/agentApp.ts` (user/model-visible strings)
- Modify: `src/features/agent-app/model/agentApp.test.ts` assertions

**Interfaces:**
- Produces: errors say Pulse/Pulses; no behavior change.
- Consumes: nothing.

- [ ] **Step 1: Find the strings**

Run: `rg -n '"[^"]*\bMono' src/features/agent-app/model/agentApp.ts src/features/agent-app/model/*.ts`

Only quoted error/help strings count; comments are Phase 3.

- [ ] **Step 2: Update the test expectations first**

Replace each expected message in `agentApp.test.ts` with the Pulse wording, for example:

```ts
await expect(run()).rejects.toThrow("Only a Pulse can put cards in its chat");
```

Run: `npx vitest run src/features/agent-app/model/agentApp.test.ts`

Expected: FAIL — implementation still says Mono.

- [ ] **Step 3: Update the implementation strings**

Apply the same wording in `agentApp.ts`. Do not rename `isMono`, `MonoCard`, `MonoFileConflict` or any identifier; Phase 3
does that.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/features/agent-app`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/agent-app/model/agentApp.ts src/features/agent-app/model/agentApp.test.ts
git commit -m "copy: use Pulse wording in agent-app errors"
```

---

### Task 5: User-visible UI strings and defaults

**Files:**
- Modify: files found by the extraction command below (expect `src/app/shell/*`, `src/features/settings/ui/*`,
  `src/features/monos/ui/*`)
- Test: the affected component tests

**Interfaces:**
- Produces: no quoted user-facing `Mono` strings.
- Consumes: nothing.

- [ ] **Step 1: Run the extraction**

```bash
rg -n '"[^"]*\bMono|\x27[^\x27]*\bMono|\`[^\`]*\bMono' src -g '!*test*' \
  | rg -v '^\s*//' \
  | rg -v 'import |from "|features/monos|Mono[A-Z]|isMono|mono[A-Z]|useMono|MONO_'
```

The output is the string list to change. Known examples:

- `"App: Toggle Mono"` in `App.tsx` / `settings.ts`: it is a legacy alias; add or keep a migration but the visible
  command label must be `App: Toggle Pulse` (already the canonical value).
- Default agent names: `defaultMonoName` already returns `Pulse*`; fix any comment/test that says `MonoInvader` or
  `MonoGhost` to `PulseInvader` / `PulseGhost`.
- Settings, dialogs, notifications and empty states: "Mono(s)" → "Pulse(s)".

- [ ] **Step 2: Update the affected tests first**

For each string, change the expected text in the component test; run the focused test and watch it fail:

```bash
npx vitest run src/app src/features/settings src/features/monos
```

Expected: FAIL on the old strings.

- [ ] **Step 3: Update the strings**

Change only quoted/JSX-visible text. Leave `MONO_*` constants, `Mono*` identifiers, CSS class names and comments.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/app src/features/settings src/features/monos`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app src/features/settings src/features/monos
git commit -m "copy: use Pulse naming in visible UI strings"
```

---

### Task 6: Docs, website and mobile README copy

**Files:**
- Modify: `README.md`, `mobile/README.md`, product descriptions under `docs/**`, `website/src/**` strings
- Modify: `.github/workflows/*.yml` user-facing copy only if it publishes text

**Interfaces:**
- Produces: product descriptions use PulseCode/Pulse.
- Consumes: nothing.

- [ ] **Step 1: Find product copy**

```bash
rg -n "monocode|\bMono\b" README.md mobile/README.md website/src docs \
  -g '!docs/superpowers/plans/**' -g '!docs/superpowers/specs/**'
```

Historical design docs under `docs/superpowers/` may keep old names when quoting the past; current product docs may not.

- [ ] **Step 2: Update copy**

- `monocode` in prose → PulseCode (but not repo URLs, package names, file paths or commands that are frozen).
- "Mono" as the agent → "Pulse"; plural → "Pulses".
- Keep installation commands using the real binary/file names until Phase 3.

- [ ] **Step 3: Check the website build**

Run: `npm --prefix website run check` (or `npm --prefix website run typecheck` if that is the defined script).

Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add README.md mobile/README.md website docs .github
git commit -m "docs: describe the product as PulseCode and Pulses"
```

---

### Task 7: Final visible-brand verification

- [ ] **Step 1: Gate checks**

```bash
# The typo itself must never appear, and no quoted/JSX copy may say Mono/monocode.
rg -i "monocde" src src-tauri crates scripts mobile website README.md -g '!node_modules' -g '!*lock*'
rg -n '"[^"]*\bMono|\x27[^\x27]*\bMono' src -g '!*test*' -g '!*.test.ts*' \
  | rg -v 'features/monos|Mono[A-Za-z]|isMono|mono[A-Za-z]|useMono|MONO_|import |from "|mono\.' \
  | rg -v 'JetBrainsMono|Nerd Font Mono|Liberation Mono|Courier New|App: Toggle Mono|monocde_visual|monocode_visual'
npx vitest run src/app src/features/agent-app src/features/settings src/features/monos
npx tsc --noEmit
cargo check --workspace
```

The second command may still print comments and identifiers; Phase 1 only owns quoted/JSX copy. Record any remaining product-copy hit as a finding.

- [ ] **Step 2: Manual copy check**

Launch the app and confirm:

- `/operator` prompt context shows `<pulsecode_app>` (inspect the model's first tool call or the `sendText` log).
- CLI: `PulseCode.exe app --help` prints PulseCode/Pulse wording.
- The native agent tool appears as `pulsecode_app` (where the harness lists MCP tools).
- Settings and command palette say Pulse/Pulses.

- [ ] **Step 3: Commit any fixes, then hand off to the reminders plan**

Do not start Phase 3 until Phase 2 is merged. The reminders plan assumes this phase's tag and tool names.
