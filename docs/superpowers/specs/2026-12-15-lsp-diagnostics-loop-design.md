# Project 2A: Full LSP Diagnostics Loop — Design Spec

**Date:** 2026-12-15
**Status:** Draft (awaiting user approval)
**Scope:** PulseCode Desktop (`src-tauri/`, `src/`) — local projects (`isLocalProject(cwd) && cwd !== "~"`)

## 1. Goal

Replace syntax-only Lezer linting with real compiler/type-checker diagnostics from Language Server Protocol (LSP) servers and CLI compiler fallbacks (`tsc`, `cargo check`), surface workspace-wide diagnostics in the editor, tabs, and status bar, and close the agentic loop with an automatic post-turn fix cycle (default ON, max 2 retries, toggleable in Settings).

## 2. Architecture Overview

PulseCode will run **Approach 1: Native Rust LSP Manager + CLI Compiler Fallback**:

1. **Rust Backend (`src-tauri/src/lsp.rs` + `src-tauri/src/lib.rs`)**:
   - `LspHost` managed Tauri state spawning and supervising stdio JSON-RPC 2.0 LSP servers (`typescript-language-server`, `rust-analyzer`, `pyright-langserver` / `pylsp`) per local workspace root using `std::process::Command` + `std::sync::Mutex<ChildStdin>` + `std::thread` reader (matching `harness.rs`, without requiring extra `tokio/process` features).
   - CLI compiler fallback (`tsc --noEmit --pretty false`, `cargo check --message-format=json`) for workspace-wide checks or when an LSP binary is not installed.
2. **Frontend Diagnostics Store & Editor Bridge (`src/features/diagnostics/`, `editorLint.ts`, `FileEditor.tsx`, `SurfaceTabs.tsx`)**:
   - External store subscribing to Tauri `"lsp:diagnostics"` events and holding workspace diagnostics, server statuses, and post-turn auto-fix run status.
   - `editorLint.ts` stores LSP diagnostics in a CodeMirror `StateField` updated by a `StateEffect` and merges `syntaxDiagnostics(view.state)` + LSP diagnostics inside a **single** `linter()` source (triggering `forceLinting(view)` on LSP updates) so Lezer and LSP never overwrite each other.
   - `FileEditor.tsx` syncs `didOpen` / debounced `didChange` / `didSave` / `didClose` (including external `diskReload` updates) and `App.tsx` merges `lspDiagnosticsStore` counts with `fileErrorCounts` so closed/hibernated tabs still show accurate error badges in `SurfaceTabs`.
3. **Status Bar Problems UI (`UsageFooter.tsx`, `ProblemsPopover.tsx`, `App.tsx`)**:
   - Problems chip in `UsageFooter` showing live workspace error/warning counts and auto-fix status for local workspaces.
   - Clickable `<Popover>` listing problems sorted by severity & file; clicking any row calls `onOpenFile(item.path, { line: item.startLine + 1, column: item.startCol + 1 })`, plus **Re-check** and **Ask Agent to Fix** actions.
4. **Post-Turn Agent Auto-Fix Loop (`lspAutoFix.ts`, `App.tsx`, `settings.ts`, `SettingsView.tsx`)**:
   - Persisted setting `pulsecode.lspAutoFix` (default `true`, indexed in `SETTINGS_INDEX` and rendered in `SettingsView.tsx`'s `ChatPage` -> `"Editor"` group alongside `format-on-save`), max 2 retries (`MAX_LSP_AUTO_FIX_RETRIES = 2`).
   - Runs after a local agent turn completes with file edits, executes LSP + CLI workspace check, and if `error`-severity diagnostics remain, submits a targeted fix turn before Auto-QA runs.

---

## 3. Detailed Component Design

### 3.1 Rust Backend: `src-tauri/src/lsp.rs`

#### Managed State & Lifecycle
- Register `.manage(lsp::LspHost::default())` in `src-tauri/src/lib.rs`.
- Hook synchronous child cleanup into `reap_harness_children(handle)` (called on both `WindowEvent::Destroyed` when `!other_window` and `RunEvent::Exit` in `lib.rs`) **plus** `impl Drop for LspHost` so all LSP child processes are terminated cleanly on exit.
- Also expose `lsp_stop_workspace(workspaceRoot)` to shut down servers when closing a workspace.
- On Windows, call `crate::hide_window_console(&mut cmd)` (defined in `src-tauri/src/lib.rs`) on all `std::process::Command` spawns for LSP servers and CLI compiler checks.

#### Server Kinds & Binary Resolution
Keyed by `(normalized_workspace_root, LspServerKind)`:
- **TypeScript / JavaScript** (`ts`, `tsx`, `js`, `jsx`, `mjs`, `cjs`):
  - Server: `typescript-language-server --stdio`
  - Resolution: check `<workspace_root>/node_modules/.bin/typescript-language-server.cmd` (Windows) or `typescript-language-server` (POSIX) first, then `crate::harness::resolve_gui_binary("typescript-language-server")`.
- **Rust** (`rs`):
  - Server: `rust-analyzer`
  - Resolution: `crate::harness::resolve_gui_binary("rust-analyzer")`.
- **Python** (`py`):
  - Server: `pyright-langserver --stdio` (fallback `pylsp`)
  - Resolution: `<workspace_root>/.venv/Scripts/pyright-langserver.exe` (or `.venv/bin/` on POSIX) first, then `crate::harness::resolve_gui_binary(...)`.

#### JSON-RPC 2.0 Framing & Document Sync
- Stdio transport using `Content-Length: <n>\r\n\r\n<json>` framing over `std::sync::Mutex<std::process::ChildStdin>` and a `std::thread` `BufReader<ChildStdout>` loop.
- `initialize` sends `rootUri`, `workspaceFolders`, and `capabilities.textDocument.publishDiagnostics`; after receiving the response, sends `initialized`.
- Document sync uses full-document sync (`didOpen`, `didChange`, `didSave`, `didClose`) keyed by canonicalized `file://` URI so CodeMirror and LSP never drift on incremental UTF-16 offsets.

#### Normalized Diagnostic Payload & Caching
```rust
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnostic {
    pub path: String,
    pub start_line: u32,   // 0-based
    pub start_col: u32,    // 0-based
    pub end_line: u32,
    pub end_col: u32,
    pub severity: String,  // "error" | "warning" | "info" | "hint"
    pub code: Option<String>,
    pub source: Option<String>,
    pub message: String,
}
```
- Cache per `(workspace_root, normalized_path)` in `LspHost`.
- Emit Tauri event `"lsp:diagnostics"` with `{ workspaceRoot, path, diagnostics }` whenever `publishDiagnostics` updates a file.

#### CLI Compiler Fallback (`lsp_run_workspace_check`)
Runs blocking compiler checks on a background thread (`tokio::task::spawn_blocking`) with bounded timeout (25s):
1. Collect cached live LSP diagnostics for the workspace.
2. Run applicable CLI checks:
   - **TypeScript** (`tsconfig.json` exists): `<workspace>/node_modules/.bin/tsc(.cmd)` or `resolve_gui_binary("tsc")` with `--noEmit --pretty false`. Parse `path(line,col): error|warning TSxxxx: message`.
   - **Rust** (`Cargo.toml` exists): `cargo check --message-format=json` (if `cargo` exists). Parse `"reason": "compiler-message"` primary spans.
3. Merge per file: live LSP diagnostics take precedence for currently open files in an active LSP server; CLI diagnostics cover closed/workspace-wide files and languages without a running LSP server.

#### Tauri Commands (registered in `src-tauri/src/lib.rs`)
- `lsp_sync_document(workspaceRoot, path, languageId, text, version, kind)`
- `lsp_get_diagnostics(workspaceRoot, path)`
- `lsp_server_statuses(workspaceRoot)`
- `lsp_run_workspace_check(workspaceRoot, paths)`
- `lsp_stop_workspace(workspaceRoot)`

---

### 3.2 Frontend Diagnostics Store & CodeMirror Integration

#### `src/features/diagnostics/model/lspDiagnosticsStore.ts`
- Subscribes once to Tauri `"lsp:diagnostics"` event (no-op gracefully outside Tauri/in unit tests).
- Maintains:
  - `diagnosticsByWorkspace`: `Map<string, Map<string, LspDiagnostic[]>>`
  - `serverStatusesByWorkspace`: `Map<string, LspServerStatus[]>`
  - `autoFixStatusesBySession`: `Map<string, LspAutoFixRunStatus>`
  - `checkingWorkspaces`: `Set<string>`
- Exports React hooks (`useWorkspaceDiagnostics(workspaceRoot)`, `useFileLspDiagnostics(workspaceRoot, filePath)`, `useLspAutoFixStatus(sessionId)`) via `useSyncExternalStore`.

#### `src/features/files/editor/editorLint.ts` & `FileEditor.tsx`
- **Unified `linter()` source (no overwrite conflict):**
  - Define `lspDiagnosticsField: StateField<readonly Diagnostic[]>` + `setLspDiagnosticsEffect: StateEffectType<readonly Diagnostic[]>` in `editorLint.ts`.
  - Keep a single `linter((view) => mergeDiagnostics(isLintable(path) ? syntaxDiagnostics(view.state) : [], view.state.field(lspDiagnosticsField, false) ?? []), ...)` so `@codemirror/lint` never wipes out LSP diagnostics on edit/parse.
  - Dispatch `setLspDiagnosticsEffect` + `forceLinting(view)` when `lspDiagnosticsStore` updates for that file.
- **Decouple `.rs` and severity styling:**
  - Do **not** skip `errorCountReporter` or `lintTheme` for `.rs` files (`isLintable` only gates Lezer `syntaxDiagnostics`, while `errorCountReporter`, `lspDiagnosticsField`, and `lintTheme` apply to all LSP-supported files).
  - Extend `lintTheme` in `editorLint.ts` to style `warning`, `info`, and `hint` diagnostics alongside `error` (matching `editorScrollbar.ts` colors).
- **Document lifecycle sync in `FileEditor.tsx`:**
  - Map extension to LSP `languageId` (`ts`/`tsx` -> `typescript`/`typescriptreact`, `js`/`jsx` -> `javascript`/`javascriptreact`, `rs` -> `rust`, `py` -> `python`).
  - Call `lsp_sync_document` on open, debounced change (~350ms), external `diskReload`, save, and unmount (`close`).
  - Match workspace root using `normalizeWorkspacePath` / `displayPath` for Windows path safety.
- **Tab badges (`SurfaceTabs.tsx` / `App.tsx`):**
  - Merge `fileErrorCounts` (active CodeMirror editors) with `lspDiagnosticsStore` error counts by normalized `file.path` when passing counts to `SurfaceTabs`, so closed/hibernated tabs still display accurate problem badges.

---

### 3.3 Status Bar Problems Chip & Popover (`UsageFooter.tsx`, `ProblemsPopover.tsx`, `App.tsx`)

- Wire `onOpenFile` and `onAskAgentToFix` props into `UsageFooter.tsx` from `App.tsx` (shown only when `isLocalProject(projectCwd)` and `projectCwd !== "~"`).
- Add a Problems chip in `UsageFooter.tsx` (`USAGE_CHIP_CLASSES` style) displaying live workspace `{errors}` / `{warnings}` counts (and an active `LSP Fixing 1/2` pill when auto-fix is running).
- Clicking opens `<ProblemsPopover>` anchored with `<Popover side="top" align="start" gap={7}>`:
  - Header: Workspace error/warning summary, **Re-check** (`lsp_run_workspace_check`), and **Ask Agent to Fix** button.
  - Body: Scrollable list sorted by severity (`error` first) then file path & line.
  - Row click: calls `onOpenFile(item.path, { line: item.startLine + 1, column: item.startCol + 1 })` and closes popover.

---

### 3.4 Post-Turn Agent Auto-Fix Loop (`lspAutoFix.ts`, `App.tsx`, `settings.ts`, `SettingsView.tsx`)

#### Settings Persistence
- In `src/features/settings/model/settings.ts`:
  - `LSP_AUTO_FIX_KEY = "pulsecode.lspAutoFix"`, `LSP_AUTO_FIX_DEFAULT = true`.
  - `loadLspAutoFix(): boolean`, `saveLspAutoFix(value: boolean): void` via `readFlag`/`writeFlag`.
  - Add `"lsp-auto-fix"` search entry to `SETTINGS_INDEX`.
- In `src/features/settings/ui/SettingsView.tsx`:
  - Render toggle in `ChatPage` (`section === "chat"`), `"Editor"` group right alongside `"format-on-save"`: **"Auto-fix LSP & compiler errors after agent edits"**.

#### Pure Decision Logic (`src/features/diagnostics/model/lspAutoFix.ts`)
- `MAX_LSP_AUTO_FIX_RETRIES = 2`
- `shouldTriggerLspAutoFixTurn({ enabled, isLocalWorkspace, status, editedFiles, isHabit, isChildWorker, attempt })`
- `nextLspAutoFixDecision({ errorCount, attempt, maxRetries })` -> `"done_clean"` | `{ action: "fix", nextAttempt }` | `"done_exhausted"`
- `buildLspFixPrompt(workspaceRoot, errors, attempt, maxRetries)` -> formats up to 25 `error`-severity diagnostics with `relativePath:line:col [code] message`.

#### `App.tsx` Turn Settlement & Auto-QA Composition
- Track `turnEditedPaths: Set<string>` in `submitSession` (alongside `turnEditedAnyFile`) from `tool.started` / `tool.updated` edit events, and carry `hadOriginalEdits: boolean` across `lspAutoFixAttempt` turns.
- In `submitSession`'s `.finally(...)`:
  1. If `shouldTriggerLspAutoFixTurn(...)` is true:
     - Wait briefly (~350ms) for in-flight LSP `publishDiagnostics`, then call `lsp_run_workspace_check(resolvedWorkCwd, [...turnEditedPaths])`.
     - Verify `turnGen.current.get(sessionId) === gen` and `!lspCtrl.aborted`.
     - If `decision.action === "fix"`, submit `submitSessionRef.current(sessionId, fixPrompt, [], { lspAutoFixAttempt: decision.nextAttempt, lspCarriedEditedFiles: true })` and **skip Auto-QA on this intermediate turn**.
     - If `decision.action === "done_clean"` (or `"done_exhausted"`), proceed to `runPostTurnAutoQa(...)` with `editedFiles: turnEditedAnyFile || Boolean(options?.lspCarriedEditedFiles)` so Preview Auto-QA still runs after LSP fixes finish!
  2. Both `onStop` and `stopSessionForRemoval` abort `lspAutoFixControllersRef` alongside `autoQaControllersRef`.

---

## 4. Verification Plan

- **Rust Unit Tests (`cargo test --manifest-path src-tauri/Cargo.toml`)**:
  - `Content-Length` JSON-RPC framing parser/serializer tests (split chunks, multi-message frames, UTF-8).
  - `tsc --noEmit --pretty false` diagnostic parser tests.
  - `cargo check --message-format=json` diagnostic parser tests.
  - Diagnostic merge/deduplication tests (live LSP overriding CLI for open files).
- **Frontend Unit Tests (`npx vitest run`)**:
  - `lspAutoFix.test.ts`: decision helpers, prompt truncation & formatting, `settings.ts` `loadLspAutoFix`/`saveLspAutoFix`.
  - `lspDiagnosticsStore.test.ts`: store updates, Windows path normalization, workspace error/warning aggregation.
  - `editorLint.test.ts`: unified `linter()` merging Lezer syntax diagnostics with LSP `StateField` diagnostics within document bounds.
- **Full Static Checks**:
  - `npx tsc --noEmit`
  - `cargo fmt --check --manifest-path src-tauri/Cargo.toml`
  - `cargo check --manifest-path src-tauri/Cargo.toml --workspace`
