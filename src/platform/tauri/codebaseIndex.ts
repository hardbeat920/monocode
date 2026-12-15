import { invoke, isTauri } from "@tauri-apps/api/core";

export type CodebaseIndexStats = {
  fileCount: number;
  chunkCount: number;
  indexedFiles: number;
  removedFiles: number;
  durationMs: number;
  dbPath: string;
};

export type CodebaseChunkHit = {
  path: string;
  relative: string;
  symbol: string;
  kind: string;
  startLine: number;
  endLine: number;
  snippet: string;
  score: number;
};

export function indexCodebase(
  cwd: string,
  force = false,
): Promise<CodebaseIndexStats | null> {
  if (!isTauri() || !cwd.trim()) return Promise.resolve(null);
  return invoke<CodebaseIndexStats>("index_codebase", { cwd, force });
}

export function searchCodebase(
  cwd: string,
  query: string,
  limit = 12,
): Promise<CodebaseChunkHit[]> {
  if (!isTauri() || !cwd.trim() || !query.trim()) {
    return Promise.resolve([]);
  }
  return invoke<CodebaseChunkHit[]>("search_codebase", { cwd, query, limit });
}

export function codebaseIndexStatus(
  cwd: string,
): Promise<CodebaseIndexStats | null> {
  if (!isTauri() || !cwd.trim()) return Promise.resolve(null);
  return invoke<CodebaseIndexStats>("codebase_index_status", { cwd });
}

export function clearCodebaseIndex(cwd: string): Promise<void> {
  if (!isTauri() || !cwd.trim()) return Promise.resolve();
  return invoke<void>("clear_codebase_index", { cwd });
}
