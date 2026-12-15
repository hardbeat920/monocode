# Project 3A: Cross-CLI Unified Rules & Project Memory — Design Spec

**Date:** 2026-12-15
**Status:** Approved (`do the best` — Option A: Synced Canonical Rules + Prompt Memory)

## Problem
PulseCode orchestrates multiple AI CLIs side-by-side (`Claude Code`, `Codex`, `OpenCode`, `Cursor`, `Devin`, `PulseAgent`). Each CLI reads a different root instruction file (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.github/copilot-instructions.md`), and none share persistent project memory across tools.

## Architecture
1. **Parent-dir safe text writes (`src-tauri/src/fs.rs`):**
   - Ensure `write_text_file_sync` calls `std::fs::create_dir_all(parent)` when `!parent.exists()` so writing `.pulsecode/memory.md` or `.github/copilot-instructions.md` succeeds even if the directory doesn't exist yet.
2. **Unified Rules Model (`src/features/rules/model/projectRules.ts`):**
   - Canonical source: `AGENTS.md`.
   - Supported sync targets: `CLAUDE.md`, `.cursorrules`, `.github/copilot-instructions.md`.
   - `loadProjectRuleFiles(cwd)` inspects all 4 files via `readTextFile` and reports `exists`, `content`, and sync status (`canonical`, `in-sync`, `out-of-sync`, `missing`).
   - `syncRulesFromCanonical(cwd, canonicalContent, targetIds)` writes `AGENTS.md` and mirrors it to selected targets.
3. **Shared Project Memory (`src/features/rules/model/projectMemory.ts`):**
   - Stored in `<cwd>/.pulsecode/memory.md` as clean Markdown bullets (`- [topic] fact` or `- fact`), with `localStorage` fallback in non-Tauri environments.
   - In-memory cache invalidated on save so `preparePrompt` adds zero noticeable latency.
   - Per-project `autoInjectMemory` toggle (default `true`).
   - `applyProjectMemoryToTurn(text, cwd)` appends/prepends a compact `<project_memory>` block (capped at 2,000 chars) in `preparePrompt()` (`src/features/sessions/model/promptPreparation.ts`).
4. **Settings UI (`src/features/rules/ui/RulesPage.tsx`):**
   - Registered as `SettingsSectionId = "rules"` (`Rules & Memory`) in `Workspace` settings group (`settings.ts`, `SettingsRail.tsx`, `SettingsView.tsx`).
   - Shows sync status badges across all 4 CLI rule files, one-click **Sync AGENTS.md to selected targets**, per-file editor with Save/Revert, and the **Project Memory** manager (auto-inject toggle, add/remove facts).

## Verification
- `cargo fmt --check --manifest-path src-tauri/Cargo.toml`
- `cargo check --workspace`
- `cargo test --manifest-path src-tauri/Cargo.toml write_text_file`
- `npx tsc --noEmit`
- `npx vitest run src/features/rules/ src/features/sessions/model/promptPreparation.test.ts src/features/settings/`
