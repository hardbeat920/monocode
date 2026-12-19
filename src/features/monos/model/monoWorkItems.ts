import { sameProjectPath } from "../../projects/model/recents";
import { githubRepo, githubRepositories } from "../../inbox/model/githubTasks";
import {
  newPullRequestTab,
  patchPullRequestFile,
  sameEditorTab,
  type FilePaneTab,
  type PullRequestTabSource,
} from "../../workspace/model/layout";

/** The pull requests and issues opened from one Mono's chat, as tabs. */
export type MonoWorkItems = {
  files: FilePaneTab[];
  activeFileId: string;
  /** Whether their page is open over the overview. */
  shown: boolean;
};

/** Each Mono's own, by its id, so they are there when it opens again. */
export type MonoWorkItemsById = ReadonlyMap<string, MonoWorkItems>;

const EMPTY: MonoWorkItems = { files: [], activeFileId: "", shown: false };

function update(
  all: MonoWorkItemsById,
  monoId: string,
  change: (items: MonoWorkItems) => MonoWorkItems,
): MonoWorkItemsById {
  const items = all.get(monoId) ?? EMPTY;
  const next = change(items);
  return next === items ? all : new Map(all).set(monoId, next);
}

/** Open or close the page, keeping its tabs. */
export function showMonoWorkItems(
  all: MonoWorkItemsById,
  monoId: string,
  shown: boolean,
): MonoWorkItemsById {
  return update(all, monoId, (items) =>
    items.shown === shown ? items : { ...items, shown },
  );
}

/**
 * Add a tab, or focus the one already open. The click shows the page itself,
 * so one left while its repository was looked up stays closed.
 */
export function addMonoWorkItem(
  all: MonoWorkItemsById,
  monoId: string,
  cwd: string,
  source: PullRequestTabSource,
): MonoWorkItemsById {
  return update(all, monoId, (items) => {
    const tab = newPullRequestTab(cwd, source);
    const open = items.files.find((file) => sameEditorTab(file, tab));
    return open
      ? { ...items, activeFileId: open.id }
      : { ...items, files: [...items.files, tab], activeFileId: tab.id };
  });
}

export function selectMonoWorkItem(
  all: MonoWorkItemsById,
  monoId: string,
  fileId: string,
): MonoWorkItemsById {
  return update(all, monoId, (items) => ({ ...items, activeFileId: fileId }));
}

/** Keep only the tabs `keep` accepts; closing the last one leaves the page. */
export function filterMonoWorkItems(
  all: MonoWorkItemsById,
  monoId: string,
  keep: (file: FilePaneTab) => boolean,
): MonoWorkItemsById {
  return update(all, monoId, (items) => {
    const files = items.files.filter(keep);
    if (files.length === items.files.length) return items;
    if (files.length === 0) return EMPTY;
    if (files.some((file) => file.id === items.activeFileId))
      return { ...items, files };
    const closed = items.files.findIndex(
      (file) => file.id === items.activeFileId,
    );
    const neighbor = files[Math.min(Math.max(closed - 1, 0), files.length - 1)];
    return { ...items, files, activeFileId: neighbor.id };
  });
}

export function reorderMonoWorkItems(
  all: MonoWorkItemsById,
  monoId: string,
  ids: readonly string[],
): MonoWorkItemsById {
  return update(all, monoId, (items) => {
    const files = ids.flatMap(
      (id) => items.files.find((file) => file.id === id) ?? [],
    );
    return files.length === items.files.length ? { ...items, files } : items;
  });
}

/** Fill in what a tab's viewer learned: its title, kind and repository. */
export function patchMonoWorkItem(
  all: MonoWorkItemsById,
  monoId: string,
  fileId: string,
  patch: Partial<PullRequestTabSource>,
): MonoWorkItemsById {
  return update(all, monoId, (items) => {
    let changed = false;
    const files = items.files.map((file) => {
      const next =
        file.id === fileId ? patchPullRequestFile(file, patch) : file;
      changed ||= next !== file;
      return next;
    });
    return changed ? { ...items, files } : items;
  });
}

/**
 * Where a link in a Mono's chat may point, best first. The chat itself runs in
 * the home folder, which says nothing; a link from elsewhere in its panel,
 * like a session it started, means that folder before its own projects. A Mono
 * with no projects falls back to the open workspace.
 */
export function monoWorkItemProjects(
  projects: readonly string[],
  chatCwd: string,
  linkCwd: string | undefined,
  workspace: string,
): string[] {
  const from = linkCwd?.trim();
  const named = from && !sameProjectPath(from, chatCwd) ? [from] : [];
  const found = [
    ...named,
    ...projects.filter(
      (path) => !named.some((other) => sameProjectPath(path, other)),
    ),
  ];
  return found.length > 0 ? found : workspace ? [workspace] : [];
}

/**
 * The checkout and repository a link means. A named repository is always
 * kept, beside the project it belongs to or else the first. A bare `#N` means
 * the first project on GitHub; its repository is absent when there is none.
 */
export async function resolveMonoWorkItem(
  projects: readonly string[],
  repo: string | undefined,
): Promise<{ cwd: string; repo?: string }> {
  const first = projects[0] ?? "";
  const named = repo?.trim();
  if (!named) {
    for (const cwd of projects) {
      const found = (await githubRepo(cwd).catch(() => "")).trim();
      if (found) return { cwd, repo: found };
    }
    return { cwd: first };
  }
  // Nothing to choose between, so nothing to wait for.
  if (projects.length < 2) return { cwd: first, repo: named };
  const repositories = await Promise.all(
    projects.map((cwd) => githubRepositories(cwd).catch(() => [])),
  );
  const index = repositories.findIndex((found) =>
    found.some((entry) => entry.toLowerCase() === named.toLowerCase()),
  );
  return { cwd: projects[index] ?? first, repo: named };
}
