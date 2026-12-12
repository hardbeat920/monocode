import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ANDROID_DEBUG_SHA256,
  apkSigningErrors,
  checkApkSigning,
  checkChangelog,
  checkLatestJson,
  checkVersionParity,
  findApksignerJar,
  parseApkCertDigests,
  parsePushRefs,
  releaseVersionsFromRefs,
  ZERO_SHA,
} from "./push-gate.mjs";

const sig = "SIG";
const good = (v) => ({
  version: v,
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
});

test("latest.json accepts a valid manifest", () => {
  assert.deepEqual(checkLatestJson(Buffer.from(JSON.stringify(good("0.1.5"))), "0.1.5", sig), []);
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
