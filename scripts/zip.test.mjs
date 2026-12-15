import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createZip, writeZip } from "./zip.mjs";

function tar(args) {
  const result = spawnSync("tar", args, { encoding: "utf8" });
  assert.equal(result.error, undefined, "tar must be available");
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("zip writes nested files that tar can read back", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pulsecode-zip-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zip = join(dir, "portable.zip");
  writeZip(zip, [
    { name: "README.txt", data: "hello\n" },
    { name: "companion-dist/index.html", data: "<h1>companion</h1>\n" },
    { name: "PulseCode.exe", data: Buffer.from([0x4d, 0x5a, 0x00, 0x01]) },
  ]);

  assert.deepEqual(
    tar(["-tf", zip]).trim().split(/\r?\n/).sort(),
    ["PulseCode.exe", "README.txt", "companion-dist/index.html"],
  );
  assert.equal(tar(["-xOf", zip, "README.txt"]), "hello\n");
  assert.equal(tar(["-xOf", zip, "companion-dist/index.html"]), "<h1>companion</h1>\n");
});

test("zip output is deterministic", () => {
  const entries = [
    { name: "b.txt", data: "b" },
    { name: "a.txt", data: "a" },
  ];
  assert.deepEqual(createZip(entries), createZip(entries));
});

test("zip rejects duplicate, absolute and parent paths", () => {
  assert.throws(() => createZip([{ name: "a", data: "" }, { name: "a", data: "" }]), /duplicate/);
  assert.throws(() => createZip([{ name: "/a", data: "" }]), /relative/);
  assert.throws(() => createZip([{ name: "../a", data: "" }]), /parent/);
});

test("zip keeps binary bytes intact", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pulsecode-zip-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zip = join(dir, "binary.zip");
  const bytes = Buffer.from(Array.from({ length: 2048 }, (_, index) => index % 251));
  writeZip(zip, [{ name: "app.bin", data: bytes }]);
  const extracted = spawnSync("tar", ["-xOf", zip, "app.bin"], { encoding: "buffer" });
  assert.equal(extracted.status, 0);
  assert.deepEqual(extracted.stdout, bytes);
  assert.equal(readFileSync(zip).subarray(0, 4).toString("hex"), "504b0304");
});
