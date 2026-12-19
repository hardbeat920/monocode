// Shared helpers for multi-platform Monocode Native fork releases (macOS + Windows).
import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
export const DEFAULT_REPO = "bubb4rd/monocode";
export const DEFAULT_TAP_REPO = "bubb4rd/homebrew-tap";
export const FORK_CHANNEL = "native-fork";
export const DEFAULT_KEY_PATH = join(
  homedir(),
  ".tauri",
  "monocode-fork-updater.key",
);

export const FORK_TARGETS = [
  "darwin-aarch64-app",
  "darwin-x86_64-app",
  "windows-x86_64-nsis",
];
export const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function forkVersion(version) {
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-fork\.(0|[1-9]\d*)$/.exec(
      String(version ?? ""),
    );
  if (!match || match.slice(1).some((n) => Number(n) > 65535)) {
    throw new Error(
      `Expected a fork version such as 0.16.0-fork.3, got: ${version ?? "(missing)"}`,
    );
  }
  const base = match.slice(1, 4).join(".");
  const sequence = match[4];
  return {
    version,
    base,
    sequence,
    tag: `fork-v${base}-${sequence}`,
  };
}

export function forkVersionFromTag(tag) {
  const match =
    /^fork-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-(0|[1-9]\d*)$/.exec(
      String(tag ?? "").trim(),
    );
  if (!match) {
    throw new Error(
      `Expected a fork release tag such as fork-v0.16.0-10, got: ${tag ?? "(missing)"}`,
    );
  }
  return forkVersion(`${match[1]}.${match[2]}.${match[3]}-fork.${match[4]}`);
}

export function forkTag(version) {
  return forkVersion(version).tag;
}

export function forkEndpoint(repo = DEFAULT_REPO) {
  if (!REPO_PATTERN.test(repo)) {
    throw new Error(`Invalid GitHub repository slug: ${repo}`);
  }
  return `https://github.com/${repo}/releases/latest/download/latest.json`;
}

export function forkReleasesUrl(repo = DEFAULT_REPO) {
  if (!REPO_PATTERN.test(repo)) {
    throw new Error(`Invalid GitHub repository slug: ${repo}`);
  }
  return `https://github.com/${repo}/releases`;
}

export function extractExistingForkRelease(
  envelopeBytes,
  { version, channel = FORK_CHANNEL },
) {
  try {
    const envelope = JSON.parse(Buffer.from(envelopeBytes).toString("utf8"));
    if (typeof envelope?.payload !== "string") {
      return { platforms: {}, notes: "" };
    }
    const payload = Buffer.from(envelope.payload, "base64").toString("utf8");
    const manifest = JSON.parse(payload);
    if (
      manifest?.app_id !== "dev.usemono.gpui" ||
      manifest?.channel !== channel ||
      manifest?.version !== version ||
      !manifest?.platforms ||
      typeof manifest.platforms !== "object"
    ) {
      return { platforms: {}, notes: "" };
    }
    const platforms = {};
    for (const [target, entry] of Object.entries(manifest.platforms)) {
      if (
        FORK_TARGETS.includes(target) &&
        typeof entry?.url === "string" &&
        entry.url.startsWith("https://") &&
        typeof entry?.signature === "string" &&
        entry.signature.trim()
      ) {
        platforms[target] = {
          url: entry.url,
          signature: entry.signature.trim(),
        };
      }
    }
    return {
      platforms,
      notes: typeof manifest.notes === "string" ? manifest.notes : "",
    };
  } catch {
    return { platforms: {}, notes: "" };
  }
}

export function forkManifest({
  version,
  repo = DEFAULT_REPO,
  artifacts,
  notes = "",
  existingPlatforms = {},
}) {
  const { tag } = forkVersion(version);
  if (!REPO_PATTERN.test(repo)) {
    throw new Error(`Invalid GitHub repository slug: ${repo}`);
  }
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    throw new Error("At least one signed updater artifact is required");
  }
  const platforms = {};
  for (const [target, entry] of Object.entries(existingPlatforms ?? {})) {
    if (
      FORK_TARGETS.includes(target) &&
      typeof entry?.url === "string" &&
      entry.url.startsWith("https://") &&
      typeof entry?.signature === "string" &&
      entry.signature.trim()
    ) {
      platforms[target] = {
        url: entry.url,
        signature: entry.signature.trim(),
      };
    }
  }
  const addedTargets = new Set();
  for (const artifact of artifacts) {
    if (
      !artifact?.filename ||
      basename(artifact.filename) !== artifact.filename ||
      artifact.filename.includes("\\")
    ) {
      throw new Error("An artifact must be a plain filename");
    }
    if (!artifact.target) continue;
    if (
      !FORK_TARGETS.includes(artifact.target) ||
      addedTargets.has(artifact.target)
    ) {
      throw new Error(
        `Duplicate or unsupported fork target: ${artifact.target}`,
      );
    }
    if (!artifact.signature?.trim()) {
      throw new Error(`Missing Minisign signature for ${artifact.target}`);
    }
    addedTargets.add(artifact.target);
    platforms[artifact.target] = {
      url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(artifact.filename)}`,
      signature: artifact.signature.trim(),
    };
  }
  if (Object.keys(platforms).length === 0) {
    throw new Error("No signed updater platform targets found in artifacts");
  }
  const sortedPlatforms = Object.fromEntries(
    Object.keys(platforms)
      .sort()
      .map((key) => [key, platforms[key]]),
  );
  return {
    app_id: "dev.usemono.gpui",
    channel: FORK_CHANNEL,
    version,
    notes,
    platforms: sortedPlatforms,
  };
}

export function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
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

export async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function minisignEnv(env = process.env) {
  return {
    ...env,
    CI: "true",
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
      env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
  };
}

export function signMinisignFile(file, { keyPath = null, env = process.env } = {}) {
  const args = [
    join(REPO_ROOT, "node_modules/@tauri-apps/cli/tauri.js"),
    "signer",
    "sign",
  ];
  if (keyPath) {
    args.push("-f", keyPath);
  }
  args.push(file);
  runCommand(process.execPath, args, {
    env: minisignEnv(env),
  });
}

export async function signForkLatestJson({
  manifest,
  workDir,
  outPath,
  keyPath = null,
  env = process.env,
}) {
  const payload = Buffer.from(JSON.stringify(manifest));
  const payloadPath = join(workDir, "native-manifest.payload");
  await writeFile(payloadPath, payload);
  signMinisignFile(payloadPath, { keyPath, env });
  const feedSignature = (await readFile(`${payloadPath}.sig`, "utf8")).trim();
  const envelope = {
    payload: payload.toString("base64"),
    signature: feedSignature,
  };
  await writeFile(outPath, JSON.stringify(envelope));
  return envelope;
}

export async function fetchReleaseLatestJson({ tag, repo }) {
  const scratch = await mkdtemp(join(tmpdir(), "monocode-fork-latest-"));
  try {
    const result = spawnSync(
      "gh",
      [
        "release",
        "download",
        tag,
        "--repo",
        repo,
        "--pattern",
        "latest.json",
        "--dir",
        scratch,
        "--clobber",
      ],
      { cwd: REPO_ROOT, stdio: "ignore" },
    );
    if (result.error || result.status !== 0) {
      return null;
    }
    const downloaded = join(scratch, "latest.json");
    if (!(await pathExists(downloaded))) {
      return null;
    }
    return await readFile(downloaded);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export function fetchReleaseBody({ tag, repo }) {
  const result = spawnSync(
    "gh",
    [
      "release",
      "view",
      tag,
      "--repo",
      repo,
      "--json",
      "body",
      "--jq",
      ".body",
    ],
    { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  if (result.error || result.status !== 0) {
    return "";
  }
  return (result.stdout ?? "").trim();
}

export function publishGitHubRelease({
  version,
  tag,
  repo,
  files,
  notesFile,
}) {
  const check = spawnSync(
    "gh",
    ["release", "view", tag, "--repo", repo],
    { cwd: REPO_ROOT, stdio: "ignore" },
  );
  if (check.status === 0) {
    runCommand("gh", [
      "release",
      "upload",
      tag,
      ...files,
      "--repo",
      repo,
      "--clobber",
    ]);
    const editArgs = [
      "release",
      "edit",
      tag,
      "--repo",
      repo,
      "--title",
      `Monocode Native ${version}`,
      "--draft=false",
      "--prerelease=false",
      "--latest",
    ];
    if (notesFile) editArgs.push("--notes-file", notesFile);
    runCommand("gh", editArgs);
  } else {
    const createArgs = [
      "release",
      "create",
      tag,
      ...files,
      "--repo",
      repo,
      "--title",
      `Monocode Native ${version}`,
      "--latest",
    ];
    if (notesFile) {
      createArgs.push("--notes-file", notesFile);
    } else {
      createArgs.push("--generate-notes");
    }
    runCommand("gh", createArgs);
  }
}
