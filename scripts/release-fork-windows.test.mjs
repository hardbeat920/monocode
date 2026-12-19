import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  FORK_CHANNEL,
  extractExistingForkRelease,
  forkManifest,
  forkVersionFromTag,
  minisignEnv,
} from "./fork-release-common.mjs";
import { nativePackageVersion, packageNative } from "./package-native.mjs";
import { parseArgs } from "./release-fork-windows.mjs";

test("forkVersionFromTag and nativePackageVersion handle fork versions and Windows version quads", () => {
  assert.deepEqual(forkVersionFromTag("fork-v0.16.0-10"), {
    version: "0.16.0-fork.10",
    base: "0.16.0",
    sequence: "10",
    tag: "fork-v0.16.0-10",
  });
  assert.throws(() => forkVersionFromTag("v0.16.0"));
  assert.throws(() => forkVersionFromTag("native-v0.16.0-preview.1"));

  assert.deepEqual(nativePackageVersion("0.16.0-fork.10"), {
    version: "0.16.0-fork.10",
    base: "0.16.0",
    channelKind: "fork",
    sequence: "10",
    windows: "0.16.0.10",
  });
  assert.equal(nativePackageVersion("0.16.0-preview.2").windows, "0.16.0.2");
  assert.throws(() => nativePackageVersion("0.16.0"));
  assert.throws(() => nativePackageVersion("0.16.0-fork.65536"));
});

test("forkManifest merges Windows and macOS targets cleanly without overwriting sibling OS entries", () => {
  const macManifest = forkManifest({
    version: "0.16.0-fork.10",
    repo: "bubb4rd/monocode",
    notes: "Fork release 10",
    artifacts: [
      {
        filename: "MonocodeNative_0.16.0-fork.10_aarch64.app.tar.gz",
        target: "darwin-aarch64-app",
        signature: "mac-sig",
      },
    ],
  });
  const macEnvelope = Buffer.from(
    JSON.stringify({
      payload: Buffer.from(JSON.stringify(macManifest)).toString("base64"),
      signature: "envelope-sig",
    }),
  );

  const extractedSame = extractExistingForkRelease(macEnvelope, {
    version: "0.16.0-fork.10",
  });
  assert.equal(extractedSame.notes, "Fork release 10");
  assert.deepEqual(Object.keys(extractedSame.platforms), ["darwin-aarch64-app"]);

  // A feed from an older version must never be merged into a newer release.
  const extractedOld = extractExistingForkRelease(macEnvelope, {
    version: "0.16.0-fork.11",
  });
  assert.deepEqual(extractedOld, { platforms: {}, notes: "" });

  const merged = forkManifest({
    version: "0.16.0-fork.10",
    repo: "bubb4rd/monocode",
    notes: extractedSame.notes,
    existingPlatforms: extractedSame.platforms,
    artifacts: [
      {
        filename: "MonocodeNative_0.16.0-fork.10_x64-setup.exe",
        target: "windows-x86_64-nsis",
        signature: "  win-sig \n",
      },
    ],
  });

  assert.equal(merged.app_id, "dev.usemono.gpui");
  assert.equal(merged.channel, FORK_CHANNEL);
  assert.equal(merged.version, "0.16.0-fork.10");
  assert.deepEqual(Object.keys(merged.platforms), [
    "darwin-aarch64-app",
    "windows-x86_64-nsis",
  ]);
  assert.deepEqual(merged.platforms["windows-x86_64-nsis"], {
    url: "https://github.com/bubb4rd/monocode/releases/download/fork-v0.16.0-10/MonocodeNative_0.16.0-fork.10_x64-setup.exe",
    signature: "win-sig",
  });
  assert.equal(
    merged.platforms["darwin-aarch64-app"].signature,
    "mac-sig",
  );
});

test("release-fork-windows parseArgs handles version, tag, merge, and publish flags", () => {
  const parsed = parseArgs([
    "--tag",
    "fork-v0.16.0-10",
    "--repo",
    "bubb4rd/monocode",
    "--merge-release",
    "--publish",
    "--skip-build",
  ]);
  assert.equal(parsed.tag, "fork-v0.16.0-10");
  assert.equal(parsed.repo, "bubb4rd/monocode");
  assert.equal(parsed.mergeRelease, true);
  assert.equal(parsed.publish, true);
  assert.equal(parsed.skipBuild, true);
  assert.throws(() => parseArgs(["--unknown-flag"]));
});

test("minisignEnv defaults TAURI_SIGNING_PRIVATE_KEY_PASSWORD to empty string and preserves explicit passwords", () => {
  const defaulted = minisignEnv({ PATH: "/usr/bin" });
  assert.equal(defaulted.CI, "true");
  assert.equal(defaulted.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, "");

  const explicit = minisignEnv({
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "secret",
  });
  assert.equal(explicit.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, "secret");
});

test(
  "packageNative packages unsigned Windows fork NSIS installers with CLI shims and native-install.json",
  { skip: process.platform === "win32" },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "monocode-win-pkg-"));
    t.after(() => rm(directory, { recursive: true, force: true }));

    const binary = join(directory, "monocode-gpui.exe");
    await writeFile(
      binary,
      "#!/bin/sh\nprintf 'Monocode Native 0.16.0-fork.10\\n'\n",
    );
    await chmod(binary, 0o755);

    const fakeMakensis = join(directory, "makensis");
    const capturedNsi = join(directory, "captured.nsi");
    await writeFile(
      fakeMakensis,
      `#!/usr/bin/env node
const fs = require('node:fs');
const nsiPath = process.argv[2];
const content = fs.readFileSync(nsiPath, 'utf8');
fs.writeFileSync(${JSON.stringify(capturedNsi)}, content);
const outMatch = content.match(/^OutFile "([^"]+)"/m);
if (!outMatch) process.exit(2);
fs.writeFileSync(outMatch[1], 'fake-nsis-installer');
`,
    );
    await chmod(fakeMakensis, 0o755);

    const prevMakensis = process.env.MAKENSIS;
    const prevSignCmd = process.env.WINDOWS_SIGN_COMMAND;
    process.env.MAKENSIS = fakeMakensis;
    delete process.env.WINDOWS_SIGN_COMMAND;
    t.after(() => {
      if (prevMakensis === undefined) delete process.env.MAKENSIS;
      else process.env.MAKENSIS = prevMakensis;
      if (prevSignCmd === undefined) delete process.env.WINDOWS_SIGN_COMMAND;
      else process.env.WINDOWS_SIGN_COMMAND = prevSignCmd;
    });

    const out = join(directory, "out");
    const artifacts = await packageNative({
      kind: "windows",
      binary,
      out,
      version: "0.16.0-fork.10",
      arch: "x86_64",
    });

    assert.deepEqual(artifacts, [
      {
        filename: "MonocodeNative_0.16.0-fork.10_x64-setup.exe",
        target: "windows-x86_64-nsis",
      },
    ]);

    const stage = join(out, "work", "windows");
    const marker = JSON.parse(
      await readFile(join(stage, "native-install.json"), "utf8"),
    );
    assert.deepEqual(marker, { app_id: "dev.usemono.gpui", kind: "nsis" });

    const cmdShim = await readFile(join(stage, "bin", "monocode.cmd"), "utf8");
    assert.ok(cmdShim.includes("monocode-gpui.exe"));
    const shShim = await readFile(join(stage, "bin", "monocode"), "utf8");
    assert.ok(shShim.includes("monocode-gpui.exe"));
    const pathHelper = await readFile(
      join(stage, "bin", "manage-path.ps1"),
      "utf8",
    );
    assert.ok(pathHelper.includes("DoNotExpandEnvironmentNames"));

    const nsi = await readFile(capturedNsi, "utf8");
    assert.ok(nsi.includes('VIProductVersion "0.16.0.10"'));
    assert.ok(nsi.includes('VIAddVersionKey "FileVersion" "0.16.0-fork.10"'));
  },
);
