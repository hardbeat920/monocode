import { pathKey, prettyCwd, slash } from "../../../shared/lib/paths";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { schedulePreferencesMirror } from "../../settings/model/kvPreferences";

const KEY = "pulsecode.recentProjects";
const RAIL_ORDER_KEY = "pulsecode.projectRailOrder";
const RAIL_PINNED_KEY = "pulsecode.projectRailPinned";
const ARCHIVED_KEY = "pulsecode.archivedProjects";
const ARCHIVED_CHANGED = "pulsecode:archived-projects-changed";
const PROJECT_PATHS_CHANGED = "pulsecode:project-paths-changed";
const MAX = 20;

export type RecentProject = {
  path: string;
  openedAt: number;
};

export type ArchivedProject = {
  path: string;
  archivedAt: number;
};

export function normalizeProjectPath(path: string): string {
  return slash(path).replace(/\/+$/, "") || "/";
}

function normalize(path: string): string {
  return normalizeProjectPath(path);
}

/**
 * Folders the app owns (its install directory). The installed binary starts
 * with that folder as cwd, so it must never be remembered as a project.
 */
const blockedProjectDirs = new Set<string>();

/** Register the folders the app owns before any project path is validated. */
export function setBlockedProjectDirs(paths: readonly string[]): void {
  const next = new Set(
    paths.filter((path) => Boolean(path)).map((path) => pathKey(normalize(path))),
  );
  if (
    next.size === blockedProjectDirs.size &&
    [...next].every((key) => blockedProjectDirs.has(key))
  ) {
    return;
  }
  blockedProjectDirs.clear();
  for (const key of next) blockedProjectDirs.add(key);
  // Drop a stale entry a previous launch saved; `loadRecents` persists it.
  loadRecents();
}

function isBlockedProjectPath(path: string): boolean {
  if (blockedProjectDirs.size === 0) return false;
  const key = pathKey(normalize(path));
  if (blockedProjectDirs.has(key)) return true;
  for (const dir of blockedProjectDirs) {
    if (key.startsWith(`${dir}/`)) return true;
  }
  return false;
}

export function sameProjectPath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

export function loadRecents(): RecentProject[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: RecentProject[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as { path?: unknown; openedAt?: unknown };
      if (typeof rec.path !== "string" || !rec.path) continue;
      const openedAt =
        typeof rec.openedAt === "number" && Number.isFinite(rec.openedAt)
          ? rec.openedAt
          : 0;
      out.push({ path: normalize(rec.path), openedAt });
    }
    const kept = out.filter((item) => !isBlockedProjectPath(item.path));
    if (kept.length !== out.length) save(kept);
    return kept;
  } catch {
    return [];
  }
}

function save(next: RecentProject[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
    schedulePreferencesMirror();
  } catch {
    // private mode / quota
  }
}

export function rememberProject(path: string): RecentProject[] {
  const normalized = normalize(path);
  if (normalized === "~") return loadRecents();
  if (isBlockedProjectPath(normalized)) return loadRecents();
  dropArchived(normalized);
  const prev = loadRecents().filter((p) => !sameProjectPath(p.path, normalized));
  const next = [{ path: normalized, openedAt: Date.now() }, ...prev].slice(
    0,
    MAX,
  );
  save(next);
  return next;
}

function replacePath(paths: string[], from: string, to: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const next = sameProjectPath(path, from) ? to : path;
    const key = pathKey(next);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(next);
  }
  return out;
}

/** Replace a renamed project's path everywhere the project rail stores it. */
export function replaceProjectPath(from: string, to: string): RecentProject[] {
  const previous = normalize(from);
  const nextPath = normalize(to);
  if (sameProjectPath(previous, nextPath)) return loadRecents();

  const recents: RecentProject[] = [];
  const seen = new Set<string>();
  for (const item of loadRecents()) {
    const path = sameProjectPath(item.path, previous) ? nextPath : item.path;
    const key = pathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    recents.push({ ...item, path });
  }
  save(recents);
  saveProjectRailOrder(replacePath(loadProjectRailOrder(), previous, nextPath));
  savePinnedProjects(replacePath(loadPinnedProjects(), previous, nextPath));

  const archived = loadArchivedProjects();
  if (archived.some((item) => sameProjectPath(item.path, previous))) {
    const replaced: ArchivedProject[] = [];
    const archivedSeen = new Set<string>();
    for (const item of archived) {
      const path = sameProjectPath(item.path, previous) ? nextPath : item.path;
      const key = pathKey(path);
      if (archivedSeen.has(key)) continue;
      archivedSeen.add(key);
      replaced.push({ ...item, path });
    }
    saveArchived(replaced);
  }
  notifyProjectPathsChanged();
  return recents;
}

/** Rail projects, pins, groups, or their appearance changed in storage. */
export function notifyProjectPathsChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(PROJECT_PATHS_CHANGED));
  }
}

export function subscribeProjectPathsChanged(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(PROJECT_PATHS_CHANGED, onChange);
  return () => window.removeEventListener(PROJECT_PATHS_CHANGED, onChange);
}

/** Drops a project from the rail: its recent entry, saved order slot, and pin. */
function dropFromRail(path: string): RecentProject[] {
  const normalized = normalize(path);
  const next = loadRecents().filter((item) => !sameProjectPath(item.path, normalized));
  save(next);
  saveProjectRailOrder(
    loadProjectRailOrder().filter((entry) => !sameProjectPath(entry, normalized)),
  );
  savePinnedProjects(
    loadPinnedProjects().filter((entry) => !sameProjectPath(entry, normalized)),
  );
  return next;
}

/** Removes a project from the rail and from the archive (Delete). */
export function forgetProject(path: string): RecentProject[] {
  dropArchived(path);
  return dropFromRail(path);
}

/** Removes a project from the rail and files it in the archive (Archive). */
export function archiveProject(path: string): RecentProject[] {
  const normalized = normalize(path);
  if (!looksLikeProject(normalized)) return loadRecents();
  const recents = dropFromRail(normalized);
  const rest = loadArchivedProjects().filter(
    (item) => !sameProjectPath(item.path, normalized),
  );
  saveArchived([{ path: normalized, archivedAt: Date.now() }, ...rest]);
  return recents;
}

export function loadArchivedProjects(): ArchivedProject[] {
  try {
    const raw = localStorage.getItem(ARCHIVED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ArchivedProject[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as { path?: unknown; archivedAt?: unknown };
      if (typeof rec.path !== "string" || !rec.path) continue;
      const path = normalize(rec.path);
      const key = pathKey(path);
      if (seen.has(key) || !looksLikeProject(path)) continue;
      seen.add(key);
      const archivedAt =
        typeof rec.archivedAt === "number" && Number.isFinite(rec.archivedAt)
          ? rec.archivedAt
          : 0;
      out.push({ path, archivedAt });
    }
    return out;
  } catch {
    return [];
  }
}

export function subscribeArchivedProjects(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(ARCHIVED_CHANGED, onChange);
  return () => window.removeEventListener(ARCHIVED_CHANGED, onChange);
}

function saveArchived(next: ArchivedProject[]) {
  try {
    localStorage.setItem(ARCHIVED_KEY, JSON.stringify(next));
    schedulePreferencesMirror();
  } catch {
    // private mode / quota
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(ARCHIVED_CHANGED));
  }
}

function dropArchived(path: string) {
  const normalized = normalize(path);
  const prev = loadArchivedProjects();
  const next = prev.filter((item) => !sameProjectPath(item.path, normalized));
  if (next.length === prev.length) return;
  saveArchived(next);
}

/** Most recently opened project, if any. Used to restore the folder on launch. */
export function lastProjectPath(): string | null {
  for (const item of loadRecents()) {
    if (looksLikeProject(item.path)) return item.path;
  }
  return null;
}

export type ProjectRailSections = {
  pinned: RecentProject[];
  projects: RecentProject[];
};

function readPathList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string" || !item) continue;
      const path = normalize(item);
      const normalized = pathKey(path);
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(path);
    }
    return out;
  } catch {
    return [];
  }
}

function savePathList(key: string, paths: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(paths));
    schedulePreferencesMirror();
  } catch {
    // private mode / quota
  }
}

export function loadProjectRailOrder(): string[] {
  return readPathList(RAIL_ORDER_KEY);
}

export function saveProjectRailOrder(order: string[]) {
  savePathList(RAIL_ORDER_KEY, order.map(normalize));
}

export function loadPinnedProjects(): string[] {
  return readPathList(RAIL_PINNED_KEY);
}

export function savePinnedProjects(pinned: string[]) {
  savePathList(RAIL_PINNED_KEY, pinned.map(normalize));
  notifyProjectPathsChanged();
}

export function toggleProjectPin(path: string): void {
  const pinned = loadPinnedProjects();
  savePinnedProjects(
    pinned.some((item) => sameProjectPath(item, path))
      ? pinned.filter((item) => !sameProjectPath(item, path))
      : [...pinned, path],
  );
}

/** Every project path we still remember — rail, pins, saved order, archive. */
export function knownProjectPaths(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const paths = [
    ...loadRecents().map((item) => item.path),
    ...loadProjectRailOrder(),
    ...loadPinnedProjects(),
    ...loadArchivedProjects().map((item) => item.path),
  ];
  for (const path of paths) {
    const key = pathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalize(path));
  }
  return out;
}

/** All projects for the rail, keyed by normalized path. */
export function collectRailProjects(
  recents: RecentProject[],
  currentCwd: string,
): Map<string, RecentProject> {
  const map = new Map<string, RecentProject>();
  for (const item of recents) {
    if (!looksLikeProject(item.path)) continue;
    const path = normalize(item.path);
    map.set(pathKey(path), { path, openedAt: item.openedAt });
  }
  if (currentCwd && looksLikeProject(currentCwd)) {
    const path = normalize(currentCwd);
    const key = pathKey(path);
    if (!map.has(key)) {
      map.set(key, { path, openedAt: Date.now() });
    }
  }
  return map;
}

/** Append new projects to the saved order without moving existing entries. */
export function syncProjectRailOrder(
  order: string[],
  projects: Map<string, RecentProject>,
): string[] {
  const next: string[] = [];
  const seen = new Set<string>();
  for (const path of order) {
    const key = pathKey(path);
    const project = projects.get(key);
    if (!project || seen.has(key)) continue;
    seen.add(key);
    next.push(project.path);
  }
  const newcomers = [...projects.entries()]
    .filter(([key]) => !seen.has(key))
    .sort(([, a], [, b]) => b.openedAt - a.openedAt)
    .map(([, project]) => project.path);
  return [...next, ...newcomers];
}

export function projectRailSections(
  recents: RecentProject[],
  currentCwd: string,
  order: string[],
  pinnedPaths: string[],
): ProjectRailSections {
  const projects = collectRailProjects(recents, currentCwd);
  const syncedOrder = syncProjectRailOrder(order, projects);
  const pinnedSet = new Set(pinnedPaths.map(pathKey));
  const pinned: RecentProject[] = [];
  const unpinned: RecentProject[] = [];
  for (const path of syncedOrder) {
    const key = pathKey(path);
    const item = projects.get(key);
    if (!item) continue;
    if (pinnedSet.has(key)) pinned.push(item);
    else unpinned.push(item);
  }
  return { pinned, projects: unpinned };
}

/** Recents plus the current folder when it is a project not yet remembered. */
export function projectRailItems(
  recents: RecentProject[],
  currentCwd: string,
): RecentProject[] {
  const projects = collectRailProjects(recents, currentCwd);
  const order = syncProjectRailOrder(loadProjectRailOrder(), projects);
  const { pinned, projects: unpinned } = projectRailSections(
    recents,
    currentCwd,
    order,
    loadPinnedProjects(),
  );
  return [...pinned, ...unpinned];
}

/** True if this looks like a user project, not an app bundle or system root. */
/** Projects on another machine use `remote://<host id>/<host path>` keys. They
 * appear in the rail like any project, but are never folders on this computer. */
export const REMOTE_PROJECT_PREFIX = REMOTE_PATH_PREFIX;

export function isRemoteProjectPath(path: string): boolean {
  return slash(path).startsWith(REMOTE_PROJECT_PREFIX);
}

/** A project folder on this computer: safe to index, search, or run git and
 * terminals in. Use `looksLikeProject` where a remote project also counts. */
export function isLocalProject(path: string): boolean {
  return looksLikeProject(path) && !isRemoteProjectPath(path);
}

export function looksLikeProject(path: string): boolean {
  if (!path || path === "/" || path === "~") return false;
  if (isBlockedProjectPath(path)) return false;
  const normalized = slash(path).replace(/\/+$/, "") || "/";
  if (/^[A-Za-z]:$/.test(normalized) || normalized === "/") return false;
  // Home itself arrives expanded (`/Users/me`), so the `~` check above misses
  // it. Indexing it walks `~/Library`, which trips the OS consent prompt.
  if (prettyCwd(path) === "~") return false;
  if (path.includes(".app/") || path.includes(".app\\")) return false;
  return true;
}
