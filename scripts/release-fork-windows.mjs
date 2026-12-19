#!/usr/bin/env node
// Build, package (NSIS, unsigned Authenticode unless WINDOWS_SIGN_COMMAND is set),
// Minisign-sign, verify, and optionally publish a Windows x64 fork release of
// Monocode Native, merging `windows-x86_64-nsis` into the release's `latest.json`.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_KEY_PATH,
  DEFAULT_REPO,
  FORK_CHANNEL,
  REPO_ROOT,
  extractExistingForkRelease,
  fetchReleaseBody,
  fetchReleaseLatestJson,
  forkEndpoint,
  forkManifest,
  forkReleasesUrl,
  forkVersion,
  forkVersionFromTag,
  pathExists,
  publishGitHubRelease,
  runCommand,
  signForkLatestJson,
  signMinisignFile,
} from "./fork-release-common.mjs";
import { packageNative } from "./package-native.mjs";

export function parseArgs(argv) {
  const options = {
    version: null,
    tag: null,
    keyPath: process.env.MONOCODE_FORK_UPDATER_KEY || DEFAULT_KEY_PATH,
    pubkeyPath: null,
    pubkey:
      process.env.FORK_UPDATER_PUBKEY ||
      process.env.TAURI_UPDATER_PUBKEY ||
      null,
    privateKeyEnv:
      process.env.FORK_UPDATER_PRIVATE_KEY ||
      process.env.TAURI_SIGNING_PRIVATE_KEY ||
      null,
    privateKeyPassword:
      process.env.FORK_UPDATER_PRIVATE_KEY_PASSWORD ||
      process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ||
      null,
    repo: DEFAULT_REPO,
    out: null,
    binary: null,
    notesFile: null,
    skipBuild: false,
    skipSign: false,
    mergeRelease: null,
    publish: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      return argv[++i];
    };
    switch (arg) {
      case "--version":
        options.version = next();
        break;
      case "--tag":
        options.tag = next();
        break;
      case "--key-path":
        options.keyPath = resolve(next());
        break;
      case "--pubkey-path":
        options.pubkeyPath = resolve(next());
        break;
      case "--pubkey":
        options.pubkey = next();
        break;
      case "--repo":
        options.repo = next();
        break;
      case "--out":
        options.out = resolve(next());
        break;
      case "--binary":
        options.binary = resolve(next());
        break;
      case "--notes-file":
        options.notesFile = resolve(next());
        break;
      case "--skip-build":
        options.skipBuild = true;
        break;
      case "--skip-sign":
        options.skipSign = true;
        break;
      case "--merge-release":
        options.mergeRelease = true;
        break;
      case "--no-merge-release":
        options.mergeRelease = false;
        break;
      case "--publish":
        options.publish = true;
        break;
      case "-h":
      case "--help":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  options.pubkeyPath = options.pubkeyPath || `${options.keyPath}.pub`;
  return options;
}

function usage() {
  return `Usage: npm run fork:release:win -- [options]

Build, package (unsigned NSIS installer unless WINDOWS_SIGN_COMMAND is set),
Minisign-sign, verify, and optionally publish a Windows x64 fork release of
Monocode Native (merging windows-x86_64-nsis into GitHub Releases latest.json).

Options:
  --version <X.Y.Z-fork.N>    Release version (e.g. 0.16.0-fork.10)
  --tag <fork-vX.Y.Z-N>       Derive release version from a fork release tag
  --key-path <path>           Minisign private key path (or set FORK_UPDATER_PRIVATE_KEY)
  --pubkey-path <path>        Minisign public key path (or set FORK_UPDATER_PUBKEY)
  --pubkey <value>            Minisign public key string
  --notes-file <path>         Markdown release notes file
  --binary <path>             Prebuilt monocode-gpui.exe path (implies --skip-build)
  --skip-build                Reuse existing release/monocode-gpui.exe binary
  --skip-sign                 Package NSIS installer without Minisign feed signing
  --merge-release             Merge existing latest.json platforms from the release tag
  --no-merge-release          Do not fetch/merge existing latest.json from GitHub
  --out <dir>                 Output directory (default: dist/fork-release/<version>)
  --repo <owner/name>         GitHub release repo (default: ${DEFAULT_REPO})
  --publish                   Upload installer, signature, and merged latest.json to GitHub Release
  -h, --help                  Show this help message
`;
}

async function resolveSigningMaterial(options) {
  let pubkey = options.pubkey?.trim() || null;
  if (!pubkey && (await pathExists(options.pubkeyPath))) {
    pubkey = (await readFile(options.pubkeyPath, "utf8")).trim();
  }
  const hasPrivateEnv = Boolean(options.privateKeyEnv?.trim());
  const hasPrivateFile = !hasPrivateEnv && (await pathExists(options.keyPath));
  return {
    pubkey,
    keyPath: hasPrivateFile ? options.keyPath : null,
    hasPrivateKey: hasPrivateEnv || hasPrivateFile,
    signEnv: {
      ...process.env,
      ...(hasPrivateEnv
        ? { TAURI_SIGNING_PRIVATE_KEY: options.privateKeyEnv.trim() }
        : {}),
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: options.privateKeyPassword ?? "",
    },
  };
}

export async function runWindowsRelease(options) {
  if (options.help) {
    console.log(usage());
    return;
  }
  if (process.platform !== "win32") {
    throw new Error("scripts/release-fork-windows.mjs must be run on Windows");
  }
  const parsedVersion = options.version
    ? forkVersion(options.version)
    : options.tag
      ? forkVersionFromTag(options.tag)
      : null;
  if (!parsedVersion) {
    throw new Error(
      "Missing --version (e.g. --version 0.16.0-fork.10) or --tag (e.g. --tag fork-v0.16.0-10)",
    );
  }
  const { version, tag } = parsedVersion;
  if (options.publish && options.skipSign) {
    throw new Error("Refusing to --publish with --skip-sign");
  }

  const signing = await resolveSigningMaterial(options);
  if (!options.skipSign && (!signing.pubkey || !signing.hasPrivateKey)) {
    throw new Error(
      "Missing Minisign updater keypair. Set FORK_UPDATER_PUBKEY + FORK_UPDATER_PRIVATE_KEY (or pass --key-path / --pubkey-path), or use --skip-sign to package an unsigned local artifact.",
    );
  }

  const shouldMerge = options.mergeRelease ?? options.publish;
  let notes = options.notesFile
    ? (await readFile(options.notesFile, "utf8")).trim()
    : "";
  if (!notes && shouldMerge) {
    const existingFeed = await fetchReleaseLatestJson({
      tag,
      repo: options.repo,
    });
    if (existingFeed) {
      const existing = extractExistingForkRelease(existingFeed, { version });
      if (existing.notes) {
        notes = existing.notes.trim();
      }
    }
    if (!notes) {
      notes = fetchReleaseBody({ tag, repo: options.repo });
    }
  }
  const gitSha = runCommand("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).stdout.trim();
  const gitShortSha = gitSha.slice(0, 8);
  const endpoint = forkEndpoint(options.repo);
  const releasesUrl = forkReleasesUrl(options.repo);
  const targetDir = resolve(
    REPO_ROOT,
    process.env.CARGO_TARGET_DIR || "crates/monocode-gpui/target",
  );
  const binary =
    options.binary || join(targetDir, "release", "monocode-gpui.exe");

  const buildEnv = { ...process.env };
  delete buildEnv.MONOCODE_NATIVE_REPO_ROOT;
  delete buildEnv.MONOCODE_NATIVE_GIT_REMOTE;
  delete buildEnv.MONOCODE_NATIVE_GIT_BRANCH;
  buildEnv.MONOCODE_NATIVE_VERSION = version;
  buildEnv.MONOCODE_NATIVE_GIT_SHA = gitSha;
  buildEnv.MONOCODE_NATIVE_GIT_SHORT_SHA = gitShortSha;
  buildEnv.MONOCODE_NATIVE_UPDATER_CHANNEL = FORK_CHANNEL;
  buildEnv.MONOCODE_NATIVE_RELEASES_URL = releasesUrl;
  if (signing.pubkey) {
    buildEnv.MONOCODE_NATIVE_UPDATER_ENDPOINT = endpoint;
    buildEnv.MONOCODE_NATIVE_UPDATER_PUBKEY = signing.pubkey;
  } else {
    delete buildEnv.MONOCODE_NATIVE_UPDATER_ENDPOINT;
    delete buildEnv.MONOCODE_NATIVE_UPDATER_PUBKEY;
  }
  if (!buildEnv.RUSTFLAGS?.trim()) {
    buildEnv.RUSTFLAGS = "-C target-feature=+crt-static";
  }
  if (notes) {
    buildEnv.MONOCODE_NATIVE_RELEASE_NOTES = notes;
  } else {
    delete buildEnv.MONOCODE_NATIVE_RELEASE_NOTES;
  }

  if (!options.skipBuild && !options.binary) {
    console.log(
      `\n[1/5] Building Monocode Native ${version} (${gitShortSha}) for Windows x64...`,
    );
    runCommand(
      "cargo",
      [
        "build",
        "--manifest-path",
        "crates/monocode-gpui/Cargo.toml",
        "--locked",
        "-p",
        "monocode-gpui",
        "--release",
      ],
      { env: buildEnv },
    );
  }

  const out = options.out || join(REPO_ROOT, "dist", "fork-release", version);
  const work = join(out, "work");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });

  console.log(`\n[2/5] Packaging Windows NSIS installer...`);
  const packaged = await packageNative({
    kind: "windows",
    binary,
    out,
    version,
    arch: "x86_64",
  });
  const installerRecord = packaged.find(
    (entry) => entry.target === "windows-x86_64-nsis",
  );
  if (!installerRecord) {
    throw new Error("Expected windows-x86_64-nsis artifact from packageNative");
  }
  const installerPath = join(out, installerRecord.filename);

  if (options.skipSign) {
    console.log(`\n[3/5] Skipping Minisign feed signing (--skip-sign)...`);
    console.log(`\nRelease artifact ready in ${out}:`);
    console.log(`  - ${basename(installerPath)}`);
    return;
  }

  console.log(
    `\n[3/5] Signing Windows installer and latest.json with Minisign...`,
  );
  signMinisignFile(installerPath, {
    keyPath: signing.keyPath,
    env: signing.signEnv,
  });
  const installerSig = (await readFile(`${installerPath}.sig`, "utf8")).trim();

  let existingPlatforms = {};
  let mergedNotes = notes;
  if (shouldMerge) {
    const existingFeed = await fetchReleaseLatestJson({
      tag,
      repo: options.repo,
    });
    if (existingFeed) {
      const existing = extractExistingForkRelease(existingFeed, { version });
      existingPlatforms = existing.platforms;
      if (!mergedNotes && existing.notes) {
        mergedNotes = existing.notes;
      }
      const preserved = Object.keys(existingPlatforms).filter(
        (t) => t !== "windows-x86_64-nsis",
      );
      if (preserved.length > 0) {
        console.log(
          `  Preserving existing release targets in latest.json: ${preserved.join(", ")}`,
        );
      }
    }
  }

  const manifest = forkManifest({
    version,
    repo: options.repo,
    artifacts: [
      {
        filename: installerRecord.filename,
        target: "windows-x86_64-nsis",
        signature: installerSig,
      },
    ],
    notes: mergedNotes,
    existingPlatforms,
  });

  const latestPath = join(out, "latest.json");
  await signForkLatestJson({
    manifest,
    workDir: work,
    outPath: latestPath,
    keyPath: signing.keyPath,
    env: signing.signEnv,
  });

  console.log(
    `\n[4/5] Verifying signed feed and installer with monocode-core client verifier...`,
  );
  runCommand(
    "cargo",
    [
      "run",
      "--manifest-path",
      "crates/monocode-gpui/Cargo.toml",
      "--locked",
      "-p",
      "monocode-core",
      "--example",
      "verify_native_update",
      "--profile",
      "native-dev",
      "--",
      out,
    ],
    {
      env: {
        ...process.env,
        TAURI_UPDATER_PUBKEY: signing.pubkey,
        MONOCODE_NATIVE_VERSION: version,
        MONOCODE_NATIVE_UPDATER_CHANNEL: FORK_CHANNEL,
        MONOCODE_NATIVE_EXPECTED_TARGETS: "1",
      },
    },
  );

  const releaseFiles = [installerPath, `${installerPath}.sig`, latestPath];
  if (options.publish) {
    console.log(`\n[5/5] Publishing Windows assets to GitHub Release ${tag}...`);
    publishGitHubRelease({
      version,
      tag,
      repo: options.repo,
      files: releaseFiles,
      notesFile: options.notesFile,
    });
  } else {
    console.log(`\n[5/5] Skipping GitHub Release upload (pass --publish to upload).`);
  }

  console.log(`\nRelease artifacts ready in ${out}:`);
  for (const file of releaseFiles) {
    console.log(`  - ${basename(file)}`);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await runWindowsRelease(parseArgs(process.argv.slice(2)));
}
