# Project 3A: Cross-CLI Unified Rules & Project Memory — Implementation Plan

1. **Rust `fs.rs` parent directory creation (`src-tauri/src/fs.rs`):**
   - In `write_text_file_sync`, ensure `parent` directory exists via `std::fs::create_dir_all(parent)` before creating the temp file.
2. **Project Rules Model (`src/features/rules/model/projectRules.ts` + `projectRules.test.ts`):**
   - Define `RULE_TARGETS` (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.github/copilot-instructions.md`).
   - Implement `loadProjectRuleFiles`, `saveProjectRuleFile`, `computeRuleSyncStatus`, `syncCanonicalRules`.
3. **Project Memory Model (`src/features/rules/model/projectMemory.ts` + `projectMemory.test.ts`):**
   - Implement Markdown parser/serializer for `.pulsecode/memory.md` (`MemoryEntry`: `id`, `fact`, `topic?`).
   - Implement `loadProjectMemory`, `saveProjectMemory`, `addProjectMemoryEntry`, `removeProjectMemoryEntry`, `isProjectMemoryAutoInject`, `setProjectMemoryAutoInject`, `applyProjectMemoryToTurn`.
4. **Prompt Preparation Wiring (`src/features/sessions/model/promptPreparation.ts`):**
   - Call `applyProjectMemoryToTurn(withNotes, context.cwd)` before `applySkillsToTurn`.
5. **Rules & Memory Settings Page (`src/features/rules/ui/RulesPage.tsx` + `src/features/settings/model/settings.ts` + `src/app/shell/SettingsRail.tsx` + `src/features/settings/ui/SettingsView.tsx`):**
   - Add `"rules"` to `SettingsSectionId`, `SETTINGS_SECTIONS`, `SECTION_ICONS`, and render `<RulesPage key={cwd} cwd={cwd} header={...} />` in `SettingsView.tsx`.
6. **Verify:**
   - Run `cargo fmt --check`, `cargo check --workspace`, `cargo test`, `npx tsc --noEmit`, and Vitest suites.
