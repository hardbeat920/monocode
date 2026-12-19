#!/usr/bin/env node
/**
 * Runs one task through several agent CLIs, each in its own Git worktree of
 * this repository, and records what each of them did: every output line with
 * the time it arrived, the exit code, the files it changed and the diff.
 *
 * The recording is the demo's source: the film replays `run.json` rather than
 * inventing a run. Nothing is committed and the worktrees are removed when the
 * run ends, so a demo never leaves the checkout changed.
 *
 *   node scripts/demo/side-by-side.mjs --output target/demo/run.json
 *   node scripts/demo/side-by-side.mjs --dry-run          # plan, run nothing
 *
 * Harness commands mirror the ones PulseCode uses for the same CLIs
 * (`crates/pulsecode-core/src/provider.rs`): non-interactive, auto-approved,
 * scoped to the worktree the run gives them.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PROMPT =
  "In this repository, create DEMO.md containing exactly this line and nothing else: PulseCode runs every agent. Do not read other files, run tests, or change anything else. Then stop.";

const HERMES = join(
  process.env.LOCALAPPDATA ?? "",
  "hermes",
  "bin",
  process.platform === "win32" ? "hermes.exe" : "hermes",
);

/** Each harness: how PulseCode starts it, and how to run one headless turn. */
export const HARNESSES = {
  pi: {
    label: "Pi",
    color: "#8b7cf6",
    command: (bin, prompt) => [bin, ["-p", "-ne", "--approve", "--no-session", prompt]],
    binary: () => "pi",
  },
  opencode: {
    label: "OpenCode",
    color: "#22c55e",
    // OpenCode resolves the project from its directory argument, not the
    // process cwd, and otherwise writes into the checkout it was started in.
    command: (bin, prompt, cwd) => [bin, ["run", "--standalone", "--auto", prompt, cwd ?? "."]],
    binary: () => "opencode",
  },
  agy: {
    label: "Antigravity",
    color: "#f43f5e",
    command: (bin, prompt) => [bin, ["-p", prompt, "--dangerously-skip-permissions"]],
    binary: () => "agy",
  },
  hermes: {
    label: "Hermes",
    color: "#f59e0b",
    command: (bin, prompt) => [bin, ["-z", prompt, "--yolo"]],
    binary: () => (existsSync(HERMES) ? HERMES : "hermes"),
  },
};

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : (args[at + 1] ?? fallback);
};

export const plan = ({ names, prompt, root }) =>
  names.map((name) => {
    const harness = HARNESSES[name];
    if (!harness) throw new Error(`unknown harness: ${name}`);
    const [bin, argv] = harness.command(harness.binary(), prompt);
    return {
      name,
      label: harness.label,
      color: harness.color,
      command: [bin, ...argv],
      worktree: join(root, `wt-${name}`),
    };
  });

/** Spawns one harness in `cwd`, collecting output lines with arrival times. */
export function runHarness({ command, cwd, timeoutMs = 300_000 }) {
  return new Promise((done) => {
    const [bin, ...argv] = command;
    const started = Date.now();
    const lines = [];
    // A Windows shell joins argv with spaces, so the command line is built with
    // each argument quoted and handed over verbatim; otherwise the prompt
    // reaches the CLI as its first word only.
    const quote = (arg) => `"${arg.replace(/"/g, '""')}"`;
    const child =
      process.platform === "win32"
        ? spawn(
            process.env.ComSpec ?? "cmd.exe",
            ["/d", "/s", "/c", [bin.includes(" ") ? quote(bin) : bin, ...argv.map(quote)].join(" ")],
            {
              cwd,
              env: process.env,
              windowsVerbatimArguments: true,
              // A piped stdin leaves these CLIs waiting for input that a
              // headless run never sends; they read the prompt from argv.
              stdio: ["ignore", "pipe", "pipe"],
            },
          )
        : spawn(bin, argv, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      done(result);
    };
    const take = (chunk, stream) => {
      for (const text of String(chunk).split(/\r?\n/)) {
        // Terminal CLIs colour their output; the recording keeps the text only.
        const plain = text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trimEnd();
        if (plain.trim()) lines.push({ at: Date.now() - started, text: plain.slice(0, 400), stream });
      }
    };
    child.stdout.on("data", (chunk) => take(chunk, "out"));
    child.stderr.on("data", (chunk) => take(chunk, "err"));
    // A CLI started through a shell keeps its own children on Windows, so the
    // whole tree goes, and the run reports a timeout instead of hanging on a
    // pipe its grandchildren still hold open.
    const timer = setTimeout(() => {
      if (process.platform === "win32")
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else child.kill("SIGKILL");
      setTimeout(
        () => finish({ exitCode: null, ms: Date.now() - started, lines, error: "timed out" }),
        1_500,
      );
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      finish({ exitCode: null, ms: Date.now() - started, lines, error: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish({ exitCode: code, ms: Date.now() - started, lines });
    });
  });
}

const git = (cwd, argv) =>
  new Promise((done) => {
    const child = spawn("git", argv, { cwd });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => done({ code, out }));
  });

const main = async () => {
  const root = resolve(flag("root", "."));
  const prompt = flag("prompt", DEFAULT_PROMPT);
  const names = flag("harnesses", "pi,opencode,agy").split(",").filter(Boolean);
  const output = resolve(flag("output", "target/demo/run.json"));
  const timeoutMs = Number(flag("timeout", "300000"));
  const steps = plan({ names, prompt, root });

  if (args.includes("--dry-run")) {
    console.log(JSON.stringify({ prompt, output, steps: steps.map(({ name, command, worktree }) => ({ name, command, worktree })) }, null, 2));
    return;
  }

  const staged = mkdtempSync(join(tmpdir(), "pulsecode-demo-"));
  // Side by side is the point: every harness starts at once, in its own
  // worktree, so the timings compare like for like.
  for (const step of steps) {
    step.worktree = join(staged, `wt-${step.name}`);
    const added = await git(root, ["worktree", "add", "--detach", step.worktree, "HEAD"]);
    if (added.code !== 0) throw new Error(`worktree for ${step.name}: ${added.out.trim()}`);
    const harness = HARNESSES[step.name];
    const [bin, argv] = harness.command(harness.binary(), prompt, step.worktree);
    step.command = [bin, ...argv];
  }
  const results = await Promise.all(
    steps.map(async (step) => {
      const result = await runHarness({ command: step.command, cwd: step.worktree, timeoutMs });
      // A CLI can answer before its last write lands; give the worktree a beat
      // so the recording reports the file the agent says it wrote.
      await new Promise((settle) => setTimeout(settle, 400));
      const status = await git(step.worktree, ["status", "--short", "-uall"]);
      const diff = await git(step.worktree, ["diff", "--stat"]);
      let wrote = "";
      try {
        wrote = readFileSync(join(step.worktree, "DEMO.md"), "utf8").trim();
      } catch {}
      return {
        name: step.name,
        label: step.label,
        color: step.color,
        command: step.command,
        exitCode: result.exitCode,
        ms: result.ms,
        error: result.error,
        lines: result.lines,
        files: status.out.split(/\r?\n/).filter(Boolean),
        diffStat: diff.out.trim(),
        wrote,
      };
    }),
  );
  // The recording lands before cleanup: a CLI's grandchild can still hold a
  // worktree file, and that must not cost the run's evidence.
  const run = { prompt, startedAt: new Date().toISOString(), harnesses: results };
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(run, null, 2));

  for (const step of steps) {
    const removed = await git(root, ["worktree", "remove", "--force", step.worktree]);
    if (removed.code !== 0) console.warn(`worktree ${step.name} kept: ${removed.out.trim().split("\n")[0]}`);
  }
  try {
    rmSync(staged, { recursive: true, force: true });
  } catch (error) {
    console.warn(`staging ${staged} kept: ${error.message}`);
  }
  for (const result of results) {
    console.log(
      `${result.label.padEnd(9)} exit=${String(result.exitCode).padEnd(4)} ${(result.ms / 1000).toFixed(1)}s  ${result.files.length} changed`,
    );
  }
  console.log(`\nrecording: ${output}`);
};

const invoked = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

/** Reads a recording back, for the film's build step. */
export const readRun = (path) => JSON.parse(readFileSync(path, "utf8"));
