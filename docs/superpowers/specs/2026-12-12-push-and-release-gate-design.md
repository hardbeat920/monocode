# Design Spec: Mandatory Push & Release Gate Rule (`AGENTS.md` + `.agents/hooks.json` + `.githooks/pre-push`)

**Date:** 2026-12-12
**Status:** Draft (pending user approval)
**Scope:** Prevent incomplete releases, mismatched versions, failing checks, or unbuilt artifacts from ever reaching GitHub — whether pushed by a human developer or an AI coding agent.

---

## 1. Intent & Why

PulseCode distributes signed Windows desktop installers (`PulseCode_<version>_x64-setup.exe` + `.sig`), an Android companion APK (`PulseCode-<version>-android.apk`), and a BOM-free Tauri updater manifest (`latest.json`) via GitHub Releases (`https://github.com/Xenonesis/monocode/releases/latest/download/latest.json`).

Recently, pushing a version bump and creating release `v0.1.5` before its Windows `.exe`, `.sig`, Android `.apk`, and `latest.json` were built and uploaded immediately broke in-app updates for existing users (`"Could not fetch a valid release JSON from the remote"`). In addition, manifests drifted (`package-lock.json` and `website/src/lib/site.ts` remained on `0.1.4` while `package.json` moved to `0.1.5`), and `CHANGELOG.md` can easily fall behind if no automated gate checks it.

The goal is a **non-negotiable quality & release gate**: no `git push` or GitHub release publication can succeed unless all required validations pass first.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Universal push protection (Human + AI):** Every `git push` from a local terminal or agent session triggers `.githooks/pre-push` automatically via `core.hooksPath`.
- **Normal push verification:** Every branch/commit push runs version-sync checks, web typecheck & unit tests (`npm run check:web`), Rust formatting/compile checks (`cargo fmt --check`, `cargo check --workspace`), and gate self-tests.
- **Strict release/tag gate (`v*`):** Tag pushes and version releases cannot proceed unless:
  1. All versioned manifests and website constants match the release version.
  2. `CHANGELOG.md` contains an entry for `## [<version>]`.
  3. Built and signed desktop artifacts (`PulseCode_<ver>_x64-setup.exe`, `.exe.sig`), Android APK (`PulseCode-<ver>-android.apk`), and BOM-free `latest.json` exist locally and pass cryptographic/schema/URL validation.
  4. The git working tree (tracked files) is clean on tag pushes so the release matches tested code.
- **AI bypass prevention:** Antigravity `PreToolUse` hook (`.agents/hooks.json`) + `AGENTS.md` block `--no-verify`, `core.hooksPath` overrides, and direct non-draft `gh release create` commands lacking verified artifacts.

### Non-Goals
- Modifying remote GitHub branch protection settings or fixing GitHub Actions runners (out of scope for this local workspace gate).
- Rewriting Tauri or Expo build pipelines themselves (this gate *verifies* their outputs before push/publish).

### Anti-Goals
- Blocking branch deletion pushes (`local_sha == 0000...` in Git `pre-push` stdin).
- Running multi-minute full NSIS installer / Gradle APK rebuilds inside *normal* (non-release) branch pushes.
- Allowing `--no-verify` or ad-hoc `gh release create` workarounds inside agent commands.

---

## 3. Constraints

1. **Windows-first + cross-platform shell compatibility:** Local development runs on Windows (`PowerShell 5.1` and Git for Windows `sh`), while hooks in `.agents/hooks.json` execute via `cmd /c` on Windows with CWD set to `.agents/`. Therefore:
   - Hook runner logic lives in Node.js (`.mjs`) invoked as `node ../scripts/agent-push-guard.mjs` from `.agents/hooks.json`.
   - `.githooks/pre-push` uses POSIX `#!/bin/sh` (supported natively by Git for Windows Bash) calling `node scripts/push-gate.mjs`.
2. **Antigravity `PreToolUse` strict protojson contract:** `agent-push-guard.mjs` must always output valid camelCase JSON (`{"decision":"allow"}` or `{"decision":"deny","reason":"..."}`) on stdout and exit `0`.
3. **BOM-free UTF-8 `latest.json`:** Tauri's updater rejects UTF-8 BOM (`0xEF 0xBB 0xBF`), so `latest.json` validation must inspect raw leading bytes and fail if a BOM is present.
4. **No slow redundant compilation on routine branch pushes:** Normal branch pushes use `cargo fmt --check` and `cargo check --workspace` (fast incremental type/borrow check) plus `npm run check:web`, reserving full binary/APK artifact checks for `v*` tag pushes (or `--verify-release` invocations).

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **Option 1: Layered Enforcement (Git `pre-push` + Antigravity `PreToolUse` Hook + `AGENTS.md`)** | `.githooks/pre-push` (`scripts/push-gate.mjs`) blocks manual & agent `git push`; `.agents/hooks.json` (`scripts/agent-push-guard.mjs`) blocks `--no-verify`, `core.hooksPath` overrides, and incomplete `gh release`; `AGENTS.md` codifies the release pipeline. | Covers every path (manual Git, AI Git, `gh release`); adds ~30–60s verification on normal `git push`. | **Selected by user** |
| **Option 2: Git-Only Gate** | Only `.githooks/pre-push` and advisory `AGENTS.md`. | Simpler, but cannot block `gh release create` without assets or agent `--no-verify` bypasses. | Rejected |
| **Option 3: CI-Only Release Gate** | Block all local tag/release pushes and rely solely on GitHub Actions. | Recent CI runs (`v0.1.1`, `v0.1.2`) fail on GitHub Actions; breaks current local Windows + Android release workflow. | Rejected |

---

## 5. Architecture & Component Design

### 5.1 Version & Manifest Inventory (Single Source of Truth)

`scripts/push-gate.mjs` extracts and cross-checks versions across all 9 tracked locations:
1. `package.json` (`version`)
2. `package-lock.json` (root `version` and `packages[""].version`)
3. `Cargo.toml` (`[workspace.package]` or `[package]` `version`)
4. `src-tauri/tauri.conf.json` (`version`)
5. `Cargo.lock` (`name = "monocode"` `version` and `name = "monocode-core"` if present)
6. `mobile/package.json` (`version`)
7. `mobile/app.json` (`expo.version`)
8. `website/package.json` (`version`)
9. `website/src/lib/site.ts` (`SITE_VERSION`)

*Builder note:* Update `scripts/bump-version.mjs` as well if needed so running `npm run set-version -- <ver>` keeps `website/package.json` and `website/src/lib/site.ts` synced alongside the existing files.

### 5.2 Git `pre-push` Gate (`.githooks/pre-push` -> `scripts/push-gate.mjs`)

- **Auto-installation:** Add `"prepare": "node scripts/install-git-hooks.mjs"` to `package.json` (only configures `git config core.hooksPath .githooks` when `.git` exists and hooksPath differs) and activate it immediately in the workspace.
- **Stdin parsing:** Git passes lines of `<local_ref> <local_sha> <remote_ref> <remote_sha>`.
  - If *all* lines are branch/tag deletions (`local_sha === "0000000000000000000000000000000000000000"`), allow deletion immediately.
- **Standard Push Checks (always executed for non-deletion pushes):**
  1. Manifest version parity check across all 9 files above.
  2. `npm run check:web` (`vitest run && tsc --noEmit`).
  3. Website typecheck (`npm --prefix website exec tsc -- --noEmit`, or `npx --prefix website tsc --noEmit`).
  4. Rust checks (`cargo fmt --check`, `cargo check --workspace`).
  5. Gate unit tests (`node --test scripts/push-gate.test.mjs scripts/agent-push-guard.test.mjs`).
- **Release / Tag Push Checks (when any pushed ref matches `refs/tags/v<X.Y.Z>`, or CLI flag `--verify-release <X.Y.Z>`):**
  1. Clean working tree check (`git status --porcelain` must contain no modified/staged tracked files or untracked source files; gitignored build outputs are ignored).
  2. Exact match between `<X.Y.Z>` and all 9 manifest versions.
  3. `CHANGELOG.md` contains heading `## [<X.Y.Z>]`.
  4. Artifact existence & validation under `target/release/bundle/nsis/` (matching `.github/workflows/windows-release.yml` layout and existing local release outputs):
     - `PulseCode_<X.Y.Z>_x64-setup.exe` (exists, size > 1 MB).
     - `PulseCode_<X.Y.Z>_x64-setup.exe.sig` (exists, non-empty trimmed signature string).
     - `PulseCode-<X.Y.Z>-android.apk` (exists, size > 1 MB).
     - `latest.json` (exists, NO UTF-8 BOM `0xEF 0xBB 0xBF`, valid JSON with:
       - `version === "<X.Y.Z>"`
       - `platforms["windows-x86_64"].signature === <trimmed .sig contents>`
       - `platforms["windows-x86_64"].url === "https://github.com/Xenonesis/monocode/releases/download/v<X.Y.Z>/PulseCode_<X.Y.Z>_x64-setup.exe"`
       - `android.version === "<X.Y.Z>"`
       - `android.url === "https://github.com/Xenonesis/monocode/releases/download/v<X.Y.Z>/PulseCode-<X.Y.Z>-android.apk"`).

### 5.3 Antigravity `PreToolUse` Guard (`.agents/hooks.json` -> `scripts/agent-push-guard.mjs`)

- `.agents/hooks.json` registers a `PreToolUse` hook matching `"run_command"` pointing to `"node ../scripts/agent-push-guard.mjs"`.
- Reads tool invocation JSON from `stdin` (`toolCall.args.CommandLine` or `commandLine`).
- Evaluates command text case-insensitively and segment-by-segment (handles `;`, `&&`, `||`, pipelines, PowerShell env prefixes) and returns `{"decision": "deny", "reason": "..."}` for any of:
  1. **Hook bypass:** `git push` / `git commit` with `--no-verify`; any `git -c core.hooksPath=...`; `git config ... core.hooksPath` pointing anywhere other than `.githooks`. (`git push -n` is `--dry-run`, so it stays allowed.)
  2. **Unsafe release publishing:**
     - `gh release create` without `--draft`.
     - `gh release edit` with `--draft=false` or `--latest`, and `gh release upload ... --clobber` against an already-published latest release.
     - Publishing goes only through `scripts/publish-release.mjs <X.Y.Z>`: it runs `push-gate.mjs --verify-release`, creates/uses a draft, uploads the 4 assets (`.exe`, `.exe.sig`, `.apk`, `latest.json`), checks via `gh release view <tag> --json assets` that all 4 are present, and only then flips the draft to published. This is my call: it is the only way `releases/latest/download/latest.json` can never 404.
  3. Everything else (including `node scripts/push-gate.mjs` and `node scripts/publish-release.mjs`) returns `{"decision": "allow"}`. Any internal guard error also returns allow (fail open, per the hook contract) but logs the reason.

### 5.4 Workspace Always-On Rule (`AGENTS.md`)

Placed at repository root (`AGENTS.md`) so every Antigravity session loads it unconditionally:
- Explicitly forbids `--no-verify`, changing `core.hooksPath` away from `.githooks`, or creating/publishing non-draft GitHub releases without verified assets.
- Mandates the exact release sequence:
  1. `npm run set-version -- <X.Y.Z>` (sync all 9 manifests/constants) + update `CHANGELOG.md` `## [<X.Y.Z>]`.
  2. Run full checks (`npm run check:web`, Rust checks, website check).
  3. Build & sign Windows NSIS installer (`PulseCode_<X.Y.Z>_x64-setup.exe` + `.sig`) and Android release APK (`PulseCode-<X.Y.Z>-android.apk`).
  4. Write BOM-free UTF-8 `latest.json`.
  5. Verify locally with `node scripts/push-gate.mjs --verify-release <X.Y.Z>`.
  6. Push branch + tag (`git push origin main; git push origin v<X.Y.Z>` — guarded by `.githooks/pre-push`).
  7. Create release as `--draft`, upload all 4 assets, verify `latest.json` & `.exe`/`.apk` asset list on the draft, then publish (`--draft=false`) and verify `releases/latest/download/latest.json` returns HTTP 200 valid JSON.

### 5.5 What Is Left to the Builder
- Exact regex/token parser implementation in `scripts/agent-push-guard.mjs` and its edge-case unit test matrix.
- `scripts/publish-release.mjs` is required (see 5.3), but its internals (arg parsing, retries) are the builder's.
- If `npm run check:web` or the Rust checks already fail on `main` when the gate lands, the builder fixes or reports them first, since the gate would otherwise block every push.
- Known limit: the Git hook cannot stop someone who deliberately edits or removes `.githooks` / `core.hooksPath` by hand in their own terminal. The agent guard and `AGENTS.md` cover AI sessions; a human who disables the hook on purpose is out of scope.
- Fixing the current `v0.1.5` release (`companion-dist` glob, building `v0.1.5` assets, syncing `package-lock.json`/`website/src/lib/site.ts`, publishing `v0.1.5`) as the immediate follow-up execution task once the gate is in place.
