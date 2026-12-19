#!/usr/bin/env node
// Safe publish: verify locally -> draft release -> upload assets -> verify remote -> publish.
//   node scripts/publish-release.mjs X.Y.Z
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import { writeChecksums } from "./generate-checksums.mjs";
import { writeSbom } from "./generate-sbom.mjs";
import { sha256File, writeWingetManifests } from "./generate-winget-manifest.mjs";
import { artifactPaths, releaseNotesFor, REPO, ROOT, verifyRelease } from "./push-gate.mjs";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("usage: node scripts/publish-release.mjs X.Y.Z");
  process.exit(1);
}
const tag = `v${version}`;

function gh(args, { allowFail = false } = {}) {
  const r = spawnSync("gh", args, { cwd: ROOT, encoding: "utf8" });
  if (r.status !== 0 && !allowFail) {
    const detail = r.error?.message || r.stderr || "unknown error";
    console.error(`gh ${args.join(" ")} failed:\n${detail}`);
    process.exit(1);
  }
  return r;
}

function sanitizedReleaseNotes(v) {
  const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").replace(/^\uFEFF/, "");
  const notes = releaseNotesFor(changelog, v);
  return (notes ? notes.replace(/\r\n/g, "\n").trim() : "") || `PulseCode ${tag} release`;
}

const notes = sanitizedReleaseNotes(version);

const p = artifactPaths(version);
const errors = verifyRelease(version, { requireClean: false });
if (errors.length) {
  console.error("publish-release: BLOCKED\n" + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}

writeSbom(p.dir, version, ROOT);
const wingetPaths = writeWingetManifests(p.dir, {
  version,
  sha256: sha256File(p.exe),
});
const checksumTargets = [p.exe, p.sig, p.apk, p.latest, p.sbom, ...Object.values(wingetPaths)];
if (existsSync(p.portable)) checksumTargets.push(p.portable);
if (existsSync(p.cli)) checksumTargets.push(p.cli);
writeChecksums(
  p.dir,
  checksumTargets.map((file) => basename(file)),
);

const files = [p.exe, p.sig, p.apk, p.latest, p.checksums, p.sbom, ...Object.values(wingetPaths)];
if (existsSync(p.portable)) files.push(p.portable);
if (existsSync(p.cli)) files.push(p.cli);
const hostPkgDir = join(ROOT, "build", "host-packages");
if (existsSync(hostPkgDir)) {
  for (const name of readdirSync(hostPkgDir)) {
    if (/\.(zip|tar\.gz|sha256)$/.test(name)) files.push(join(hostPkgDir, name));
  }
}

const existing = gh(["release", "view", tag, "--repo", REPO, "--json", "isDraft"], { allowFail: true });
if (existing.status !== 0) {
  gh([
    "release",
    "create",
    tag,
    "--repo",
    REPO,
    "--draft",
    "--title",
    `PulseCode ${tag}`,
    "--notes",
    notes,
  ]);
} else {
  const meta = JSON.parse(existing.stdout);
  if (meta.isDraft === false) {
    console.error(`publish-release: release ${tag} is already published; refusing to overwrite.`);
    process.exit(1);
  }
  // A draft may predate the current changelog entry; keep its notes in step.
  gh(["release", "edit", tag, "--repo", REPO, "--notes", notes]);
}
gh(["release", "upload", tag, ...files, "--repo", REPO, "--clobber"]);

const view = JSON.parse(gh(["release", "view", tag, "--repo", REPO, "--json", "assets"]).stdout);
const remoteByName = new Map(view.assets.map((a) => [a.name, a.size]));
const expected = [
  [`PulseCode_${version}_x64-setup.exe`, statSync(p.exe).size],
  [`PulseCode_${version}_x64-setup.exe.sig`, statSync(p.sig).size],
  [`PulseCode-${version}-android.apk`, statSync(p.apk).size],
  ["latest.json", statSync(p.latest).size],
  ["SHA256SUMS", statSync(p.checksums).size],
  [`pulsecode-${version}.cdx.json`, statSync(p.sbom).size],
];
if (existsSync(p.portable)) expected.push([basename(p.portable), statSync(p.portable).size]);
if (existsSync(p.cli)) expected.push([basename(p.cli), statSync(p.cli).size]);
for (const path of Object.values(wingetPaths)) expected.push([basename(path), statSync(path).size]);
const problems = [];
for (const [name, localSize] of expected) {
  const remoteSize = remoteByName.get(name);
  if (remoteSize === undefined) problems.push(`missing ${name}`);
  else if (remoteSize !== localSize) problems.push(`size mismatch for ${name}: ${remoteSize} != ${localSize}`);
}
if (problems.length) {
  console.error(`publish-release: remote draft asset check failed: ${problems.join(", ")}`);
  process.exit(1);
}

gh(["release", "edit", tag, "--repo", REPO, "--draft=false", "--latest"]);
const feedRes = await fetch(`https://github.com/${REPO}/releases/latest/download/latest.json`, {
  headers: { Accept: "application/json", "User-Agent": "PulseCode-Release" },
});
if (!feedRes.ok) {
  console.error(`publish-release: post-publish feed returned HTTP ${feedRes.status}`);
  process.exit(1);
}
const feedJson = JSON.parse((await feedRes.text()).replace(/^\uFEFF/, ""));
if (feedJson.version !== version) {
  console.error(`publish-release: post-publish latest.json version '${feedJson.version}' != '${version}'`);
  process.exit(1);
}
console.error(`publish-release: ${tag} published`);
