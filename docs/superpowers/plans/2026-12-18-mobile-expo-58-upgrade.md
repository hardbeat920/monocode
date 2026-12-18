# Mobile Expo SDK 58 Upgrade Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the mobile companion from Expo SDK 57 / React Native 0.86 to Expo SDK 58 / React Native 0.89 and compatible React, router, animation, gesture, ESLint, and TypeScript versions, keeping web export, lint, typecheck, and signed Android release build green.

**Architecture:** Use Expo's lockstep installer (`npx expo install expo@^58` then `npx expo install --fix`) so all `expo-*` packages and native module peer ranges move together. Regenerate the ignored `mobile/android` project with Expo prebuild, fix JS/TS/native code breaks in small commits, then build and verify a signed release APK locally. iOS verification needs EAS/macOS and is gated before any mobile release.

**Tech Stack:** Expo SDK 58, Expo Router 58, React Native 0.89, React 19.3, Reanimated, Gesture Handler, Expo modules, TypeScript 7, ESLint 10, Gradle Android release build.

**Spec:** Outdated dependency audit run on 2026-12-18 (`npm outdated --json` in `mobile`); current `mobile/package.json`, `mobile/app.json`, `mobile/eslint.config.js`, `mobile/metro.config.js`, `mobile/tsconfig.json`.

## Global Constraints

- Do not manually update individual `expo-*` packages to arbitrary npm versions; always use `npx expo install --fix` and check `npx expo install --check` after.
- Do not bump the app version (`0.2.7`) or bump `versionCode` in this plan; release scheduling is separate.
- Never sign a release APK with the debug keystore; upload keystore settings come from `~/.gradle/gradle.properties` (`MONOCODE_UPLOAD_*`) or environment variables.
- Keep generated native projects (`mobile/android`, `mobile/ios`) uncommitted; only commit tracked manifest/source/config changes.
- Public mobile strings must not mention rebrands, former names, or legacy branding.
- Do not use `--no-verify`; push gate remains mandatory when this is eventually pushed.

## File Structure

- Modify `mobile/package.json`, `mobile/package-lock.json` — Expo SDK 58 lockstep versions.
- Modify `mobile/app.json` — Expo 58 config compatibility if schema changes require it.
- Modify `mobile/eslint.config.js` — ESLint 10 / `eslint-config-expo` 58 compatibility.
- Modify `mobile/metro.config.js`, `mobile/tsconfig.json` — React Native 0.89 / Expo 58 config compatibility if required.
- Modify `mobile/src/**` — API/type migration for router, notifications, SQLite, image picker, etc.
- Ignored/generated for build verification: `mobile/android/`, `mobile/dist/`.

---

### Task 1: Baseline and SDK 58 lockstep install

**Files:**
- Modify: `mobile/package.json`, `mobile/package-lock.json`
- Test: `npx expo install --check`, `npx expo export --platform web --output-dir dist`

**Interfaces:**
- Consumes: Expo SDK 57 baseline (`expo ~57.0.34`, `expo-router ~57.0.32`, `react-native 0.86.3`).
- Produces: Expo SDK 58 dependency graph with matching `expo-*` and native peer versions.

- [ ] **Step 1: Record baseline mobile checks**

```bash
cd mobile
npx expo install --check
npx tsc --noEmit
npx expo lint
npx expo export --platform web --output-dir dist
```

Expected: all exit 0 before upgrading.

- [ ] **Step 2: Install Expo SDK 58 and let Expo align packages**

```bash
cd mobile
npx expo install expo@^58.0.0
npx expo install --fix
```

If `npx expo install expo@^58.0.0` prompts or fails due `react-native` peer constraints, run `npx expo install expo@^58.0.0 react@19.3.1 react-dom@19.3.1 react-native@0.89.1` and then `npx expo install --fix`.

- [ ] **Step 3: Verify the resolved lockstep set**

```bash
node -e 'for (const p of ["expo","expo-router","react-native","react","react-native-reanimated","react-native-gesture-handler","eslint","eslint-config-expo","typescript","@react-native-ai/apple"]) { try { console.log(p, require("./node_modules/"+p+"/package.json").version); } catch { console.log(p, "missing"); } }'
npx expo install --check
```

Expected: `expo` 58.1.x, `react-native` 0.89.x, `expo-router` 58.1.x; `expo install --check` prints "Dependencies are up to date".

- [ ] **Step 4: Run Expo Doctor and record diagnostics**

```bash
npx expo-doctor
```

Fix configuration/version mismatches it reports (for example app config schema or peer ranges) by running `npx expo install --fix`; do not ignore native-version mismatches.

- [ ] **Step 5: Commit the lockstep upgrade**

```bash
cd ..
git add mobile/package.json mobile/package-lock.json
git commit -m "chore(mobile): upgrade to Expo SDK 58"
```

---

### Task 2: TypeScript 7, ESLint 10, and JS API migration

**Files:**
- Modify: `mobile/eslint.config.js`, `mobile/metro.config.js`, `mobile/tsconfig.json`, `mobile/app.json` if reported
- Modify: `mobile/src/**` files reported by `tsc`/`expo lint`
- Test: `npx tsc --noEmit`, `npx expo lint`, `npx expo export --platform web --output-dir dist`

**Interfaces:**
- Consumes: Task 1's Expo SDK 58 / RN 0.89 dependency graph.
- Produces: TypeScript/ESLint clean mobile source tree and working web export on SDK 58.

- [ ] **Step 1: Align TypeScript and ESLint with Expo SDK 58**

Run:
```bash
cd mobile
npx expo install --check
npx expo install --fix
npx tsc --noEmit
npx expo lint
```

If `expo lint` fails because `eslint.config.js` uses a removed FlatConfig helper/plugin API, update the imports/preset to `eslint-config-expo/flat` (or the export name reported by the package's `exports`) while keeping the existing ignore list and rules. If `npx expo install --fix` downgrades `typescript` from `~7.1.2`, accept Expo's pinned range and record the resolved version in the commit message.

- [ ] **Step 2: Fix mobile source type/API errors**

For every error reported by `npx tsc --noEmit`, update the reported `mobile/src/...` file to the Expo SDK 58 / RN 0.89 API. Check the likely areas first:
```bash
rg -n "expo-router|expo-notifications|expo-sqlite|expo-image-picker|expo-image-manipulator|expo-linking|expo-updates" mobile/src mobile/app
```
Keep existing navigation routes, notification permission flow, and SQLite schema behavior unchanged while fixing type signatures.

- [ ] **Step 3: Validate web export**

```bash
cd mobile
npx expo export --platform web --output-dir dist
```

Expected: export succeeds and `mobile/dist/index.html` exists.

- [ ] **Step 4: Commit source/config migration**

```bash
cd ..
git add mobile/eslint.config.js mobile/metro.config.js mobile/tsconfig.json mobile/app.json mobile/src
git commit -m "fix(mobile): migrate app code and config for Expo SDK 58"
```

---

### Task 3: Android native rebuild and signed release verification

**Files:**
- Generated (not committed): `mobile/android/`
- Build output for verification: `mobile/android/app/build/outputs/apk/release/app-release.apk`
- Test: `node scripts/push-gate.mjs --verify-apk ...`

**Interfaces:**
- Consumes: mobile source tree from Task 2 and `mobile/scripts/build-native-link.mjs`.
- Produces: signed Android release APK with `versionName 0.2.7` and `versionCode 17` that passes the upload-keystore verifier.

- [ ] **Step 1: Build the Android native link library**

```bash
cd mobile
npm run native:android
```

Expected: Rust `pulsecode-mobile-link` builds for Android targets.

- [ ] **Step 2: Regenerate the Android project**

```bash
cd mobile
npx expo prebuild --platform android --no-install --clean
grep -nE 'versionCode|versionName' android/app/build.gradle | head -5
```

Expected: `versionName "0.2.7"` and `versionCode 17`. If prebuild changed tracked files, stop and inspect `git status` before continuing.

- [ ] **Step 3: Assemble the signed release APK**

Ensure the upload keystore variables are available through `~/.gradle/gradle.properties` (`MONOCODE_UPLOAD_STORE_FILE`, `MONOCODE_UPLOAD_STORE_PASSWORD`, `MONOCODE_UPLOAD_KEY_ALIAS`, `MONOCODE_UPLOAD_KEY_PASSWORD`; alias `pulsecode`), then run:

```bash
cd mobile/android
MSYS_NO_PATHCONV=1 cmd.exe /c "gradlew.bat assembleRelease --no-daemon --max-workers=2"
```

Expected: `BUILD SUCCESSFUL` and `app/build/outputs/apk/release/app-release.apk` produced.

- [ ] **Step 4: Verify signing and metadata**

```bash
cd /c/Users/Acer/Desktop/monocode
node scripts/push-gate.mjs --verify-apk mobile/android/app/build/outputs/apk/release/app-release.apk
grep -n '"versionName"\|"versionCode"' mobile/android/app/build/outputs/apk/release/output-metadata.json
```

Expected: `push-gate: apk ... is uploaded-keystore signed`; metadata shows `versionCode 17`, `versionName 0.2.7`.

- [ ] **Step 5: Note iOS verification gate**

iOS cannot be compiled on Windows. Before releasing SDK 58 to iOS users, run on macOS or EAS:
```bash
cd mobile
npm run build:ios
```
Record the EAS build result in the PR/release notes; do not claim iOS green from the Windows run.

---

### Task 4: Final verification

**Files:**
- Test: mobile checks plus generated web export

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: final green mobile verification log and clean working tree (apart from intentional untracked ignored build outputs).

- [ ] **Step 1: Run final checks**

```bash
cd /c/Users/Acer/Desktop/monocode/mobile
npx expo install --check
npx tsc --noEmit
npx expo lint
npx expo export --platform web --output-dir dist
cd /c/Users/Acer/Desktop/monocode
node scripts/push-gate.mjs --verify-apk mobile/android/app/build/outputs/apk/release/app-release.apk
```

Expected: all commands exit 0.

- [ ] **Step 2: Check tracked status and finish**

```bash
cd /c/Users/Acer/Desktop/monocode
git status --short
git log --oneline -4
```

Expected: only intended tracked mobile changes are committed; `mobile/android` and `mobile/dist` remain ignored.
