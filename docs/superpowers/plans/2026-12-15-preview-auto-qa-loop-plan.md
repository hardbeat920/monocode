# Preview Auto-QA Agent Loop Implementation Plan

**Spec:** [2026-12-15-preview-auto-qa-loop-design.md](../specs/2026-12-15-preview-auto-qa-loop-design.md)

## Tasks

### Task 1: Persist `autoQa` on Preview Tab Model & Snapshot
- `src/features/workspace/model/layout.ts`: add `autoQa?: boolean` to `AppPreviewSource` and `newAppPreviewTab` options.
- `src/features/workspace/model/workspaceSnapshot.ts`: preserve `autoQa: true` in `sanitizeAppPreview`.
- `src/features/workspace/model/workspaceSnapshot.test.ts`: extend `appPreview` round-trip test with `autoQa: true`.

### Task 2: Build `src/features/preview/model/autoQa.ts` + Unit Tests
- Constants: `MAX_AUTO_QA_RETRIES = 2`, `AUTO_QA_CHECK_TIMEOUT_MS = 8500`.
- Pure helpers:
  - `normalizeWorkspacePath`
  - `findMatchingAutoQaPreview` (active tab first, active file across panes first, worktree match)
  - `shouldTriggerAutoQaTurn` (`completed && editedFiles && !isHabit && !isChildWorker`)
  - `nextAutoQaDecision` (`done_clean`, `fix`, `done_exhausted`, `stop`)
  - `buildAutoQaFixPrompt`
- Event/promise bridge: `requestAutoQaCheck`, `completeAutoQaRequest`, `subscribeAutoQaRequests`, `abortAutoQaChecksForPreview`, `abortAutoQaChecksForSession`, `publishAutoQaRunStatus`, `subscribeAutoQaRunStatus`, `subscribeAutoQaSessionAbort`, `requestAbortAutoQaSession`.
- `src/features/preview/model/autoQa.test.ts`: unit test all pure helpers + request/completion/abort/timeout flows.

### Task 3: Wire `PreviewPane.tsx`, `FilePane.tsx`, and `PaneTree.tsx`
- Add `onUpdateAppPreviewAutoQa?: (previewId: string, enabled: boolean) => void` in `PaneTree.tsx` & `FilePane.tsx` (including `React.memo` comparator) -> `onUpdateAutoQa?: (enabled: boolean) => void` on `PreviewPane.tsx`.
- Refactor `PreviewPane.tsx` re-check state machine to share `runPreviewCheck(request?)` cleanly between manual **Re-check** and programmatic `AutoQaRequest`:
  - Auto-open hidden native WebView (`previewOpen(..., shouldShowNative)`) if `!previewReadyRef.current` so background Auto-QA tabs work cleanly.
  - Resolve `completeAutoQaRequest` when `finalizeRecheck` completes, or cancel cleanly on supersede / unmount / abort.
  - Render compact **Auto-QA** toolbar toggle + live `Checking`/`Fixing` status badge with **Stop** action.

### Task 4: Connect `src/app/App.tsx` Post-Turn Auto-QA Coordinator
- Implement `onUpdateAppPreviewAutoQa` alongside `onUpdateAppPreviewUrl` and pass it into `PaneTree`.
- Extend `SubmitOptions` with `autoQaAttempt?: number`.
- Track `turnEditedFiles` inside `submitSession` whenever `isEditTool` completes.
- Manage per-session Auto-QA loop budget (`autoQaSessionsRef`), abort on `onStop` / fresh manual prompt / abort event, and automatically trigger check -> fix turn (`attempt <= 2`) -> final check after completed edits.

### Task 5: Verify
- `npx vitest run src/features/preview/ src/features/workspace/model/workspaceSnapshot.test.ts`
- `npx tsc --noEmit`
- `cargo check --manifest-path src-tauri/Cargo.toml --workspace`
