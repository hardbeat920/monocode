# Prompt Optimizer ("Optimize your input") Design

**Date:** 2026-12-18
**Status:** Approved

## Intent & Why

Users often write rough, shorthand, or mixed-language (e.g., Hinglish) prompts in the PulseCode composer—referencing files, bugs, or follow-ups to the previous turn without spelling out scope, file paths, or constraints. Instead of adding a generic SaaS prompt-rewriter (like Trae's remote optimizer that inflates prompts into essays), PulseCode can leverage its connected AI harnesses (`runHarnessTextPrompt`) and already-in-memory workspace state (`fileIndex`, `@mentions`, recent transcript turns, git branch, active composer mode) to deliver **1–2 second, minimal, codebase-aware** prompt optimization with zero disk I/O overhead and full user control over which model runs it.

## Goals, Non-Goals & Anti-Goals

### Goals
- **One-click + shortcut optimization** in the React desktop composer (`src/features/sessions/ui/Composer.tsx`), using a dedicated `✨` (`Sparkles`) button and rebindable keybinding `Composer: Optimize Input` (`Mod+Shift+O`, i.e. `Ctrl+Shift+O` / `Cmd+Shift+O`).
- **Fast & minimal output:** Preserve user intent without bloating short tasks into multi-paragraph templates. Keep small asks to 1–3 crisp sentences and only use brief bullets for multi-part tasks. Normalize casual/Hinglish phrasing into clear English technical instructions.
- **Zero-I/O codebase awareness:** Enrich the optimizer prompt using only in-memory context (`peekProjectFiles`, `recentOpenedFiles`, `rankProjectFiles`, `@file`/`@note`/`@codebase` mentions, MCP tags, attachments, element-context pills, git branch, active slash mode, and the last 1–2 visible turns from `session.blocks`).
- **Hybrid 3 + 2 model strategy + quick switch (Choice B):**
  - Default **Smart fast** mode: uses a Settings override if pinned, otherwise picks the active harness's low-latency/low-thinking configuration (and current model with effort/thinking dialed down on multi-model harnesses like OpenCode, Pi, OMP, and Devin).
  - **Current session model** mode (thinking/effort set to `off`/`none`/`low`): selectable globally in **Settings → Chat → Composer**, triggered on demand from the composer `✨` context menu / chevron or `Alt+Click` (`Option+Click` on macOS), **and** used automatically as a fallback if Smart fast fails or is unavailable on the active harness.
  - Harness fallback via `pickTextHarness` when the active session harness does not support `runTextPrompt` (`fx`, `hermes`, `antigravity`, built-in ACP, custom CLIs).
- **Non-destructive editing:** Preserve leading slash mode (`/plan`, `/operator`, `/orchestrator`, `/draft`) and valid `@mentions`/MCP tags, provide an instant **Undo** chip (`Ctrl/Cmd+Z` or click) to restore the exact pre-optimization text + cursor, and allow immediate cancel while spinning (`click` or `Esc`).

### Non-Goals
- Reading file contents from disk, running AST/LSP queries, or spawning tool-capable exploration agents during optimization (conflicts with 1–2s target).
- Remote sessions (`remoteSession === true`): hidden/disabled on remote sessions (matching `BtwSheet`, `RaceModelsButton`, `onSecondOpinion`, and `onHandoff`) so optimization stays fast and strictly frontend-only without Rust/host protocol changes.
- Implementing inside `crates/pulsecode-gpui`, `mobile/`, `MonoComposer.tsx`, or compact (`compact={true}`) inline composers in this phase.
- Auto-sending after optimization—the user always reviews or edits the rewritten prompt before pressing Send.

### Anti-Goals
- **No hallucinated paths:** Never invent file paths, symbols, or APIs not present in the repo index snippet, user draft, mentions, or recent transcript.
- **No silent clobbering:** If the user edits the textarea, switches/clears the draft, or submits while an optimization request is in flight, discard the stale response rather than overwriting newer user text.
- **No mode/reference stripping:** Never remove leading mode prefixes (`/plan`, `/operator`, `/orchestrator`, `/draft`), `@file` mentions, `@note`, `@codebase`, or `#mcp` tags.
- **No thinking-parameter 400s:** When dialing thinking/effort down for Option 2 or OpenCode/Codex/Pi/Devin, only emit effort/thinking values supported by `resolveModel(harness, model).settings` (never send unsupported `minimal`/`low`/`none` strings blindly).

## Constraints

- **Isolated read-only execution:** Every optimization call uses `runHarnessTextPrompt` (`src/integrations/harness/core/registry.ts`), which blocks tool permissions/file edits and does not pollute the active session transcript or provider history (`ephemeral: true` on Codex; throwaway deleted session on Devin).
- **Local sessions only (`!remoteSession`):** `runHarnessTextPrompt` spawns local CLIs requiring a local `executionCwd` directory (`src-tauri/src/harness.rs`), so both the composer UI trigger and keyboard shortcut are gated to `!remoteSession`.
- **Tauri & Web preference persistence:** Settings live in `localStorage` under `pulsecode.*` keys and sync automatically via `schedulePreferencesMirror()` (`src/features/settings/model/kvPreferences.ts`). All new setting rows must be registered in `SETTINGS_INDEX` and `KEYBINDINGS` (`src/features/settings/model/settings.ts`).

## Approaches Considered

1. **Approach 1 — Zero-I/O Context Injection + Atomic Replace *(Selected)***
   Collects matching in-memory file paths, recent files, active branch, `@mentions`, mode, and last 1–2 turns in ~0ms; runs one `runHarnessTextPrompt` call; validates/reattaches mode + mentions and atomically replaces the textarea with an instant Undo pill.
   - *Trade-off:* Maximum speed (~1–2s) and zero disk I/O or remote-FS fragility; sees matching file paths and recent turns rather than unread file bodies.
2. **Approach 2 — Disk Snippet Peek + Diff Preview Card *(Rejected)***
   Reads head snippets of 1–2 `@mentioned`/recent files from disk before prompting and streams output into a separate Apply/Discard preview card.
   - *Trade-off:* Slightly deeper symbol context on vague drafts, but slower (~2.5–4s), fragile on remote workspaces, and adds an extra confirmation click on every optimization.
3. **Tool-Using Agent Pre-Pass *(Dropped)***
   Launches a read-only agent turn that runs search/read tools before rewriting the prompt (5–15s), directly violating the fast & minimal requirement.

## Detailed Design

### 1. Settings & Persistence (`src/features/sessions/model/promptOptimizerPrefs.ts`)

Store preferences under mirrored `pulsecode.*` keys and expose React hooks via `useSyncExternalStore` (matching `displayPrefs.ts`):

- `pulsecode.promptOptimizerEnabled` (`boolean`, default `true`): shows/hides the `✨` optimize button in non-compact `Composer` instances (keyboard shortcut respects this flag when enabled).
- `pulsecode.promptOptimizerModelMode` (`"smart" | "current" | "custom"`, default `"smart"`):
  - `"smart"`: active provider's fast default (or current model with reduced thinking on multi-model providers without a single fixed fast default).
  - `"current"`: session's currently selected `harness` + `model` with thinking/effort minimized (`off`/`none`/`low`).
  - `"custom"`: pinned `harness` + `model` from settings below.
- `pulsecode.promptOptimizerCustomTarget` (`{ harness: HarnessId; model: string } | null`, default `null`): used when `modelMode === "custom"` (filtered in Settings UI to harnesses supporting `runTextPrompt` & currently installed).

Expose in **Settings → Chat → Composer** (`SettingsView.tsx` `ChatPage`) and index in `SETTINGS_INDEX`:
- `composer-prompt-optimizer` (`Toggle`: "Prompt optimizer")
- `composer-prompt-optimizer-model` (`Segmented`: `Smart fast` / `Current model` / `Custom`)
- Conditional picker row when `Custom` is selected (`harness` + `model` dropdown populated from `modelsFor(harness)` for `BTW_HARNESSES` that are installed).

### 2. Model Resolution & Low-Thinking Strategy (`src/features/sessions/model/promptOptimizer.ts`)

Create `resolveOptimizerTargets(input)` returning an ordered list of `{ harness, model?, modelSettings?, reason }` candidates (deduplicated) so callers can run primary + automatic fallback:

1. **Requested mode = `"current"` (via `Alt+Click`, button context menu `"Optimize with current model"`, or Settings `"current"`):**
   - Primary (if active `session.harness` supports `canRunHarnessTextPrompt(harness)` and `isHarnessAvailable(harness)`):
     - `{ harness, model, modelSettings: minimizeThinkingSettings(harness, model, modelSettings) }`
   - Fallback: fast candidate (below), then `pickTextHarness(harness)` if installed and different.
2. **Requested mode = `"custom"` (and valid `customTarget` with `canRunHarnessTextPrompt` + available):**
   - Primary: `{ harness: customTarget.harness, model: customTarget.model, modelSettings: minimizeThinkingSettings(...) }`
   - Fallback 1 (if different & text-capable & available): active session `{ harness, model }` with minimized thinking.
   - Fallback 2: `pickTextHarness(harness)`.
3. **Requested mode = `"smart"` (default):**
   - If active `harness` supports `canRunHarnessTextPrompt(harness)` and `isHarnessAvailable(harness)`:
     - **`claude`**: omit `model` (lets `claudeText.ts` pick Haiku / `claude-haiku-4-5`), `{ thinking: "false", fast: "true" }` (plus `effort: "low"` only if supported).
     - **`codex`**: omit `model` (lets `codexText.ts` pick fast `gpt-5.6-luna`), `{ reasoningEffort: "low" }`.
     - **`cursor`**: omit `model` (lets `cursorText.ts` pick `composer-2.5`), minimized settings.
     - **`grok`**: omit `model` (lets `grokText.ts` pick `TEXT_MODEL`), `{ effort: "low" }`.
     - **`opencode` / `pi` / `omp` / `devin`**: use active session's `{ harness, model }` with `minimizeThinkingSettings(harness, model, modelSettings)` so free/custom models configured by the user run natively without switching to an unconfigured paid model.
     - Fallback (if primary fails with a non-abort error and a distinct fallback exists):
       1. For `claude` / `codex` / `cursor` / `grok`: active session's `{ harness, model }` with `minimizeThinkingSettings(...)` (if different from the fast default that failed — satisfies "use 2 in case needed").
       2. Any other installed text-capable harness via `pickTextHarness(harness)`.
   - If active `harness` does **not** support `runTextPrompt` (`fx`, `hermes`, `antigravity`, ACP, custom):
     - Primary: `pickTextHarness(harness)` (only if `canRunHarnessTextPrompt` and `isHarnessAvailable`, else throw a clear `"No text-capable provider available to optimize prompt"` error).

#### `minimizeThinkingSettings(harness, model, currentSettings)`
Uses `resolveModel(harness, model)` (`src/features/sessions/model/models.ts`) to inspect `model.settings` dynamically—preserving safe keys like `fast`/`context` where applicable while overriding effort/thinking/variant strictly to the lowest **advertised option** in preference order `["off", "none", "minimal", "low"]` (or omits the key if no lower option is advertised). Specifically:
- Never sends `"off"` or `"low"` unless the resolved model either declares that option or has no explicit option constraint (e.g., Pi `thinking` uses `"off"` safely per `piText.ts:140`; Claude `thinking` boolean becomes `"false"`; OpenCode `variant` only picks an advertised minimal/low/none option or omits `variant` so no invalid parameter 400 occurs).

### 3. Zero-I/O Codebase Context & Meta-Prompt (`src/features/sessions/model/promptOptimizer.ts`)

1. **Pre-processing the draft (`extractOptimizableDraft`):**
   - Inspect leading slash mode token (`/plan`, `/operator`, `/orchestrator`, `/draft`) via `leadingModeCommand(draft, skillNames)`. Strip the leading command before rewriting and re-prepend it cleanly afterwards.
   - Skip optimization (button disabled) when the non-mode body is blank/whitespace-only or a standalone slash control command (`/compact`, `/mcp`, `/add-to-folder`, `/btw` with no body).
   - Extract explicit tokens to preserve verbatim:
     - `@mentions` (`@file`, `@folder`, `@note`, `@codebase`) matched against `mentionIndex.labels`
     - `#mcp` server tags
     - Existing slash `/skill` invocations embedded in text (preserve exact `/skill-name`).

2. **Context snapshot (all in-memory, hard character budget ~4,500 chars total):**
   - **Workspace metadata:** project basename (`projectName(cwd)`), git `branch` (when non-empty), active mode (`plan` / `operator` / `orchestrator` / `normal`).
   - **Attached & referenced items:** filenames/paths of `attachments` + `elementContexts` selector/component hints.
   - **Recently opened files (up to 6):** from `recentOpenedFiles(localCwd)` converted to repo-relative paths.
   - **Keyword-matched repo paths (up to 15):** tokenize draft words (length >= 3, excluding stopwords), run `rankProjectFiles(files, recentOpenedFiles, query, 15)` across `peekProjectFiles(localCwd)` (deduplicated against recent/mentioned paths; omitted cleanly when `files.length === 0`).
   - **Recent transcript context (up to 2 recent user/assistant exchanges, capped at ~1,600 chars total):** summarized from `session.blocks` (filtering out internal/hidden blocks and stripping long tool outputs, keeping user requests, assistant conclusions, and `turnEditedFiles` paths if available) so follow-ups like *"isko fix kro"* or *"apply same to other file"* resolve accurately.

3. **Prompt & Output Post-Processing:**
   - Instruct the model:
     - Act as a concise prompt editor inside an AI coding workspace; **do not answer the request, do not execute tools, and do not add preamble, markdown code fences, quotes, or explanations.** Return **only** the improved prompt text.
     - Match length proportionally to task complexity: simple bug fix/question → 1–3 crisp sentences; multi-step feature → short task statement + 2–4 concise bullets for scope, constraints, or verification.
     - Translate casual/Hinglish/typos into clear technical English while preserving code identifiers, symbol names, error strings, exact `@mentions`, `/skill` tokens, and `#mcp` tags verbatim.
     - Only reference paths from the provided **Workspace files** / **Recent files** / **Attachments** / **Transcript** lists; never invent paths.
   - Post-process response: trim surrounding quotes/code fences if a model still wraps output, verify preserved `/mode` prefix, verify any user-typed `@mentions` or MCP tags aren't lost (append preserved `@mentions` at end only if accidentally dropped), and reject empty output so the retry/fallback path triggers.

### 4. Composer UI & Interactions (`src/features/sessions/ui/Composer.tsx` & `SessionPane.tsx`)

- **Toolbar placement:** Render an `OptimizePromptButton` in the right action group alongside `RaceModelsButton` / `VoicePill` / `ComposerAction` (`Composer.tsx` ~line 2703), hidden when `remoteSession` is true, `compact` is true, or `promptOptimizerEnabled` setting is false.
- **Button appearance & interactions:**
  - Icon: `<Sparkles className="size-3.5" />` inside a `size-6.5` button matching `RaceModelsButton`/`ToolButton` styling.
  - Disabled when `!hasOptimizableText || disabled || worktreeRemoved` (note: allowed even when `busy === true` so the user can optimize a queued/steered follow-up while the agent is working!).
  - **Left-click** (or `Mod+Shift+O` inside textarea when `!remoteSession && !compact && promptOptimizerEnabled`): runs optimization using the configured mode (`promptOptimizerModelMode`, default `"smart"`).
  - **`Alt+Click` (`Option+Click`)** or **Right-click (`onContextMenu`) popover**:
    - Option 1: *"Optimize (Fast default)"*
    - Option 2: *"Optimize with current model (`<resolved model name>`)"*
    - Option 3: *"Optimizer settings…"* (opens Settings → Chat `#composer-prompt-optimizer`)
  - **Loading state:** Icon spins (`Loader` / pulsing `Sparkles` + `"Optimizing…"` tooltip), textarea remains readable (soft disabled/busy visual or editable — if user edits text while running, `draftRevisionRef` increments and in-flight response is ignored cleanly). Clicking the spinning button or pressing `Esc` (when optimization is running) aborts via `AbortController`.
  - **Undo button (restore original prompt):** Immediately after a successful swap, record `{ beforeText, beforeCursorStart, beforeCursorEnd }` in local Composer state and render a visible inline **Undo** button (`Undo2` icon + `"Undo"` label, tooltip `"Restore original prompt"`) directly beside the `✨` button in the composer toolbar.
    - Clicking **Undo** immediately restores `beforeText` + cursor selection (`beforeCursorStart`, `beforeCursorEnd`), updates textarea height/highlights/mentions, focuses the textarea, and hides the Undo button.
    - Keep the **Undo** button available even if the user makes minor edits to the optimized text; clear it only when Undo is clicked, when the draft is cleared/submitted, when switching sessions, or when a new optimization runs (which updates `beforeText` to the latest pre-optimize draft). `Ctrl/Cmd+Z` when focused right after swap can also invoke the same restore cleanly if the user hasn't edited further.
  - **Error handling:** Display concise single-line dismissible status banner (like `voice.error` at `Composer.tsx:2780`) if all optimization targets fail or time out (20s timeout per attempt). Never clear the draft on failure.
- **Session context wiring (`SessionPane.tsx`):** Pass a lightweight `optimizeContext?: { branch?: string; recentTurns: OptimizeTurnContext[] }` prop (memoized from `session.blocks` + `gitCwd` branch only when blocks/branch change, avoiding unnecessary Composer re-renders on keystrokes). Also pass `onOpenOptimizerSettings` callback (or dispatch settings navigation helper) to jump straight to `#composer-prompt-optimizer`.

### 5. Keybinding & Discovery (`src/features/settings/model/settings.ts`)

- Register `{ command: "Composer: Optimize Input", keys: "${MOD}${SHIFT}O", when: "composerFocus && !remoteSession" }` in `KEYBINDINGS`.
- Handle `keybindingPressed("Composer: Optimize Input", e, ...)` inside `Composer.tsx`'s `onKeyDown` (after IME check, only when `!remote && !compact && promptOptimizerEnabled`).

## Testing & Verification Plan

- **Unit tests (`src/features/sessions/model/promptOptimizer.test.ts`):**
  - `resolveOptimizerTargets`: tests `"smart"`, `"current"`, `"custom"`, unsupported active harness fallback (`fx`/`antigravity` → `pickTextHarness`), and secondary fallback ordering.
  - `minimizeThinkingSettings`: verifies Claude, Codex, Grok, OpenCode (`variant`), Pi (`thinking`), and Devin (`effort`) never receive unsupported effort values.
  - `extractOptimizableDraft` & post-processing: leading `/plan` / `/operator` / `/orchestrator` preservation, `@file` & `#mcp` tag preservation, quote/code-fence stripping, keyword file matching via `rankProjectFiles`, and empty/remote fallback behavior.
- **UI & integration tests:**
  - Composer button render/disabled rules (including hiding when `remoteSession` is true), `Mod+Shift+O` shortcut, `Alt+Click` / context-menu triggering `"current"` mode, `draftRevisionRef` race guard discarding stale results when draft changes mid-flight, `Esc` abort, and **Undo** restoring original text + cursor.
  - Settings test update (`SettingsView.test.ts` / `settings.test.ts`) covering new `SETTINGS_INDEX` & `KEYBINDINGS` entries (`shortcutOwners()` collision check passes).
- **Gate checks:** `npm run check:web`, `cargo check --workspace` (no Rust changes expected), and `node --test` gate scripts.

## Left to the Builder

- Exact timeout split between primary attempt and fallback (suggested: 18–20s per attempt, abort propagates immediately across both).
- Exact Tailwind classes / visual alignment of the Undo chip and context popover using existing `Popover` (`src/shared/ui/Popover.tsx`) and `ToolButton` tokens.
- Whether `PulseAgentComposer` or `BtwSheet` gets a follow-up PR later (explicitly out of scope here).
