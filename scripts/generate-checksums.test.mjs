import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CHECKSUM_FILE, sha256File, writeChecksums } from "./generate-checksums.mjs";

test("checksums are sorted, LF-only, and exclude the checksum file", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pulsecode-checksums-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "b.exe"), "b");
  writeFileSync(join(dir, "a.apk"), "a");

  writeChecksums(dir);
  const text = readFileSync(join(dir, CHECKSUM_FILE), "utf8");
  assert.ok(!text.includes("\r"), "checksums must use LF endings");
  assert.ok(!text.includes(CHECKSUM_FILE), "checksums must not include themselves");

  const lines = text.trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^[0-9a-f]{64}  a\.apk$/);
  assert.match(lines[1], /^[0-9a-f]{64}  b\.exe$/);
  assert.equal(lines[0].slice(0, 64), createHash("sha256").update("a").digest("hex"));
  assert.equal(lines[1].slice(0, 64), sha256File(join(dir, "b.exe")));
});

test("checksums refuse an empty directory", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pulsecode-checksums-empty-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => writeChecksums(dir), /no release files/);
});
