import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";

export type WorktreeHookInspection = {
  repoRoot: string;
  sha256: string;
  files: string[];
  copyFiles: string[];
  symlinkDirs: string[];
  setupCommand: string | null;
  teardownCommand: string | null;
  trusted: boolean;
  configError?: string;
};

export type WorktreeHookEvent = {
  runId: string;
  worktreePath: string;
  phase: "setup" | "teardown";
  kind: "log" | "done" | "error";
  line?: string;
  exitCode?: number | null;
  error?: string;
};

export type WorktreeHookRunResult = {
  runId: string;
  copiedFiles: string[];
  linkedDirs: string[];
  exitCode: number | null;
  cancelled: boolean;
  logs: string[];
};

export type ActiveHookRun = {
  runId: string;
  worktreePath: string;
  branch: string | null;
  status: "running" | "done" | "error" | "cancelled";
  logs: string[];
  error?: string;
  updatedAt: number;
};

export type WorktreeHookTrustRequest = {
  cwd: string;
  inspection: WorktreeHookInspection;
  resolve: (trusted: boolean) => void;
};

export type PrepareWorktreeHooksResult =
  | { status: "none" }
  | { status: "skipped_untrusted" }
  | { status: "ran"; result: WorktreeHookRunResult };

type StoreState = {
  pendingTrust: WorktreeHookTrustRequest | null;
  runs: ActiveHookRun[];
};

const MAX_DISPLAY_LOGS = 80;
const AUTO_DISMISS_MS = 4_000;
const listeners = new Set<() => void>();
const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();

let state: StoreState = {
  pendingTrust: null,
  runs: [],
};

let eventBridge: Promise<UnlistenFn> | null = null;

function emitStore() {
  for (const listener of listeners) listener();
}

function updateRuns(updater: (runs: ActiveHookRun[]) => ActiveHookRun[]) {
  state = { ...state, runs: updater(state.runs) };
  emitStore();
}

function scheduleDismiss(runId: string) {
  const existing = dismissTimers.get(runId);
  if (existing) clearTimeout(existing);
  dismissTimers.set(
    runId,
    setTimeout(() => {
      dismissTimers.delete(runId);
      dismissHookRun(runId);
    }, AUTO_DISMISS_MS),
  );
}

function ensureEventListener() {
  if (eventBridge || !isTauri()) return;
  eventBridge = listen<WorktreeHookEvent>("pulsecode:worktree-hook", (event) => {
    const payload = event.payload;
    if (!payload) return;
    updateRuns((runs) =>
      runs.map((run) => {
        if (run.runId !== payload.runId) return run;
        if (payload.kind === "log" && payload.line !== undefined) {
          const nextLogs = [...run.logs, payload.line];
          if (nextLogs.length > MAX_DISPLAY_LOGS) {
            nextLogs.splice(0, nextLogs.length - MAX_DISPLAY_LOGS);
          }
          return { ...run, logs: nextLogs, updatedAt: Date.now() };
        }
        if (payload.kind === "done") {
          scheduleDismiss(run.runId);
          return { ...run, status: "done", updatedAt: Date.now() };
        }
        return {
          ...run,
          status: payload.error?.toLowerCase().includes("cancelled")
            ? "cancelled"
            : "error",
          error: payload.error,
          updatedAt: Date.now(),
        };
      }),
    );
  }).catch(() => {
    eventBridge = null;
    return () => {};
  });
}

export function subscribeWorktreeHookState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWorktreeHookState(): StoreState {
  return state;
}

export function dismissHookRun(runId: string) {
  const timer = dismissTimers.get(runId);
  if (timer) {
    clearTimeout(timer);
    dismissTimers.delete(runId);
  }
  updateRuns((runs) => runs.filter((run) => run.runId !== runId));
}

export function resolvePendingWorktreeHookTrust(trusted: boolean) {
  const pending = state.pendingTrust;
  if (!pending) return;
  state = { ...state, pendingTrust: null };
  emitStore();
  pending.resolve(trusted);
}

export function requestWorktreeHookTrust(
  cwd: string,
  inspection: WorktreeHookInspection,
): Promise<boolean> {
  return new Promise((resolve) => {
    const previous = state.pendingTrust;
    if (previous) previous.resolve(false);
    state = {
      ...state,
      pendingTrust: { cwd, inspection, resolve },
    };
    emitStore();
  });
}

function canUseLocalHooks(cwd: string): boolean {
  return isTauri() && !cwd.startsWith(REMOTE_PATH_PREFIX);
}

export async function inspectWorktreeHooks(
  cwd: string,
): Promise<WorktreeHookInspection | null> {
  if (!canUseLocalHooks(cwd)) return null;
  return invoke<WorktreeHookInspection | null>("worktree_hooks_inspect", { cwd });
}

export async function trustWorktreeHooks(
  cwd: string,
  sha256: string,
): Promise<void> {
  if (!canUseLocalHooks(cwd)) return;
  await invoke<void>("worktree_hooks_trust", { cwd, sha256 });
}

export async function revokeWorktreeHooks(cwd: string): Promise<void> {
  if (!canUseLocalHooks(cwd)) return;
  await invoke<void>("worktree_hooks_revoke", { cwd });
}

export async function cancelWorktreeSetupHook(runId: string): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>("worktree_hooks_cancel", { runId });
}

export async function runWorktreeSetupHook(
  cwd: string,
  worktreePath: string,
  branch: string | null,
  runId = `hook-${crypto.randomUUID()}`,
): Promise<WorktreeHookRunResult> {
  ensureEventListener();
  const started: ActiveHookRun = {
    runId,
    worktreePath,
    branch,
    status: "running",
    logs: [],
    updatedAt: Date.now(),
  };
  updateRuns((runs) => [...runs.filter((run) => run.runId !== runId), started]);
  try {
    const result = await invoke<WorktreeHookRunResult>(
      "worktree_hooks_run_setup",
      {
        cwd,
        worktreePath,
        branch,
        runId,
      },
    );
    updateRuns((runs) =>
      runs.map((run) =>
        run.runId === runId
          ? {
              ...run,
              status: result.cancelled ? "cancelled" : "done",
              logs: result.logs.length ? result.logs : run.logs,
              updatedAt: Date.now(),
            }
          : run,
      ),
    );
    scheduleDismiss(runId);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateRuns((runs) =>
      runs.map((run) =>
        run.runId === runId
          ? {
              ...run,
              status: "error",
              error: message,
              updatedAt: Date.now(),
            }
          : run,
      ),
    );
    throw error;
  }
}

export async function prepareWorktreeWithHooks(
  cwd: string,
  worktreePath: string,
  branch: string | null,
  options?: { interactive?: boolean },
): Promise<PrepareWorktreeHooksResult> {
  if (!canUseLocalHooks(cwd)) return { status: "none" };
  const inspection = await inspectWorktreeHooks(cwd);
  if (!inspection) return { status: "none" };
  if (inspection.configError) {
    throw new Error(inspection.configError);
  }
  const interactive = options?.interactive ?? true;
  if (!inspection.trusted) {
    if (!interactive) {
      return { status: "skipped_untrusted" };
    }
    const accepted = await requestWorktreeHookTrust(cwd, inspection);
    if (!accepted) {
      return { status: "skipped_untrusted" };
    }
    await trustWorktreeHooks(cwd, inspection.sha256);
  }
  const result = await runWorktreeSetupHook(cwd, worktreePath, branch);
  return { status: "ran", result };
}
