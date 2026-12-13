import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { KEYSTORE_PATH, ROOT, SECRETS, insideRepo } from "./android-release-key.mjs";

const dryRun = () => {
  const result = spawnSync(process.execPath, [join(ROOT, "scripts", "android-release-key.mjs"), "--dry-run"], {
    encoding: "utf8",
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
};

test("dry run names every upload secret and the keystore path", () => {
  const { status, out } = dryRun();
  assert.equal(status, 0);
  for (const name of SECRETS) {
    assert.match(out, new RegExp(`export ${name}=`));
    assert.match(out, new RegExp(`gh secret set ${name} `));
  }
  assert.ok(out.includes(KEYSTORE_PATH), `missing keystore path ${KEYSTORE_PATH}`);
  assert.ok(out.includes("RSA 2048"));
  assert.ok(out.includes("10000 days"));
});

test("dry run writes nothing into the repository", () => {
  const before = existsSync(join(ROOT, ".pulsecode"));
  const { status } = dryRun();
  assert.equal(status, 0);
  assert.equal(existsSync(join(ROOT, ".pulsecode")), before);
  assert.equal(existsSync(join(ROOT, "upload.jks")), false);
  assert.equal(insideRepo(join(ROOT, "upload.jks")), true);
  assert.equal(insideRepo(KEYSTORE_PATH), false);
});
