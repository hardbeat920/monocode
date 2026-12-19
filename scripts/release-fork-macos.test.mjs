import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FORK_CHANNEL,
  forkEndpoint,
  forkManifest,
  forkReleasesUrl,
  forkTag,
  forkVersion,
  parseArgs,
  renderHomebrewCask,
} from "./release-fork-macos.mjs";

test("forkVersion parses valid fork prerelease versions and rejects invalid ones", () => {
  assert.deepEqual(forkVersion("0.16.0-fork.3"), {
    version: "0.16.0-fork.3",
    base: "0.16.0",
    sequence: "3",
    tag: "fork-v0.16.0-3",
  });
  assert.equal(forkTag("0.16.0-fork.12"), "fork-v0.16.0-12");
  assert.throws(() => forkVersion("0.16.0"));
  assert.throws(() => forkVersion("0.16.0-preview.3"));
  assert.throws(() => forkVersion("0.16.0-fork.01"));
  assert.throws(() => forkVersion("0.16.0-fork.70000"));
});

test("forkManifest constructs a GitHub Releases native-fork manifest", () => {
  const manifest = forkManifest({
    version: "0.16.0-fork.3",
    repo: "bubb4rd/monocode",
    notes: "Signed auto-updater and Homebrew cask",
    artifacts: [
      {
        filename: "MonocodeNative_0.16.0-fork.3_aarch64.app.tar.gz",
        target: "darwin-aarch64-app",
        signature: "  dW50cnVzdGVkIGNvbW1lbnQ= \n",
      },
      {
        filename: "MonocodeNative_0.16.0-fork.3_aarch64.dmg",
        target: null,
      },
    ],
  });

  assert.equal(manifest.app_id, "dev.usemono.gpui");
  assert.equal(manifest.channel, FORK_CHANNEL);
  assert.equal(manifest.version, "0.16.0-fork.3");
  assert.equal(manifest.notes, "Signed auto-updater and Homebrew cask");
  assert.deepEqual(manifest.platforms, {
    "darwin-aarch64-app": {
      url: "https://github.com/bubb4rd/monocode/releases/download/fork-v0.16.0-3/MonocodeNative_0.16.0-fork.3_aarch64.app.tar.gz",
      signature: "dW50cnVzdGVkIGNvbW1lbnQ=",
    },
  });

  assert.throws(() =>
    forkManifest({
      version: "0.16.0-fork.3",
      artifacts: [
        {
          filename: "../escape.tar.gz",
          target: "darwin-aarch64-app",
          signature: "sig",
        },
      ],
    }),
  );
  assert.throws(() =>
    forkManifest({
      version: "0.16.0-fork.3",
      artifacts: [
        {
          filename: "MonocodeNative_0.16.0-fork.3_aarch64.app.tar.gz",
          target: "darwin-aarch64-app",
          signature: "",
        },
      ],
    }),
  );
});

test("renderHomebrewCask produces a valid arm64 cask with auto_updates and CLI binary", () => {
  const sha = "a".repeat(64);
  const cask = renderHomebrewCask({
    version: "0.16.0-fork.3",
    sha256: sha,
    repo: "bubb4rd/monocode",
  });
  assert.ok(cask.includes('cask "monocode-native" do'));
  assert.ok(cask.includes('version "0.16.0-fork.3"'));
  assert.ok(cask.includes(`sha256 "${sha}"`));
  assert.ok(cask.includes("auto_updates true"));
  assert.ok(cask.includes("depends_on arch: :arm64"));
  assert.ok(cask.includes('app "Monocode Native.app"'));
  assert.ok(
    cask.includes(
      'binary "#{appdir}/Monocode Native.app/Contents/Resources/bin/monocode", target: "monocode"',
    ),
  );
  assert.ok(cask.includes('uninstall quit: "dev.usemono.gpui"'));
  assert.throws(() =>
    renderHomebrewCask({ version: "0.16.0-fork.3", sha256: "not-a-sha" }),
  );
});

test("forkEndpoint, forkReleasesUrl, and parseArgs handle defaults and flags", () => {
  assert.equal(
    forkEndpoint(),
    "https://github.com/bubb4rd/monocode/releases/latest/download/latest.json",
  );
  assert.equal(forkReleasesUrl(), "https://github.com/bubb4rd/monocode/releases");
  const parsed = parseArgs([
    "--version",
    "0.16.0-fork.3",
    "--notary-profile",
    "monocode-notary",
    "--publish",
    "--publish-tap",
  ]);
  assert.equal(parsed.version, "0.16.0-fork.3");
  assert.equal(parsed.notaryProfile, "monocode-notary");
  assert.equal(parsed.publish, true);
  assert.equal(parsed.publishTap, true);
  assert.throws(() => parseArgs(["--unknown-flag"]));
});
