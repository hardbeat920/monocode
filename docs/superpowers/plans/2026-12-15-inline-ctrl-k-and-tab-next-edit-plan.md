# Project 2B: Inline `Ctrl+K` Editor AI & Tab Next-Edit — Implementation Plan

**Spec:** `docs/superpowers/specs/2026-12-15-inline-ctrl-k-and-tab-next-edit-design.md`

## Tasks

### Task 1: Editor AI Engine & Settings
- **Files:**
  - `src/features/settings/model/settings.ts`: Add `TAB_NEXT_EDIT_KEY = "pulsecode.tabNextEdit"` (default `true`), `readTabNextEditEnabled`, `setTabNextEditEnabled`, and `SETTINGS_INDEX` entry `"tab-next-edit"`.
  - `src/features/settings/ui/SettingsView.tsx`: Add `Tab Next-Edit` toggle in `ChatPage` -> `"Editor"` group.
  - `src/features/files/editor/editorAi.ts`:
    - `setPreferredInlineHarness(harness?: HarnessId)` / `getInlineHarness()` (using `pickTextHarness`).
    - `extractCodeFromAiResponse(raw: string): string` (strips markdown code fences cleanly).
    - `buildInlineEditPrompt(...)` (context lines, target range, instruction, up to 8 overlapping/nearby `LspDiagnostic`s, optional prior proposed text for follow-ups).
    - `buildNextEditPrompt(...)` (prefix/suffix cursor prompt).
    - `requestInlineEdit(...)` & `requestNextEdit(...)` (with LRU cache for next-edit and `AbortSignal` forwarding to `runHarnessTextPrompt`).

### Task 2: CodeMirror Ghost Text (`Tab Next-Edit`) & Inline Diff (`Ctrl+K`) Extensions
- **Files:**
  - `src/features/files/editor/editorGhostText.ts`:
    - `GhostSuggestion` state field + `setGhostSuggestionEffect` / `clearGhostSuggestionEffect`.
    - `Decoration.widget` rendering muted monospace ghost text at `pos`.
    - Prefix-typing advancement (`tr.isUserEvent("input.type")` matching prefix of `text`) vs clear on mismatch/cursor move.
    - `Prec.highest(keymap.of([...]))` for `Tab` (accept when cursor === `pos`), `Escape` (dismiss), and `Alt-\` (manual trigger callback).
  - `src/features/files/editor/editorInlineAi.ts`:
    - `InlineEditPreview` state field (`{ from, to, originalText, proposedText }`) + `setInlineEditPreviewEffect` / `clearInlineEditPreviewEffect`.
    - Range mark decoration on `from..to` + block widget rendering line-by-line diff (via `@codemirror/merge`'s `diff`) directly inside the editor.
    - Helper `applyInlineEditPreview(view, preview)` dispatching a single transaction (`userEvent: "input"`).

### Task 3: Inline UI & `FileEditor` + `App` Integration
- **Files:**
  - `src/features/files/ui/InlineAiBar.tsx`: Floating anchored prompt bar with input, loading/cancel state, Accept (`Ctrl+Enter`), Reject (`Esc`), and Follow-up refinement.
  - `src/features/files/ui/EditorSelectionMenu.tsx`: Add `Edit (Ctrl+K)` action button alongside `Add to chat`.
  - `src/features/files/ui/FileEditor.tsx`:
    - Wire `editorGhostText` and `editorInlineAi` extensions into `CodeMirrorEditor`.
    - Bind `Mod-k` (when editable) to open `InlineAiBar` on selection or current line.
    - Trigger debounced (650ms) Tab Next-Edit on doc change when enabled, editable, single empty cursor, and active; abort in-flight requests on change/move/unmount/deactivation.
    - Render `<InlineAiBar>` anchored to `from` coordinates.
  - `src/app/App.tsx`: Sync `setPreferredInlineHarness(active?.harness)` when active session harness changes.

### Task 4: Unit Tests & Verification
- **Files:**
  - `src/features/files/editor/editorAi.test.ts`
  - `src/features/files/editor/editorGhostText.test.ts`
  - `src/features/files/editor/editorInlineAi.test.ts`
- **Verification:**
  - `npx tsc --noEmit`
  - `npx vitest run src/features/files/`
