import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCommand } from "./agent-push-guard.mjs";

const denied = (c) => assert.ok(evaluateCommand(c), `expected deny: ${c}`);
const allowed = (c) => assert.equal(evaluateCommand(c), null, `expected allow: ${c}`);

test("blocks hook bypasses", () => {
  denied("git push --no-verify origin main");
  denied("git commit -m x --no-verify");
  denied("git add -A; git commit -m x; git push origin main --no-verify");
  denied("git -c core.hooksPath=/dev/null push");
  denied("git -ccore.hooksPath=/dev/null push");
  denied("git -c \"core.hooksPath=/dev/null\" push");
  denied("git commit -m x -n");
  denied("git config core.hooksPath .git/hooks");
});

test("blocks unsafe release publishing", () => {
  denied("gh release create v0.1.5 --generate-notes");
  denied("gh release create v0.1.5 --draft=false");
  denied("gh release create v0.1.5 --draft false");
  denied("gh release edit v0.1.5 --draft=false");
  denied("gh release edit v0.1.5 --draft false");
  denied("gh release edit v0.1.5 --latest");
});

test("allows normal and safe commands", () => {
  allowed("git push origin main");
  allowed("git push -n origin main");
  allowed("git commit -m 'fix'");
  allowed("gh release create v0.1.5 --draft --title x");
  allowed("gh release view v0.1.5");
  allowed("gh release upload v0.1.5 file.exe");
  allowed("node scripts/publish-release.mjs 0.1.5");
  allowed("git config --get core.hooksPath");
  allowed("git config core.autocrlf true");
});
