import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { packagePortable, portableFileName, portableReadme } from "./package-portable.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pulsecode-portable-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const release = join(root, "target", "release");
  mkdirSync(join(release, "companion-dist"), { recursive: true });
  writeFileSync(join(release, "PulseCode.exe"), Buffer.from("MZ-app"));
  writeFileSync(join(release, "pulsecode-daemon.exe"), Buffer.from("MZ-daemon"));
  writeFileSync(join(release, "pulsecode-cli.exe"), Buffer.from("MZ-cli"));
  writeFileSync(join(release, "companion-dist", "index.html"), "<h1>companion</h1>");
  writeFileSync(join(root, "LICENSE"), "license");
  return { root, release };
}

test("portable ZIP includes app, daemon, companion and readme", (t) => {
  const { root } = fixture(t);
  const result = packagePortable({ root, version: "0.2.0" });
  assert.equal(result.path, join(root, "target", "release", "bundle", "nsis", portableFileName("0.2.0")));
  const names = spawnSync("tar", ["-tf", result.path], { encoding: "utf8" }).stdout.trim().split(/\r?\n/).sort();
  assert.deepEqual(names, [
    "LICENSE",
    "PulseCode.exe",
    "README-portable.txt",
    "bin/pulsecode-cli.exe",
    "bin/pulsecode.cmd",
    "companion-dist/index.html",
    "pulsecode-daemon.exe",
  ]);
  const readme = spawnSync("tar", ["-xOf", result.path, "README-portable.txt"], {
    encoding: "utf8",
  }).stdout;
  assert.match(readme, /PulseCode 0\.2\.0/);
  assert.match(readme, /%APPDATA%\\com\.pulsecode\.desktop/);
  assert.match(readme, /not Authenticode-signed/);
});

test("portable packaging rejects a missing app or companion bundle", (t) => {
  const { root, release } = fixture(t);
  rmSync(join(release, "PulseCode.exe"));
  assert.throws(() => packagePortable({ root, version: "0.2.0" }), /portable app not found/);
  writeFileSync(join(release, "PulseCode.exe"), "MZ");
  rmSync(join(release, "companion-dist", "index.html"));
  assert.throws(() => packagePortable({ root, version: "0.2.0" }), /web companion bundle not found/);
});

test("portable readme states data and signing behavior", () => {
  const text = portableReadme("1.2.3");
  assert.match(text, /%LOCALAPPDATA%\\com\.pulsecode\.desktop/);
  assert.match(text, /not updated in place/);
  assert.match(text, /bin\\pulsecode-cli\.exe/);
  assert.match(text, /bin\\pulsecode\.cmd/);
  assert.doesNotMatch(text, /github\.com|xenonesis/i);
});
