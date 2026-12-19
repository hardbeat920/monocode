#!/usr/bin/env node
// Push & release gate. Run by .githooks/pre-push and by publish-release.mjs.
//   node scripts/push-gate.mjs                      (git pre-push: ref lines on stdin)
//   node scripts/push-gate.mjs --verify-release X.Y.Z
//   node scripts/push-gate.mjs --verify-apk PATH    (PATH is a .apk or an .aab)
//   node scripts/push-gate.mjs --versions           (only manifest parity)
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO = "Xenonesis/monocode";
export const ZERO_SHA = "0".repeat(40);
const MIN_BINARY_BYTES = 1024 * 1024;

const read = (root, rel) => readFileSync(join(root, rel), "utf8");

/** Every place the app version lives. Returns [{file, version}]. */
export function collectVersions(root = ROOT) {
  const out = [];
  const add = (file, version) => out.push({ file, version: version ?? null });
  const json = (rel) => JSON.parse(read(root, rel));

  add("package.json", json("package.json").version);
  const lock = json("package-lock.json");
  add("package-lock.json", lock.version);
  add("package-lock.json (packages[\"\"])", lock.packages?.[""]?.version);
  add("Cargo.toml", read(root, "Cargo.toml").match(/^version\s*=\s*"([^"]+)"/m)?.[1]);
  add("src-tauri/tauri.conf.json", json("src-tauri/tauri.conf.json").version);
  const cargoLock = read(root, "Cargo.lock");
  for (const crateName of [
    "pulsecode",
    "pulsecode-cli",
    "pulsecode-core",
    "pulsecode-daemon",
    "pulsecode-gpui",
  ]) {
    add(
      `Cargo.lock (${crateName})`,
      cargoLock.match(new RegExp(`name = "${crateName}"\\r?\\nversion = "([^"]+)"`))?.[1],
    );
  }
  add("mobile/package.json", json("mobile/package.json").version);
  const mobileLock = json("mobile/package-lock.json");
  add("mobile/package-lock.json", mobileLock.version);
  add("mobile/package-lock.json (packages[\"\"])", mobileLock.packages?.[""]?.version);
  add("mobile/app.json", json("mobile/app.json").expo?.version);
  const gradlePath = join(root, "mobile/android/app/build.gradle");
  if (existsSync(gradlePath)) {
    add(
      "mobile/android/app/build.gradle",
      read(root, "mobile/android/app/build.gradle").match(/versionName\s+"([^"]+)"/)?.[1],
    );
  }
  add("website/package.json", json("website/package.json").version);
  add(
    "website/src/lib/site.ts",
    read(root, "website/src/lib/site.ts").match(/SITE_VERSION\s*=\s*"([^"]+)"/)?.[1],
  );
  return out;
}

/** Returns error strings; empty when all versions agree (and equal `expected` if given). */
export function checkVersionParity(versions, expected) {
  const errors = [];
  const target = expected ?? versions[0]?.version;
  for (const { file, version } of versions) {
    if (!version) errors.push(`${file}: version not found`);
    else if (version !== target) errors.push(`${file}: ${version} (expected ${target})`);
  }
  return errors;
}

const BANNED_RELEASE_TEXT = /\bclosed[- ]source\b|xenonesis\/monocode|github\.com\/xenonesis/i;
const LEGACY_BRAND_TEXT = /\bmonocode-(?:daemon|host)\b|\bmonocode\.exe\b|\bMonoCode\b/i;
/** Public copy describes the product now, never a rebrand or a previous name. */
const REBRAND_COPY_TEXT = /\brebrand\b|\brenamed\b|\bformerly\b|legacy brand|(?<![\w-])mono(?:code|s)?\b/i;

/**
 * One release only: native bundles ship the renamed executable as primary and
 * its pre-rename name as a copy, and the app still finds the old daemon.
 * Each file must contain the actual install/sign code, not just a mention, so a
 * comment or an uninstall-only line cannot satisfy the contract.
 */
const NATIVE_ALIAS_SOURCES = [
  [
    "scripts/bundle-native-macos.sh",
    [
      [
        /^cp "\$native_bundle\/Contents\/MacOS\/pulsecode-gpui" "\$native_bundle\/Contents\/MacOS\/monocode-gpui\.next"$/m,
        "legacy alias copy",
      ],
      [
        /^mv -f "\$native_bundle\/Contents\/MacOS\/monocode-gpui\.next" "\$native_bundle\/Contents\/MacOS\/monocode-gpui"$/m,
        "legacy alias move",
      ],
      [
        /^sign_native_binary "\$native_bundle\/Contents\/MacOS\/monocode-gpui"$/m,
        "legacy alias signature",
      ],
    ],
  ],
  [
    "scripts/package-native.mjs",
    [
      [
        /^export const LEGACY_BINARY_NAMES = Object\.freeze\(\{$/m,
        "legacy binary map",
      ],
      [/^ {2}"pulsecode-gpui": "monocode-gpui",$/m, "legacy binary entry"],
      [
        /^\s*await copyLegacyBinary\(app, "pulsecode-gpui"\);$/m,
        "Linux legacy copy",
      ],
      [
        /^\s*await copyLegacyBinary\(stage, "pulsecode-gpui\.exe"\);$/m,
        "Windows legacy copy",
      ],
    ],
  ],
  [
    "scripts/native-installer.nsi",
    [
      [
        /^\s*File \/oname=pulsecode-gpui\.next\.exe "@STAGE@\\pulsecode-gpui\.exe"$/m,
        "primary executable install",
      ],
      [
        /^\s*File \/oname=monocode-gpui\.next\.exe "@STAGE@\\monocode-gpui\.exe"$/m,
        "legacy executable install",
      ],
      [
        /^\s*Rename "\$INSTDIR\\monocode-gpui\.next\.exe" "\$INSTDIR\\monocode-gpui\.exe"$/m,
        "legacy executable replace",
      ],
      [
        /^\s*StrCmp \$4 "\$INSTDIR\\pulsecode-gpui\.exe" legacy_target_ok$/m,
        "primary shortcut target",
      ],
      [
        /^\s*StrCmp \$4 "\$INSTDIR\\monocode-gpui\.exe" legacy_target_ok$/m,
        "legacy shortcut target",
      ],
    ],
  ],
  [
    "src-tauri/src/daemon.rs",
    [
      [
        /^\s*\["pulsecode-daemon", "monocode-daemon"\]$/m,
        "daemon new-then-old lookup",
      ],
    ],
  ],
];
export function checkNativeBinaryAliases(root = ROOT) {
  const errors = [];
  for (const [file, required] of NATIVE_ALIAS_SOURCES) {
    let text;
    try {
      text = read(root, file);
    } catch {
      errors.push(`${file}: missing`);
      continue;
    }
    for (const [pattern, label] of required) {
      if (!pattern.test(text)) errors.push(`${file}: missing ${label}`);
    }
  }
  return errors;
}

/**
 * The notes under a `## [version]` heading, up to the next release heading or
 * the end of the file. Returns null when the heading is missing. Shared with
 * publish-release.mjs so GitHub release notes match the gate's parsing.
 */
export function releaseNotesFor(text, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    `^## \\[${escaped}\\][^\\r\\n]*\\r?\\n([\\s\\S]*?)(?=^## \\[|(?![\\s\\S]))`,
    "m",
  ).exec(text);
  return match ? match[1].trim() : null;
}

export function checkChangelog(text, version) {
  const notes = releaseNotesFor(text, version);
  if (notes === null) return [`CHANGELOG.md: missing "## [${version}]" heading`];
  if (!notes) return [`CHANGELOG.md: section "## [${version}]" is empty`];
  if (BANNED_RELEASE_TEXT.test(notes)) {
    return [`CHANGELOG.md: section "## [${version}]" exposes internal phrasing or repository URL`];
  }
  if (REBRAND_COPY_TEXT.test(notes)) {
    return [`CHANGELOG.md: section "## [${version}]" mentions rebranding or a previous product name`];
  }
  return [];
}

/** Files under a directory, relative to `root`, depth-first. */
function walkFiles(root, relDir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      const child = join(rel, entry.name);
      if (entry.isDirectory()) walk(child);
      else out.push(child);
    }
  };
  walk(relDir);
  return out;
}

/** Server-side release plumbing, the one place the private repo URL may live. */
const INTERNAL_RELEASE_MODULE = "website/src/lib/release.ts";

/**
 * User-facing website copy must not name internal phrasing, repository URLs,
 * or legacy upstream binaries anywhere under `website/src`.
 */
export function checkWebsiteCopy(root = ROOT) {
  const errors = [];
  for (const rel of walkFiles(root, "website/src")) {
    if (rel.replace(/\\/g, "/") === INTERNAL_RELEASE_MODULE || !/\.(?:tsx?|mdx?)$/.test(rel)) {
      continue;
    }
    const text = read(root, rel);
    if (BANNED_RELEASE_TEXT.test(text)) {
      errors.push(`${rel}: exposes internal phrasing or repository URL`);
    }
    if (LEGACY_BRAND_TEXT.test(text)) {
      errors.push(`${rel}: exposes legacy upstream branding`);
    }
    if (REBRAND_COPY_TEXT.test(text)) {
      errors.push(`${rel}: mentions rebranding or a previous product name`);
    }
  }
  return errors;
}

/** The Android versionCode in app.json and build.gradle must agree when Gradle exists. */
export function checkAndroidVersionCodes(root = ROOT) {
  const gradlePath = join(root, "mobile/android/app/build.gradle");
  if (!existsSync(gradlePath)) return [];
  const errors = [];
  let appCode;
  try {
    appCode = JSON.parse(read(root, "mobile/app.json"))?.expo?.android?.versionCode;
  } catch (e) {
    return [`mobile/app.json: invalid JSON (${e.message})`];
  }
  const gradleCode = Number(/versionCode\s+(\d+)/.exec(read(root, "mobile/android/app/build.gradle"))?.[1] ?? NaN);
  if (!Number.isFinite(appCode)) errors.push("mobile/app.json: android.versionCode not found");
  if (!Number.isFinite(gradleCode)) errors.push("mobile/android/app/build.gradle: versionCode not found");
  if (Number.isFinite(appCode) && Number.isFinite(gradleCode) && appCode !== gradleCode) {
    errors.push(
      `Android versionCode drift: mobile/app.json ${appCode} != mobile/android/app/build.gradle ${gradleCode}`,
    );
  }
  return errors;
}

/** Validates a latest.json buffer against the sig contents. */
export function checkLatestJson(buffer, version, signature) {
  const errors = [];
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return ["latest.json: starts with a UTF-8 BOM (Tauri updater rejects it)"];
  }
  let data;
  try {
    data = JSON.parse(buffer.toString("utf8"));
  } catch (e) {
    return [`latest.json: invalid JSON (${e.message})`];
  }
  if (typeof data.notes !== "string" || !data.notes.trim()) {
    errors.push("latest.json: notes must not be empty");
  } else if (BANNED_RELEASE_TEXT.test(data.notes)) {
    errors.push("latest.json: notes expose internal phrasing or repository URL");
  } else if (REBRAND_COPY_TEXT.test(data.notes)) {
    errors.push("latest.json: notes mention rebranding or a previous product name");
  }
  if (typeof data.pub_date !== "string" || !data.pub_date.trim()) {
    errors.push("latest.json: pub_date must not be empty");
  } else if (Number.isNaN(Date.parse(data.pub_date))) {
    errors.push(`latest.json: invalid pub_date '${data.pub_date}'`);
  }
  const base = `https://github.com/${REPO}/releases/download/v${version}`;
  const win = data.platforms?.["windows-x86_64"];
  if (data.version !== version) errors.push(`latest.json: version ${data.version} != ${version}`);
  if (!win) errors.push("latest.json: missing platforms.windows-x86_64");
  else {
    if (win.signature !== signature) errors.push("latest.json: windows signature does not match .exe.sig");
    const url = `${base}/PulseCode_${version}_x64-setup.exe`;
    if (win.url !== url) errors.push(`latest.json: windows url ${win.url} != ${url}`);
  }
  if (!data.android) errors.push("latest.json: missing android entry");
  else {
    if (data.android.version !== version) errors.push(`latest.json: android.version ${data.android.version} != ${version}`);
    const url = `${base}/PulseCode-${version}-android.apk`;
    if (data.android.url !== url) errors.push(`latest.json: android.url ${data.android.url} != ${url}`);
  }
  return errors;
}

export function artifactPaths(version, root = ROOT) {
  const dir = join(root, "target", "release", "bundle", "nsis");
  return {
    dir,
    exe: join(dir, `PulseCode_${version}_x64-setup.exe`),
    sig: join(dir, `PulseCode_${version}_x64-setup.exe.sig`),
    apk: join(dir, `PulseCode-${version}-android.apk`),
    latest: join(dir, "latest.json"),
    checksums: join(dir, "SHA256SUMS"),
    sbom: join(dir, `pulsecode-${version}.cdx.json`),
    portable: join(dir, `PulseCode-${version}-portable.zip`),
    cli: join(dir, `pulsecode-cli-${version}-x64.exe`),
  };
}

/** Parses a SHA256SUMS file into a name -> digest map. */
export function parseChecksums(text) {
  const entries = new Map();
  const errors = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(raw);
    if (!match) {
      errors.push(`SHA256SUMS: invalid line '${raw}'`);
      continue;
    }
    const [, digest, name] = match;
    if (name === "SHA256SUMS" || name.includes("/") || name.includes("\\")) {
      errors.push(`SHA256SUMS: invalid file name '${name}'`);
      continue;
    }
    if (entries.has(name)) errors.push(`SHA256SUMS: duplicate entry '${name}'`);
    else entries.set(name, digest);
  }
  return { entries, errors };
}

/** Verifies the checksum manifest and SBOM next to a release artifact set. */
export function checkChecksums(version, root = ROOT) {
  const p = artifactPaths(version, root);
  const errors = [];
  if (!existsSync(p.checksums)) return [`missing ${p.checksums}`];

  const parsed = parseChecksums(readFileSync(p.checksums, "utf8"));
  errors.push(...parsed.errors);
  const required = [basename(p.exe), basename(p.sig), basename(p.apk), basename(p.latest), basename(p.sbom)];
  for (const name of required) {
    if (!parsed.entries.has(name)) errors.push(`SHA256SUMS: missing ${name}`);
  }
  if (existsSync(p.portable) && !parsed.entries.has(basename(p.portable))) {
    errors.push(`SHA256SUMS: missing ${basename(p.portable)}`);
  }
  if (existsSync(p.cli) && !parsed.entries.has(basename(p.cli))) {
    errors.push(`SHA256SUMS: missing ${basename(p.cli)}`);
  }
  for (const name of readdirSync(p.dir)) {
    if (name.startsWith("PulseCode.PulseCode") && name.endsWith(".yaml") && !parsed.entries.has(name)) {
      errors.push(`SHA256SUMS: missing ${name}`);
    }
  }
  for (const [name, digest] of parsed.entries) {
    const file = join(p.dir, name);
    if (!existsSync(file)) {
      errors.push(`SHA256SUMS: listed file is missing (${name})`);
      continue;
    }
    const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
    if (actual !== digest) errors.push(`SHA256SUMS: digest mismatch for ${name}`);
  }

  if (!existsSync(p.sbom)) {
    errors.push(`missing ${p.sbom}`);
  } else {
    try {
      const sbom = JSON.parse(readFileSync(p.sbom, "utf8"));
      if (sbom.bomFormat !== "CycloneDX") errors.push(`${p.sbom}: bomFormat must be CycloneDX`);
      if (!Array.isArray(sbom.components)) errors.push(`${p.sbom}: components must be an array`);
    } catch (error) {
      errors.push(`${p.sbom}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  return errors;
}

/** The AOSP debug keystore, which every Expo Android release fell back to. */
export const ANDROID_DEBUG_SHA256 = "fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c";

/** SHA-256 certificate digests in apksigner's `--print-certs` output. */
export function parseApkCertDigests(text) {
  return [...text.matchAll(/certificate SHA-256 digest:\s*([0-9a-f]{64})/gi)].map((m) => m[1].toLowerCase());
}

/** Release APKs must not carry the debug keystore: it cannot be replaced later. */
export function checkApkSigning(digests) {
  if (!digests.length) return ["apk: no signing certificate found"];
  if (digests.includes(ANDROID_DEBUG_SHA256)) {
    return ["apk: signed with the Android debug keystore; sign it with the upload keystore"];
  }
  return [];
}

/** The newest apksigner.jar in the Android SDK, or from ANDROID_APKSIGNER_JAR. */
export function findApksignerJar(env = process.env) {
  if (env.ANDROID_APKSIGNER_JAR) return existsSync(env.ANDROID_APKSIGNER_JAR) ? env.ANDROID_APKSIGNER_JAR : null;
  const sdk = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Android", "Sdk")].find(
    (dir) => dir && existsSync(join(dir, "build-tools")),
  );
  if (!sdk) return null;
  const newest = readdirSync(join(sdk, "build-tools"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .reverse()
    .map((name) => join(sdk, "build-tools", name, "lib", "apksigner.jar"))
    .find((jar) => existsSync(jar));
  return newest ?? null;
}

/** Error strings from verifying an APK's signature, empty when it is releasable. */
export function apkSigningErrors(apkPath, { env = process.env } = {}) {
  if (!existsSync(apkPath)) return [`missing ${apkPath}`];
  const jar = findApksignerJar(env);
  if (!jar) return ["apk: cannot verify signing (set ANDROID_HOME or ANDROID_APKSIGNER_JAR)"];
  const java = env.JAVA_HOME ? join(env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java") : "java";
  const result = spawnSync(java, ["-jar", jar, "verify", "--print-certs", apkPath], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    return [`apk: signature does not verify (${(result.stderr || result.error?.message || "").trim().split("\n")[0]})`];
  }
  return checkApkSigning(parseApkCertDigests(`${result.stdout}${result.stderr}`));
}

/** A JDK tool from JAVA_HOME when it is installed there, otherwise from PATH. */
function jdkTool(name, env = process.env) {
  const executable = process.platform === "win32" ? `${name}.exe` : name;
  if (env.JAVA_HOME) {
    const fromHome = join(env.JAVA_HOME, "bin", executable);
    if (existsSync(fromHome)) return fromHome;
  }
  return name;
}

/** SHA-256 fingerprints in keytool's `SHA256: AB:CD:…` output, as plain lowercase hex. */
export function parseKeytoolCertDigests(text) {
  return [...text.matchAll(/SHA256:\s*((?:[0-9a-f]{2}:){31}[0-9a-f]{2})/gi)].map((m) => m[1].replace(/:/g, "").toLowerCase());
}

/**
 * Error strings from verifying an AAB's signature, empty when it is releasable.
 * An AAB is a JAR-signed zip, so apksigner does not apply: verify with the JDK's
 * jarsigner and read the signer certificate with keytool.
 */
export function aabSigningErrors(aabPath, { env = process.env } = {}) {
  if (!existsSync(aabPath)) return [`missing ${aabPath}`];
  const jarsigner = jdkTool("jarsigner", env);
  // Not -strict: every upload-key AAB is self-signed and untimestamped, so -strict
  // fails on exactly the artifacts Play accepts. "jar verified" is the integrity gate.
  const verify = spawnSync(jarsigner, ["-verify", aabPath], { encoding: "utf8" });
  if (verify.error) {
    return ["aab: cannot verify signing (jarsigner not found; install a JDK or set JAVA_HOME)"];
  }
  const verifyOutput = `${verify.stdout || ""}${verify.stderr || ""}`;
  if (verify.status !== 0 || !/^jar verified\.$/m.test(verifyOutput)) {
    const output = verifyOutput.trim().split("\n").filter(Boolean);
    return [`aab: signature does not verify (${output[0] ?? `jarsigner exited ${verify.status}`})`];
  }
  const keytool = jdkTool("keytool", env);
  const cert = spawnSync(keytool, ["-printcert", "-jarfile", aabPath], { encoding: "utf8" });
  if (cert.error) return ["aab: cannot read the signing certificate (keytool not found; install a JDK or set JAVA_HOME)"];
  if (cert.status !== 0) {
    const output = `${cert.stdout || ""}${cert.stderr || ""}`.trim().split("\n").filter(Boolean);
    return [`aab: cannot read the signing certificate (${output[0] ?? `keytool exited ${cert.status}`})`];
  }
  const digests = parseKeytoolCertDigests(`${cert.stdout}${cert.stderr}`);
  if (!digests.length) return ["aab: no signing certificate found"];
  if (digests.includes(ANDROID_DEBUG_SHA256)) {
    return ["aab: signed with the Android debug keystore; sign it with the upload keystore"];
  }
  return [];
}

/** Signs off an APK or AAB. Format follows the extension; the APK path is unchanged. */
export function artifactSigningErrors(path, options = {}) {
  return /\.aab$/i.test(path) ? aabSigningErrors(path, options) : apkSigningErrors(path, options);
}

export function checkArtifacts(version, root = ROOT) {
  const errors = [];
  const p = artifactPaths(version, root);
  for (const [label, path] of [["exe", p.exe], ["apk", p.apk]]) {
    if (!existsSync(path)) errors.push(`missing ${path}`);
    else if (statSync(path).size < MIN_BINARY_BYTES) errors.push(`${label} suspiciously small: ${path}`);
  }
  if (existsSync(p.apk) && statSync(p.apk).size >= MIN_BINARY_BYTES) errors.push(...apkSigningErrors(p.apk));
  let signature = "";
  if (!existsSync(p.sig)) errors.push(`missing ${p.sig}`);
  else {
    signature = readFileSync(p.sig, "utf8").trim();
    if (!signature) errors.push(`empty signature file ${p.sig}`);
  }
  if (!existsSync(p.latest)) errors.push(`missing ${p.latest}`);
  else errors.push(...checkLatestJson(readFileSync(p.latest), version, signature));
  errors.push(...checkChecksums(version, root));
  return errors;
}

/** Tag versions pushed in git's pre-push stdin; deletions ignored. */
export function parsePushRefs(stdin) {
  const refs = [];
  for (const line of stdin.split(/\r?\n/)) {
    const [localRef, localSha, remoteRef] = line.trim().split(/\s+/);
    if (!localRef || localSha === ZERO_SHA) continue;
    refs.push({ localRef, remoteRef });
  }
  return refs;
}

export function releaseVersionsFromRefs(refs) {
  const versions = [];
  for (const { remoteRef } of refs) {
    const m = /^refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(remoteRef ?? "");
    if (m) versions.push(m[1]);
  }
  return versions;
}

function run(cmd, args, cwd = ROOT) {
  console.error(`\n> ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { cwd, stdio: ["ignore", process.stderr, process.stderr], shell: process.platform === "win32" });
  return r.status === 0;
}

function dirtyTree() {
  const r = spawnSync("git", ["status", "--porcelain", "--untracked-files=normal"], { cwd: ROOT, encoding: "utf8" });
  return r.stdout.split(/\r?\n/).filter(Boolean);
}

function fail(errors) {
  console.error("\npush-gate: BLOCKED");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

export function verifyRelease(version, { requireClean = true } = {}) {
  const changelogPage = read(ROOT, "website/src/app/changelog/page.tsx");
  const websiteErrors = changelogPage.includes(`v${version}`)
    ? []
    : [`website/src/app/changelog/page.tsx: missing v${version} release entry`];
  const errors = [
    ...checkVersionParity(collectVersions(), version),
    ...checkAndroidVersionCodes(),
    ...checkWebsiteCopy(),
    ...checkNativeBinaryAliases(),
    ...checkChangelog(read(ROOT, "CHANGELOG.md"), version),
    ...websiteErrors,
    ...checkArtifacts(version),
  ];
  if (requireClean) {
    const dirty = dirtyTree();
    if (dirty.length) errors.push(`working tree not clean:\n      ${dirty.join("\n      ")}`);
  }
  return errors;
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--verify-release") {
    const v = args[1];
    if (!/^\d+\.\d+\.\d+$/.test(v ?? "")) fail(["usage: --verify-release X.Y.Z"]);
    const errors = verifyRelease(v, { requireClean: !args.includes("--allow-dirty") });
    if (errors.length) fail(errors);
    console.error(`push-gate: release ${v} verified`);
    return;
  }
  if (args[0] === "--verify-apk") {
    const artifact = args[1];
    if (!artifact) fail(["usage: --verify-apk <path.apk|path.aab>"]);
    const errors = artifactSigningErrors(artifact);
    if (errors.length) fail(errors);
    console.error(`push-gate: ${/\.aab$/i.test(artifact) ? "aab" : "apk"} ${artifact} is uploaded-keystore signed`);
    return;
  }
  if (args[0] === "--versions") {
    const errors = [...checkVersionParity(collectVersions()), ...checkAndroidVersionCodes()];
    if (errors.length) fail(errors);
    console.error("push-gate: versions in sync");
    return;
  }

  const refs = parsePushRefs(await readStdin());
  if (refs.length === 0) return; // deletion-only push

  const errors = [
    ...checkVersionParity(collectVersions()),
    ...checkAndroidVersionCodes(),
    ...checkWebsiteCopy(),
    ...checkNativeBinaryAliases(),
  ];
  if (errors.length) fail(errors);

  const steps = [
    ["npm", ["run", "check:web"]],
    ["npm", ["--prefix", "website", "exec", "--", "tsc", "--noEmit"]],
    ["cargo", ["fmt", "--check"]],
    ["cargo", ["check", "--workspace"]],
    [
      "node",
      [
        "--test",
        "scripts/push-gate.test.mjs",
        "scripts/bump-version.test.mjs",
        "scripts/android-release-key.test.mjs",
        "scripts/agent-push-guard.test.mjs",
      ],
    ],
  ];
  for (const [cmd, a] of steps) if (!run(cmd, a)) fail([`${cmd} ${a.join(" ")} failed`]);

  for (const version of releaseVersionsFromRefs(refs)) {
    const relErrors = verifyRelease(version);
    if (relErrors.length) fail(relErrors);
  }
  console.error("push-gate: OK");
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const self = resolve(fileURLToPath(import.meta.url));
  const invoked = resolve(process.argv[1]);
  return process.platform === "win32"
    ? self.toLowerCase() === invoked.toLowerCase()
    : self === invoked;
}

if (isMainEntry()) await main();
