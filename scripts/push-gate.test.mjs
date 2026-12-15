import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  ANDROID_DEBUG_SHA256,
  apkSigningErrors,
  checkAndroidVersionCodes,
  checkApkSigning,
  checkChecksums,
  checkChangelog,
  checkLatestJson,
  checkNativeBinaryAliases,
  checkVersionParity,
  checkWebsiteCopy,
  findApksignerJar,
  parseApkCertDigests,
  parseChecksums,
  parsePushRefs,
  releaseNotesFor,
  releaseVersionsFromRefs,
  ZERO_SHA,
} from "./push-gate.mjs";
import { writeChecksums } from "./generate-checksums.mjs";

const sig = "SIG";
const good = (v) => ({
  version: v,
  pub_date: "2026-12-13T00:00:00Z",
  notes: `PulseCode ${v} release`,
  platforms: {
    "windows-x86_64": {
      signature: sig,
      url: `https://github.com/Xenonesis/monocode/releases/download/v${v}/PulseCode_${v}_x64-setup.exe`,
    },
  },
  android: {
    version: v,
    url: `https://github.com/Xenonesis/monocode/releases/download/v${v}/PulseCode-${v}-android.apk`,
  },
});

test("version parity flags drift and missing", () => {
  const errs = checkVersionParity(
    [{ file: "a", version: "0.1.5" }, { file: "b", version: "0.1.4" }, { file: "c", version: null }],
    "0.1.5",
  );
  assert.equal(errs.length, 2);
});

test("changelog heading", () => {
  assert.deepEqual(checkChangelog("## [0.1.5] - x\n- change", "0.1.5"), []);
  assert.equal(checkChangelog("## [0.1.5]\n\n## [0.1.4]\n- old", "0.1.5").length, 1);
  assert.equal(checkChangelog("## [0.1.4]\n- old", "0.1.5").length, 1);
  assert.equal(
    checkChangelog("## [0.1.5] - x\n- Built closed-source release on Xenonesis/monocode", "0.1.5").length,
    1,
  );
  assert.equal(
    checkChangelog("## [0.1.5] - x\n- **Rebrand**: The app formerly said Mono(s).", "0.1.5").length,
    1,
  );
  assert.deepEqual(checkChangelog("## [0.1.5] - x\n- **Pulse Agents**: Sessions run as Pulse agents.", "0.1.5"), []);
});

function releaseFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pulsecode-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "target", "release", "bundle", "nsis");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "PulseCode_0.1.5_x64-setup.exe"), "exe");
  writeFileSync(join(dir, "PulseCode_0.1.5_x64-setup.exe.sig"), "sig");
  writeFileSync(join(dir, "PulseCode-0.1.5-android.apk"), "apk");
  writeFileSync(join(dir, "latest.json"), "{}");
  writeFileSync(
    join(dir, "pulsecode-0.1.5.cdx.json"),
    JSON.stringify({ bomFormat: "CycloneDX", specVersion: "1.5", version: 1, components: [] }),
  );
  return { root, dir };
}

test("checksums verify every release file", (t) => {
  const { root, dir } = releaseFixture(t);
  writeChecksums(dir);
  assert.deepEqual(checkChecksums("0.1.5", root), []);
});

test("checksums reject missing or tampered files", (t) => {
  const { root, dir } = releaseFixture(t);
  writeChecksums(dir);
  const checksums = join(dir, "SHA256SUMS");
  const original = readFileSync(checksums, "utf8");
  writeFileSync(checksums, original.replace(/^[0-9a-f]{64}/m, "0".repeat(64)));
  assert.ok(checkChecksums("0.1.5", root).some((error) => error.includes("digest mismatch")));

  rmSync(join(dir, "pulsecode-0.1.5.cdx.json"));
  writeChecksums(dir);
  assert.ok(checkChecksums("0.1.5", root).some((error) => error.includes("missing")));
});

test("checksums parser rejects malformed lines", () => {
  const parsed = parseChecksums("not-a-checksum  file.exe\n" + "a".repeat(64) + "  SHA256SUMS\n");
  assert.ok(parsed.errors.some((error) => error.includes("invalid line")));
  assert.ok(parsed.errors.some((error) => error.includes("invalid file name")));
});

test("latest.json accepts a valid manifest", () => {
  assert.deepEqual(checkLatestJson(Buffer.from(JSON.stringify(good("0.1.5"))), "0.1.5", sig), []);
});

test("latest.json requires pub_date and notes", () => {
  for (const field of ["pub_date", "notes"]) {
    const manifest = good("0.1.5");
    delete manifest[field];
    const errors = checkLatestJson(Buffer.from(JSON.stringify(manifest)), "0.1.5", sig);
    assert.ok(errors.some((e) => e.includes(field)), `${field} missing must fail: ${errors.join(", ")}`);
    manifest[field] = "   ";
    assert.ok(checkLatestJson(Buffer.from(JSON.stringify(manifest)), "0.1.5", sig).length >= 1);
  }
});

test("latest.json rejects rebrand wording", () => {
  const manifest = good("0.1.5");
  manifest.notes = "Rebranded from Mono";
  const errors = checkLatestJson(Buffer.from(JSON.stringify(manifest)), "0.1.5", sig);
  assert.ok(errors.some((e) => e.includes("rebranding")), errors.join(", "));
});

test("release notes stop at the next heading or EOF", () => {
  const changelog = [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    "## [0.1.8] - 2026-12-13",
    "",
    "- New thing",
    "",
    "## [0.1.7] - 2026-12-12",
    "",
    "- Old thing",
  ].join("\n");
  assert.equal(releaseNotesFor(changelog, "0.1.8"), "- New thing");
  assert.equal(releaseNotesFor(changelog, "0.1.7"), "- Old thing");
  assert.equal(releaseNotesFor(changelog, "0.1.9"), null);
  // The trailing section must not collapse to an empty notes body.
  assert.equal(releaseNotesFor("## [0.1.8] - x\n- only", "0.1.8"), "- only");
});

test("native bundles must keep the previous executable names for one release", () => {
  const root = mkdtempSync(join(tmpdir(), "pulsecode-aliases-"));
  const files = {
    "scripts/bundle-native-macos.sh": [
      'cp "$native_bundle/Contents/MacOS/pulsecode-gpui" "$native_bundle/Contents/MacOS/monocode-gpui.next"',
      'mv -f "$native_bundle/Contents/MacOS/monocode-gpui.next" "$native_bundle/Contents/MacOS/monocode-gpui"',
      'sign_native_binary "$native_bundle/Contents/MacOS/monocode-gpui"',
    ].join("\n"),
    "scripts/package-native.mjs": [
      "export const LEGACY_BINARY_NAMES = Object.freeze({",
      '  "pulsecode-gpui": "monocode-gpui",',
      "});",
      'await copyLegacyBinary(app, "pulsecode-gpui");',
      'await copyLegacyBinary(stage, "pulsecode-gpui.exe");',
    ].join("\n"),
    "scripts/native-installer.nsi": [
      '  File /oname=pulsecode-gpui.next.exe "@STAGE@\\pulsecode-gpui.exe"',
      '  File /oname=monocode-gpui.next.exe "@STAGE@\\monocode-gpui.exe"',
      '  Rename "$INSTDIR\\monocode-gpui.next.exe" "$INSTDIR\\monocode-gpui.exe"',
      '  StrCmp $4 "$INSTDIR\\pulsecode-gpui.exe" legacy_target_ok',
      '  StrCmp $4 "$INSTDIR\\monocode-gpui.exe" legacy_target_ok',
    ].join("\n"),
    "src-tauri/src/daemon.rs": '    ["pulsecode-daemon", "monocode-daemon"]\n',
  };
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  assert.deepEqual(checkNativeBinaryAliases(root), []);
  // A comment or an uninstall-only mention must not satisfy the install contract.
  writeFileSync(
    join(root, "scripts/native-installer.nsi"),
    '; File /oname=monocode-gpui.next.exe "@STAGE@\\monocode-gpui.exe"\nDelete "$INSTDIR\\monocode-gpui.exe"\n',
  );
  assert.ok(
    checkNativeBinaryAliases(root).some(
      (e) => e.includes("native-installer.nsi") && e.includes("legacy executable install"),
    ),
  );
  // A foreign shortcut target must not count as the legacy match either.
  writeFileSync(
    join(root, "scripts/native-installer.nsi"),
    [
      '  File /oname=pulsecode-gpui.next.exe "@STAGE@\\pulsecode-gpui.exe"',
      '  File /oname=monocode-gpui.next.exe "@STAGE@\\monocode-gpui.exe"',
      '  Rename "$INSTDIR\\monocode-gpui.next.exe" "$INSTDIR\\monocode-gpui.exe"',
      '  StrCmp $4 "$INSTDIR\\pulsecode-gpui.exe" legacy_target_ok',
      '  StrCmp $4 "Other\\thing.exe" legacy_target_ok',
    ].join("\n"),
  );
  assert.ok(
    checkNativeBinaryAliases(root).some(
      (e) => e.includes("native-installer.nsi") && e.includes("legacy shortcut target"),
    ),
  );
  rmSync(join(root, "src-tauri/src/daemon.rs"));
  assert.ok(checkNativeBinaryAliases(root).some((e) => e.includes("daemon.rs: missing")));
  rmSync(root, { recursive: true, force: true });
});

test("website copy rejects internal phrasing and legacy branding", () => {
  const root = mkdtempSync(join(tmpdir(), "pulsecode-site-"));
  mkdirSync(join(root, "website/src/app"), { recursive: true });
  mkdirSync(join(root, "website/src/components"), { recursive: true });
  writeFileSync(join(root, "website/src/app/page.tsx"), "export default function Page() { return null; }\n");
  assert.deepEqual(checkWebsiteCopy(root), []);

  writeFileSync(join(root, "website/src/components/Bad.tsx"), "const url = 'https://github.com/xenonesis/monocode';\n");
  writeFileSync(join(root, "website/src/app/legacy.tsx"), "const cmd = 'monocode-daemon --service';\n");
  const errors = checkWebsiteCopy(root);
  // Both files trip the internal-phrasing and rebrand checks; the command also
  // exposes legacy upstream branding.
  assert.equal(errors.length, 5);
  assert.ok(errors.some((e) => e.includes("repository URL")));
  assert.ok(errors.some((e) => e.includes("legacy")));
  assert.ok(errors.some((e) => e.includes("rebranding")));
});

test("android versionCode parity is checked when gradle exists", () => {
  const root = mkdtempSync(join(tmpdir(), "pulsecode-codes-"));
  mkdirSync(join(root, "mobile/android/app"), { recursive: true });
  writeFileSync(join(root, "mobile/app.json"), JSON.stringify({ expo: { android: { versionCode: 7 } } }));
  assert.deepEqual(checkAndroidVersionCodes(root), []);
  writeFileSync(join(root, "mobile/android/app/build.gradle"), "android {\n  versionCode 8\n}\n");
  assert.equal(checkAndroidVersionCodes(root).length, 1);
  writeFileSync(join(root, "mobile/android/app/build.gradle"), "android {\n  versionCode 7\n}\n");
  assert.deepEqual(checkAndroidVersionCodes(root), []);
});

test("latest.json rejects BOM, bad sig, wrong urls, missing android", () => {
  const body = Buffer.from(JSON.stringify(good("0.1.5")));
  assert.equal(checkLatestJson(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]), "0.1.5", sig).length, 1);
  assert.ok(checkLatestJson(body, "0.1.5", "OTHER").length >= 1);
  assert.ok(checkLatestJson(Buffer.from(JSON.stringify(good("0.1.4"))), "0.1.5", sig).length >= 1);
  const noAndroid = good("0.1.5");
  delete noAndroid.android;
  assert.ok(checkLatestJson(Buffer.from(JSON.stringify(noAndroid)), "0.1.5", sig).length >= 1);
  const leaked = { ...good("0.1.5"), notes: "Closed-source portal for Xenonesis/monocode" };
  assert.ok(checkLatestJson(Buffer.from(JSON.stringify(leaked)), "0.1.5", sig).length >= 1);
  assert.equal(checkLatestJson(Buffer.from("{nope"), "0.1.5", sig).length, 1);
});

test("push refs: deletions ignored, tag versions extracted", () => {
  const stdin = [
    `refs/heads/main abc refs/heads/main def`,
    `refs/tags/v0.1.5 abc refs/tags/v0.1.5 ${ZERO_SHA}`,
    `(delete) ${ZERO_SHA} refs/heads/old abc`,
    `refs/tags/nightly abc refs/tags/nightly ${ZERO_SHA}`,
  ].join("\n");
  const refs = parsePushRefs(stdin);
  assert.equal(refs.length, 3);
  assert.deepEqual(releaseVersionsFromRefs(refs), ["0.1.5"]);
});

test("apk signing rejects the debug keystore", () => {
  assert.equal(checkApkSigning([ANDROID_DEBUG_SHA256]).length, 1);
  assert.deepEqual(checkApkSigning(["a".repeat(64)]), []);
  assert.equal(checkApkSigning([]).length, 1);
});

test("apk cert digests come from apksigner output", () => {
  const output = [
    "Verifies",
    "Verified using v2 scheme (APK Signature Scheme v2): true",
    "Signer #1 certificate DN: CN=PulseCode Test Upload",
    `Signer #1 certificate SHA-256 digest: ${"B".repeat(64)}`,
  ].join("\n");
  assert.deepEqual(parseApkCertDigests(output), ["b".repeat(64)]);
});

test("apksigner discovery prefers the newest build-tools", () => {
  const sdk = mkdtempSync(join(tmpdir(), "pulsecode-sdk-"));
  for (const version of ["35.0.0", "37.0.0", "41.0.0"]) {
    mkdirSync(join(sdk, "build-tools", version, "lib"), { recursive: true });
  }
  for (const version of ["35.0.0", "41.0.0"]) {
    writeFileSync(join(sdk, "build-tools", version, "lib", "apksigner.jar"), "");
  }
  assert.equal(
    findApksignerJar({ ANDROID_HOME: sdk }),
    join(sdk, "build-tools", "41.0.0", "lib", "apksigner.jar"),
  );
  assert.equal(findApksignerJar({ ANDROID_APKSIGNER_JAR: join(sdk, "missing.jar") }), null);
});

test("an APK cannot pass without a signer check", () => {
  const apk = join(mkdtempSync(join(tmpdir(), "pulsecode-apk-")), "app-release.apk");
  writeFileSync(apk, "");
  assert.match(apkSigningErrors(apk, { env: {} })[0], /cannot verify signing/);
  assert.match(apkSigningErrors(`${apk}.missing`, { env: {} })[0], /missing/);
});
