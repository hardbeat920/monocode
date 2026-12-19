# PulseCode agent rules

## Push & release gate (mandatory)

Nothing reaches GitHub unless the gate passes. Never work around it.

- **Never** use `--no-verify`, change `core.hooksPath` (must stay `.githooks`), or publish a release by hand.
- `git push` runs `.githooks/pre-push` -> `scripts/push-gate.mjs`: version parity across 11 files (15 entries), Android `versionCode` parity between `mobile/app.json` and `mobile/android/app/build.gradle`, user-facing website copy (no internal repo URLs, "closed-source", or legacy `monocode-*` binaries), `npm run check:web`, website typecheck, `cargo fmt --check`, `cargo check --workspace`, gate tests.
- Pushing a `v<X.Y.Z>` tag additionally needs: clean tree, `CHANGELOG.md` has `## [X.Y.Z]`, and in `target/release/bundle/nsis/`: `PulseCode_X.Y.Z_x64-setup.exe`, `.exe.sig`, `PulseCode-X.Y.Z-android.apk`, and a BOM-free UTF-8 `latest.json` whose version, signature and URLs match.
- `gh release create` must use `--draft`. Publish only with `node scripts/publish-release.mjs X.Y.Z`.
- If the gate fails, fix the cause. Do not retry with a bypass. If it cannot be fixed, stop and tell the user.

### Public copy (mandatory)

- Release notes, `CHANGELOG.md` sections, `latest.json` notes, and website copy describe what the product does now. Never say the product was rebranded, renamed, or formerly had another name, and never name previous brands (`mono`, `monos`, `monocode`, "Mono(s)") in those surfaces.
- Old identifiers belong only in internal migration code and internal docs, never in shipped copy.
- `scripts/push-gate.mjs` rejects rebrand/rename wording in the release section, `latest.json` notes, and `website/src`.

### Release order

1. `npm run set-version -- X.Y.Z` (syncs all manifests incl. `website/src/lib/site.ts`; Android `versionCode` becomes the highest of `app.json`/`build.gradle` plus one in both files) and add `## [X.Y.Z]` to `CHANGELOG.md`.
2. `npm run check:web`, Rust checks, website typecheck.
3. Build the public CLI (`cargo build -p pulsecode-cli --release`) so the NSIS installer can bundle `bin\pulsecode-cli.exe`; export the companion web bundle (`cd mobile; npx expo export --platform web --output-dir ../src-tauri/companion-dist`), write `src-tauri/tauri.companion.conf.json`, then `npx tauri build --bundles nsis --config src-tauri/tauri.companion.conf.json` (signed with `~/.tauri/pulsecode.key`, empty password).
4. Build the Android release APK (`npm run set-version` already moved `versionCode`/`versionName` in `mobile/app.json` and `mobile/android/app/build.gradle`; prebuild copies them); copy as `PulseCode-X.Y.Z-android.apk` into `target/release/bundle/nsis/`. A release APK must be signed with the upload keystore: set `MONOCODE_UPLOAD_STORE_FILE`, `MONOCODE_UPLOAD_STORE_PASSWORD`, `MONOCODE_UPLOAD_KEY_ALIAS` and `MONOCODE_UPLOAD_KEY_PASSWORD` (or persist them in `~/.gradle/gradle.properties`, which Gradle reads automatically), or the release build stops. `PULSECODE_ALLOW_DEBUG_SIGNING=1` builds a local test APK with the debug keystore, and the gate refuses to release it.
5. Write BOM-free `latest.json` into the same folder, with a non-empty `notes` and `pub_date`; the gate rejects an empty release feed.
6. `node scripts/push-gate.mjs --verify-release X.Y.Z`.
7. Commit, tag, `git push origin main`, `git push origin vX.Y.Z`.
8. `node scripts/publish-release.mjs X.Y.Z`, then confirm `releases/latest/download/latest.json` returns valid JSON.
