import { listDir, type FsEntry } from "../../../platform/tauri/fs";
import { pathSegments } from "./fileName";
import { joinPath, parentPath } from "../../../shared/lib/paths";

const expandedByProject = new Map<string, Set<string>>();
const selectedByProject = new Map<string, string | null>();
const dirs = new Map<string, FsEntry[]>();
const listeners = new Set<{ listener: () => void; scope?: string }>();

const REFRESH_MS = 500;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshing = false;
let pendingRefreshAll = false;
const pendingRefreshScopes = new Set<string>();

function normalizeDirPath(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return slashed || "/";
}

function foldDirPath(path: string): string {
  return /^[A-Za-z]:(?:\/|$)/.test(path) ? path.toLowerCase() : path;
}

export function isPathWithinScope(path: string, scope: string): boolean {
  const normPath = foldDirPath(normalizeDirPath(path));
  const normScope = foldDirPath(normalizeDirPath(scope));
  if (normScope === "/") return true;
  return normPath === normScope || normPath.startsWith(`${normScope}/`);
}

function scopesOverlap(a: string, b: string): boolean {
  return isPathWithinScope(a, b) || isPathWithinScope(b, a);
}

export function loadExpanded(cwd: string): Set<string> {
  const saved = expandedByProject.get(cwd);
  return saved ? new Set(saved) : new Set([cwd]);
}

export function saveExpanded(cwd: string, expanded: Set<string>) {
  expandedByProject.set(cwd, new Set(expanded));
}

export function loadSelected(cwd: string): string | null {
  return selectedByProject.get(cwd) ?? null;
}

export function saveSelected(cwd: string, path: string | null) {
  selectedByProject.set(cwd, path);
}

/** Cached `listDir` — same path stays instant when the tree remounts. */
export function peekDir(path: string): FsEntry[] | null {
  return dirs.get(path) ?? null;
}

export function listCachedDir(path: string): Promise<FsEntry[]> {
  const hit = dirs.get(path);
  if (hit) return Promise.resolve(hit);
  return listDir(path).then((entries) => {
    dirs.set(path, entries);
    return entries;
  });
}

export function refreshDir(path: string): Promise<FsEntry[]> {
  dirs.delete(path);
  return listCachedDir(path);
}

export function forgetDir(path: string) {
  for (const key of [...dirs.keys()]) {
    if (isPathWithinScope(key, path)) dirs.delete(key);
  }
}

/** Re-list cached folders (optionally scoped to a project or directory subtree). */
export async function refreshCachedDirs(scope?: string): Promise<void> {
  const paths = scope
    ? [...dirs.keys()].filter((path) => isPathWithinScope(path, scope))
    : [...dirs.keys()];
  if (paths.length === 0) return;
  await Promise.all(
    paths.map((path) =>
      refreshDir(path).catch(() => {
        forgetDir(path);
      }),
    ),
  );
}

export function subscribeDirsChanged(
  listener: () => void,
  scope?: string,
): () => void {
  const entry = { listener, scope: scope ? normalizeDirPath(scope) : undefined };
  listeners.add(entry);
  return () => {
    listeners.delete(entry);
  };
}

/** Reload the explorer cache after an agent/shell write (debounced). */
export function notifyDirsChanged(scope?: string) {
  if (typeof document !== "undefined" && document.hidden) return;
  if (!scope) {
    pendingRefreshAll = true;
    pendingRefreshScopes.clear();
  } else if (!pendingRefreshAll) {
    pendingRefreshScopes.add(normalizeDirPath(scope));
  }
  scheduleRefresh();
}

function scheduleRefresh() {
  if (refreshTimer != null) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void runRefresh();
  }, REFRESH_MS);
}

async function runRefresh() {
  if (refreshing) return;
  const refreshAll = pendingRefreshAll;
  const scopes = refreshAll ? [] : [...pendingRefreshScopes];
  pendingRefreshAll = false;
  pendingRefreshScopes.clear();
  if (!refreshAll && scopes.length === 0) return;

  refreshing = true;
  try {
    if (refreshAll) {
      await refreshCachedDirs();
    } else {
      const paths = [...dirs.keys()].filter((path) =>
        scopes.some((scope) => isPathWithinScope(path, scope)),
      );
      if (paths.length > 0) {
        await Promise.all(
          paths.map((path) =>
            refreshDir(path).catch(() => {
              forgetDir(path);
            }),
          ),
        );
      }
    }
    for (const entry of listeners) {
      if (
        refreshAll ||
        !entry.scope ||
        scopes.some((scope) => scopesOverlap(scope, entry.scope!))
      ) {
        entry.listener();
      }
    }
  } finally {
    refreshing = false;
    if (pendingRefreshAll || pendingRefreshScopes.size > 0) {
      scheduleRefresh();
    }
  }
}

/** Folder to create into, given the explorer selection. */
export function createParentOf(cwd: string, selectedPath: string | null): string {
  if (!selectedPath || selectedPath === cwd) return cwd;
  const parent = parentPath(selectedPath);
  const entry = peekDir(parent)?.find((e) => e.path === selectedPath);
  if (entry?.isDir) return selectedPath;
  if (entry && !entry.isDir) return parent;
  if (peekDir(selectedPath)) return selectedPath;
  return parent;
}

/** Directories whose children change when creating `name` under `parent`. */
export function dirsTouchedByCreate(parent: string, name: string): string[] {
  const segments = pathSegments(name);
  const out = [parent];
  let cur = parent;
  for (let i = 0; i < segments.length - 1; i++) {
    cur = joinPath(cur, segments[i]);
    out.push(cur);
  }
  return out;
}

export function dirsTouchedByMove(from: string, to: string): string[] {
  const fromParent = parentPath(from);
  const toParent = parentPath(to);
  return fromParent === toParent ? [fromParent] : [fromParent, toParent];
}

/** True when a directory listing error indicates the folder no longer exists. */
export function isMissingFolderError(error: string | null | undefined): boolean {
  if (!error) return false;
  return /os error (?:2|3)\b|no such file or directory|cannot find the path specified|cannot find the file specified|ENOENT/i.test(
    error,
  );
}

/** Rebase cached explorer state when a project folder is relinked from `from` to `to`. */
export function rebaseFileTreeProject(from: string, to: string): void {
  const normFrom = normalizeDirPath(from);
  const normTo = normalizeDirPath(to);
  if (normFrom === normTo) return;
  const rewrite = (path: string): string => {
    const norm = normalizeDirPath(path);
    if (norm === normFrom) return normTo;
    if (norm.startsWith(`${normFrom}/`)) {
      return `${normTo}${norm.slice(normFrom.length)}`;
    }
    return path;
  };
  const nextDirs = new Map<string, FsEntry[]>();
  for (const [key, entries] of dirs) {
    if (isPathWithinScope(key, normFrom)) {
      nextDirs.set(
        rewrite(key),
        entries.map((entry) => ({ ...entry, path: rewrite(entry.path) })),
      );
    } else {
      nextDirs.set(key, entries);
    }
  }
  dirs.clear();
  for (const [k, v] of nextDirs) dirs.set(k, v);
}
