import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateSbom, writeSbom } from "./generate-sbom.mjs";

function fixtureRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "pulsecode-sbom-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "mobile"));
  writeFileSync(
    join(root, "package-lock.json"),
    JSON.stringify({
      packages: {
        "": { name: "pulsecode-desktop", version: "0.2.0" },
        "node_modules/left-pad": { version: "1.3.0" },
        "node_modules/@scope/pkg": { version: "2.0.0" },
        "node_modules/link-only": { link: true },
      },
    }),
  );
  writeFileSync(
    join(root, "mobile", "package-lock.json"),
    JSON.stringify({ packages: { "node_modules/mobile-lib": { version: "3.1.4" } } }),
  );
  writeFileSync(
    join(root, "Cargo.lock"),
    [
      'version = 4',
      '[[package]]',
      'name = "serde"',
      'version = "1.0.0"',
      '[[package]]',
      'name = "pulsecode-core"',
      'version = "0.2.0"',
    ].join("\n"),
  );
  return root;
}

test("SBOM includes npm, mobile npm, and cargo components", (t) => {
  const root = fixtureRoot(t);
  const sbom = generateSbom({ root, version: "0.2.0" });
  assert.equal(sbom.bomFormat, "CycloneDX");
  assert.equal(sbom.specVersion, "1.5");
  assert.equal(sbom.metadata.component.version, "0.2.0");

  const purls = sbom.components.map((component) => component.purl);
  assert.ok(purls.includes("pkg:npm/left-pad@1.3.0"));
  assert.ok(purls.includes("pkg:npm/%40scope/pkg@2.0.0"));
  assert.ok(purls.includes("pkg:npm/mobile-lib@3.1.4"));
  assert.ok(purls.includes("pkg:cargo/serde@1.0.0"));
  assert.equal(new Set(purls).size, purls.length, "components must be deduplicated");
});

test("SBOM writes a parseable file", (t) => {
  const root = fixtureRoot(t);
  const out = join(root, "out");
  const path = writeSbom(out, "0.2.0", root);
  assert.equal(path, join(out, "pulsecode-0.2.0.cdx.json"));
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(parsed.bomFormat, "CycloneDX");
  assert.ok(parsed.components.length >= 4);
});

test("SBOM refuses to run without lockfiles", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pulsecode-sbom-empty-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => generateSbom({ root, version: "0.2.0" }), /missing lockfile/);
});
