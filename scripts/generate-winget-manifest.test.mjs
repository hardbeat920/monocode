import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  defaultInstallerUrl,
  WINGET_FILES,
  WINGET_PACKAGE_IDENTIFIER,
  wingetManifests,
  writeWingetManifests,
} from "./generate-winget-manifest.mjs";

const sha256 = "a".repeat(64);

test("winget manifests carry version, hash, nullsoft installer and versioned URL", () => {
  const manifests = wingetManifests({ version: "0.2.0", sha256 });
  assert.match(manifests.version, /^PackageIdentifier: PulseCode\.PulseCode$/m);
  assert.match(manifests.version, /^PackageVersion: 0\.2\.0$/m);
  assert.match(manifests.version, /^ManifestType: version$/m);
  assert.match(manifests.installer, /^InstallerType: nullsoft$/m);
  assert.match(manifests.installer, new RegExp(`^    InstallerSha256: ${sha256}$`, "m"));
  assert.match(
    manifests.installer,
    /^    InstallerUrl: "https:\/\/pulsecode-one\.vercel\.app\/api\/download\?platform=windows&version=0\.2\.0"$/m,
  );
  assert.match(manifests.locale, /^PackageLocale: en-US$/m);
  assert.match(manifests.locale, /^License: Proprietary$/m);
  assert.equal(WINGET_PACKAGE_IDENTIFIER, "PulseCode.PulseCode");
});

test("winget generator writes the three manifest files deterministically", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pulsecode-winget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = writeWingetManifests(dir, { version: "0.2.0", sha256 });
  const second = writeWingetManifests(dir, { version: "0.2.0", sha256 });
  assert.deepEqual(first, second);
  for (const [kind, name] of Object.entries(WINGET_FILES)) {
    assert.equal(first[kind], join(dir, name));
    assert.ok(readFileSync(first[kind], "utf8").includes(`PackageVersion: 0.2.0`));
  }
});

test("winget generator rejects malformed inputs", () => {
  assert.throws(() => wingetManifests({ version: "v0.2.0", sha256 }), /release version/);
  assert.throws(() => wingetManifests({ version: "0.2.0", sha256: "ABC" }), /SHA-256/);
  assert.throws(
    () => wingetManifests({ version: "0.2.0", sha256, installerUrl: "http://example.com/x.exe" }),
    /https/,
  );
});

test("default installer URL is version-pinned and public", () => {
  assert.equal(
    defaultInstallerUrl("0.2.0"),
    "https://pulsecode-one.vercel.app/api/download?platform=windows&version=0.2.0",
  );
});
