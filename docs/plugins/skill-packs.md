# Skill packs

A skill pack is a ZIP you can hand to another machine or teammate. PulseCode
imports it into `.agents/skills`; it never runs code from the archive.

## Format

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
- `version` is 1–64 characters.
- Every folder under `skills/` needs `SKILL.md`.
- The frontmatter `name` must match the folder name.
- Supported files: `.md`, `.txt`, `.json`, `.yaml`, `.yml`, `.toml`, `.csv`,
  `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`.

## Import

1. Open **Settings → Skills**.
2. Select **Import**.
3. Pick the ZIP, choose **Personal** or **Project**, then review the preview.
4. Existing same-name skills are skipped unless you tick **Replace**.

Imports are staged first. A failed import leaves the existing skills untouched.

Limits: 25 MB archive, 100 MB expanded, 2,000 entries, 200 skills, 10 MB per
file. Absolute paths, `..`, symlinks, encrypted entries, and duplicate names are
rejected.

## Export

1. Select **Export** on the Skills page.
2. Tick the `.agents/skills` entries you want.
3. Choose where to save the ZIP.

Export writes `pack.json` automatically. `.env`, `.env.*`, `*.key`, and `*.pem`
files are excluded, along with symlinks and unsupported file types. The result
line reports how many files were excluded.

## Security

- No plugin JavaScript, Rust, shell, or network access.
- No remote registry or URL installs.
- Provider-owned skill folders such as `.claude/skills` cannot be exported.
- Import and export never follow symlinks.
