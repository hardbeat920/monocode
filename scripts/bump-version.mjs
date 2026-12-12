#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("usage: npm run set-version -- 0.1.1");
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function replaceFirst(path, pattern, replacement) {
  const text = readFileSync(path, "utf8");
  if (!pattern.test(text)) {
    console.error(`failed to update ${path}`);
    process.exit(1);
  }
  const next = text.replace(pattern, replacement);
  if (next !== text) writeFileSync(path, next);
}

replaceFirst(
  join(root, "package.json"),
  /("version": ")[^"]+(")/,
  `$1${version}$2`,
);
// The lockfile carries the version twice: once at the top and once on the
// root package. Missing them left npm's lockfile claiming 0.1.0 sixteen
// releases later. The second pattern is anchored on `packages` because the
// top-level object repeats the same name/version pair.
replaceFirst(
  join(root, "package-lock.json"),
  /^(\{\r?\n\s*"name": "monocode-desktop",\r?\n\s*"version": ")[^"]+(")/,
  `$1${version}$2`,
);
replaceFirst(
  join(root, "package-lock.json"),
  /("packages": \{\r?\n\s*"": \{\r?\n\s*"name": "monocode-desktop",\r?\n\s*"version": ")[^"]+(")/,
  `$1${version}$2`,
);
replaceFirst(
  join(root, "Cargo.toml"),
  /^(version = ")[^"]+(")/m,
  `$1${version}$2`,
);
replaceFirst(
  join(root, "src-tauri/tauri.conf.json"),
  /("version": ")[^"]+(")/,
  `$1${version}$2`,
);
for (const crateName of [
  "monocode",
  "monocode-core",
  "monocode-daemon",
  "monocode-gpui",
]) {
  replaceFirst(
    join(root, "Cargo.lock"),
    new RegExp(`(name = "${crateName}"\\r?\\nversion = ")[^"]+(")`),
    `$1${version}$2`,
  );
}
replaceFirst(
  join(root, "mobile/package.json"),
  /("version": ")[^"]+(")/,
  `$1${version}$2`,
);
replaceFirst(
  join(root, "mobile/package-lock.json"),
  /^(\{\r?\n\s*"name": "monocode-mobile",\r?\n\s*"version": ")[^"]+(")/,
  `$1${version}$2`,
);
replaceFirst(
  join(root, "mobile/package-lock.json"),
  /("packages": \{\r?\n\s*"": \{\r?\n\s*"name": "monocode-mobile",\r?\n\s*"version": ")[^"]+(")/,
  `$1${version}$2`,
);

const mobileAppPath = join(root, "mobile/app.json");
const mobileAppText = readFileSync(mobileAppPath, "utf8");
const mobileVerMatch = mobileAppText.match(/("version": ")([^"]+)(")/);
if (!mobileVerMatch) {
  console.error(`failed to update ${mobileAppPath}`);
  process.exit(1);
}
if (mobileVerMatch[2] !== version) {
  let nextMobileApp = mobileAppText.replace(
    /("version": ")[^"]+(")/,
    `$1${version}$2`,
  );
  nextMobileApp = nextMobileApp.replace(
    /("versionCode": )(\d+)/,
    (_, prefix, code) => `${prefix}${Number(code) + 1}`,
  );
  if (nextMobileApp !== mobileAppText) writeFileSync(mobileAppPath, nextMobileApp);

  const gradlePath = join(root, "mobile/android/app/build.gradle");
  const gradleText = readFileSync(gradlePath, "utf8");
  let nextGradle = gradleText.replace(
    /(versionCode\s+)(\d+)/,
    (_, prefix, code) => `${prefix}${Number(code) + 1}`,
  );
  nextGradle = nextGradle.replace(
    /(versionName\s+")[^"]+(")/,
    `$1${version}$2`,
  );
  if (nextGradle !== gradleText) writeFileSync(gradlePath, nextGradle);
}

replaceFirst(
  join(root, "website/package.json"),
  /("version": ")[^"]+(")/,
  `$1${version}$2`,
);
replaceFirst(
  join(root, "website/src/lib/site.ts"),
  /(SITE_VERSION\s*=\s*")[^"]+(")/,
  `$1${version}$2`,
);

console.log(`version ${version}`);
