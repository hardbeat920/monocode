# Skill Pack Import/Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import and export portable `.zip` skill packs into `.agents/skills` safely, from the existing Skills page.

**Architecture:** A new Tauri module validates and stages ZIP packs, then moves skill folders into the selected `.agents/skills` root. The frontend adds a preview/import/export flow to the Skills page. No plugin code runs and no network is used.

**Tech Stack:** Rust (Tauri commands, `zip` 4.6, `serde`), React/TypeScript, existing `@tauri-apps/plugin-dialog`.

**Spec:** `docs/superpowers/specs/2026-12-15-skill-pack-import-export-design.md`

## Global Constraints

- Pack format: `pack.json` + `skills/<name>/SKILL.md`; schema `1`.
- Limits: 25 MB archive, 100 MB expanded, 2,000 entries, 200 skills, 10 MB per file.
- Reject absolute paths, `..`, drive prefixes, symlinks, hardlinks, encrypted entries, non-UTF-8 names, duplicate normalized paths.
- Allowed skill file extensions: `.md`, `.txt`, `.json`, `.yaml`, `.yml`, `.toml`, `.csv`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`.
- Import scopes: `user` -> `~/.agents/skills`, `project` -> `<cwd>/.agents/skills`.
- Export only paths under either `.agents/skills` root; exclude `.env`, `*.key`, `*.pem`, and symlinks.
- No network access in import or export.
- Follow existing plain-English copy and Settings/Skills page styling.

---

### Task 1: Backend pack model and validation

**Files:**
- Create: `src-tauri/src/skill_packs.rs`
- Modify: `src-tauri/src/skills.rs` (expose `parse_frontmatter`, `is_valid_skill_name`)
- Modify: `src-tauri/Cargo.toml` (`zip`, `tempfile` dev-dependency)
- Test: `src-tauri/src/skill_packs.rs` `#[cfg(test)]` module

**Interfaces:**
- Produces:
  - `struct PackManifest { schema: u32, name: String, version: String, description: String }`
  - `struct PackSkill { name: String, description: String, dir: String }`
  - `struct PackPreview { name, version, description, skills: Vec<PackSkill>, invalid: Vec<PackIssue>, user_collisions: Vec<String>, project_collisions: Vec<String> }`
  - `fn read_pack(path: &Path) -> Result<Pack, String>`
  - `fn validate_skill_dir(name: &str, files: &HashMap<String, Vec<u8>>) -> Result<PackSkill, String>`

- [ ] **Step 1: Write failing tests** for missing `pack.json`, bad schema, invalid pack name, missing `SKILL.md`, invalid frontmatter name, and a valid pack.
- [ ] **Step 2: Run `cargo test -p pulsecode --lib skill_packs`; expect failures for missing module.**
- [ ] **Step 3: Implement manifest parsing, ZIP entry collection, path checks, size limits, extension allowlist, and skill validation.**
- [ ] **Step 4: Run the tests; expect pass.**
- [ ] **Step 5: Commit.**

### Task 2: Preview, import, export commands

**Files:**
- Modify: `src-tauri/src/skill_packs.rs`
- Modify: `src-tauri/src/lib.rs` (module + commands)
- Test: `src-tauri/src/skill_packs.rs`

**Interfaces:**
- Produces:
  - `#[tauri::command] fn skill_pack_preview(path: String, cwd: String) -> Result<PackPreview, String>`
  - `#[tauri::command] fn skill_pack_import(path: String, cwd: String, scope: String, replace: Vec<String>) -> Result<ImportResult, String>`
  - `#[tauri::command] fn skill_pack_export(paths: Vec<String>, out: String, name: Option<String>) -> Result<ExportResult, String>`
  - `ImportResult { imported: Vec<String>, skipped: Vec<String>, replaced: Vec<String> }`
  - `ExportResult { path: String, skills: usize, excluded: Vec<String> }`

- [ ] **Step 1: Write failing tests** for collision lists, skip default, explicit replace, and export path rejection outside `.agents/skills`.
- [ ] **Step 2: Implement collision detection for both scopes, staged import with backup/restore, and export with secret exclusion.**
- [ ] **Step 3: Register the three commands in `lib.rs`.**
- [ ] **Step 4: Run `cargo test -p pulsecode --lib skill_packs`; expect pass.**
- [ ] **Step 5: Commit.**

### Task 3: Frontend model and dialogs

**Files:**
- Create: `src/features/skills/model/skillPacks.ts`
- Test: `src/features/skills/model/skillPacks.test.ts`

**Interfaces:**
- Produces: `previewSkillPack`, `importSkillPack`, `exportSkillPack`; types mirroring the Rust payloads.
- Uses `open`/`save` from `@tauri-apps/plugin-dialog`.

- [ ] **Step 1: Write failing tests** for `pickSkillPack` and `pickSkillPackDestination` returning null on cancel.
- [ ] **Step 2: Implement the model; keep Tauri calls thin and typed.**
- [ ] **Step 3: Run `npx vitest run src/features/skills/model/skillPacks.test.ts`; expect pass.**
- [ ] **Step 4: Commit.**

### Task 4: Skills page import/export UI

**Files:**
- Modify: `src/features/skills/ui/SkillsPage.tsx`
- Test: `src/features/skills/ui/SkillsPage.test.ts`

**Interfaces:**
- Consumes: `previewSkillPack`, `importSkillPack`, `exportSkillPack`.
- Produces: **Import pack** button, preview panel with scope radio and Replace checkboxes, **Export** mode with per-skill checkboxes and result line.

- [ ] **Step 1: Write failing tests** for the Import button opening the preview and the Export button exporting selected skills.
- [ ] **Step 2: Implement the UI; reuse existing row/preview classes and focus behavior.**
- [ ] **Step 3: Run `npx vitest run src/features/skills/ui/SkillsPage.test.ts`; expect pass.**
- [ ] **Step 4: Commit.**

### Task 5: Docs and full verification

**Files:**
- Create: `docs/plugins/skill-packs.md`
- Modify: `README.md` (one line under skills)

- [ ] **Step 1: Document the format, limits, secret exclusion, and a minimal pack.**
- [ ] **Step 2: Run `cargo test -p pulsecode --lib skill_packs`, `npm run check:web`, `cargo check --workspace`.**
- [ ] **Step 3: Fix only failures caused by this change; report unrelated ones.**
- [ ] **Step 4: Commit.**
