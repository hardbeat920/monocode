import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";
import { chromium } from "@playwright/test";

const PORT = 1439;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const READY_URL = `${BASE_URL}/tests/browser/pane-hibernation.html`;

const APP_SESSION_COUNT = 8;
const APP_SETTLE_MS = 5_000;
const APP_LAUNCH_TIMEOUT_MS = 90_000;
const DEFAULT_DURATION_MS = 60_000;
const DEFAULT_SAMPLE_MS = 1_000;
const DEFAULT_RUNS = 1;

const HELP = `Usage: node scripts/bench-memory.mjs [options]

Modes:
  --mode browser        Vite + Chromium workspace-performance benchmark (default)
  --mode app            Installed Windows Tauri app idle memory and CPU benchmark

Browser mode options:
  --json                Print the existing browser report as JSON
  --out <path>          Also write the browser report JSON to <path>

App mode options:
  --app <path>          PulseCode executable
                        (default: %LOCALAPPDATA%\\PulseCode\\PulseCode.exe,
                        fallback: target/release/PulseCode.exe)
  --duration-ms <ms>    Sampling window per run (default: ${DEFAULT_DURATION_MS})
  --sample-ms <ms>      Sampling interval (default: ${DEFAULT_SAMPLE_MS})
  --runs <n>            Number of isolated runs (default: ${DEFAULT_RUNS})
  --json                Print the benchmark report as JSON
  --out <path>          Write the benchmark report JSON to <path>
  --help, -h            Show this help

App mode seeds ${APP_SESSION_COUNT} deterministic fixture sessions into a temporary
PULSECODE_DATA_DIR and a fresh WebView2 profile per run, launches the app with
WebView2 remote debugging enabled, waits for the pulsecode:composer-ready mark
and ${APP_SETTLE_MS} ms idle settle, then samples the app process tree (including
msedgewebview2 descendants) for memory and idle CPU. A running PulseCode
process blocks app mode. Requires Node 22.5+ and Windows for --mode app.
`;

function toMb(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

function round(value, digits = 1) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parsePositiveInt(raw, flag) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    throw new Error(`${flag} expects a positive integer, got: ${raw ?? "<missing>"}`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${flag} expects a positive integer, got: ${raw}`);
  }
  return value;
}

function parseArgs(argv) {
  const options = {
    mode: "browser",
    app: null,
    durationMs: DEFAULT_DURATION_MS,
    sampleMs: DEFAULT_SAMPLE_MS,
    runs: DEFAULT_RUNS,
    json: false,
    out: null,
    help: false,
  };
  const next = (index, flag) => {
    const value = argv[index + 1];
    if (value == null || value.startsWith("--")) {
      throw new Error(`${flag} requires a value`);
    }
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--mode") {
      const value = next(index, arg);
      index += 1;
      if (value !== "browser" && value !== "app") {
        throw new Error(`--mode expects "browser" or "app", got: ${value}`);
      }
      options.mode = value;
    } else if (arg === "--app") {
      options.app = next(index, arg);
      index += 1;
    } else if (arg === "--duration-ms") {
      options.durationMs = parsePositiveInt(next(index, arg), arg);
      index += 1;
    } else if (arg === "--sample-ms") {
      options.sampleMs = parsePositiveInt(next(index, arg), arg);
      index += 1;
    } else if (arg === "--runs") {
      options.runs = parsePositiveInt(next(index, arg), arg);
      index += 1;
    } else if (arg === "--out") {
      options.out = next(index, arg);
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

async function writeReportFile(outPath, report) {
  if (!outPath) return;
  const resolved = path.resolve(outPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

// ---------------------------------------------------------------------------
// Browser mode (existing Vite + Chromium workspace performance benchmark)
// ---------------------------------------------------------------------------

function listChildPids(parentPid) {
  if (!parentPid) return [];
  if (process.platform === "win32") {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${parentPid}" | Select-Object -ExpandProperty ProcessId`,
      ],
      { encoding: "utf8" },
    ).trim();
    return out ? out.split(/\r?\n/).map(Number).filter(Boolean) : [];
  }
  const out = execFileSync("/bin/ps", ["-ax", "-o", "pid=,ppid="], {
    encoding: "utf8",
  });
  return out
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter(([pid, ppid]) => ppid === parentPid && Number.isFinite(pid))
    .map(([pid]) => pid);
}

function measureProcessTreeRssBytes(rootPid) {
  if (!rootPid) return 0;
  if (process.platform === "win32") {
    const script = `
      $procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, WorkingSetSize;
      $children = @{};
      foreach ($p in $procs) {
        $parent = [int]$p.ParentProcessId;
        if (-not $children.ContainsKey($parent)) { $children[$parent] = @() }
        $children[$parent] += $p;
      }
      $seen = New-Object 'System.Collections.Generic.HashSet[int]';
      $queue = New-Object 'System.Collections.Generic.Queue[int]';
      $queue.Enqueue(${rootPid});
      [long]$sum = 0;
      $count = 0;
      while ($queue.Count -gt 0) {
        $id = $queue.Dequeue();
        if (-not $seen.Add($id)) { continue }
        $row = $procs | Where-Object { [int]$_.ProcessId -eq $id } | Select-Object -First 1;
        if ($row) {
          $sum += [long]$row.WorkingSetSize;
          $count += 1;
        }
        if ($children.ContainsKey($id)) {
          foreach ($child in $children[$id]) { $queue.Enqueue([int]$child.ProcessId) }
        }
      }
      Write-Output "$sum,$count"
    `;
    const out = execFileSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
    }).trim();
    const [sum, count] = out.split(",").map(Number);
    return { rssBytes: sum || 0, processCount: count || 0 };
  }

  const raw = execFileSync("/bin/ps", ["-ax", "-o", "pid=,ppid=,rss="], {
    encoding: "utf8",
  });
  const rows = raw
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter((parts) => parts.length === 3 && parts.every(Number.isFinite));
  const byPid = new Map(rows.map(([pid, ppid, rss]) => [pid, { ppid, rss }]));
  const children = new Map();
  for (const [pid, ppid] of rows) {
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  const seen = new Set();
  const queue = [rootPid];
  let rssKb = 0;
  while (queue.length > 0) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const info = byPid.get(pid);
    if (info) rssKb += info.rss;
    for (const child of children.get(pid) ?? []) queue.push(child);
  }
  return { rssBytes: rssKb * 1024, processCount: seen.size };
}

async function waitForServer(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // retry until vite binds
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for Vite server at ${url}`);
}

async function samplePageMemory(page, cdp, browserPid) {
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  const [counters, heapUsage, details] = await Promise.all([
    cdp.send("Memory.getDOMCounters"),
    cdp.send("Runtime.getHeapUsage"),
    page.evaluate(() => ({
      editorsMounted: document.querySelectorAll(".cm-editor").length,
      terminalsMounted: document.querySelectorAll(".xterm").length,
      domElements: document.getElementsByTagName("*").length,
    })),
  ]);
  const proc = measureProcessTreeRssBytes(browserPid);
  return {
    domNodes: counters.nodes,
    jsEventListeners: counters.jsEventListeners,
    jsHeapUsedMb: toMb(heapUsage.usedSize),
    jsHeapTotalMb: toMb(heapUsage.totalSize),
    editorsMounted: details.editorsMounted,
    terminalsMounted: details.terminalsMounted,
    domElements: details.domElements,
    osRssMb: toMb(proc.rssBytes),
    osProcesses: proc.processCount,
  };
}

async function launchChromium() {
  const args = [
    "--enable-precise-memory-info",
    "--disable-extensions",
    "--no-first-run",
  ];
  const attempts = [
    { label: "playwright-chromium", options: { headless: true, args } },
    { label: "msedge", options: { channel: "msedge", headless: true, args } },
    { label: "chrome", options: { channel: "chrome", headless: true, args } },
  ];
  let lastError;
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch(attempt.options);
      return { browser, channel: attempt.label };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function runBrowserMode(options) {
  const jsonOutput = options.json;
  const viteBin = process.platform === "win32" ? "npx.cmd" : "npx";
  const server = spawn(
    viteBin,
    ["vite", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
    {
      stdio: "ignore",
      shell: process.platform === "win32",
    },
  );

  let browser;
  try {
    await waitForServer(READY_URL);
    const beforePids = new Set(listChildPids(process.pid));
    if (server.pid) beforePids.add(server.pid);
    const launched = await launchChromium();
    browser = launched.browser;
    const afterPids = listChildPids(process.pid);
    const browserPid = afterPids.find((pid) => !beforePids.has(pid)) ?? 0;

    // 1. Cold start + 6-session switching
    const sessionPage = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await sessionPage.addInitScript(() => {
      localStorage.setItem("monocode.newLayoutPromptDismissed", "1");
    });
    const sessionCdp = await sessionPage.context().newCDPSession(sessionPage);
    await sessionPage.goto(`${BASE_URL}/tests/browser/workspace-performance.html`);
    await sessionPage
      .locator('[data-session-drop="workspace-session-0"]')
      .waitFor({ state: "visible", timeout: 60_000 });
    const coldStart = await samplePageMemory(sessionPage, sessionCdp, browserPid);

    const mod = process.platform === "darwin" ? "Meta" : "Control";
    for (let i = 1; i <= 5; i += 1) {
      await sessionPage.keyboard.press(`${mod}+${i + 1}`);
      await sessionPage.waitForTimeout(120);
    }
    const sixSessions = await samplePageMemory(sessionPage, sessionCdp, browserPid);
    await sessionPage.close();

    // 2. 10 mixed tabs (7 CodeMirror editors + 3 terminals) before & after hibernation
    const panePage = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    const paneCdp = await panePage.context().newCDPSession(panePage);
    await panePage.clock.install();
    await panePage.goto(`${BASE_URL}/tests/browser/pane-hibernation.html`);
    await panePage.waitForFunction(
      () =>
        document.querySelectorAll(".cm-editor").length === 7 &&
        document.querySelectorAll(".xterm").length === 3,
      undefined,
      { timeout: 30_000 },
    );
    // Briefly focus a couple tabs so CodeMirror & xterm allocate live viewports/buffers.
    const tabs = panePage.locator('[role="tab"]');
    const tabCount = await tabs.count();
    for (let i = 0; i < Math.min(tabCount, 10); i += 1) {
      await tabs.nth(i).click();
    }
    await tabs.nth(0).click();
    const tenTabsAwake = await samplePageMemory(panePage, paneCdp, browserPid);

    // Advance fake clock past 60s idle threshold to hibernate 9 inactive tabs.
    await panePage.clock.fastForward(61_000);
    await panePage.waitForFunction(
      () =>
        document.querySelectorAll(".cm-editor").length === 1 &&
        document.querySelectorAll(".xterm").length === 0,
      undefined,
      { timeout: 15_000 },
    );
    const tenTabsHibernated = await samplePageMemory(panePage, paneCdp, browserPid);
    await panePage.close();

    const report = {
      platform: process.platform,
      browserChannel: launched.channel,
      coldStart,
      sixSessions,
      tenTabsAwake,
      tenTabsHibernated,
      targets: {
        hibernatedEditorsExpected: 1,
        hibernatedTerminalsExpected: 0,
        hibernationWorked:
          tenTabsHibernated.editorsMounted === 1 &&
          tenTabsHibernated.terminalsMounted === 0 &&
          tenTabsHibernated.domElements < tenTabsAwake.domElements &&
          tenTabsHibernated.domNodes < tenTabsAwake.domNodes,
      },
    };

    if (jsonOutput) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log("\nMonoCode Memory & Hibernation Benchmark\n");
      console.table({
        coldStart,
        sixSessions,
        tenTabsAwake,
        tenTabsHibernated,
      });
      console.log("Targets:", report.targets);
    }

    await writeReportFile(options.out, report);

    if (!report.targets.hibernationWorked) {
      process.exitCode = 1;
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (process.platform === "win32" && server.pid) {
      try {
        execFileSync("taskkill", ["/pid", String(server.pid), "/t", "/f"], {
          stdio: "ignore",
        });
      } catch {
        server.kill("SIGTERM");
      }
    } else {
      server.kill("SIGTERM");
    }
  }
}

// ---------------------------------------------------------------------------
// App mode (Windows Tauri executable)
// ---------------------------------------------------------------------------

let sqliteModulePromise;

async function loadSqlite() {
  if (!sqliteModulePromise) {
    sqliteModulePromise = (async () => {
      const originalEmitWarning = process.emitWarning;
      process.emitWarning = (warning, ...rest) => {
        const message =
          typeof warning === "string" ? warning : (warning?.message ?? "");
        if (/experimental/i.test(message) && /sqlite/i.test(message)) return;
        return originalEmitWarning.call(process, warning, ...rest);
      };
      try {
        return await import("node:sqlite");
      } catch (error) {
        throw new Error(
          `--mode app requires node:sqlite (Node 22.5+). Current Node: ${process.version}. ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        process.emitWarning = originalEmitWarning;
      }
    })();
  }
  return sqliteModulePromise;
}

function listRunningPulseCodePids() {
  if (process.platform !== "win32") return [];
  try {
    const out = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-Process -Name PulseCode -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 15_000 },
    ).trim();
    return out
      ? out
          .split(/\r?\n/)
          .map((line) => Number.parseInt(line.trim(), 10))
          .filter((pid) => Number.isFinite(pid))
      : [];
  } catch {
    return [];
  }
}

async function resolveAppPath(requested) {
  const candidates = [];
  if (requested) {
    candidates.push(path.resolve(requested));
  } else {
    if (process.env.LOCALAPPDATA) {
      candidates.push(
        path.join(process.env.LOCALAPPDATA, "PulseCode", "PulseCode.exe"),
      );
    }
    candidates.push(path.resolve("target", "release", "PulseCode.exe"));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  if (requested) {
    throw new Error(`PulseCode executable not found at --app path: ${candidates[0]}`);
  }
  throw new Error(
    `PulseCode executable not found. Looked in: ${candidates.join(", ")}. Build the app or pass --app <path>.`,
  );
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

async function getFreePort() {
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

function spawnApp(exePath, { dataDir, webviewDir, remoteDebugPort }) {
  const env = {
    ...process.env,
    PULSECODE_DATA_DIR: dataDir,
    WEBVIEW2_USER_DATA_FOLDER: webviewDir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: remoteDebugPort
      ? `--remote-debugging-port=${remoteDebugPort} --remote-allow-origins=*`
      : "",
  };
  const child = spawn(exePath, [], {
    env,
    stdio: "ignore",
    windowsHide: true,
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const onSpawn = () => {
      if (settled) return;
      settled = true;
      child.removeListener("error", onError);
      resolve(child);
    };
    const onError = (error) => {
      if (settled) return;
      settled = true;
      child.removeListener("spawn", onSpawn);
      reject(new Error(`Failed to launch ${exePath}: ${error.message}`));
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);
  });
}

function waitForChildExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (exited) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    child.once("exit", onExit);
  });
}

function isPidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

async function terminateApp(child) {
  if (!child || !child.pid) return;
  const pid = child.pid;
  const exited = waitForChildExit(child, 8_000);
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // Process may already be gone; waitForChildExit handles it.
    }
  } else {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  await exited;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline && isPidAlive(pid)) {
    await delay(100);
  }
}

async function waitForDatabaseReady(dbPath, child, timeoutMs) {
  const { DatabaseSync } = await loadSqlite();
  const deadline = Date.now() + timeoutMs;
  let lastError = "pulsecode.db not created yet";
  let stableCount = null;
  let stableSince = 0;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Init launch exited with code ${child.exitCode} before creating a migrated pulsecode.db`,
      );
    }
    if (existsSync(dbPath)) {
      let db;
      try {
        db = new DatabaseSync(dbPath, { readOnly: true });
        const tableRows = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all();
        const tables = new Set(tableRows.map((row) => row.name));
        const required = ["sessions", "workspace_snapshot", "schema_migrations"];
        const missing = required.filter((name) => !tables.has(name));
        if (missing.length > 0) {
          lastError = `missing tables: ${missing.join(", ")}`;
        } else {
          const row = db
            .prepare("SELECT COUNT(*) AS count FROM schema_migrations")
            .get();
          const count = Number(row?.count ?? 0);
          if (count <= 0) {
            lastError = "schema_migrations has no rows";
          } else if (stableCount === null || stableCount !== count) {
            // Require the migration table to settle so a launch is not cut off
            // halfway through startup migrations.
            stableCount = count;
            stableSince = Date.now();
            lastError = "waiting for migrations to settle";
          } else if (Date.now() - stableSince >= 500) {
            return;
          }
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      } finally {
        try {
          db?.close();
        } catch {
          // Ignore close failure while the app is still starting.
        }
      }
    }
    await delay(200);
  }
  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for migrations in ${dbPath}: ${lastError}`,
  );
}

function buildFixtureBlocks(sessionIndex) {
  const blocks = [];
  for (let turn = 0; turn < 100; turn += 1) {
    blocks.push({
      id: `bench-${sessionIndex}-u${turn}`,
      role: "user",
      text: `Inspect module ${turn}.`,
    });
    blocks.push({
      id: `bench-${sessionIndex}-a${turn}`,
      role: "assistant",
      text:
        `## Module ${turn}\n\nReview [sample.ts](sample.ts).\n\n` +
        `${"This module processes the local sample data and records its result. ".repeat(12)}\n\n` +
        "```typescript\n" +
        Array.from(
          { length: 25 },
          (_, line) => `const value${line} = processItem(${line});`,
        ).join("\n") +
        "\n```",
    });
  }
  return blocks;
}

function buildWorkspaceSnapshot(fixtureCwd) {
  const sessions = Array.from({ length: APP_SESSION_COUNT }, (_, index) => {
    const id = `bench-session-${index + 1}`;
    return {
      id,
      cwd: fixtureCwd,
      harness: "claude",
      model: "claude:sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      title: `Session ${index + 1}`,
    };
  });
  const tabs = sessions.map((session, index) => ({
    kind: "session",
    id: `bench-tab-${index + 1}`,
    layout: { type: "leaf", id: session.id },
    focusedId: session.id,
    editorPanes: [],
    terminalPanes: [],
  }));
  return {
    tabs,
    sessions,
    activeTabId: tabs[0].id,
    projectCwd: fixtureCwd,
    projectTerminals: [],
  };
}

function seedSessionDatabase(dbPath, fixtureCwd, DatabaseSync) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    const columns = db.prepare("PRAGMA table_info(sessions)").all();
    if (columns.length === 0) {
      throw new Error("sessions table is missing from pulsecode.db");
    }
    const baseTime = Date.now() - APP_SESSION_COUNT * 60_000;
    const insertColumns = columns
      .filter(
        (column) =>
          [
            "id",
            "cwd",
            "harness",
            "model",
            "model_settings",
            "runtime_mode",
            "title",
            "provider_session_id",
            "blocks_json",
            "created_at",
            "updated_at",
            "branch",
            "context_used",
            "context_window",
            "archived",
            "pinned",
            "linked_work_item_json",
            "provider_account_id",
            "worktree_cwd",
            "worktree_removed",
            "is_draft",
            "automation_id",
            "queued_messages_json",
            "queue_status",
            "sidebar_hidden",
            "has_user_message",
            "inbox_ask",
          ].includes(column.name) ||
          (column.notnull === 1 && column.dflt_value === null),
      )
      .map((column) => column.name);
    const placeholders = insertColumns.map(() => "?").join(", ");
    const insert = db.prepare(
      `INSERT OR REPLACE INTO sessions (${insertColumns.join(", ")}) VALUES (${placeholders})`,
    );

    const valueForColumn = (name, type, row) => {
      if (Object.prototype.hasOwnProperty.call(row, name)) return row[name];
      if (/json/i.test(name)) return name === "model_settings" ? "{}" : "[]";
      if (/INT|REAL|FLOA|DOUB|NUM|BOOL/i.test(type ?? "")) return 0;
      return "";
    };

    db.exec("BEGIN IMMEDIATE");
    try {
      for (let index = 0; index < APP_SESSION_COUNT; index += 1) {
        const blocks = buildFixtureBlocks(index);
        const timestamp = baseTime + index * 60_000;
        const values = {
          id: `bench-session-${index + 1}`,
          cwd: fixtureCwd,
          harness: "claude",
          model: "claude:sonnet-5",
          model_settings: "{}",
          runtime_mode: "supervised",
          title: `Session ${index + 1}`,
          provider_session_id: null,
          blocks_json: JSON.stringify(blocks),
          created_at: timestamp,
          updated_at: timestamp,
          branch: null,
          context_used: null,
          context_window: null,
          archived: 0,
          pinned: 0,
          linked_work_item_json: null,
          provider_account_id: null,
          worktree_cwd: null,
          worktree_removed: 0,
          is_draft: 0,
          automation_id: null,
          queued_messages_json: "[]",
          queue_status: null,
          sidebar_hidden: 0,
          has_user_message: 1,
          inbox_ask: null,
        };
        const params = columns
          .filter((column) => insertColumns.includes(column.name))
          .map((column) =>
            valueForColumn(column.name, column.type, values),
          );
        insert.run(...params);
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure.
      }
      throw error;
    }

    const snapshot = buildWorkspaceSnapshot(fixtureCwd);
    db.prepare(
      "INSERT OR REPLACE INTO workspace_snapshot (id, snapshot_json, updated_at) VALUES (1, ?, ?)",
    ).run(JSON.stringify(snapshot), Date.now());

    const seeded = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM sessions WHERE id LIKE 'bench-session-%'",
        )
        .get()?.count ?? 0,
    );
    if (seeded !== APP_SESSION_COUNT) {
      throw new Error(
        `Expected ${APP_SESSION_COUNT} seeded sessions, found ${seeded}`,
      );
    }
    const snapshotRow = db
      .prepare("SELECT snapshot_json FROM workspace_snapshot WHERE id = 1")
      .get();
    if (!snapshotRow?.snapshot_json) {
      throw new Error("workspace_snapshot row 1 was not written");
    }
    try {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // Best effort: the next app open will replay the WAL.
    }
  } finally {
    db.close();
  }
}

async function seedSessionDatabaseWithRetry(dbPath, fixtureCwd) {
  const { DatabaseSync } = await loadSqlite();
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      seedSessionDatabase(dbPath, fixtureCwd, DatabaseSync);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/locked|busy/i.test(message) || attempt === 24) throw error;
      await delay(200);
    }
  }
}

function createSamplerScript() {
  return `
param([Parameter(Mandatory=$true)][int]$RootPid)
$ErrorActionPreference = "SilentlyContinue"
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq "quit") { break }
  $procs = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId)
  $children = @{}
  foreach ($p in $procs) {
    $parent = [int]$p.ParentProcessId
    if (-not $children.ContainsKey($parent)) {
      $children[$parent] = New-Object 'System.Collections.Generic.List[int]'
    }
    $children[$parent].Add([int]$p.ProcessId)
  }
  $seen = New-Object 'System.Collections.Generic.HashSet[int]'
  $queue = New-Object 'System.Collections.Generic.Queue[int]'
  $queue.Enqueue($RootPid)
  $ids = New-Object 'System.Collections.Generic.List[int]'
  while ($queue.Count -gt 0) {
    $id = $queue.Dequeue()
    if (-not $seen.Add($id)) { continue }
    $ids.Add($id)
    if ($children.ContainsKey($id)) {
      foreach ($childPid in $children[$id]) { $queue.Enqueue($childPid) }
    }
  }
  [long]$workingSet = 0
  [long]$privateBytes = 0
  [long]$cpuTicks = 0
  $processCount = 0
  if ($ids.Count -gt 0) {
    $live = @(Get-Process -Id $ids.ToArray() -ErrorAction SilentlyContinue)
    foreach ($proc in $live) {
      try {
        $workingSet += [long]$proc.WorkingSet64
        $privateBytes += [long]$proc.PrivateMemorySize64
        $cpuTicks += [long]$proc.TotalProcessorTime.Ticks
        $processCount += 1
      } catch {
        continue
      }
    }
  }
  $rootAlive = $seen.Contains($RootPid)
  $obj = [ordered]@{
    workingSetBytes = $workingSet
    privateBytes = $privateBytes
    cpuTicks = $cpuTicks
    processCount = $processCount
    rootAlive = $rootAlive
  }
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
`;
}

class ProcessSampler {
  constructor(scriptPath, rootPid) {
    this.scriptPath = scriptPath;
    this.rootPid = rootPid;
    this.child = null;
    this.rl = null;
    this.queue = [];
    this.waiter = null;
    this.exited = false;
    this.exitError = null;
    this.stderr = "";
  }

  async start() {
    this.child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        this.scriptPath,
        "-RootPid",
        String(this.rootPid),
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    this.child.on("error", (error) => {
      this.exitError = new Error(`Process sampler failed to start: ${error.message}`);
      this.failWaiter(this.exitError);
    });
    this.child.stderr.on("data", (chunk) => {
      this.stderr += chunk.toString();
      if (this.stderr.length > 4000) this.stderr = this.stderr.slice(-4000);
    });
    this.rl = createInterface({ input: this.child.stdout });
    this.rl.on("line", (line) => {
      if (this.waiter) {
        const waiter = this.waiter;
        this.waiter = null;
        waiter.resolve(line);
      } else {
        this.queue.push(line);
      }
    });
    this.child.on("exit", (code, signal) => {
      this.exited = true;
      const detail = this.stderr.trim();
      const error = new Error(
        `Process sampler exited (code ${code}, signal ${signal})${detail ? `: ${detail}` : ""}`,
      );
      this.exitError = error;
      this.failWaiter(error);
    });
    const readyLine = await this.readLine(30_000);
    let ready;
    try {
      ready = JSON.parse(readyLine);
    } catch {
      throw new Error(`Process sampler emitted unexpected ready line: ${readyLine}`);
    }
    if (!ready?.ready) {
      throw new Error(`Process sampler did not become ready: ${readyLine}`);
    }
  }

  failWaiter(error) {
    if (!this.waiter) return;
    const waiter = this.waiter;
    this.waiter = null;
    waiter.reject(error);
  }

  readLine(timeoutMs) {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift());
    if (this.exited && this.exitError) return Promise.reject(this.exitError);
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        if (this.waiter === entry) this.waiter = null;
        reject(
          new Error(
            `Timed out after ${timeoutMs} ms waiting for process sampler response${this.stderr.trim() ? `: ${this.stderr.trim()}` : ""}`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      this.waiter = entry;
    });
  }

  async sample() {
    if (!this.child?.stdin) throw new Error("Process sampler is not running");
    this.child.stdin.write("sample\n");
    const line = await this.readLine(20_000);
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`Process sampler emitted invalid JSON: ${line}`);
    }
    for (const field of ["workingSetBytes", "privateBytes", "cpuTicks", "processCount"]) {
      if (!Number.isFinite(parsed?.[field])) {
        throw new Error(
          `Process sampler response is missing ${field}: ${line}`,
        );
      }
    }
    return parsed;
  }

  async stop() {
    if (!this.child) return;
    try {
      this.child.stdin.write("quit\n");
      this.child.stdin.end();
    } catch {
      // Sampler may already be gone.
    }
    const exited = await waitForChildExit(this.child, 3_000);
    if (!exited) {
      try {
        this.child.kill();
      } catch {
        // Already exited.
      }
      await waitForChildExit(this.child, 2_000);
    }
    try {
      this.rl?.close();
    } catch {
      // Ignore.
    }
  }
}

async function waitForCdp(port, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const url = `http://127.0.0.1:${port}/json/version`;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `PulseCode exited with code ${child.exitCode} before WebView2 remote debugging came up on port ${port}`,
      );
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // WebView2 not listening yet.
    }
    await delay(250);
  }
  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for WebView2 remote debugging on port ${port}`,
  );
}

async function connectToCdp(port, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
        timeout: 10_000,
      });
    } catch (error) {
      lastError = error;
      await delay(500);
    }
  }
  throw new Error(
    `Failed to attach Playwright to WebView2 on port ${port}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function findAppPage(browser, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let urls = [];
  while (Date.now() < deadline) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    urls = pages.map((page) => page.url());
    const page =
      pages.find((entry) => /^https?:\/\//.test(entry.url()) && !entry.url().includes("devtools")) ??
      pages.find((entry) => entry.url() && entry.url() !== "about:blank");
    if (page) return page;
    await delay(200);
  }
  throw new Error(
    `Timed out waiting for the PulseCode WebView page. Targets: ${urls.length ? urls.join(", ") : "<none>"}`,
  );
}

async function waitForComposerReady(page, timeoutMs = APP_LAUNCH_TIMEOUT_MS) {
  try {
    await page.waitForFunction(
      () =>
        performance.getEntriesByName("pulsecode:composer-ready").length > 0,
      undefined,
      { timeout: timeoutMs },
    );
  } catch (error) {
    const diagnostics = await page
      .evaluate(() => ({
        url: location.href,
        title: document.title,
        splash: Boolean(document.getElementById("boot-splash")),
        composerCount: document.querySelectorAll(
          "[data-composer] textarea:not([disabled])",
        ).length,
        bodyText: (document.body?.innerText ?? "").slice(0, 400),
      }))
      .catch(() => null);
    throw new Error(
      `Timed out waiting for performance mark "pulsecode:composer-ready"${
        diagnostics ? `: ${JSON.stringify(diagnostics)}` : ""
      }${error instanceof Error ? ` (${error.message})` : ""}`,
    );
  }
}

async function inspectWorkspace(page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll("[data-session-card]")];
    const isBusy = (card) => {
      if (
        card.querySelector(
          '[aria-label="Working"], [aria-label="Needs approval"], [aria-label="Needs input"]',
        )
      ) {
        return true;
      }
      const text = card.textContent ?? "";
      return /Working\.\.\.|Need approval|Needs approval|Needs input/.test(text);
    };
    return {
      cardCount: cards.length,
      sessionIds: cards.map((card) => card.getAttribute("data-session-card")),
      busyCount: cards.filter(isBusy).length,
      composerReady: Boolean(
        document.querySelector("[data-composer] textarea:not([disabled])"),
      ),
    };
  });
}

async function waitForSessions(page, timeoutMs = 30_000) {
  try {
    await page.waitForFunction(
      (count) => document.querySelectorAll("[data-session-card]").length >= count,
      APP_SESSION_COUNT,
      { timeout: timeoutMs },
    );
  } catch {
    // The diagnostics below provide the actionable failure.
  }
  const info = await inspectWorkspace(page);
  const expectedIds = Array.from(
    { length: APP_SESSION_COUNT },
    (_, index) => `bench-session-${index + 1}`,
  );
  const missing = expectedIds.filter((id) => !info.sessionIds.includes(id));
  if (info.cardCount < APP_SESSION_COUNT || missing.length > 0) {
    throw new Error(
      `Expected ${APP_SESSION_COUNT} seeded sessions (${expectedIds.join(", ")}), found ${info.cardCount} session card(s): ${info.sessionIds.join(", ") || "<none>"}`,
    );
  }
  return info;
}

async function verifyIdle(page) {
  const info = await inspectWorkspace(page);
  if (info.cardCount < APP_SESSION_COUNT) {
    throw new Error(
      `Workspace lost sessions during settle: expected ${APP_SESSION_COUNT}, found ${info.cardCount}`,
    );
  }
  if (!info.composerReady) {
    throw new Error("Composer textarea is not usable after settle");
  }
  if (info.busyCount > 0) {
    throw new Error(
      `App is not idle after ${APP_SETTLE_MS} ms settle: ${info.busyCount} session card(s) report working or approval state`,
    );
  }
  return info;
}

function buildSampleTargets(durationMs, sampleMs) {
  const targets = [];
  for (let elapsed = 0; elapsed <= durationMs; elapsed += sampleMs) {
    targets.push(elapsed);
  }
  if (targets[targets.length - 1] !== durationMs) targets.push(durationMs);
  return targets;
}

async function sampleRun(sampler, durationMs, sampleMs) {
  const targets = buildSampleTargets(durationMs, sampleMs);
  const samples = [];
  let previousCpuTicks = null;
  let firstCpuTicks = null;
  let lastCpuTicks = null;
  const startedAt = performance.now();

  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index];
    const waitMs = startedAt + target - performance.now();
    if (waitMs > 0) await delay(waitMs);
    const raw = await sampler.sample();
    if (!raw.rootAlive || raw.processCount <= 0) {
      throw new Error(
        `App process tree exited during sampling at t=${target} ms`,
      );
    }
    const elapsed = Math.round(performance.now() - startedAt);
    if (firstCpuTicks === null) firstCpuTicks = raw.cpuTicks;
    lastCpuTicks = raw.cpuTicks;
    const cpuSecondsDelta =
      previousCpuTicks === null
        ? 0
        : Math.max(0, (raw.cpuTicks - previousCpuTicks) / 10_000_000);
    previousCpuTicks = raw.cpuTicks;
    samples.push({
      index,
      tMs: elapsed,
      capturedAt: new Date().toISOString(),
      workingSetMb: toMb(raw.workingSetBytes),
      rssMb: toMb(raw.workingSetBytes),
      privateMb: toMb(raw.privateBytes),
      processCount: raw.processCount,
      cpuSecondsDelta: round(cpuSecondsDelta, 4),
    });
  }

  const elapsedMs =
    samples.length > 1
      ? samples[samples.length - 1].tMs - samples[0].tMs
      : targets[targets.length - 1];
  const cpuSecondsTotal = Math.max(
    0,
    ((lastCpuTicks ?? 0) - (firstCpuTicks ?? 0)) / 10_000_000,
  );
  return { samples, elapsedMs, cpuSecondsTotal };
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const rank = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (rank - lower);
}

function stats(values) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    min: round(min, 1),
    median: round(percentile(values, 50), 1),
    mean: round(mean, 1),
    max: round(max, 1),
    p95: round(percentile(values, 95), 1),
  };
}

function summarizeSamples(samples, durationMs, cpuSecondsTotal, cpuCount) {
  const workingSet = samples.map((sample) => sample.workingSetMb);
  const privateMemory = samples.map((sample) => sample.privateMb);
  const seconds = durationMs / 1000;
  const idleCpuSeconds = round(cpuSecondsTotal, 4);
  const oneCore =
    seconds > 0 ? (idleCpuSeconds / seconds) * 100 : 0;
  return {
    durationMs,
    sampleCount: samples.length,
    workingSetMb: stats(workingSet),
    privateMb: stats(privateMemory),
    finalProcessCount: samples[samples.length - 1]?.processCount ?? 0,
    idleCpuSeconds,
    idleCpuPercentOneCore: round(oneCore, 2),
    idleCpuPercentAllCores: round(oneCore / Math.max(1, cpuCount), 2),
  };
}

function formatRunTable(report, runResults) {
  const rowFor = (summary, run) => ({
    run: run ?? "all",
    "WS min MB": summary.workingSetMb.min,
    "WS median MB": summary.workingSetMb.median,
    "WS mean MB": summary.workingSetMb.mean,
    "WS p95 MB": summary.workingSetMb.p95,
    "WS max MB": summary.workingSetMb.max,
    "Private min MB": summary.privateMb.min,
    "Private median MB": summary.privateMb.median,
    "Private p95 MB": summary.privateMb.p95,
    "Private max MB": summary.privateMb.max,
    processes: summary.finalProcessCount,
    "idle CPU s": summary.idleCpuSeconds,
    "CPU % 1 core": summary.idleCpuPercentOneCore,
    "CPU % all cores": summary.idleCpuPercentAllCores,
    samples: summary.sampleCount,
  });
  const rows = runResults.map((run) => rowFor(run.summary, run.run));
  if (runResults.length > 1) {
    rows.push(rowFor(report.summary, "all"));
  }
  return rows;
}

async function runAppMode(options) {
  if (process.platform !== "win32") {
    throw new Error(
      `--mode app benchmarks the installed Windows Tauri app and requires win32 (current: ${process.platform})`,
    );
  }

  const runningPids = listRunningPulseCodePids();
  if (runningPids.length > 0) {
    throw new Error(
      `Refusing to benchmark: PulseCode is already running (PID ${runningPids.join(", ")}). Quit it so the benchmark can cold-start an isolated instance.`,
    );
  }

  const appPath = await resolveAppPath(options.app);
  const appStat = await stat(appPath);
  const appSha256 = await hashFile(appPath);
  const capturedAt = new Date().toISOString();
  const cpuCount = os.cpus().length || 1;
  const platform = {
    os: process.platform,
    release: os.release(),
    version: os.version?.() ?? "",
    arch: process.arch,
    cpus: cpuCount,
    cpuModel: os.cpus()[0]?.model ?? "",
    totalMemoryMb: Math.round(os.totalmem() / (1024 * 1024)),
    nodeVersion: process.version,
  };

  const baseDir = await mkdtemp(path.join(os.tmpdir(), "pulsecode-bench-"));
  const fixtureProjectDir = path.join(baseDir, "fixture-project");
  const fixtureCwd = fixtureProjectDir.replace(/\\/g, "/");
  const samplerScriptPath = path.join(baseDir, "sampler.ps1");
  const runResults = [];

  try {
    await mkdir(fixtureProjectDir, { recursive: true });
    await writeFile(
      path.join(fixtureProjectDir, "sample.ts"),
      `${Array.from({ length: 80 }, (_, index) => `export const value${index} = ${index};`).join("\n")}\n`,
      "utf8",
    );
    try {
      execFileSync("git", ["init", "-q"], {
        cwd: fixtureProjectDir,
        stdio: "ignore",
        windowsHide: true,
        timeout: 5_000,
      });
    } catch {
      // Git is optional for the fixture project.
    }
    await writeFile(samplerScriptPath, createSamplerScript(), "utf8");

    for (let runIndex = 1; runIndex <= options.runs; runIndex += 1) {
      const runDir = path.join(baseDir, `run-${runIndex}`);
      const dataDir = path.join(runDir, "data");
      const webviewInitDir = path.join(runDir, "webview-init");
      const webviewRunDir = path.join(runDir, "webview-run");
      await mkdir(dataDir, { recursive: true });
      await mkdir(webviewInitDir, { recursive: true });
      await mkdir(webviewRunDir, { recursive: true });
      const dbPath = path.join(dataDir, "pulsecode.db");

      let initChild = null;
      let runChild = null;
      let browser = null;
      let sampler = null;
      try {
        // First launch lets the app's own migrations create pulsecode.db.
        initChild = await spawnApp(appPath, {
          dataDir,
          webviewDir: webviewInitDir,
          remoteDebugPort: null,
        });
        await waitForDatabaseReady(dbPath, initChild, APP_LAUNCH_TIMEOUT_MS);
        await terminateApp(initChild);
        initChild = null;
        await delay(200);

        await seedSessionDatabaseWithRetry(dbPath, fixtureCwd);

        const port = await getFreePort();
        runChild = await spawnApp(appPath, {
          dataDir,
          webviewDir: webviewRunDir,
          remoteDebugPort: port,
        });
        await waitForCdp(port, runChild, APP_LAUNCH_TIMEOUT_MS);
        browser = await connectToCdp(port);
        const page = await findAppPage(browser, APP_LAUNCH_TIMEOUT_MS);
        await waitForComposerReady(page, APP_LAUNCH_TIMEOUT_MS);
        await waitForSessions(page, APP_LAUNCH_TIMEOUT_MS);
        await delay(APP_SETTLE_MS);
        await verifyIdle(page);

        sampler = new ProcessSampler(samplerScriptPath, runChild.pid);
        await sampler.start();
        const { samples, elapsedMs, cpuSecondsTotal } = await sampleRun(
          sampler,
          options.durationMs,
          options.sampleMs,
        );
        await sampler.stop();
        sampler = null;

        const summary = summarizeSamples(
          samples,
          elapsedMs,
          cpuSecondsTotal,
          cpuCount,
        );
        runResults.push({
          run: runIndex,
          samples,
          summary,
        });
      } finally {
        if (sampler) await sampler.stop().catch(() => {});
        if (browser) {
          await Promise.race([
            browser.close().catch(() => {}),
            delay(5_000),
          ]);
        }
        if (runChild) await terminateApp(runChild);
        if (initChild) await terminateApp(initChild);
        await rm(runDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    const allSamples = runResults.flatMap((run) => run.samples);
    const totalDurationMs = runResults.reduce(
      (sum, run) => sum + run.summary.durationMs,
      0,
    );
    const totalCpuSeconds = runResults.reduce(
      (sum, run) => sum + run.summary.idleCpuSeconds,
      0,
    );
    const overall = summarizeSamples(
      allSamples,
      totalDurationMs,
      totalCpuSeconds,
      cpuCount,
    );
    overall.runCount = runResults.length;

    const report = {
      schemaVersion: 1,
      kind: "pulsecode-memory-benchmark",
      capturedAt,
      platform,
      app: {
        path: appPath,
        sha256: appSha256,
        sizeBytes: appStat.size,
        sizeMb: toMb(appStat.size),
      },
      config: {
        mode: "app",
        runs: options.runs,
        durationMs: options.durationMs,
        sampleMs: options.sampleMs,
        settleMs: APP_SETTLE_MS,
        sessionCount: APP_SESSION_COUNT,
      },
      fixture: {
        sessionCount: APP_SESSION_COUNT,
        projectDir: path.basename(fixtureProjectDir),
      },
      runs: runResults,
      summary: overall,
    };

    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log("\nPulseCode Windows App Memory Benchmark\n");
      console.log(`App: ${report.app.path}`);
      console.log(
        `SHA-256: ${report.app.sha256} (${report.app.sizeMb} MB, ${report.app.sizeBytes} bytes)`,
      );
      console.log(
        `Platform: ${report.platform.os} ${report.platform.release} ${report.platform.arch}, ${report.platform.cpus} logical CPU(s), ${report.platform.totalMemoryMb} MB RAM`,
      );
      console.log(
        `Fixture: ${report.fixture.sessionCount} sessions in ${report.fixture.projectDir}`,
      );
      console.log(
        `Config: ${report.config.runs} run(s), ${report.config.durationMs} ms window, ${report.config.sampleMs} ms interval, ${report.config.settleMs} ms settle`,
      );
      console.table(formatRunTable(report, runResults));
      console.log(
        `rssMb equals workingSetMb on Windows (working set; shared pages may be counted in multiple processes). Idle CPU is normalized by ${report.platform.cpus} logical core(s).`,
      );
    }

    await writeReportFile(options.out, report);
  } finally {
    await rm(baseDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }
  if (options.mode === "app") {
    await runAppMode(options);
  } else {
    await runBrowserMode(options);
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

try {
  await main();
  exitAfterFlush(0);
} catch (error) {
  console.error(
    `bench-memory failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  exitAfterFlush(1);
}
