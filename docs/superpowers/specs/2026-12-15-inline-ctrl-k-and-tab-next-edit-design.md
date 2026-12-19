# Project 2B: Inline `Ctrl+K` Editor AI & Tab Next-Edit

**Date:** 2026-12-15
**Status:** Draft (pending user approval)
**Scope:** Desktop CodeMirror 6 editor (`src/features/files/`), harness text prompt integration (`src/integrations/harness/`), and Editor settings (`src/features/settings/`).

---

## 1. Goals & User Experience

1. **Inline `Ctrl+K` Edit (Selection or Cursor):**
   - Pressing `Ctrl+K` (or clicking **Edit** in `EditorSelectionMenu` when code is selected) opens a compact, floating inline AI prompt bar anchored at the current cursor/selection inside `FileEditor.tsx`.
   - The prompt sends the target range (or surrounding lines when no text is selected), file path, language, and any active LSP diagnostics for that file (from `lspDiagnosticsStore`) to `runHarnessTextPrompt` using the active/available PulseCode harness (`pickTextHarness`).
   - Instead of blindly overwriting the file, the proposed replacement is previewed directly in the editor as an inline red/green diff (removed lines struck/tinted red, added lines tinted green) with an inline action bar: **Accept (`Ctrl+Enter`)**, **Reject (`Esc`)**, and **Follow-up** (refine instruction with the proposed diff as context).
   - Accepting applies a single CodeMirror transaction (`userEvent: "input"`) so standard `Ctrl+Z` undo reverts the entire AI edit cleanly.

2. **Tab Next-Edit (Ghost Text Completion):**
   - When enabled in Settings (default: **on**), pausing typing (~650 ms debounce) or pressing `Alt+\` triggers a fast ghost-text completion at the cursor using `runHarnessTextPrompt`.
   - Ghost text renders inline in muted italic/dim style (`Decoration.widget` / `Decoration.replace`) after the cursor.
   - Pressing `Tab` accepts the ghost text (when present, taking precedence over indent/autocomplete); pressing `Esc` or continuing to type non-matching text dismisses it (typing the exact next prefix characters advances/retains the remaining ghost suffix cleanly).
   - Stale in-flight requests are aborted immediately via `AbortController` whenever the document changes, cursor moves, tab switches, or editor unmounts.

---

## 2. Architecture & Data Flow

### 2.1 Shared Inline AI Engine (`src/features/files/editor/editorAi.ts`)
Pure prompt builders, response parsers, and harness invocation helpers:
- **`resolveInlineEditHarness(preferred?: HarnessId): HarnessId`**
  Uses `pickTextHarness(preferred)` (with `setPreferredTextHarness` synced from `App.tsx` whenever `active?.harness` changes, falling back to `pickTextHarness()`).
- **`buildInlineEditPrompt(input)`**
  Includes:
  - File path, language ID (`lspLanguageIdForPath`), and user instruction.
  - Up to 8 active `LspDiagnostic` entries overlapping/near the target range so `Ctrl+K` can fix type/lint errors automatically when asked.
  - Prefix context (up to 60 lines before), selected/target lines (or empty cursor marker), and suffix context (up to 60 lines after).
  - Strict instruction to return **only** the replacement code for the target region (fenced or raw, stripped deterministically by `extractCodeFromAiResponse`).
- **`buildNextEditPrompt(input)`**
  Includes file path, language, up to 50 lines before cursor (`<PREFIX>`), and up to 25 lines after cursor (`<SUFFIX>`), instructing the model to output **only** the short continuation (1–8 lines) that fits at `<CURSOR>` without repeating the prefix or suffix.
- **`extractCodeFromAiResponse(raw: string): string`**
  Strips optional markdown code fences (` ```lang ... ``` `) and leading/trailing blank wrapper noise while preserving internal indentation.
- **Caching & Cancellation:**
  - `Tab Next-Edit` keeps a tiny LRU cache (e.g., 16 entries keyed by `path + prefixTail + suffixHead`) so backspacing or returning to an identical cursor state does not re-spawn a harness process.
  - Every `Ctrl+K` and `Tab Next-Edit` call creates a dedicated `AbortController` passed into `runHarnessTextPrompt({ harness, cwd, prompt, signal, timeoutMs })`.

### 2.2 Inline `Ctrl+K` Diff Preview & Prompt Bar
- **CodeMirror Extension (`src/features/files/editor/editorInlineAi.ts`):**
  - `StateField<InlineEditPreview | null>` storing `{ from, to, originalText, proposedText }` and rendering:
    - Line/range highlight on `from..to` (red-tinted removed background) when `originalText.length > 0`.
    - `Decoration.widget({ widget: InlineDiffWidget, side: 1, block: true })` showing the proposed replacement lines (or unified line-by-line diff computed with `diff` from `@codemirror/merge` already in `package.json`) directly below/inline.
  - `clearInlineEditEffect`, `setInlineEditPreviewEffect`.
  - Keymap (`Prec.highest` when preview or prompt is active):
    - `Mod-k` -> opens inline prompt bar (seeded with current selection or current line/cursor).
    - `Mod-Enter` (when preview is ready) -> accepts preview into doc and closes bar.
    - `Escape` -> cancels in-flight request or rejects preview and closes bar.
- **UI Component (`src/features/files/ui/InlineAiBar.tsx`):**
  - Anchored inside the editor container near the target line (`view.coordsAtPos(from)`), clamped to viewport bounds.
  - Compact input (`"Describe edit… (Enter to generate, Esc to cancel)"`), loading spinner + **Cancel** button while generating, and **Accept (`Ctrl+Enter`)** / **Reject (`Esc`)** / **Refine** controls once preview is ready.
  - `EditorSelectionMenu.tsx` gains an **Edit (`Ctrl+K`)** button next to **Add to chat**.

### 2.3 Tab Next-Edit Ghost Text Extension
- **CodeMirror Extension (`src/features/files/editor/editorGhostText.ts`):**
  - `StateField<GhostSuggestion | null>` storing `{ pos: number; text: string }`.
  - Renders `Decoration.widget` at `pos` with muted ghost styling (`opacity: 0.45`, monospace matching editor font).
  - If the user types characters that match the start of `text`, advances `pos` and slices `text` instead of flickering/clearing; any other doc change, selection jump, or `Escape` clears the suggestion.
  - `Prec.highest(keymap.of([...]))`:
    - `Tab`: if ghost suggestion is active and cursor === `pos`, inserts `text` (`userEvent: "input.complete"`), clears suggestion, returns `true`. Otherwise falls through to normal indent/autocomplete.
    - `Escape`: if ghost suggestion is active, clears it and returns `true`.
    - `Alt-\`: triggers immediate manual ghost-text request at cursor.
  - Debounced trigger (`650ms` after doc change when `active`, not in diff/readonly mode, selection is empty single cursor, and **Tab Next-Edit** setting is enabled).

### 2.4 Settings (`src/features/settings/`)
- Add `TAB_AUTOCOMPLETE_KEY = "pulsecode.tabNextEdit"` (default `true`) and `readTabNextEditEnabled()` / `setTabNextEditEnabled()` + `SETTINGS_INDEX` entry `"tab-next-edit"` in `src/features/settings/model/settings.ts`.
- Add the **Tab Next-Edit** toggle under the `"Editor"` group in `src/features/settings/ui/SettingsView.tsx` (next to **LSP Auto-Fix**).

---

## 3. Non-Goals (For Project 2B)
- Multi-file `Ctrl+K` edits (handled by the main chat agent).
- Dedicated FIM HTTP API key configuration (can be layered later as an optional provider without changing the CodeMirror extensions).
- Codebase-wide semantic retrieval (reserved for Project 2C).

---

## 4. Verification Plan
1. **Unit tests (Vitest):**
   - `editorAi.test.ts`: prompt construction (with/without selection, with LSP diagnostics), markdown fence stripping, and cache/abort behavior.
   - `editorGhostText.test.ts`: CodeMirror `EditorState` state-field transitions (set, prefix-typing advance, mismatch clear, Tab accept, Esc clear).
   - `editorInlineAi.test.ts`: CodeMirror `EditorState` preview set/clear and diff chunk computation.
2. **Typecheck:** `npx tsc --noEmit` exits 0.
3. **Targeted Vitest run:** All new + existing `src/features/files/` tests pass.
