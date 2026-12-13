import assert from "node:assert/strict";
import test from "node:test";
import { nextVersionCode, syncAndroidVersion } from "./bump-version.mjs";

const appJson = (version, code) => `{
  "expo": {
    "version": "${version}",
    "android": {
      "versionCode": ${code}
    }
  }
}`;

const gradle = (version, code) => `android {
        versionCode ${code}
        versionName "${version}"
}`;

test("versionCode rises above the highest manifest value", () => {
  assert.equal(nextVersionCode(7, 8), 9);
  assert.equal(nextVersionCode(3), 4);
  assert.equal(nextVersionCode(NaN, 12), 13);
  assert.equal(nextVersionCode(), 1);
});

test("android manifests land on the same versionCode", () => {
  const result = syncAndroidVersion(appJson("0.1.8", 7), gradle("0.1.8", 8), "0.1.9");
  assert.match(result.app, /"version": "0\.1\.9"/);
  assert.match(result.app, /"versionCode": 9/);
  assert.match(result.gradle, /versionCode 9/);
  assert.match(result.gradle, /versionName "0\.1\.9"/);
});

test("gradle is not skipped when app.json already carries the version", () => {
  const result = syncAndroidVersion(appJson("0.1.8", 7), gradle("0.1.7", 7), "0.1.8");
  assert.match(result.app, /"version": "0\.1\.8"/);
  assert.match(result.app, /"versionCode": 8/);
  assert.match(result.gradle, /versionCode 8/);
  assert.match(result.gradle, /versionName "0\.1\.8"/);
});

test("a missing build.gradle only updates app.json", () => {
  const result = syncAndroidVersion(appJson("0.1.8", 7), null, "0.1.9");
  assert.equal(result.gradle, null);
  assert.match(result.app, /"versionCode": 8/);
});

test("manifests already in sync are left untouched", () => {
  const app = appJson("0.1.8", 8);
  const file = gradle("0.1.8", 8);
  assert.deepEqual(syncAndroidVersion(app, file, "0.1.8"), { app, gradle: file });
});
