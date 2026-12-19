# Skill Pack Import/Export — Design

**Status:** proposed · 2026-12-15
**Scope:** replaces the full plugin API (Task 2.4) with a smaller, shippable
format. No plugin code execution, no network, no marketplace.

## Problem

Skills already work: any folder with `SKILL.md` under `.agents/skills` is
discovered. Sharing a set of skills today means copying folders by hand across
machines and projects. Teams cannot hand a new hire a single file and say
"install our review commands".

## Goals

- Import a local `.zip` containing one or more skills into a chosen scope.
- Preview the pack before anything is written.
- Export one or more installed skills as a `.zip`.
- Reject unsafe or malformed packs without touching existing skills.
- Keep the existing folder format; `SKILL.md` stays the source of truth.

## Non-goals

- No plugin JavaScript, Rust, shell, or network access.
- No remote registry, URL installs, telemetry, or marketplace.
- No automatic updates of installed packs.
- No panel API in v1.

## Pack format

A pack is a ZIP whose root contains `pack.json` and a `skills/` directory:

```text
team-review.zip
├── pack.json
├── skills/
│   ├── review/
│   │   ├── SKILL.md
│   │   └── checklist.md
│   └── changelog/
│       └── SKILL.md
└── README.md            # optional, preview only
```

`pack.json`:

```json
{
  "schema": 1,
  "name": "team-review",
  "version": "1.0.0",
  "description": "Review and changelog commands for the platform team."
}
```

Rules:

- `schema` must be `1`.
- `name` is lowercase letters, numbers, and hyphens, 1–64 characters.
- `version` is a non-empty string; no semver parsing in v1.
- `skills/` must contain at least one valid skill folder.
- Every skill folder needs `SKILL.md`. Its frontmatter `name` must match the
  folder name. Invalid skills are listed in the preview, never imported.
- A pack without `pack.json` is rejected. Inference hides mistakes.
- Top-level `README.md` is shown in the preview but is not installed.

## Import

1. User picks a `.zip` from the Skills page.
2. Host reads the archive in memory-bounded streaming mode, validates every
   entry, and returns a preview: pack name, version, skill count, each skill's
   name/description, invalid entries, and collisions.
3. User chooses **Personal** (`~/.agents/skills`) or **Project**
   (`.agents/skills`).
4. Import stages into a temporary sibling directory, then moves each skill into
   place. A failure leaves no partial import.
5. Newly imported skills are enabled. Existing disabled paths stay disabled.

Collision policy:

- Default: **skip** a skill whose destination folder already exists.
- Preview shows each collision with an explicit **Replace** checkbox.
- Replacing renames the old folder aside, moves the staged folder in, and
  restores the old folder if the move fails. Never merge two skill folders
  silently.

## Export

- Export is available for file skills under `.agents/skills` only, not
  built-ins, native commands, or provider-owned folders.
- User selects one or more skills and a destination `.zip`.
- The backend canonicalizes each path and rejects anything outside the user or
  project `.agents/skills` root.
- The archive contains `pack.json` plus `skills/<name>/...`, copied verbatim.
- `pack.json` defaults: name from the zip filename, version `1.0.0`, schema `1`.
- Secret-looking files (`.env`, `*.key`, `*.pem`, private keys) are excluded and
  named in the confirmation. The user can cancel and remove them from the
  folder first.
- Export does not follow symlinks.

## Safety limits

- Max archive size: **25 MB**.
- Max expanded size: **100 MB**.
- Max entries: **2,000**; max skills per pack: **200**.
- Max single file: **10 MB**.
- Reject absolute paths, `..` segments, drive prefixes, symlinks, hardlinks,
  encrypted entries, and non-UTF-8 names.
- Reject duplicate normalized paths.
- Accept only `.md`, `.txt`, `.json`, `.yaml`, `.yml`, `.toml`, `.csv`,
  `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg` files inside a skill.
- Parse frontmatter with the existing limits: 16 KB frontmatter, 5,000 skills.
- No network access during import or export.

## Commands

New Tauri commands in `src-tauri/src/skill_packs.rs`:

| Command | Input | Output |
| --- | --- | --- |
| `skill_pack_preview` | `path`, `cwd` | pack metadata, skills, invalid entries, user/project collisions |
| `skill_pack_import` | `path`, `cwd`, `scope`, `replace: string[]` | imported, skipped, replaced names |
| `skill_pack_export` | `paths: string[]`, `out`, `name?`, `cwd` | written path, skill count, excluded files |

`scope` is `"user"` or `"project"`; project uses the open `cwd`.

## UI

Skills page gains two actions:

- **Import pack** — file picker, preview list, scope radio, Replace checkboxes,
  Import button. Errors stay inline; no modal stack.
- **Export** — per-skill checkbox mode, selected count, Export button, save
  dialog, then a short result line.

Import preview and result are keyboard reachable. Focus returns to the Import
button after close. Copy is plain English, matching the existing Skills page.

## Tests

- `manifest` rejects missing/invalid `pack.json`.
- ZIP traversal (`../`, absolute, drive prefix) rejected.
- Symlink and encrypted entries rejected.
- Archive and expansion limits enforced.
- Invalid `SKILL.md` frontmatter listed, not imported.
- Collision default skip; explicit replace overwrites after staging.
- Import into a temp home/project writes the expected `SKILL.md`.
- Export → import round-trip preserves file bytes and skill names.
- Secret file exclusion reported and not archived.

Commands to run:

```bash
cargo test -p pulsecode --lib skill_packs
npm run check:web
cargo check --workspace
```

## Rollout

Ship behind the existing Skills page; no flag. Document the pack format in
`docs/plugins/skill-packs.md` with one minimal example. `docs/plugins/plugin-api.md`
is not created because the full plugin API is deferred.

## Open questions

- None blocking. If a skill pack needs binary assets, add an allowlist later.
