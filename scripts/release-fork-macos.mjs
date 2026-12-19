#!/usr/bin/env node
// Build, Developer ID sign, notarize, Minisign-sign, verify, and optionally publish
// a macOS Apple Silicon fork release of Monocode Native + its Homebrew Cask.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_KEY_PATH,
  DEFAULT_REPO,
  DEFAULT_TAP_REPO,
  FORK_CHANNEL,
  REPO_PATTERN,
  extractExistingForkRelease,
  fetchReleaseLatestJson,
  forkEndpoint,
  forkManifest,
  forkReleasesUrl,
  forkTag,
  forkVersion,
  publishGitHubRelease,
  signForkLatestJson,
} from "./fork-release-common.mjs";
import { runStapler } from "./package-native.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
export {
  DEFAULT_KEY_PATH,
  DEFAULT_REPO,
  DEFAULT_TAP_REPO,
  FORK_CHANNEL,
  forkEndpoint,
  forkManifest,
  forkReleasesUrl,
  forkTag,
  forkVersion,
};

export function renderHomebrewCask({
  version,
  sha256,
  repo = DEFAULT_REPO,
}) {
  forkVersion(version);
  if (!REPO_PATTERN.test(repo)) {
    throw new Error(`Invalid GitHub repository slug: ${repo}`);
  }
  if (!/^[0-9a-f]{64}$/.test(String(sha256 ?? ""))) {
    throw new Error(
      `Expected a 64-character lowercase hex SHA-256 digest, got: ${sha256 ?? "(missing)"}`,
    );
  }
  return `# Homebrew Cask for Monocode Native (${repo} fork).
#
# Managed by \`scripts/release-fork-macos.mjs\`. Publish to \`bubb4rd/homebrew-tap\`
# under \`Casks/monocode-native.rb\`, after which users install with:
#
#   brew install --cask bubb4rd/tap/monocode-native
#
cask "monocode-native" do
  version "${version}"
  sha256 "${sha256}"

  url "https://github.com/${repo}/releases/download/fork-v#{version.sub("-fork.", "-")}/MonocodeNative_#{version}_aarch64.dmg"
  name "Monocode Native"
  desc "Native Rust + GPUI desktop app for coding agents"
  homepage "https://github.com/${repo}"

  livecheck do
    url :url
    regex(/^fork-v(\\d+(?:\\.\\d+)+)-(\\d+)$/i)
    strategy :github_latest do |json, regex|
      match = json["tag_name"]&.match(regex)
      next if match.blank?

      "#{match[1]}-fork.#{match[2]}"
    end
  end

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: ">= :sonoma"

  app "Monocode Native.app"
  binary "#{appdir}/Monocode Native.app/Contents/Resources/bin/monocode", target: "monocode"

  uninstall quit: "dev.usemono.gpui"

  zap trash: [
    "~/Library/Caches/dev.usemono.gpui",
    "~/Library/Preferences/dev.usemono.gpui.plist",
    "~/Library/Saved Application State/dev.usemono.gpui.savedState",
  ]
end
`;
}

export function parseArgs(argv) {
  const options = {
    version: null,
    initKey: false,
    forceKey: false,
    noPassword: false,
    keyPath: process.env.MONOCODE_FORK_UPDATER_KEY || DEFAULT_KEY_PATH,
    pubkeyPath: null,
    repo: DEFAULT_REPO,
    tapRepo: DEFAULT_TAP_REPO,
    out: null,
    notesFile: null,
    signingIdentity: process.env.APPLE_SIGNING_IDENTITY || null,
    notaryProfile: process.env.APPLE_NOTARY_PROFILE || null,
    skipNotarize: false,
    skipBuild: false,
    publish: false,
    publishTap: false,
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
      case "--init-key":
        options.initKey = true;
        break;
      case "--force":
        options.forceKey = true;
        break;
      case "--no-password":
        options.noPassword = true;
        break;
      case "--key-path":
        options.keyPath = resolve(next());
        break;
      case "--pubkey-path":
        options.pubkeyPath = resolve(next());
        break;
      case "--repo":
        options.repo = next();
        break;
      case "--tap-repo":
        options.tapRepo = next();
        break;
      case "--out":
        options.out = resolve(next());
        break;
      case "--notes-file":
        options.notesFile = resolve(next());
        break;
      case "--signing-identity":
        options.signingIdentity = next();
        break;
      case "--notary-profile":
        options.notaryProfile = next();
        break;
      case "--skip-notarize":
        options.skipNotarize = true;
        break;
      case "--skip-build":
        options.skipBuild = true;
        break;
      case "--publish":
        options.publish = true;
        break;
      case "--publish-tap":
        options.publishTap = true;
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
  return `Usage: npm run fork:release -- [options]

Build, sign, notarize, verify, and optionally publish a macOS Apple Silicon
fork release of Monocode Native (GitHub Releases auto-updater + Homebrew Cask).

Options:
  --init-key                  Generate a Minisign keypair at ~/.tauri/monocode-fork-updater.key(.pub)
  --no-password               With --init-key, generate an unencrypted key without prompting
  --force                     With --init-key, overwrite an existing keypair
  --version <X.Y.Z-fork.N>    Release version (e.g. 0.16.0-fork.3)
  --key-path <path>           Minisign private key path (default: ~/.tauri/monocode-fork-updater.key)
  --pubkey-path <path>        Minisign public key path (default: <key-path>.pub)
  --notes-file <path>         Markdown release notes file (embedded in app + latest.json + release)
  --signing-identity <id>     Developer ID Application identity (auto-detected if omitted)
  --notary-profile <name>     xcrun notarytool keychain profile (or set APPLE_NOTARY_PROFILE / APPLE_API_KEY*)
  --skip-notarize             Skip Apple notarization/stapling (local dry-run only)
  --skip-build                Reuse existing release/monocode-gpui binary
  --out <dir>                 Output directory (default: dist/fork-release/<version>)
  --repo <owner/name>         GitHub release repo (default: ${DEFAULT_REPO})
  --tap-repo <owner/name>     Homebrew tap repo (default: ${DEFAULT_TAP_REPO})
  --publish                   Upload artifacts to GitHub Release and mark as latest
  --publish-tap               Commit updated Casks/monocode-native.rb to the Homebrew tap repo
  -h, --help                  Show this help message
`;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(
      `${command} ${args.join(" ")} failed (exit ${result.status})`,
    );
    error.status = result.status;
    throw error;
  }
  return result;
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function logicalBytes(path) {
  const info = await lstat(path);
  if (!info.isDirectory()) return info.size;
  const children = await Promise.all(
    (await readdir(path)).map((name) => logicalBytes(join(path, name))),
  );
  return info.size + children.reduce((sum, size) => sum + size, 0);
}

async function sha256File(path) {
  const bytes = await readFile(path);
  return createHash("sha256").update(bytes).digest("hex");
}

function detectDeveloperId() {
  const result = spawnSync(
    "security",
    ["find-identity", "-v", "-p", "codesigning"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (result.error || result.status !== 0) return null;
  const match = result.stdout.match(/"(Developer ID Application:[^"]+)"/);
  return match ? match[1] : null;
}

async function initKeypair(options) {
  const keyExists = await exists(options.keyPath);
  if (keyExists && !options.forceKey) {
    throw new Error(
      `Signing key already exists at ${options.keyPath} (pass --force to overwrite)`,
    );
  }
  await mkdir(dirname(options.keyPath), { recursive: true });
  const args = [
    "node_modules/@tauri-apps/cli/tauri.js",
    "signer",
    "generate",
    "-w",
    options.keyPath,
  ];
  if (options.forceKey) args.push("--force");
  if (process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
    args.push("-p", process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, "--ci");
  } else if (options.noPassword || process.env.CI || !process.stdin.isTTY) {
    args.push("--ci");
  }
  run(process.execPath, args);
  await chmod(options.keyPath, 0o600);
  const pubkey = (await readFile(options.pubkeyPath, "utf8")).trim();
  console.log(`\nFork updater keypair ready:`);
  console.log(`  Private key: ${options.keyPath} (keep secret, never commit)`);
  console.log(`  Public key:  ${options.pubkeyPath}`);
  console.log(`  Pubkey value:\n${pubkey}\n`);
}

function signMinisign(file, keyPath) {
  const args = [
    "node_modules/@tauri-apps/cli/tauri.js",
    "signer",
    "sign",
    "-f",
    keyPath,
    file,
  ];
  if (process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
    args.push("-p", process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD);
  }
  run(process.execPath, args, {
    env: {
      ...process.env,
      CI: "true",
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
        process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
    },
  });
}

async function submitNotarization(file, stapleTarget, options) {
  const submitArgs = ["notarytool", "submit", file];
  if (options.notaryProfile) {
    submitArgs.push("--keychain-profile", options.notaryProfile);
  } else if (
    process.env.APPLE_API_KEY &&
    process.env.APPLE_API_KEY_PATH &&
    process.env.APPLE_API_ISSUER
  ) {
    submitArgs.push(
      "--key",
      process.env.APPLE_API_KEY_PATH,
      "--key-id",
      process.env.APPLE_API_KEY,
      "--issuer",
      process.env.APPLE_API_ISSUER,
    );
  } else {
    throw new Error(
      "Apple notarization credentials are required. Pass --notary-profile <profile> (or set APPLE_NOTARY_PROFILE / APPLE_API_KEY + APPLE_API_KEY_PATH + APPLE_API_ISSUER), or use --skip-notarize for a local dry run.",
    );
  }
  submitArgs.push("--wait", "--output-format", "json");
  const result = run("xcrun", submitArgs, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  const parsed = JSON.parse(result.stdout);
  if (parsed.status !== "Accepted") {
    throw new Error(
      `Apple did not accept ${basename(file)} for notarization: ${JSON.stringify(parsed)}`,
    );
  }
  if (stapleTarget) {
    await runStapler("staple", stapleTarget);
    await runStapler("validate", stapleTarget);
  }
}

function publishHomebrewTap({ version, tapRepo, caskContent }) {
  const path = "Casks/monocode-native.rb";
  const existing = spawnSync(
    "gh",
    ["api", `repos/${tapRepo}/contents/${path}`, "--jq", ".sha"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  const existingSha =
    existing.status === 0 ? existing.stdout.trim() || null : null;
  const payload = {
    message: `monocode-native ${version}`,
    content: Buffer.from(caskContent, "utf8").toString("base64"),
    ...(existingSha ? { sha: existingSha } : {}),
  };
  const result = spawnSync(
    "gh",
    [
      "api",
      "--method",
      "PUT",
      `repos/${tapRepo}/contents/${path}`,
      "--input",
      "-",
    ],
    {
      cwd: root,
      input: JSON.stringify(payload),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `Failed to update ${path} in ${tapRepo} (exit ${result.status})`,
    );
  }
}

export async function runRelease(options) {
  if (options.help) {
    console.log(usage());
    return;
  }
  if (options.initKey) {
    await initKeypair(options);
    if (!options.version) return;
  }
  if (process.platform !== "darwin") {
    throw new Error("scripts/release-fork-macos.mjs must be run on macOS");
  }
  if (!options.version) {
    throw new Error("Missing --version (e.g. --version 0.16.0-fork.3)");
  }
  const { version, tag } = forkVersion(options.version);
  if (options.publish && options.skipNotarize) {
    throw new Error(
      "Refusing to --publish an unnotarized build; remove --skip-notarize",
    );
  }
  if (!(await exists(options.keyPath)) || !(await exists(options.pubkeyPath))) {
    throw new Error(
      `Missing fork updater keypair at ${options.keyPath} / ${options.pubkeyPath}. Run \`npm run fork:release -- --init-key\` first.`,
    );
  }
  const pubkey = (await readFile(options.pubkeyPath, "utf8")).trim();
  const notes = options.notesFile
    ? (await readFile(options.notesFile, "utf8")).trim()
    : "";
  const signingIdentity = options.signingIdentity || detectDeveloperId();
  if (!options.skipNotarize && (!signingIdentity || signingIdentity === "-")) {
    throw new Error(
      "No Developer ID Application signing identity found in Keychain. Pass --signing-identity or install your Developer ID certificate.",
    );
  }

  const gitSha = run("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).stdout.trim();
  const gitShortSha = gitSha.slice(0, 8);
  const endpoint = forkEndpoint(options.repo);
  const releasesUrl = forkReleasesUrl(options.repo);
  const targetDir = resolve(
    root,
    process.env.CARGO_TARGET_DIR || "crates/monocode-gpui/target",
  );
  const binary = join(targetDir, "release", "monocode-gpui");

  const buildEnv = { ...process.env };
  delete buildEnv.MONOCODE_NATIVE_REPO_ROOT;
  delete buildEnv.MONOCODE_NATIVE_GIT_REMOTE;
  delete buildEnv.MONOCODE_NATIVE_GIT_BRANCH;
  buildEnv.MONOCODE_NATIVE_VERSION = version;
  buildEnv.MONOCODE_NATIVE_GIT_SHA = gitSha;
  buildEnv.MONOCODE_NATIVE_GIT_SHORT_SHA = gitShortSha;
  buildEnv.MONOCODE_NATIVE_UPDATER_ENDPOINT = endpoint;
  buildEnv.MONOCODE_NATIVE_UPDATER_PUBKEY = pubkey;
  buildEnv.MONOCODE_NATIVE_UPDATER_CHANNEL = FORK_CHANNEL;
  buildEnv.MONOCODE_NATIVE_RELEASES_URL = releasesUrl;
  if (notes) {
    buildEnv.MONOCODE_NATIVE_RELEASE_NOTES = notes;
  } else {
    delete buildEnv.MONOCODE_NATIVE_RELEASE_NOTES;
  }

  if (!options.skipBuild) {
    console.log(`\n[1/7] Building Monocode Native ${version} (${gitShortSha})...`);
    run(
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

  const embedded = run(binary, ["--version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).stdout.trim();
  if (embedded !== `Monocode Native ${version}`) {
    throw new Error(
      `Built binary reported "${embedded}", expected "Monocode Native ${version}"`,
    );
  }
  const actualArch = run("lipo", ["-archs", binary], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).stdout.trim();
  if (actualArch !== "arm64") {
    throw new Error(`Expected arm64 binary, found ${actualArch}`);
  }

  console.log(`\n[2/7] Bundling and signing Monocode Native.app...`);
  run(
    "bash",
    [
      "scripts/bundle-native-macos.sh",
      "release",
      targetDir,
      version,
      "monocode-data",
    ],
    {
      env: {
        ...buildEnv,
        MONOCODE_NATIVE_SIGNING_IDENTITY: signingIdentity || "-",
      },
    },
  );
  const app = join(targetDir, "release", "Monocode Native.app");
  const out = options.out || join(root, "dist", "fork-release", version);
  const work = join(out, "work");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });

  if (!options.skipNotarize) {
    console.log(`\n[3/7] Notarizing and stapling Monocode Native.app...`);
    const appZip = join(work, "notarize.zip");
    run("ditto", ["-c", "-k", "--keepParent", app, appZip]);
    await submitNotarization(appZip, app, options);
    run("codesign", ["--verify", "--deep", "--strict", app]);
    run("spctl", ["--assess", "--type", "execute", app]);
  } else {
    console.log(`\n[3/7] Skipping notarization (--skip-notarize)...`);
    run("codesign", ["--verify", "--deep", "--strict", app]);
  }

  console.log(`\n[4/7] Packaging updater tarball and DMG...`);
  const archiveName = `MonocodeNative_${version}_aarch64.app.tar.gz`;
  const archivePath = join(out, archiveName);
  run("tar", ["-czf", archivePath, "-C", dirname(app), "Monocode Native.app"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });

  const dmgName = `MonocodeNative_${version}_aarch64.dmg`;
  const dmgPath = join(out, dmgName);
  const imageRoot = join(work, "dmg");
  await mkdir(imageRoot, { recursive: true });
  run("ditto", [app, join(imageRoot, "Monocode Native.app")]);
  run("ln", ["-s", "/Applications", join(imageRoot, "Applications")]);
  const imageSizeMiB = Math.ceil((await logicalBytes(imageRoot)) / 1048576) + 64;
  run("hdiutil", [
    "create",
    "-volname",
    "Monocode Native",
    "-srcfolder",
    imageRoot,
    "-ov",
    "-format",
    "UDZO",
    "-fs",
    "HFS+",
    "-size",
    `${imageSizeMiB}m`,
    dmgPath,
  ]);
  if (signingIdentity && signingIdentity !== "-") {
    run("codesign", [
      "--sign",
      signingIdentity,
      "--timestamp",
      dmgPath,
    ]);
  }
  if (!options.skipNotarize) {
    await submitNotarization(dmgPath, dmgPath, options);
  }

  console.log(`\n[5/7] Signing updater tarball and latest.json with Minisign...`);
  signMinisign(archivePath, options.keyPath);
  const archiveSig = (await readFile(`${archivePath}.sig`, "utf8")).trim();

  const artifacts = [
    { filename: archiveName, target: "darwin-aarch64-app", signature: archiveSig },
    { filename: dmgName, target: null },
  ];
  await writeFile(
    join(out, "artifacts-macos-aarch64.json"),
    JSON.stringify(
      artifacts.map(({ filename, target }) => ({ filename, target })),
      null,
      2,
    ),
  );
  let existingPlatforms = {};
  let mergedNotes = notes;
  if (options.publish) {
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
        (t) => t !== "darwin-aarch64-app",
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
    artifacts,
    notes: mergedNotes,
    existingPlatforms,
  });
  const latestPath = join(out, "latest.json");
  await signForkLatestJson({
    manifest,
    workDir: work,
    outPath: latestPath,
    keyPath: options.keyPath,
  });

  console.log(`\n[6/7] Verifying signed feed and tarball with monocode-core client verifier...`);
  run(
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
        TAURI_UPDATER_PUBKEY: pubkey,
        MONOCODE_NATIVE_VERSION: version,
        MONOCODE_NATIVE_UPDATER_CHANNEL: FORK_CHANNEL,
        MONOCODE_NATIVE_EXPECTED_TARGETS: "1",
      },
    },
  );

  console.log(`\n[7/7] Generating Homebrew Cask...`);
  const dmgSha256 = await sha256File(dmgPath);
  const caskContent = renderHomebrewCask({
    version,
    sha256: dmgSha256,
    repo: options.repo,
  });
  const caskPath = join(root, "packaging", "homebrew", "monocode-native.rb");
  await mkdir(dirname(caskPath), { recursive: true });
  await writeFile(caskPath, caskContent);
  await writeFile(join(out, "monocode-native.rb"), caskContent);

  const releaseFiles = [dmgPath, archivePath, `${archivePath}.sig`, latestPath];
  if (options.publish) {
    console.log(`\nPublishing GitHub Release ${tag} to ${options.repo}...`);
    publishGitHubRelease({
      version,
      tag,
      repo: options.repo,
      files: releaseFiles,
      notesFile: options.notesFile,
    });
  }
  if (options.publishTap) {
    console.log(`\nUpdating Casks/monocode-native.rb in ${options.tapRepo}...`);
    publishHomebrewTap({
      version,
      tapRepo: options.tapRepo,
      caskContent,
    });
  }

  console.log(`\nRelease artifacts ready in ${out}:`);
  for (const file of releaseFiles) {
    console.log(`  - ${basename(file)}`);
  }
  console.log(`  - DMG SHA-256: ${dmgSha256}`);
  console.log(`  - Homebrew Cask: ${caskPath}`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await runRelease(parseArgs(process.argv.slice(2)));
}
