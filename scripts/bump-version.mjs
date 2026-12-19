#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The next Android versionCode: one above the highest value either manifest carries. */
export function nextVersionCode(...codes) {
  const valid = codes.map(Number).filter(Number.isFinite);
  return (valid.length ? Math.max(...valid) : 0) + 1;
}

/**
 * `mobile/app.json` and `mobile/android/app/build.gradle` moved to `version`
 * with one shared versionCode. `gradleText` is null when the file is absent.
 * Neither file is skipped when the other one already carries the version: the
 * two only stay in lockstep if both are written together.
 */
export function syncAndroidVersion(appText, gradleText, version) {
  const appVersion = appText.match(/("version": ")([^"]+)(")/)?.[2];
  if (!appVersion) return { app: appText, gradle: gradleText };

  const appCode = Number(appText.match(/("versionCode": )(\d+)/)?.[2] ?? NaN);
  const gradleCode =
    gradleText === null
      ? NaN
      : Number(gradleText.match(/(versionCode\s+)(\d+)/)?.[2] ?? NaN);
  const gradleVersion =
    gradleText === null ? undefined : gradleText.match(/(versionName\s+")([^"]+)(")/)?.[2];
  const codesMatch =
    (Number.isNaN(appCode) && Number.isNaN(gradleCode)) || gradleCode === appCode;

  if (
    appVersion === version &&
    (gradleText === null || (gradleVersion === version && codesMatch))
  ) {
    return { app: appText, gradle: gradleText };
  }

  const code = nextVersionCode(appCode, gradleCode);
  const app = appText
    .replace(/("version": ")[^"]+(")/, `$1${version}$2`)
    .replace(/("versionCode": )(\d+)/, (_, prefix) => `${prefix}${code}`);
  const gradle =
    gradleText === null
      ? null
      : gradleText
          .replace(/(versionCode\s+)(\d+)/, (_, prefix) => `${prefix}${code}`)
          .replace(/(versionName\s+")[^"]+(")/, `$1${version}$2`);
  return { app, gradle };
}

function replaceFirst(root, path, pattern, replacement) {
  const fullPath = join(root, path);
  const text = readFileSync(fullPath, "utf8");
  if (!pattern.test(text)) {
    console.error(`failed to update ${fullPath}`);
    process.exit(1);
  }
  const next = text.replace(pattern, replacement);
  if (next !== text) writeFileSync(fullPath, next);
}

export function applyVersion(version, root = DEFAULT_ROOT) {
  replaceFirst(root, "package.json", /("version": ")[^"]+(")/, `$1${version}$2`);
  // The lockfile carries the version twice: once at the top and once on the
  // root package. Missing them left npm's lockfile claiming 0.1.0 sixteen
  // releases later. The second pattern is anchored on `packages` because the
  // top-level object repeats the same name/version pair.
  replaceFirst(
    root,
    "package-lock.json",
    /^(\{\r?\n\s*"name": "pulsecode-desktop",\r?\n\s*"version": ")[^"]+(")/,
    `$1${version}$2`,
  );
  replaceFirst(
    root,
    "package-lock.json",
    /("packages": \{\r?\n\s*"": \{\r?\n\s*"name": "pulsecode-desktop",\r?\n\s*"version": ")[^"]+(")/,
    `$1${version}$2`,
  );
  replaceFirst(root, "Cargo.toml", /^(version = ")[^"]+(")/m, `$1${version}$2`);
  replaceFirst(
    root,
    "src-tauri/tauri.conf.json",
    /("version": ")[^"]+(")/,
    `$1${version}$2`,
  );
  for (const crateName of [
    "pulsecode",
    "pulsecode-cli",
    "pulsecode-core",
    "pulsecode-daemon",
    "pulsecode-gpui",
  ]) {
    replaceFirst(
      root,
      "Cargo.lock",
      new RegExp(`(name = "${crateName}"\\r?\\nversion = ")[^"]+(")`),
      `$1${version}$2`,
    );
  }
  replaceFirst(root, "mobile/package.json", /("version": ")[^"]+(")/, `$1${version}$2`);
  replaceFirst(
    root,
    "mobile/package-lock.json",
    /^(\{\r?\n\s*"name": "pulsecode-mobile",\r?\n\s*"version": ")[^"]+(")/,
    `$1${version}$2`,
  );
  replaceFirst(
    root,
    "mobile/package-lock.json",
    /("packages": \{\r?\n\s*"": \{\r?\n\s*"name": "pulsecode-mobile",\r?\n\s*"version": ")[^"]+(")/,
    `$1${version}$2`,
  );

  const mobileAppPath = join(root, "mobile/app.json");
  const mobileAppText = readFileSync(mobileAppPath, "utf8");
  if (!/("version": ")([^"]+)(")/.test(mobileAppText)) {
    console.error(`failed to update ${mobileAppPath}`);
    process.exit(1);
  }
  const gradlePath = join(root, "mobile/android/app/build.gradle");
  const hasGradle = existsSync(gradlePath);
  const gradleText = hasGradle ? readFileSync(gradlePath, "utf8") : null;
  const mobile = syncAndroidVersion(mobileAppText, gradleText, version);
  if (mobile.app !== mobileAppText) writeFileSync(mobileAppPath, mobile.app);
  if (gradleText !== null && mobile.gradle !== gradleText) writeFileSync(gradlePath, mobile.gradle);

  replaceFirst(root, "website/package.json", /("version": ")[^"]+(")/, `$1${version}$2`);
  replaceFirst(
    root,
    "website/src/lib/site.ts",
    /(SITE_VERSION\s*=\s*")[^"]+(")/,
    `$1${version}$2`,
  );
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const self = resolve(fileURLToPath(import.meta.url));
  const invoked = resolve(process.argv[1]);
  return process.platform === "win32"
    ? self.toLowerCase() === invoked.toLowerCase()
    : self === invoked;
}

if (isMainEntry()) {
  const version = process.argv[2];
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
    console.error("usage: npm run set-version -- 0.1.1");
    process.exit(1);
  }
  applyVersion(version);
  console.log(`version ${version}`);
}
