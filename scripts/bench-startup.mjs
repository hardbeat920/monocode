#!/usr/bin/env node
// Windows cold-start benchmark for the installed PulseCode Tauri app.
// Measures first visible window and composer-ready timing over fresh isolated profiles.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HELP = `Usage: node scripts/bench-startup.mjs [options]

Windows cold-start benchmark for the real PulseCode Tauri app.

Options:
  --app <path>        Path to PulseCode.exe
                      (default: %LOCALAPPDATA%\\PulseCode\\PulseCode.exe,
                       fallback: target/release/PulseCode.exe)
  --runs <n>          Number of cold-start runs (default: 3)
  --json              Print JSON only
  --out <path>        Write the report JSON to this path
  --timeout-ms <ms>   Per-run timeout in milliseconds (default: 45000)
  --help              Show this help
`;

function parseArgs(argv) {
  const options = {
    app: null,
    runs: 3,
    json: false,
    out: null,
    timeoutMs: 45_000,
    help: false,
  };
  const takeValue = (index, flag) => {
    const value = argv[index + 1];
    if (value == null || value.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--json":
        options.json = true;
        break;
      case "--app":
        options.app = takeValue(i, arg);
        i += 1;
        break;
      case "--runs": {
        const raw = takeValue(i, arg);
        i += 1;
        const value = Number(raw);
        if (!Number.isInteger(value) || value < 1) {
          throw new Error(`--runs must be a positive integer (got ${raw})`);
        }
        options.runs = value;
        break;
      }
      case "--out":
        options.out = takeValue(i, arg);
        i += 1;
        break;
      case "--timeout-ms": {
        const raw = takeValue(i, arg);
        i += 1;
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 1000) {
          throw new Error(`--timeout-ms must be >= 1000 (got ${raw})`);
        }
        options.timeoutMs = Math.round(value);
        break;
      }
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function defaultAppPath() {
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const installed = path.join(localAppData, "PulseCode", "PulseCode.exe");
    if (existsSync(installed)) return installed;
  }
  return path.join(REPO_ROOT, "target", "release", "PulseCode.exe");
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function nearestRank(sortedValues, percentile) {
  if (sortedValues.length === 0) return null;
  const rank = Math.ceil((percentile / 100) * sortedValues.length);
  return sortedValues[Math.max(0, Math.min(sortedValues.length - 1, rank - 1))];
}

function median(sortedValues) {
  if (sortedValues.length === 0) return null;
  const mid = Math.floor(sortedValues.length / 2);
  if (sortedValues.length % 2 === 1) return sortedValues[mid];
  return (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

function summarizeMetric(values) {
  const present = values.filter((value) => typeof value === "number" && Number.isFinite(value));
  const sorted = [...present].sort((a, b) => a - b);
  const med = median(sorted);
  const p95 = nearestRank(sorted, 95);
  return {
    count: present.length,
    median: med == null ? null : round1(med),
    p95: p95 == null ? null : round1(p95),
  };
}

async function getAppInfo(appPath) {
  const stats = await stat(appPath);
  if (!stats.isFile()) throw new Error(`App path is not a file: ${appPath}`);
  // Stream the binary for hashing without loading it whole.
  const sha256 = await new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(appPath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
  return { path: appPath, sha256, sizeBytes: stats.size };
}

function detectWebView2Version() {
  try {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$p = Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue; if (-not $p) { $p = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue }; if ($p -and $p.pv) { Write-Output $p.pv }",
      ],
      { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] },
    )
      .trim();
    return out || null;
  } catch {
    return null;
  }
}

function collectPlatformInfo() {
  const cpus = os.cpus();
  return {
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    cpus: cpus[0]?.model?.trim() ?? "unknown",
    logicalCpus: cpus.length,
    totalMemoryBytes: os.totalmem(),
    nodeVersion: process.version,
    webview2Version: process.platform === "win32" ? detectWebView2Version() : null,
  };
}

function listRunningPulseCodePids() {
  try {
    const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq PulseCode.exe", "/NH", "/FO", "CSV"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
    const pids = [];
    for (const line of out.split(/\r?\n/)) {
      const match = line.match(/^"PulseCode\.exe","(\d+)"/i);
      if (match) pids.push(Number(match[1]));
    }
    return pids;
  } catch {
    return [];
  }
}

function assertNoPulseCodeRunning() {
  if (process.platform !== "win32") {
    throw new Error("bench-startup is Windows-only (requires WebView2 remote debugging and Win32 window enumeration)");
  }
  const pids = listRunningPulseCodePids();
  if (pids.length > 0) {
    throw new Error(
      `A PulseCode process is already running (PID ${pids.join(", ")}). Close all PulseCode windows before running the cold-start benchmark.`,
    );
  }
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function buildWatcherScript(timeoutMs) {
  return `
$ErrorActionPreference = 'Stop'
$source = @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public class PulseCodeWindowWatcher {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  public static bool HasPulseCodeWindow() {
    bool found = false;
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      if (!IsWindowVisible(hWnd)) return true;
      RECT rect;
      if (!GetWindowRect(hWnd, out rect)) return true;
      if (rect.Right - rect.Left <= 0 || rect.Bottom - rect.Top <= 0) return true;
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid == 0) return true;
      try {
        Process p = Process.GetProcessById((int)pid);
        if (string.Equals(p.ProcessName, "PulseCode", StringComparison.OrdinalIgnoreCase)) {
          found = true;
          return false;
        }
      } catch {}
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
Add-Type -TypeDefinition $source
Write-Output 'READY'
[Console]::Out.Flush()
$deadline = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + ${timeoutMs}
while ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -lt $deadline) {
  if ([PulseCodeWindowWatcher]::HasPulseCodeWindow()) {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Write-Output $now
    [Console]::Out.Flush()
    exit 0
  }
  Start-Sleep -Milliseconds 10
}
exit 2
`;
}

function startWindowWatcher(timeoutMs) {
  const child = spawn(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", buildWatcherScript(timeoutMs)],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  const state = { lines: [], stderr: "", exited: false, exitCode: null };
  let buffer = "";

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newlineIndex;
    while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line) state.lines.push(line);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    state.stderr += chunk;
  });
  child.on("error", (error) => {
    state.stderr += `\n${error.message}`;
    state.exited = true;
  });
  child.on("exit", (code) => {
    state.exited = true;
    state.exitCode = code;
  });

  const waitFor = (predicate, deadline, label) =>
    new Promise((resolve, reject) => {
      const timer = setInterval(() => {
        const result = predicate(state);
        if (result) {
          clearInterval(timer);
          resolve(result);
          return;
        }
        if (state.exited) {
          clearInterval(timer);
          reject(
            new Error(
              `Window watcher exited prematurely (code ${state.exitCode}): ${state.stderr.trim() || label}`,
            ),
          );
          return;
        }
        if (Date.now() >= deadline) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for the Win32 window watcher (${label})`));
        }
      }, 25);
    });

  const startedAt = Date.now();
  const ready = waitFor((s) => s.lines.includes("READY"), startedAt + Math.min(15_000, timeoutMs), "READY");
  const windowEpoch = waitFor(
    (s) => {
      const candidate = s.lines.find((line) => /^\d{12,}$/.test(line));
      return candidate ? Number(candidate) : null;
    },
    startedAt + timeoutMs,
    "window",
  );
  windowEpoch.catch(() => {});
  ready.catch(() => {});

  return {
    child,
    state,
    ready,
    windowEpoch,
    async stop() {
      try {
        child.kill();
      } catch {
        // ignore
      }
      if (!state.exited) {
        await Promise.race([
          new Promise((resolve) => child.once("exit", resolve)),
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
      }
    },
  };
}

async function waitForDevToolsEndpoint(port, deadlineMs, getFailure) {
  const url = `http://127.0.0.1:${port}/json/version`;
  let lastError = null;
  while (Date.now() < deadlineMs) {
    const failure = getFailure?.();
    if (failure) throw failure;
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for WebView2 remote debugging at ${url}: ${lastError?.message ?? "unknown error"}`);
}

async function findTauriPage(browser, deadlineMs, getFailure) {
  while (Date.now() < deadlineMs) {
    const failure = getFailure?.();
    if (failure) throw failure;
    const pages = browser.contexts().flatMap((context) => context.pages());
    const page = pages.find((candidate) => {
      const url = candidate.url();
      return url && !url.startsWith("devtools://");
    });
    if (page) return page;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("Timed out waiting for a WebView2 page to appear over CDP");
}

async function killAppProcessTree(child) {
  const pid = child?.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 10_000,
      });
    } catch {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  if (child.exitCode === null) {
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  }
}

async function deleteTempDirs(dirs) {
  for (const dir of dirs) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    } catch {
      // Best-effort cleanup; WebView2 may still hold handles briefly.
    }
  }
}

async function runOnce({ run, app, timeoutMs }) {
  assertNoPulseCodeRunning();

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pulsecode-startup-"));
  const webviewDir = path.join(tempRoot, "webview2");
  const dataDir = path.join(tempRoot, "appdata");
  const cleanupDirs = [webviewDir, dataDir, tempRoot];
  const port = await pickFreePort();

  let watcher = null;
  let appProc = null;
  let browser = null;
  let stderr = "";
  let stdout = "";

  try {
    await mkdir(webviewDir, { recursive: true });
    await mkdir(dataDir, { recursive: true });

    watcher = startWindowWatcher(timeoutMs);
    await watcher.ready;

    const env = {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: webviewDir,
      PULSECODE_DATA_DIR: dataDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
    };

    const startEpochMs = Date.now();
    appProc = spawn(app, [], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: false,
    });
    let spawnError = null;
    appProc.on("error", (error) => {
      spawnError = error;
    });
    appProc.stdout?.setEncoding("utf8");
    appProc.stderr?.setEncoding("utf8");
    appProc.stdout?.on("data", (chunk) => {
      if (stdout.length < 16_000) stdout += chunk;
    });
    appProc.stderr?.on("data", (chunk) => {
      if (stderr.length < 16_000) stderr += chunk;
    });

    const getFailure = () => {
      if (spawnError) {
        return new Error(`Failed to launch ${app}: ${spawnError.message}`);
      }
      if (appProc.exitCode !== null) {
        return new Error(
          `PulseCode exited early with code ${appProc.exitCode}.${stderr.trim() ? ` stderr: ${stderr.trim()}` : ""}`,
        );
      }
      return null;
    };

    const deadlineMs = startEpochMs + timeoutMs;

    const [, windowEpoch] = await Promise.all([
      waitForDevToolsEndpoint(port, deadlineMs, getFailure),
      watcher.windowEpoch,
    ]);

    const firstWindowMs = windowEpoch - startEpochMs;

    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: timeoutMs });
    const page = await findTauriPage(browser, deadlineMs, getFailure);

    // Wait for the one-shot composer-ready mark. Compute absolute epoch from page timeOrigin.
    const remaining = Math.max(1000, deadlineMs - Date.now());
    const markInfo = await page
      .waitForFunction(
        () => {
          const entry = performance.getEntriesByName("pulsecode:composer-ready")[0];
          return entry ? { startTime: entry.startTime, timeOrigin: performance.timeOrigin } : null;
        },
        undefined,
        { timeout: remaining, polling: 50 },
      )
      .then((handle) => handle.jsonValue())
      .catch((error) => {
        const failureNow = getFailure();
        if (failureNow) throw failureNow;
        throw new Error(
          `Timed out waiting for pulsecode:composer-ready after ${timeoutMs}ms: ${error.message}`,
        );
      });

    const pageMarks = await page.evaluate(() => {
      const read = (name) => {
        const entry = performance.getEntriesByName(name)[0];
        return entry ? entry.startTime : null;
      };
      return {
        "pulsecode:ui-ready": read("pulsecode:ui-ready"),
        "pulsecode:workspace-ready": read("pulsecode:workspace-ready"),
        "pulsecode:composer-ready": read("pulsecode:composer-ready"),
      };
    });

    const composerUsableMs = round1(markInfo.timeOrigin + markInfo.startTime - startEpochMs);
    return {
      run,
      firstWindowMs: Math.round(firstWindowMs),
      composerUsableMs,
      pageMarks,
    };
  } catch (error) {
    throw new Error(
      `Run ${run} failed: ${error.message}${stderr.trim() ? `\nApp stderr: ${stderr.trim()}` : ""}`,
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    await killAppProcessTree(appProc);
    if (watcher) await watcher.stop();
    const waitDeadline = Date.now() + 5000;
    while (Date.now() < waitDeadline && listRunningPulseCodePids().length > 0) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await deleteTempDirs(cleanupDirs);
  }
}

function formatTable(report) {
  const lines = [];
  lines.push("PulseCode Cold-Start Benchmark");
  lines.push(`App: ${report.app.path} (sha256 ${report.app.sha256.slice(0, 12)}…)`);
  lines.push(`Captured: ${report.capturedAt}`);
  lines.push("");
  const header = ["run", "firstWindowMs", "composerUsableMs", "ui-ready", "workspace-ready"];
  const rows = report.runs.map((run) => [
    String(run.run),
    String(run.firstWindowMs),
    String(run.composerUsableMs),
    run.pageMarks?.["pulsecode:ui-ready"] ?? "-",
    run.pageMarks?.["pulsecode:workspace-ready"] ?? "-",
  ]);
  const widths = header.map((title, index) =>
    Math.max(title.length, ...rows.map((row) => String(row[index]).length)),
  );
  const pad = (value, index) => String(value).padEnd(widths[index]);
  lines.push(header.map(pad).join("  "));
  lines.push(widths.map((width) => "-".repeat(width)).join("  "));
  for (const row of rows) lines.push(row.map(pad).join("  "));
  lines.push("");
  lines.push(`Summary (${report.runs.length} runs):`);
  for (const [metric, stats] of Object.entries(report.summary)) {
    lines.push(`  ${metric}: median ${stats.median} ms, p95 ${stats.p95} ms (n=${stats.count})`);
  }
  return lines.join("\n");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }

  const appPath = path.resolve(options.app ?? defaultAppPath());
  if (!existsSync(appPath)) {
    throw new Error(`PulseCode executable not found: ${appPath}`);
  }
  assertNoPulseCodeRunning();

  const appInfo = await getAppInfo(appPath);
  const platform = collectPlatformInfo();

  const runs = [];
  for (let run = 1; run <= options.runs; run += 1) {
    runs.push(await runOnce({ run, app: appPath, timeoutMs: options.timeoutMs }));
  }

  const summary = {
    firstWindowMs: summarizeMetric(runs.map((run) => run.firstWindowMs)),
    composerUsableMs: summarizeMetric(runs.map((run) => run.composerUsableMs)),
  };

  const report = {
    schemaVersion: 1,
    kind: "pulsecode-startup-benchmark",
    capturedAt: new Date().toISOString(),
    app: appInfo,
    platform,
    runs,
    summary,
  };

  if (options.out) {
    await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTable(report));
    if (options.out) console.log(`\nReport written to ${path.resolve(options.out)}`);
  }
}

function exitAfterFlush(code) {
  process.exitCode = code;
  const timer = setTimeout(() => process.exit(code), 1000);
  process.stdout.write("", () => {
    process.stderr.write("", () => {
      clearTimeout(timer);
      process.exit(code);
    });
  });
}

main()
  .then(() => exitAfterFlush(0))
  .catch((error) => {
    const message = error?.message ?? String(error);
    if (process.argv.includes("--json")) {
      console.error(JSON.stringify({ error: message }));
    } else {
      console.error(`Error: ${message}`);
    }
    exitAfterFlush(1);
  });
