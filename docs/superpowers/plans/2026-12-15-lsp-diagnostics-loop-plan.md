# Project 2A: Full LSP Diagnostics Loop — Implementation Plan

> **For agentic workers:** Execute tasks sequentially. Keep edits focused, reuse existing helpers (`hide_window_console`, `resolve_gui_binary`, `normalizeWorkspacePath`, `UsageFooter` chip & `Popover` patterns), and verify with Rust + Vitest + TypeScript checks after completion.

**Goal:** Add real LSP diagnostics (`typescript-language-server`, `rust-analyzer`, `pyright-langserver`/`pylsp`) + CLI compiler fallbacks (`tsc`, `cargo check`), surface them in CodeMirror/SurfaceTabs/UsageFooter, and run a toggleable post-turn auto-fix loop (default ON, max 2 retries) before Auto-QA.

**Spec:** `docs/superpowers/specs/2026-12-15-lsp-diagnostics-loop-design.md`

---

## Task 1: Rust LSP Backend (`src-tauri/src/lsp.rs` + `src-tauri/src/lib.rs`)

- Create `src-tauri/src/lsp.rs`:
  - `LspDiagnostic`, `LspDiagnosticsEvent`, `LspServerStatus`, `LspWorkspaceCheckResult` types (`serde::Serialize` / `Deserialize` with `camelCase`).
  - `LspHost` managed state with `HashMap<(String, LspServerKind), Arc<LspClient>>`, cached diagnostics per `(workspace_root, normalized_path)`, and `Drop` + `stop_all()` cleanup.
  - `Content-Length` JSON-RPC 2.0 stdio framing (`read_lsp_frame` / `write_lsp_frame`) over `std::process::Command` + `crate::hide_window_console(&mut cmd)` + `std::sync::Mutex<ChildStdin>` + `std::thread` stdout reader.
  - Binary resolution: workspace-local `node_modules/.bin/typescript-language-server(.cmd)` / `.venv/(Scripts|bin)/pyright-langserver(.exe)` first, then `crate::harness::resolve_gui_binary(...)`.
  - Document sync (`didOpen`, `didChange`, `didSave`, `didClose`) + `textDocument/publishDiagnostics` listener emitting `"lsp:diagnostics"` Tauri events.
  - `lsp_run_workspace_check`: `tokio::task::spawn_blocking` with 25s bounded timeout running `tsc --noEmit --pretty false` (if `tsconfig.json` exists) and `cargo check --message-format=json` (if `Cargo.toml` exists), merging live LSP diagnostics (taking precedence for open files) with CLI diagnostics.
  - Commands: `lsp_sync_document`, `lsp_get_diagnostics`, `lsp_server_statuses`, `lsp_run_workspace_check`, `lsp_stop_workspace`.
  - Unit tests for `Content-Length` framing, `tsc` parser, `cargo check` JSON parser, and diagnostic merge/dedup.
- Wire `mod lsp;`, `.manage(lsp::LspHost::default())`, command handlers, and `app.state::<lsp::LspHost>().stop_all()` inside `reap_harness_children` in `src-tauri/src/lib.rs`.

## Task 2: Frontend Store, Auto-Fix Decision Logic & Settings

- Create `src/features/diagnostics/model/lspDiagnosticsStore.ts`:
  - External store subscribing once to Tauri `"lsp:diagnostics"` events (safe no-op outside Tauri/in Vitest).
  - Holds `diagnosticsByWorkspace`, `serverStatusesByWorkspace`, `autoFixStatusesBySession`, `checkingWorkspaces`.
  - React hooks (`useWorkspaceDiagnostics`, `useFileLspDiagnostics`, `useLspAutoFixStatus`) + `normalizeDiagnosticPath` / aggregation helpers.
- Create `src/features/diagnostics/model/lspAutoFix.ts`:
  - `MAX_LSP_AUTO_FIX_RETRIES = 2`, `shouldTriggerLspAutoFixTurn`, `nextLspAutoFixDecision`, `buildLspFixPrompt`.
- Add unit tests: `src/features/diagnostics/model/lspAutoFix.test.ts`, `src/features/diagnostics/model/lspDiagnosticsStore.test.ts`.
- Update `src/features/settings/model/settings.ts`:
  - Add `LSP_AUTO_FIX_KEY = "pulsecode.lspAutoFix"`, `LSP_AUTO_FIX_DEFAULT = true`, `loadLspAutoFix`, `saveLspAutoFix`, and `"lsp-auto-fix"` in `SETTINGS_INDEX`.
- Update `src/features/settings/ui/SettingsView.tsx`:
  - Add `"lsp-auto-fix"` toggle in `ChatPage` -> `"Editor"` group alongside `"format-on-save"`.

## Task 3: CodeMirror Unified Linter & `FileEditor.tsx` Sync

- Update `src/features/files/editor/editorLint.ts`:
  - Add `lspDiagnosticsField` + `setLspDiagnosticsEffect` + `setLspDiagnostics(view, diagnostics)` (dispatches effect + `forceLinting(view)`).
  - Merge `syntaxDiagnostics(view.state)` (when `isLintable(path)`) + `lspDiagnosticsField` inside the single `linter()` source.
  - Keep `errorCountReporter` and `lintTheme` active for `.rs` and all LSP-supported files; style `warning`, `info`, `hint` alongside `error`.
  - Add `src/features/files/editor/editorLint.test.ts`.
- Update `src/features/files/ui/FileEditor.tsx`:
  - Map file extensions to LSP `languageId`, sync `didOpen` / debounced `didChange` (~350ms) / `diskReload` / `didSave` / `didClose`, and push `useFileLspDiagnostics` into `setLspDiagnostics(view, ...)`.

## Task 4: Status Bar Problems Popover, Tab Badges & Post-Turn Auto-Fix Loop

- Create `src/features/diagnostics/ui/ProblemsPopover.tsx`:
  - Severity-sorted list of workspace diagnostics, **Re-check** and **Ask Agent to Fix** actions, row click calling `onOpenFile(item.path, { line: item.startLine + 1, column: item.startCol + 1 })`.
- Update `src/app/shell/UsageFooter.tsx`:
  - Accept `onOpenFile` and `onAskAgentToFix` props, render Problems chip + `<Popover side="top" align="start" gap={7}>` for local projects (`isLocalProject(projectCwd) && projectCwd !== "~"`).
- Update `src/app/App.tsx`:
  - Merge `fileErrorCounts` with `lspDiagnosticsStore` workspace error counts by normalized `file.path` for `SurfaceTabs`.
  - Pass `onOpenFile` and `onAskAgentToFix` to `UsageFooter`.
  - Track `turnEditedPaths` in `submitSession`; run `runPostTurnLspAutoFix` in `.finally(...)` before `runPostTurnAutoQa`, preserving `lspCarriedEditedFiles` so Auto-QA still runs after LSP fixes complete; abort `lspAutoFixControllersRef` in `onStop` and `stopSessionForRemoval`.

## Task 5: Verification

- `cargo fmt --check --manifest-path src-tauri/Cargo.toml`
- `cargo test --manifest-path src-tauri/Cargo.toml`
- `cargo check --manifest-path src-tauri/Cargo.toml --workspace`
- `npx vitest run`
- `npx tsc --noEmit`
