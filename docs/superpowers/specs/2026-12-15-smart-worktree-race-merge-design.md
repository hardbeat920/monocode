# Smart AI Merge & Multi-Worktree Race Winner Picker — Design

Date: 2026-12-15  
Status: Draft (awaiting Builder Check & user approval)  
Scope: Project 1B of Phase 1 ("Sabse Bada Moat")

---

## 1. Intent & Why

PulseCode's A/B Race mode already lets a user run 2–3 models or harnesses in parallel inside isolated git worktrees (`onStartRace` in `src/app/App.tsx`). Today, however, clicking **Pick Winner** (`onPickRaceWinner`) only deletes losing worktrees via `pruneRaceLosers` (`src/features/sessions/model/abRace.ts`):

- The winning candidate's changes are never merged or applied back into the user's base checkout (`baseCwd`).
- `gitDiffStats` only measures uncommitted edits inside a worktree, missing committed work made by agents during the race (`git commit`).
- Candidates cannot be compared file-by-file or pre-tested before picking a winner.
- Conflicts with local edits in `baseCwd` (or combining files from two candidates) require manual copy-paste or raw git CLI intervention.

This project upgrades the Race workflow into a complete **Compare → Verify → Smart 3-Way Apply (with AI Conflict Resolution & Optional Multi-Candidate Cherry-Pick) → Safe Rollback** loop inside PulseCode.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Accurate candidate metrics & diff inspection:** Show every candidate's full delta against the race baseline commit (`baseSha`), counting committed commits + staged + unstaged + untracked (gitignore-aware) files, plus a file-by-file preview drawer.
- **Optional user-triggered verification check:** Allow running a project check/test command (e.g., `npm test`, `cargo check`) inside candidate worktrees to compare pass/fail status before choosing a winner.
- **Clean 3-way merge into `baseCwd` with preflight dry-run:** Apply the winning candidate's changes into `baseCwd` without clobbering unrelated local edits in `baseCwd`, supporting `Working Tree` (default), `Staged`, or `Commit` apply targets.
- **Conflict-triggered AI Merge Resolver:** If clean 3-way merge hits file conflicts (text `diff3` markers, delete/modify, or binary conflict), leave clean files + markers applied in `baseCwd` and automatically open a focused PulseCode AI Merge session pre-seeded with conflict context (`ours`, `base`, `theirs`, prompt, candidate label).
- **Optional per-file multi-candidate cherry-pick:** Inside the Merge modal, allow overriding specific file paths with versions from another race candidate (e.g., Winner A's logic + Candidate B's tests). If an unresolvable path conflict occurs across picks, route to the AI Synthesizer/Resolver session.
- **One-click pre-merge rollback:** Snapshot `baseCwd` (`HEAD` + index + working tree + untracked files) to a hidden local git ref (`refs/pulsecode/race-rollback/<raceId>`) before mutating `baseCwd`, exposing a 1-click **Undo Merge** action in `RaceCompareBar`.

### Non-Goals
- Merging directly to a remote GitHub/GitLab PR from the race bar (existing Source Control handles push/PR once local changes land in `baseCwd`).
- Cross-file AST semantic AST-rewriting inside Rust (complex cross-candidate code synthesis uses PulseCode's existing LLM harness sessions).
- Auto-executing repo scripts from `package.json`/`Cargo.toml` without explicit user confirmation/click (pre-filled suggestion only; runs strictly on button press).

### Anti-Goals
- **Zero silent data loss:** Never drop uncommitted/untracked files in `baseCwd` or dirty loser worktrees unless explicitly confirmed (`forceDirty`) or safely backed up in the rollback ref.
- **Never commit conflict markers:** When conflicts occur, `Stage` and `Commit` post-steps are suppressed; changes remain in the working tree for resolution first.
- **Zero mutation of candidate worktrees during diffing/dry-run:** Snapshot indexing uses a temporary `GIT_INDEX_FILE` in the OS temp directory, never touching the candidate's real `.git/index` or working tree.

---

## 3. Approaches Considered & Selected

1. **Approach 1 (Picked): Snapshot + 3-Way Preflight Apply + Conflict-Triggered AI Resolver + Optional Per-File Candidate Override**
   - Clean merges apply in milliseconds at zero LLM token cost using 3-way `git merge-file`.
   - Any conflict launches an existing PulseCode agent session with conflict markers and full race context.
   - Users can optionally cherry-pick individual files from other candidates inside the Merge modal.
2. **Approach 2 (Rejected): Raw Git Patch / Squash Merge Only (No AI)**
   - Too brittle on concurrent `baseCwd` edits; leaves users manually fixing conflict markers without AI assistance.
3. **Approach 3 (Rejected as primary): Always-On Multi-Candidate AI Synthesizer**
   - Forces slow, token-expensive LLM passes even when a single winner applies cleanly with zero conflicts.

**User-confirmed defaults:**
- Selected approach: **Approach 1 (+ optional per-file candidate cherry-pick)**.
- Default apply mode: **Working Tree (unstaged)** so the developer can review diffs in Source Control before staging/committing, with radio toggles for **Staged** and **Create Commit**.

---

## 4. Architecture & Data Flow

### 4.1 Baseline Capture (`abRace.ts`, `App.tsx`)
- Extend `RaceGroup` with optional metadata (backwards-compatible with existing tests):
  - `baseSha?: string` (captured from `tree.head` returned by `createWorktree`, with fallback `git rev-parse HEAD` if needed)
  - `verifyCommand?: string`
  - `mergeState?: { winnerSessionId: string; mode: RaceApplyMode; appliedFiles: string[]; conflictedFiles: string[]; rollbackRef?: string; resolverSessionId?: string; rolledBack?: boolean }`
- Extend `RaceEntry` with optional fields:
  - `changedFiles?: RaceChangedFile[]`
  - `verifyResult?: { status: "idle" | "running" | "passed" | "failed"; exitCode?: number; durationMs?: number; output?: string }`

### 4.2 Rust Backend Commands (`src-tauri/src/race_merge.rs` + `src-tauri/src/lib.rs`)

Create a focused module `src-tauri/src/race_merge.rs` (reusing `resolve_repo_path`, `git_checked`, `MAX_TEXT_FILE_BYTES` from `crate::fs`, `path_contains_symlink` from `crate::worktrees`, and `crate::harness::apply_gui_env` / `cached_gui_search_path`) and register its commands in `src-tauri/src/lib.rs`:

1. **Helper: Materialize Snapshot Tree (`snapshot_working_tree`)**
   - Given `(worktree_root)`:
     - Allocates a unique *non-existent* temp file path inside `std::env::temp_dir()` for `GIT_INDEX_FILE` wrapped in an RAII drop guard (removes any pre-existing file at that path before invoking git, and cleans up on drop).
     - Runs `git -C <worktree_root>` with `GIT_INDEX_FILE=<tmp>`: `add -A` (respects `.gitignore`, captures `HEAD` commits PLUS staged, unstaged, and untracked files cleanly) -> `write-tree`, yielding `snapshotTreeSha`.
     - If `base_sha` is absent, resolves `HEAD`.

2. **`git_race_candidate_summary(base_cwd, worktree_cwd, base_sha)`** -> `RaceCandidateSummary`
   - Calls `candidate_snapshot_tree(&worktree_root, &base_sha)` and diffs `base_sha` vs `candidateTreeSha` using `git diff --numstat -z -M` and `git diff --name-status -z -M` (with renames split or handled as delete + add/rename cleanly).
   - Returns `{ baseSha, files: [{ relative, status, additions, deletions, binary }], totalAdditions, totalDeletions }`.

3. **`git_race_candidate_file_diff(worktree_cwd, base_sha, relative)`** -> `GitFileDiff` (reuses `crate::fs::GitFileDiff`)
   - Validates `relative` with `resolve_repo_path`.
   - Reads `original` from `git show <base_sha>:<relative>` (empty if file added in race) and `current` from `<worktree_cwd>/<relative>` on disk (empty if deleted), applying existing binary/size limits (`MAX_TEXT_FILE_BYTES`).

4. **`git_race_preview_merge` & `git_race_apply_merge`** (sharing one pure preflight/compute helper!)
   - Input `RaceMergeInput`:
     - `raceId: String`
     - `baseCwd: String`
     - `baseSha: String`
     - `winnerWorktreeCwd: String`
     - `winnerLabel: String`
     - `overrides: Vec<{ relative: String, worktreeCwd: String, label: String }>` (optional per-file picks from other candidates)
     - `mode: "working_tree" | "stage" | "commit"`
     - `commitMessage: Option<String>`
   - **Phase 1 — Compute Merge Plan (used by BOTH `preview` and `apply`):**
     - Preflights that `base_root` does not already contain unmerged index entries (`git ls-files --unmerged` empty).
     - Snapshots `base_root` (`oursTreeSha = snapshot_working_tree(&base_root)`) and `winner_worktree_cwd` (`winnerTreeSha = snapshot_working_tree(&winner_root)`), plus any distinct `override.worktreeCwd` paths.
     - Computes changed files `winnerChanges` (`baseSha` vs `winnerTreeSha`, ignoring renames via `--no-renames` so deletes + adds are uniform) and swaps/adds overridden paths from secondary candidates.
     - For each unique target path `p`:
       - Validates `resolve_repo_path(&base_root, &p)` and checks `!path_contains_symlink(&base_root, &p)` & `!path_contains_symlink(&source_root, &p)`.
       - Compares Git blob OIDs (`base_oid`, `ours_oid`, `theirs_oid` from `baseSha:p`, `oursTreeSha:p`, `sourceTreeSha:p`) — using Git tree blobs eliminates Windows CRLF false-positive conflicts on unmodified files!
       - Resolves action cleanly:
         - `ours_oid == theirs_oid` -> `AlreadyMatches` (no write)
         - `theirs_oid == base_oid` -> `NoCandidateChange` (skip)
         - `ours_oid == base_oid` -> `CleanWrite(theirs)` (or `CleanDelete` if `theirs_oid` is `None`), preserving `base_root`'s working-tree line endings (`cat-file --filters` / CRLF match)
         - Else (both modified/added/deleted since `baseSha`):
           - Binary (`base`/`ours`/`theirs` contains NUL or exceeds text limit): record `Conflict` (`kind: "binary"`, keep `ours` on disk, do not corrupt binary file).
           - Delete vs Modify (`ours_oid` missing while `theirs_oid` exists, or vice versa): record `Conflict` (`kind: "delete_modify"`), preserve `ours` or write readable marker info and pass `{ ours, base, theirs }` metadata to AI Resolver.
           - Text vs Text: read `ours_bytes` from `<base_root>/<p>` on disk and materialized `base` / `theirs` text (normalized to `ours` line endings before diff3), then run `git merge-file -p --diff3 -L "Current Workspace" -L "Race Base" -L <label> <ours_tmp> <base_tmp> <theirs_tmp>`:
             - Exit status `0` -> `CleanWrite(merged_bytes)`
             - Exit status `1..=127` -> `Conflict` (`kind: "content"`, planned write = `merged_bytes` containing `<<<<<<<` / `|||||||` / `=======` / `>>>>>>>` markers!)
   - **`git_race_preview_merge` (Dry-Run):** stops after Phase 1 and returns `RaceMergePreview { cleanFiles, conflictedFiles, unchangedCount }`. Zero disk writes!
   - **`git_race_apply_merge`:**
     - Runs Phase 1 first (aborts cleanly before any mutation if validation/symlink check fails).
     - **Creates Rollback Snapshot** on `refs/pulsecode/race-rollback/<sanitizedRaceId>`:
       - Captures `base_head` SHA (`rev-parse HEAD`).
       - Captures current `base_root` staged index tree (`git write-tree` on real index, fallback empty tree) AND full working tree (`git add -A` + `git write-tree` via temp `GIT_INDEX_FILE`), storing a commit on `refs/pulsecode/race-rollback/<sanitizedRaceId>` whose commit body encodes `head:<sha>\nindex:<tree>\nworktree:<tree>`.
     - **Writes Phase 1 outputs** to `base_root` (creating parent dirs via `fs::create_dir_all`, removing empty deleted files cleanly without pruning outside repo).
     - **Post-write Git action (ONLY if `conflictedFiles.is_empty()`):**
       - `"working_tree"`: leave changes unstaged in working tree (no `git add`, no `git commit`).
       - `"stage"`: stage applied paths (`git add -- <paths>`, handling deletions via `git add -A -- <paths>`).
       - `"commit"`: stage applied paths + `git commit -m <message>` (non-empty default `"Apply winning race implementation"` if blank).
       - *(If `!conflictedFiles.is_empty()`, leave working tree as-is so conflict markers are never committed/staged.)*
     - Returns `RaceMergeApplyResult { appliedFiles, conflictedFiles, stagedOrCommitted, rollbackRef }`.

5. **`git_race_rollback(base_cwd, race_id)` & `git_race_forget_rollback(base_cwd, race_id)`**
   - `git_race_rollback` reads `refs/pulsecode/race-rollback/<sanitizedRaceId>`, validates it exists:
     - Computes files changed between stored `worktree:<tree>` and current working tree (via temp index `add -A` + `write-tree` + `diff --name-only -z`).
     - Restores every changed path from `worktree:<tree>` (writing blob or deleting paths that didn't exist in `worktree:<tree>`).
     - Runs `git reset --mixed <headSha>` if HEAD moved (e.g., `"commit"` mode), then `git read-tree <indexTreeSha>` so even pre-existing staged files return to their exact pre-merge staged/unstaged state!
     - Deletes `refs/pulsecode/race-rollback/<sanitizedRaceId>`.
   - `git_race_forget_rollback` deletes the rollback ref cleanly when the user dismisses the race bar.

6. **`git_race_run_check(cwd, command)`** -> `RaceCheckResult { exitCode, passed, durationMs, output }`
   - Executes explicit user-confirmed check command in `cwd` (`cmd /C` on Windows, `sh -c` on Unix, stdout+stderr combined capped at 32 KiB, 90s timeout cleanly killing process on timeout). Reuses `crate::harness::apply_gui_env`.

### 4.3 Frontend State & Compare / Merge UI
- **`src/platform/tauri/fs.ts`**: Typed wrappers `gitRaceCandidateSummary`, `gitRaceCandidateFileDiff`, `gitRacePreviewMerge`, `gitRaceApplyMerge`, `gitRaceRollback`, `gitRaceForgetRollback`, `gitRaceRunCheck` + `notifyGitChanged()` on write operations.
- **`src/features/sessions/ui/RaceCompareBar.tsx`**:
  - Keeps existing required props (`group`, `focusedSessionId`, `onFocusSession`, `onPickWinner`, `onDismiss`) backwards-compatible, adding optional hooks (`onOpenMerge?: (raceId: string, candidateSessionId?: string) => void`, `onUndoMerge?: (raceId: string) => Promise<void> | void`, `onRunCheck?: (raceId: string, sessionId: string) => void`) so existing tests stay green.
  - Upgrade candidate chips to show accurate `baseSha..worktree` stats (`Xf · +A/-D`), check status pill (`Pass` / `Fail` / `Check`) when run, and a **Merge...** trigger alongside **Pick Winner** (or **Pick & Merge** opening `RaceMergeModal` when `onOpenMerge` is supplied, keeping inline quick-confirm fallback when omitted).
  - Once merged (`group.mergeState` present): display winner badge, conflict-resolver status link (if conflicts triggered AI Resolver), and **Undo Merge** button calling `onUndoMerge(raceId)` (with toast/banner confirmation).
  - Calling `onDismiss(raceId)` calls `gitRaceForgetRollback(baseCwd, raceId)` cleanly when a rollback ref existed.
- **`src/features/sessions/ui/RaceMergeModal.tsx`** (new compact modal/drawer):
  - **Left / Top tab strip:** Compare candidates side-by-side — changed files list per candidate, click any file to preview unified/original-vs-current diff (`gitRaceCandidateFileDiff`), plus **"Run Verify Check"** bar (pre-filled smart suggestion like `npm test` or `cargo check`, editable, never runs automatically).
  - **Merge Configuration:**
    - Select **Winner Candidate** (pre-selected from whichever candidate user clicked).
    - Optional **"Combine files from other candidates"** expandable checklist: toggle specific changed files from non-winner candidates to include/override alongside winner's changes.
    - **Apply Target:** `Working Tree (review diffs)` (default) | `Stage Changes` | `Commit Changes` (editable commit message).
    - **Dry-Run Preflight Banner:** Calls `gitRacePreviewMerge` automatically whenever winner/overrides change, showing live count: e.g. *"4 files apply cleanly"* or *"3 clean files, 1 conflict (`src/auth.ts`) — PulseCode AI Merge Assistant will resolve conflicts automatically."*
    - **Cleanup toggle:** Checkbox `"Prune losing worktrees"` (default ON, with nested `"Force dirty"` toggle if dirty) and optional `"Also remove winner worktree after clean merge"` (default OFF).
    - **Fallback link:** `"Pick winner without merging (keep branch separate)"` preserving the legacy workflow if user prefers inspecting the branch manually.

### 4.4 AI Conflict Resolver Handoff (`App.tsx` + `abRace.ts`)
- When `gitRaceApplyMerge` finishes with `conflictedFiles.length > 0` (or user clicks **"Synthesize Selected with AI"**):
  1. Keep losing worktrees unpruned ONLY if user unchecked prune, otherwise prune non-selected losers as configured (never delete rollback ref!).
  2. Spawn a new interactive PulseCode session in `baseCwd` using the winning candidate's `harness` & `model` (falling back to current active session harness if winner errored), split/focused in the active tab, with title `Merge · <prompt preview>`.
  3. Automatically submit a structured conflict-resolution prompt via `onSubmit` containing:
     - Original race task prompt
     - Which candidate (`label`, `branch`) was merged + any secondary candidate overrides
     - Exact conflicted paths + conflict kinds (`content` markers already in workspace files, plus inline base/ours/theirs excerpts for `delete_modify` / `binary`)
     - Clear instruction: inspect conflicted files in `baseCwd`, preserve intentional features from both sides, remove all conflict markers, run tests/checks if configured, and summarize the resolution.
  4. Link `resolverSessionId` into `group.mergeState` so clicking the resolver badge in `RaceCompareBar` focuses that session immediately.

---

## 5. Edge Cases & Verification Plan

### Key Edge Cases Built-In
- **Winner errored or made 0 changes:** Disable "Apply Merge" if candidate summary shows `0` changed files (still allow "Pick without merging" or picking another candidate).
- **Uncommitted base edits:** Handled natively via 3-way merge (`baseSha` vs `baseCwd` disk file vs `candidateTreeSha`) AND preserved in rollback snapshot (`head` + `index` + `worktree`).
- **Renamed files / file mode changes:** `git diff --name-status -M` reports `R<score> old new` cleanly as delete `old` + write `new` (or preserve both during merge plan).
- **Symlink escape / path traversal:** Every relative path goes through `resolve_repo_path` + `path_contains_symlink` before read or write.
- **Dirty base + Rollback after commit mode:** `git_race_rollback` resets `HEAD` back to `baseHead`, restores exact working tree files/deletions from `worktreeTree`, and restores index staging state via `git read-tree <indexTree>` cleanly.
- **Candidate stats polling:** `useEffect` in `App.tsx` throttles/stops polling once all entries leave `"preparing"` / `"running"` state and deduplicates concurrent `gitRaceCandidateSummary` calls.

### Testing Strategy
- **Rust unit tests (`src-tauri/src/worktrees.rs`):**
  1. `race_summary_includes_committed_and_uncommitted_changes` (verifies commits + untracked/unstaged files are all counted relative to `baseSha`).
  2. `race_apply_clean_working_tree_stage_and_commit_modes` (all 3 modes + verifies unrelated dirty file in `baseCwd` stays untouched).
  3. `race_apply_conflict_and_rollback_restores_exact_state` (verifies `diff3` conflict markers on overlap, no auto-commit on conflict, and `git_race_rollback` restores pre-merge HEAD + index + working tree + deletes rollback ref).
  4. `race_apply_supports_multi_candidate_file_overrides` (verifies Candidate B file override replaces/combines cleanly with Winner A).
- **Frontend unit & UI tests (`abRace.test.ts`, `RaceCompareBar.test.ts`, `RaceMergeModal.test.ts`):**
  1. `abRace.test.ts`: baseline merge helpers, resolver prompt builder (`buildRaceConflictPrompt`), rollback/cleanup state updates, keeping backward compatibility with existing `planWinnerSelection` / `pruneRaceLosers` tests.
  2. `RaceCompareBar.test.ts` & `RaceMergeModal.test.ts`: candidate metrics rendering, preflight dry-run preview badge, apply mode toggle, multi-candidate override selection, rollback button flow.
