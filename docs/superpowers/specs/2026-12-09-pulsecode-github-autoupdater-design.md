# PulseCode GitHub Releases Auto-Updater & Automated Windows Build Design

## Intent & Why
PulseCode currently shows `"Automatic updates aren't configured for this build."` when checking for updates because `plugins.updater.pubkey` and `plugins.updater.endpoints` in `src-tauri/tauri.conf.json` are empty, and the upstream `release.yml` workflow depends on Cloudflare R2 and Apple notarization secrets. Configuring GitHub Releases-based auto-updates and an automated Windows CI release workflow lets PulseCode check, download, verify, and install updates automatically from `Xenonesis/monocode`.

## Goals, Non-Goals & Anti-Goals
- **Goals:**
  - Configure `src-tauri/tauri.conf.json` with a real Ed25519 `pubkey`, `bundle.createUpdaterArtifacts: true`, and `https://github.com/Xenonesis/monocode/releases/latest/download/latest.json`.
  - Add a dedicated `.github/workflows/windows-release.yml` workflow (tag `v*` + manual `workflow_dispatch`) that builds, signs, generates `latest.json`, and uploads assets to GitHub Releases.
  - Store `TAURI_SIGNING_PRIVATE_KEY` in GitHub Repository Secrets (and local `~/.tauri/` for local signed builds), never committed to git.
- **Non-Goals:** Setting up Cloudflare R2 or Apple/macOS notarization secrets.
- **Anti-Goals:** Never commit private signing keys into the repository or disable signature verification.

## Approaches Considered
1. **Approach A (Selected) — GitHub Releases Auto-Updater + Windows CI Workflow:** Host `latest.json`, signed `.exe`, and `.sig` directly on `Xenonesis/monocode` GitHub Releases. Zero external infrastructure, works with `tauri-plugin-updater` out of the box.
2. **Approach B — Cloudflare R2 Updater Feed:** Configure R2 buckets, credentials, and Apple secrets for the upstream `release.yml`. Rejected because all PulseCode releases live on GitHub Releases.

## Design Summary
1. Generate a fresh Tauri Ed25519 updater keypair (`bunx tauri signer generate`) without committing the private key.
2. Set `TAURI_SIGNING_PRIVATE_KEY` (and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if needed) on `Xenonesis/monocode` via `gh secret set`.
3. Update `src-tauri/tauri.conf.json`:
   - `bundle.createUpdaterArtifacts`: `true`
   - `plugins.updater.pubkey`: `<generated-public-key>`
   - `plugins.updater.endpoints`: `["https://github.com/Xenonesis/monocode/releases/latest/download/latest.json"]`
4. Add `.github/workflows/windows-release.yml` to build `nsis`, read the `.exe.sig`, generate `latest.json` (`platforms["windows-x86_64"]`), and upload `.exe`, `.exe.sig`, and `latest.json` to the GitHub release.
5. Verify `updaterConfig.test.ts` / `updater.test.ts`, `cargo check`, and test-generate a signed local build + `latest.json`.
