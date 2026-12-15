import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";

export type LspSeverity = "error" | "warning" | "info" | "hint";

export type LspDiagnostic = {
  path: string;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  severity: LspSeverity;
  code?: string | null;
  source?: string | null;
  message: string;
};

export type LspDiagnosticsEvent = {
  workspaceRoot: string;
  path: string;
  diagnostics: LspDiagnostic[];
};

export type LspServerStatus = {
  kind: "typescript" | "rust" | "python";
  state: string;
  binaryPath?: string | null;
  message?: string | null;
};

export type LspWorkspaceCheckResult = {
  workspaceRoot: string;
  diagnostics: LspDiagnostic[];
  statuses: LspServerStatus[];
  checkedSources: string[];
};

export type LspAutoFixRunStatus = {
  phase: "checking" | "fixing";
  attempt: number;
  maxRetries: number;
  errorCount?: number;
};

const EMPTY_DIAGNOSTICS: LspDiagnostic[] = [];
const EMPTY_ERROR_COUNTS = new Map<string, number>();

export function normalizeDiagnosticPath(raw: string): string {
  const trimmed = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!trimmed) return raw.trim().startsWith("/") ? "/" : "";
  if (/^[A-Za-z]:/.test(trimmed)) {
    return trimmed[0].toLowerCase() + trimmed.slice(1);
  }
  return trimmed;
}

const diagnosticsByWorkspace = new Map<string, Map<string, LspDiagnostic[]>>();
const serverStatusesByWorkspace = new Map<string, LspServerStatus[]>();
const autoFixStatusesBySession = new Map<string, LspAutoFixRunStatus>();
const checkingWorkspaces = new Set<string>();

// Referentially stable caches for useSyncExternalStore
const workspaceListCache = new Map<string, LspDiagnostic[]>();
const workspaceCountsCache = new Map<string, Map<string, number>>();
const fileDiagnosticsCache = new Map<string, LspDiagnostic[]>();

const listeners = new Set<() => void>();
let listenerInitialized = false;
let unlistenFn: UnlistenFn | null = null;

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function invalidateWorkspaceCaches(wsKey: string) {
  workspaceListCache.delete(wsKey);
  workspaceCountsCache.delete(wsKey);
  const prefix = `${wsKey}\0`;
  for (const key of fileDiagnosticsCache.keys()) {
    if (key.startsWith(prefix)) {
      fileDiagnosticsCache.delete(key);
    }
  }
}

function severityRank(severity: LspSeverity): number {
  switch (severity) {
    case "error":
      return 0;
    case "warning":
      return 1;
    case "info":
      return 2;
    case "hint":
      return 3;
  }
}

export function sortDiagnostics(diags: LspDiagnostic[]): LspDiagnostic[] {
  return [...diags].sort((a, b) => {
    const sev = severityRank(a.severity) - severityRank(b.severity);
    if (sev !== 0) return sev;
    const pathCmp = a.path.localeCompare(b.path);
    if (pathCmp !== 0) return pathCmp;
    if (a.startLine !== b.startLine) return a.startLine - b.startLine;
    return a.startCol - b.startCol;
  });
}

export function ensureLspListener() {
  if (listenerInitialized) return;
  listenerInitialized = true;
  if (
    typeof window === "undefined" ||
    !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  ) {
    return;
  }
  void listen<LspDiagnosticsEvent>("lsp:diagnostics", (event) => {
    const payload = event.payload;
    if (!payload?.workspaceRoot || !payload?.path) return;
    setFileDiagnostics(
      payload.workspaceRoot,
      payload.path,
      payload.diagnostics ?? [],
    );
  })
    .then((unlisten) => {
      unlistenFn = unlisten;
    })
    .catch(() => {
      listenerInitialized = false;
    });
}

export function teardownLspListenerForTest() {
  unlistenFn?.();
  unlistenFn = null;
  listenerInitialized = false;
}

export function setFileDiagnostics(
  workspaceRoot: string,
  path: string,
  diagnostics: LspDiagnostic[],
) {
  const wsKey = normalizeDiagnosticPath(workspaceRoot);
  const fileKey = normalizeDiagnosticPath(path);
  let wsMap = diagnosticsByWorkspace.get(wsKey);
  if (!wsMap) {
    wsMap = new Map();
    diagnosticsByWorkspace.set(wsKey, wsMap);
  }
  if (diagnostics.length === 0) {
    wsMap.delete(fileKey);
  } else {
    wsMap.set(fileKey, diagnostics);
  }
  invalidateWorkspaceCaches(wsKey);
  emit();
}

export function applyWorkspaceCheckResult(result: LspWorkspaceCheckResult) {
  const wsKey = normalizeDiagnosticPath(result.workspaceRoot);
  const grouped = new Map<string, LspDiagnostic[]>();
  for (const diag of result.diagnostics) {
    const fileKey = normalizeDiagnosticPath(diag.path);
    const list = grouped.get(fileKey);
    if (list) {
      list.push(diag);
    } else {
      grouped.set(fileKey, [diag]);
    }
  }
  diagnosticsByWorkspace.set(wsKey, grouped);
  serverStatusesByWorkspace.set(wsKey, result.statuses);
  invalidateWorkspaceCaches(wsKey);
  emit();
}

export function setWorkspaceChecking(workspaceRoot: string, checking: boolean) {
  const wsKey = normalizeDiagnosticPath(workspaceRoot);
  const had = checkingWorkspaces.has(wsKey);
  if (checking && !had) {
    checkingWorkspaces.add(wsKey);
    emit();
  } else if (!checking && had) {
    checkingWorkspaces.delete(wsKey);
    emit();
  }
}

export function setAutoFixStatus(
  sessionId: string,
  status: LspAutoFixRunStatus | null,
) {
  if (!sessionId) return;
  if (status === null) {
    if (autoFixStatusesBySession.delete(sessionId)) {
      emit();
    }
    return;
  }
  autoFixStatusesBySession.set(sessionId, status);
  emit();
}

export function clearWorkspaceDiagnostics(workspaceRoot: string) {
  const wsKey = normalizeDiagnosticPath(workspaceRoot);
  diagnosticsByWorkspace.delete(wsKey);
  serverStatusesByWorkspace.delete(wsKey);
  checkingWorkspaces.delete(wsKey);
  invalidateWorkspaceCaches(wsKey);
  emit();
}

export function resetDiagnosticsStoreForTest() {
  diagnosticsByWorkspace.clear();
  serverStatusesByWorkspace.clear();
  autoFixStatusesBySession.clear();
  checkingWorkspaces.clear();
  workspaceListCache.clear();
  workspaceCountsCache.clear();
  fileDiagnosticsCache.clear();
  emit();
}

export function getWorkspaceDiagnostics(workspaceRoot: string): LspDiagnostic[] {
  if (!workspaceRoot) return EMPTY_DIAGNOSTICS;
  const wsKey = normalizeDiagnosticPath(workspaceRoot);
  const cached = workspaceListCache.get(wsKey);
  if (cached) return cached;
  const wsMap = diagnosticsByWorkspace.get(wsKey);
  if (!wsMap || wsMap.size === 0) {
    workspaceListCache.set(wsKey, EMPTY_DIAGNOSTICS);
    return EMPTY_DIAGNOSTICS;
  }
  const all: LspDiagnostic[] = [];
  for (const list of wsMap.values()) {
    all.push(...list);
  }
  const sorted = sortDiagnostics(all);
  workspaceListCache.set(wsKey, sorted);
  return sorted;
}

export function getFileLspDiagnostics(
  workspaceRoot: string,
  filePath: string,
): LspDiagnostic[] {
  if (!workspaceRoot || !filePath) return EMPTY_DIAGNOSTICS;
  const wsKey = normalizeDiagnosticPath(workspaceRoot);
  const fileKey = normalizeDiagnosticPath(filePath);
  const cacheKey = `${wsKey}\0${fileKey}`;
  const cached = fileDiagnosticsCache.get(cacheKey);
  if (cached) return cached;
  const list = diagnosticsByWorkspace.get(wsKey)?.get(fileKey) ?? EMPTY_DIAGNOSTICS;
  fileDiagnosticsCache.set(cacheKey, list);
  return list;
}

export function getWorkspaceErrorCountsByPath(
  workspaceRoot: string,
): Map<string, number> {
  if (!workspaceRoot) return EMPTY_ERROR_COUNTS;
  const wsKey = normalizeDiagnosticPath(workspaceRoot);
  const cached = workspaceCountsCache.get(wsKey);
  if (cached) return cached;
  const wsMap = diagnosticsByWorkspace.get(wsKey);
  if (!wsMap || wsMap.size === 0) {
    workspaceCountsCache.set(wsKey, EMPTY_ERROR_COUNTS);
    return EMPTY_ERROR_COUNTS;
  }
  const counts = new Map<string, number>();
  for (const [fileKey, list] of wsMap.entries()) {
    let errCount = 0;
    for (const d of list) {
      if (d.severity === "error") errCount += 1;
    }
    if (errCount > 0) {
      counts.set(fileKey, errCount);
    }
  }
  workspaceCountsCache.set(wsKey, counts);
  return counts;
}

export function summarizeDiagnostics(diags: readonly LspDiagnostic[]) {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  let hints = 0;
  for (const d of diags) {
    if (d.severity === "error") errors += 1;
    else if (d.severity === "warning") warnings += 1;
    else if (d.severity === "info") infos += 1;
    else hints += 1;
  }
  return { errors, warnings, infos, hints, total: diags.length };
}

export async function runWorkspaceLspCheck(
  workspaceRoot: string,
  paths?: string[],
): Promise<LspWorkspaceCheckResult | null> {
  if (!workspaceRoot) return null;
  setWorkspaceChecking(workspaceRoot, true);
  try {
    const result = await invoke<LspWorkspaceCheckResult>(
      "lsp_run_workspace_check",
      {
        workspaceRoot,
        paths: paths ?? null,
      },
    );
    applyWorkspaceCheckResult(result);
    return result;
  } catch {
    return null;
  } finally {
    setWorkspaceChecking(workspaceRoot, false);
  }
}

function subscribe(listener: () => void) {
  ensureLspListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWorkspaceDiagnostics(workspaceRoot: string): LspDiagnostic[] {
  return useSyncExternalStore(subscribe, () =>
    getWorkspaceDiagnostics(workspaceRoot),
  );
}

export function useFileLspDiagnostics(
  workspaceRoot: string,
  filePath: string,
): LspDiagnostic[] {
  return useSyncExternalStore(subscribe, () =>
    getFileLspDiagnostics(workspaceRoot, filePath),
  );
}

export function useWorkspaceErrorCounts(
  workspaceRoot: string,
): Map<string, number> {
  return useSyncExternalStore(subscribe, () =>
    getWorkspaceErrorCountsByPath(workspaceRoot),
  );
}

export function useWorkspaceChecking(workspaceRoot: string): boolean {
  return useSyncExternalStore(subscribe, () =>
    workspaceRoot
      ? checkingWorkspaces.has(normalizeDiagnosticPath(workspaceRoot))
      : false,
  );
}

export function useLspAutoFixStatus(
  sessionId: string | null | undefined,
): LspAutoFixRunStatus | null {
  return useSyncExternalStore(subscribe, () =>
    sessionId ? (autoFixStatusesBySession.get(sessionId) ?? null) : null,
  );
}
