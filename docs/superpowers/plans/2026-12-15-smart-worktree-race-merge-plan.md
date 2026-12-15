# Smart AI Merge & Multi-Worktree Race Winner Picker — Implementation Plan

Spec: `docs/superpowers/specs/2026-12-15-smart-worktree-race-merge-design.md`

---

## Step 1: Rust Backend (`src-tauri/src/race_merge.rs`, `src-tauri/src/lib.rs`)
- Declare `mod race_merge;` in `src-tauri/src/lib.rs` and register commands in `tauri::generate_handler![]`:
  - `race_merge::git_race_candidate_summary`
  - `race_merge::git_race_candidate_file_diff`
  - `race_merge::git_race_preview_merge`
  - `race_merge::git_race_apply_merge`
  - `race_merge::git_race_rollback`
  - `race_merge::git_race_forget_rollback`
  - `race_merge::git_race_run_check`
- Implement `src-tauri/src/race_merge.rs`:
  - **TempIndexGuard (RAII):** Unique non-existent path inside `std::env::temp_dir()`, removed on creation and Drop. `snapshot_working_tree(root)` runs `git add -A` + `git write-tree` with `GIT_INDEX_FILE`.
  - **Helpers:** Shared `git_cmd` (uses `hide_window_console`, `cached_gui_search_path`, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`), `tree_blob_oid(root, tree, path)`, `read_tree_blob(root, spec)` (bytes or None), `read_tree_numstat`, `path_safety_check` (`resolve_repo_path` + `!path_contains_symlink`).
  - **Compute Merge Plan:** Computes `ours_tree`, `winner_tree`, and override candidate trees; iterates sorted path union, compares `(base_oid, ours_oid, theirs_oid)` via Git tree OIDs (eliminating CRLF false conflicts), runs `git merge-file -p --diff3` when both sides diverge on text files, detects binary & delete/modify conflicts cleanly, and returns structured plan.
  - **Preview vs Apply:** `preview` returns clean paths & conflict metadata with zero disk writes. `apply` preflights no existing unmerged index entries, creates rollback commit ref `refs/pulsecode/race-rollback/<safeId>` capturing `head`, `index` tree, and `worktree` tree, writes planned outputs, and applies `working_tree` / `stage` / `commit` post-action (suppressing stage/commit when conflicts exist).
  - **Rollback & Forget:** `git_race_rollback` diffs current snapshot vs saved `worktree` tree (`--no-renames`), restores deleted/modified files & deletes newly created paths, runs `git reset --mixed <head>` + `git read-tree <index>`, then deletes the rollback ref.
  - **Explicit Check Runner:** `git_race_run_check(cwd, command)` spawns `cmd /C` (Windows) or `sh -c` (Unix) with `apply_gui_env` + timeout (90s) + capped output (32 KiB).
- Add Rust unit tests covering summary (commits + uncommitted + untracked), clean working-tree/stage/commit modes (preserving unrelated dirty files), conflict markers + rollback recovery, and multi-candidate file overrides.

## Step 2: Frontend Data & Tauri Bridge (`src/platform/tauri/fs.ts`, `src/features/sessions/model/abRace.ts`)
- Add typed commands & types in `src/platform/tauri/fs.ts`:
  - `RaceCandidateFile`, `RaceCandidateSummary`, `RaceMergeOverride`, `RaceApplyMode`, `RaceMergeConflict`, `RaceMergePreview`, `RaceMergeApplyResult`, `RaceCheckResult`.
  - Functions: `gitRaceCandidateSummary`, `gitRaceCandidateFileDiff`, `gitRacePreviewMerge`, `gitRaceApplyMerge`, `gitRaceRollback`, `gitRaceForgetRollback`, `gitRaceRunCheck` (calling `notifyGitChanged()` on `apply` and `rollback`).
- Extend `src/features/sessions/model/abRace.ts`:
  - Optional `baseSha`, `verifyCommand`, `mergeState` on `RaceGroup`; optional `changedFiles`, `verifyResult` on `RaceEntry`.
  - Helper `buildRaceConflictPrompt(...)` formatting conflict context, candidate overrides, and verification instructions cleanly for the AI Merge Resolver session.
  - Helper `defaultRaceVerifyCommand(...)` (pure deterministic detection helper over manifest filenames or passed script hints) and `applyOverrideMap(...)` / validation helpers.

## Step 3: UI Components & App Wiring (`RaceMergeModal.tsx`, `RaceCompareBar.tsx`, `App.tsx`)
- Create `src/features/sessions/ui/RaceMergeModal.tsx` reusing `Modal`:
  - Candidate selector tabs + file list with `+A/-D` badges and click-to-preview unified diff (`gitRaceCandidateFileDiff`).
  - Optional **Verify Check** bar (editable command input + explicit **Run Check** button + pass/fail output preview).
  - Apply Target selector (`Working Tree`, `Stage Changes`, `Create Commit` + commit message input).
  - Expandable **Combine files from other candidates** override list (picking non-winner candidate files to include cleanly).
  - Live **Preflight Dry-Run Banner** (`gitRacePreviewMerge`) showing clean vs conflict breakdown and noting automatic AI Resolver handoff on conflict.
  - Cleanup toggles (`Prune losing worktrees` ON by default, `Force dirty`, optional `Remove winner worktree after clean merge` OFF by default) + fallback `"Pick winner without merging"`.
- Upgrade `src/features/sessions/ui/RaceCompareBar.tsx`:
  - Preserve full backward compatibility with existing required props; add optional `onOpenMerge`, `onUndoMerge`, `onRunCheck`, `onFocusResolver`.
  - Render candidate verify badge + `Pick & Merge` action (falling back to inline confirm if `onOpenMerge` omitted), plus post-merge state pill (`Merged · Undo Merge` + `Resolver` focus button when AI resolver spawned).
- Wire into `src/app/App.tsx`:
  - Capture `baseSha` (`tree.head`) in `onStartRace`.
  - Upgrade candidate stats polling to use `gitRaceCandidateSummary` (when `baseSha` + distinct `worktreeCwd` exist) with fallback to `gitDiffStats`.
  - Add `onMergeRaceWinner`, `onUndoRaceMerge`, `onRunRaceCheck`, updated `onDismissRace` (forgetting rollback ref), and render `RaceMergeModal` cleanly above active tab workspace.

## Step 4: Verification
- Run `cargo test --package pulsecode --lib race_merge::tests` + `cargo check --workspace` + `cargo fmt --check`.
- Add/update tests in `src/features/sessions/model/abRace.test.ts`, `src/features/sessions/ui/RaceCompareBar.test.ts`, and `src/features/sessions/ui/RaceMergeModal.test.ts`.
- Run `npx tsc --noEmit` + targeted Vitest runs cleanly.
