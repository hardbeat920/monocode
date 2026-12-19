# Project 1C (Option 1): Automatic Post-Turn Auto-QA Agent Loop

**Date:** 2026-12-15
**Status:** Ready for Approval — Builder Check Reviewed
**Depends On:** [2026-12-15-preview-runtime-network-capture-design.md](./2026-12-15-preview-runtime-network-capture-design.md) (Completed)
**Scope:** Event-driven post-turn Auto-QA coordinator connecting `submitSession` (`src/app/App.tsx`), persisted `autoQa` preview tab toggle (`layout.ts`, `workspaceSnapshot.ts`, `FilePane.tsx`), `PreviewPane.tsx` reload/settle check runner, and `src/features/preview/model/autoQa.ts`.

---

## 1. Problem & Goal

Project 1C added structured `runtime`, `console`, `network`, and `resource` capture plus manual one-click **Re-check** in `PreviewPane.tsx`. Currently, developers still have to switch to Preview, click **Re-check**, click **Fix in Chat**, and repeat until clean.

This slice layers **automatic post-turn verification** on top without touching Rust or duplicating capture logic:

1. Users can opt any Preview tab into **Auto-QA** via a compact toolbar toggle (`autoQa?: boolean`, persisted on `AppPreviewSource`).
2. Whenever an interactive session turn finishes cleanly and actually edited code (`isEditTool` completed), PulseCode automatically triggers a Preview **Re-check** (reload + settle) on the matching Auto-QA preview tab.
3. If runtime, console, network, or asset errors appear after settle, PulseCode automatically sends a structured fix prompt back into that same session (up to **2 fix retries** per user prompt), re-verifies after the final fix edit, and stops cleanly on `Clean`, exhaustion, no-op replies, errors, or user abort.

---

## 2. Goals, Non-Goals & Constraints

### Goals
- Opt-in **Auto-QA** toolbar toggle in `PreviewPane.tsx` (OFF by default per preview tab, persisted via `AppPreviewSource.autoQa` in `layout.ts` / `workspaceSnapshot.ts`).
- Strict **edit-only trigger**: only run Auto-QA after a turn completes with `controlOutcome.status === "completed"` and at least one completed edit tool (`isEditTool`) during that turn. Ignore Q&A turns, cancelled turns, provider failures, habit runs (`isHabitRun`), and orchestration child workers (`orchestrationLeadId`).
- Strict **worktree affinity**: only match an `autoQa: true` preview tab whose `worktreeCwd` (if present) matches the session's `workCwd` (prioritizing active tab panes first).
- Strict **retry budget (`MAX_AUTO_QA_RETRIES = 2`)**:
  - Original user turn edits files -> Run Check #0 -> if errors, submit Fix Turn `1/2`.
  - Fix Turn `1/2` edits files -> Run Check #1 -> if errors, submit Fix Turn `2/2`.
  - Fix Turn `2/2` edits files -> Run Final Check #2 -> report `Clean` or `issues remain after 2 attempts` without launching Fix Turn `3`.
  - If Fix Turn makes zero edits (`!turnEditedFiles`), stop retrying rather than looping on an explanation-only response.
- Full cancellation & escape hatch: clicking the session **Stop** button or a toolbar **Stop Auto-QA** control aborts any in-flight settle check and clears remaining retries.

### Non-Goals
- No background headless browser spawning outside existing open Preview tabs (`AppPreviewSource`).
- No new Rust Tauri commands or IPC channels (reuses `previewOpen`, `previewNavigate("reload")`, `onPreviewNavigated`, `onPreviewConsoleError`, and `<iframe onLoad>`).
- No Auto-QA across different worktrees.

---

## 3. Architecture & Data Contracts

### 3.1 Persisted Tab State (`src/features/workspace/model/`)

1. **`layout.ts`:**
   - Extend `AppPreviewSource` with `autoQa?: boolean;`.
2. **`workspaceSnapshot.ts`:**
   - Update `sanitizeAppPreview` to preserve `...(value.autoQa === true ? { autoQa: true } : {})`.

### 3.2 Pure Auto-QA Model & Request/Response Bridge (`src/features/preview/model/autoQa.ts`)

1. **Constants & Types:**
   - `MAX_AUTO_QA_RETRIES = 2`
   - `AUTO_QA_CHECK_TIMEOUT_MS = 8500` (covers `5000ms` reload timeout + `1200ms` settle timer + IPC Slack)
   - `AutoQaRequest`: `{ requestId: string; previewId: string; sessionId: string; attempt: number; maxRetries: number; }`
   - `AutoQaResult`: `{ requestId: string; previewId: string; url: string; status: "clean" | "issues" | "cancelled" | "error"; errors: PreviewErrorEntry[]; errorMessage?: string; }`
   - `AutoQaRunStatus`: `{ active: boolean; previewId: string; phase: "checking" | "fixing"; attempt: number; maxRetries: number; lastErrorCount?: number; note?: string; }`

2. **Pure Functions (unit-tested in `autoQa.test.ts`):**
   - `normalizeWorkspacePath(path?: string)`: trims trailing slashes/backslashes and compares case-insensitively on Windows paths (`/`/`\` normalized) for reliable worktree matching.
   - `findMatchingAutoQaPreview(tabs, activeTabId, sessionWorkCwd)`:
     - Scans `activeTabId` first, then remaining workspace tabs; within each tab checks active files across panes first, then non-active files in panes.
     - Matches `file.appPreview` where `file.appPreview.autoQa === true` and (`!file.appPreview.worktreeCwd` || `!sessionWorkCwd` || normalized paths match).
     - Returns `{ previewId, url, tabId, paneId, fileId } | null`.
   - `shouldTriggerAutoQaTurn(input: { status: "completed" | "failed" | "cancelled"; editedFiles: boolean; isHabit: boolean; isChildWorker: boolean; })`: returns `true` iff `status === "completed" && editedFiles && !isHabit && !isChildWorker`.
   - `nextAutoQaDecision(input: { checkStatus: AutoQaResult["status"]; errorCount: number; attempt: number; maxRetries?: number; })`:
     - Returns `{ action: "done_clean" }` | `{ action: "fix", nextAttempt }` | `{ action: "done_exhausted" }` | `{ action: "stop" }`.
   - `buildAutoQaFixPrompt(url, errors, attempt, maxRetries)`:
     - Returns header `[Auto-QA ${attempt}/${maxRetries}] Reloaded ${url} after your edit and caught ${errors.length} error(s):\n${formatPreviewErrorsPrompt(url, errors)}`.

3. **Event Bridge (imperative wrapper in `autoQa.ts`):**
   - Module-scoped pending map `pendingChecks: Map<string, { previewId: string; resolve: (res: AutoQaResult) => void; timer: ReturnType<typeof setTimeout>; }>` + `CustomEvent` dispatch (`AUTO_QA_REQUEST_EVENT` and `AUTO_QA_STATUS_EVENT` / abort event `AUTO_QA_ABORT_EVENT`).
   - `requestAutoQaCheck(req, options?)`: rejects cleanly into `status: "cancelled"` / `"error"` if timed out (`8500ms`) or aborted via `abortAutoQaChecksForPreview(previewId)`.
   - `subscribeAutoQaRequests(previewId, handler)`: used by mounted `PreviewPane.tsx`.
   - `completeAutoQaRequest(result)`: resolves the awaiting promise and clears timeout.

### 3.3 `PreviewPane.tsx` & `FilePane.tsx` Integration

1. **`FilePane.tsx`:**
   - Pass optional `onUpdateAutoQa?: (previewId: string, enabled: boolean) => void` (or `(enabled: boolean) => onUpdateAppPreviewAutoQa?.(file.appPreview.id, enabled)`) alongside `onUpdateUrl`.
2. **`PreviewPane.tsx`:**
   - Props: add `onUpdateAutoQa?: (enabled: boolean) => void;`.
   - Refactor `runPreviewCheck(options?: { request?: AutoQaRequest })` so manual **Re-check** and programmatic `AutoQaRequest` share one `recheckTokenRef` + `reloadTimeoutRef` (`5000ms`) + `settleTimerRef` (`1200ms`) state machine!
   - When `AutoQaRequest` arrives:
     - Track `activeAutoQaRequestRef.current = req`.
     - If another Auto-QA or manual Re-check supersedes `recheckTokenRef.current`, resolve the superseded `AutoQaRequest` as `status: "cancelled"` cleanly before starting the new check.
     - If `nativeMode && !previewReadyRef.current` (e.g., background tab hasn't initialized its WebView2 child yet), open it without stealing focus via `previewOpen(source.id, currentUrl, measuredOrFallbackBounds, shouldShowNative)` so `onPreviewNavigated` and `inspector.js` run cleanly.
     - When settle finishes in `finalizeRecheck(token)`, resolve `activeAutoQaRequestRef.current` with `{ status: errs.length === 0 ? "clean" : "issues", errors: errs, url: currentUrl }`.
   - Listen to `AUTO_QA_ABORT_EVENT` / unmount: resolve any open `activeAutoQaRequestRef` as `"cancelled"`.
   - Toolbar UI:
     - **Auto-QA** toggle button (`aria-pressed={!!source.autoQa}`, tooltip `"Automatically re-check preview and fix runtime/network errors after agent edits"`): subtle outline when off, active emerald/accent tint when ON.
     - Live status pill when an Auto-QA loop is running for this preview (`Checking 1/2...` / `Fixing 1/2...` with inline `Stop` button).

### 3.4 `App.tsx` Post-Turn Coordinator

1. **Workspace state handler `updateAppPreviewAutoQa(previewId, enabled)`:** updates `tabs` immutably matching `updateAppPreviewUrl` (around line 3725).
2. **`SubmitOptions` extension:** add optional `autoQaAttempt?: number;`.
3. **Per-turn tracking in `submitSession`:**
   - Initialize `let turnEditedFiles = false;`. Inside `submitSession`'s event loop (alongside `trackSessionEdits(sessionId, workCwd, event)`), set `turnEditedFiles = true` when `event.type === "tool.updated" && (event.status === "completed" || event.status === "success") && isEditTool(event.kind, event.title, event.preview)`.
   - Track per-session QA controller map (`autoQaSessionsRef: Map<string, { aborted: boolean; attempt: number; previewId: string; }>`).
   - Reset controller on fresh user turn (`options?.autoQaAttempt === undefined`) and mark `aborted = true` when user calls `onStop(sessionId)` or clicks **Stop Auto-QA**.
4. **Post-turn execution (`onSettled` / right after turn completes inside `.finally` or completion block):**
   - Evaluate `shouldTriggerAutoQaTurn` + `findMatchingAutoQaPreview(tabsRef.current, activeTabIdRef.current, workCwd)`.
   - Emit `checking` status badge to `previewId`, await `requestAutoQaCheck(...)`.
   - Re-check `aborted` / `turnGen.current.get(sessionId) === gen` (confirm no new user turn began while settling).
   - Run `nextAutoQaDecision`:
     - `done_clean` / `done_exhausted` / `stop`: update Auto-QA status badge (clear `active`, keep concise last outcome note until dismissed/next run).
     - `fix`: emit `fixing` badge (`attempt = nextAttempt`) and call `submitSessionRef.current(sessionId, buildAutoQaFixPrompt(...), [], { autoQaAttempt: nextAttempt })`.

---

## 4. Verification Plan

1. **Model unit tests (`src/features/preview/model/autoQa.test.ts` + `workspaceSnapshot.test.ts`):**
   - `shouldTriggerAutoQaTurn` matrix (Q&A no-edits, edits, cancelled, failed, habit run, child worker).
   - `findMatchingAutoQaPreview` active-tab priority, worktree matching (Windows/POSIX slash & case handling), non-matching worktree exclusion.
   - `nextAutoQaDecision` retry budget boundaries (`0 -> 1 -> 2 -> exhausted`, zero-error `done_clean`, cancelled `stop`).
   - `requestAutoQaCheck` + `completeAutoQaRequest` + abort/timeout safety.
   - `workspaceSnapshot` round-trip preserving `appPreview.autoQa`.
2. **Full verification:**
   - `npx vitest run src/features/preview/ src/features/workspace/model/workspaceSnapshot.test.ts`
   - `npx tsc --noEmit`
   - `cargo check --manifest-path src-tauri/Cargo.toml --workspace`
