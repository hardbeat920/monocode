import type { ChangedFile } from "@/features/workspace/types";

export type DiffContext = {
  projectId: string;
  worktreePath?: string;
  harness?: string;
  sessionId?: string;
  onChanged?: () => void;
};

export type StoredDiff = {
  file: ChangedFile;
  context?: DiffContext;
};

// The diffs the Changes page has handed to the diff screen, by an ID in the
// route, since a route's params can't carry a whole diff.
const diffs = new Map<string, StoredDiff>();
let next = 0;

/** Keeps a diff and its workspace context for the diff screen, returning the route ID. */
export function keepDiff(file: ChangedFile, context?: DiffContext): string {
  const id = String(++next);
  diffs.set(id, { file, context });
  for (const old of diffs.keys()) {
    if (diffs.size <= 4) break;
    diffs.delete(old);
  }
  return id;
}

export function shownDiff(id: string): ChangedFile | undefined {
  return diffs.get(id)?.file;
}

export function shownDiffEntry(id: string): StoredDiff | undefined {
  return diffs.get(id);
}

export function updateShownDiff(id: string, file: ChangedFile) {
  const entry = diffs.get(id);
  if (entry) {
    entry.file = file;
  }
}
