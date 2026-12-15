import { readTextFile, writeTextFile } from "../../../platform/tauri/fs";
import { joinPath } from "../../../shared/lib/paths";

export const PROJECT_MEMORY_RELATIVE_PATH = ".pulsecode/memory.md";
const AUTO_INJECT_PREFIX = "pulsecode.projectMemory.autoInject:";
const FALLBACK_STORAGE_PREFIX = "pulsecode.projectMemory.content:";
const MAX_MEMORY_PROMPT_CHARS = 2000;
const MEMORY_INJECTION_TAG = "<project_memory>";

export type ProjectMemoryEntry = {
  id: string;
  fact: string;
  topic?: string;
};

type CacheEntry = {
  entries: ProjectMemoryEntry[];
  raw: string;
};

const memoryCache = new Map<string, CacheEntry>();

function normalizeCwdKey(cwd: string): string {
  return cwd.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function invalidateProjectMemoryCache(cwd?: string): void {
  if (!cwd) {
    memoryCache.clear();
    return;
  }
  memoryCache.delete(normalizeCwdKey(cwd));
}

export function isProjectMemoryAutoInject(cwd: string): boolean {
  if (!cwd.trim() || typeof localStorage === "undefined") return true;
  try {
    const raw = localStorage.getItem(
      `${AUTO_INJECT_PREFIX}${normalizeCwdKey(cwd)}`,
    );
    return raw !== "false";
  } catch {
    return true;
  }
}

export function setProjectMemoryAutoInject(
  cwd: string,
  enabled: boolean,
): void {
  if (!cwd.trim() || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      `${AUTO_INJECT_PREFIX}${normalizeCwdKey(cwd)}`,
      enabled ? "true" : "false",
    );
  } catch {
    // Ignore storage errors
  }
}

export function parseProjectMemoryMarkdown(raw: string): ProjectMemoryEntry[] {
  if (typeof raw !== "string" || !raw) return [];
  const entries: ProjectMemoryEntry[] = [];
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let index = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const bullet = trimmed.replace(/^[-*]\s+/, "").trim();
    if (!bullet) continue;
    const topicMatch = bullet.match(/^\[([^\]]{1,40})\]\s+(.+)$/);
    if (topicMatch) {
      entries.push({
        id: `mem-${index++}`,
        topic: topicMatch[1].trim(),
        fact: topicMatch[2].trim(),
      });
    } else {
      entries.push({
        id: `mem-${index++}`,
        fact: bullet,
      });
    }
  }
  return entries;
}

export function serializeProjectMemoryMarkdown(
  entries: readonly ProjectMemoryEntry[],
): string {
  if (entries.length === 0) {
    return "# Project Memory\n\n";
  }
  const lines = entries.map((entry) =>
    entry.topic?.trim()
      ? `- [${entry.topic.trim()}] ${entry.fact.trim()}`
      : `- ${entry.fact.trim()}`,
  );
  return `# Project Memory\n\n${lines.join("\n")}\n`;
}

function readFallbackStorage(cwd: string): string {
  if (typeof localStorage === "undefined") return "";
  try {
    return (
      localStorage.getItem(
        `${FALLBACK_STORAGE_PREFIX}${normalizeCwdKey(cwd)}`,
      ) ?? ""
    );
  } catch {
    return "";
  }
}

function writeFallbackStorage(cwd: string, content: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      `${FALLBACK_STORAGE_PREFIX}${normalizeCwdKey(cwd)}`,
      content,
    );
  } catch {
    // Ignore storage errors
  }
}

export async function loadProjectMemory(
  cwd: string,
  refresh = false,
): Promise<ProjectMemoryEntry[]> {
  if (!cwd.trim()) return [];
  const key = normalizeCwdKey(cwd);
  if (!refresh) {
    const cached = memoryCache.get(key);
    if (cached) return cached.entries;
  }

  let raw = "";
  try {
    raw = (await readTextFile(joinPath(cwd, PROJECT_MEMORY_RELATIVE_PATH))) ?? "";
  } catch {
    raw = readFallbackStorage(cwd);
  }
  const entries = parseProjectMemoryMarkdown(raw);
  memoryCache.set(key, { entries, raw });
  return entries;
}

export async function saveProjectMemory(
  cwd: string,
  entries: readonly ProjectMemoryEntry[],
): Promise<ProjectMemoryEntry[]> {
  if (!cwd.trim()) return [];
  const normalized = entries
    .map((entry, index) => ({
      id: `mem-${index}`,
      fact: entry.fact.trim(),
      ...(entry.topic?.trim() ? { topic: entry.topic.trim() } : {}),
    }))
    .filter((entry) => entry.fact.length > 0);
  const raw = serializeProjectMemoryMarkdown(normalized);
  writeFallbackStorage(cwd, raw);
  try {
    await writeTextFile(joinPath(cwd, PROJECT_MEMORY_RELATIVE_PATH), raw);
  } catch {
    // Keep localStorage copy when filesystem write is unavailable (e.g. non-Tauri browser tests)
  }
  memoryCache.set(normalizeCwdKey(cwd), { entries: normalized, raw });
  return normalized;
}

export async function addProjectMemoryEntry(
  cwd: string,
  fact: string,
  topic?: string,
): Promise<ProjectMemoryEntry[]> {
  const cleanFact = fact.trim();
  if (!cleanFact) return loadProjectMemory(cwd);
  const current = await loadProjectMemory(cwd);
  const cleanTopic = topic?.trim() || undefined;
  const duplicate = current.some(
    (entry) =>
      entry.fact.toLowerCase() === cleanFact.toLowerCase() &&
      (entry.topic ?? "").toLowerCase() === (cleanTopic ?? "").toLowerCase(),
  );
  if (duplicate) return current;
  return saveProjectMemory(cwd, [
    ...current,
    { id: `mem-${current.length}`, fact: cleanFact, topic: cleanTopic },
  ]);
}

export async function removeProjectMemoryEntry(
  cwd: string,
  id: string,
): Promise<ProjectMemoryEntry[]> {
  const current = await loadProjectMemory(cwd);
  return saveProjectMemory(
    cwd,
    current.filter((entry) => entry.id !== id),
  );
}

export function formatProjectMemoryContext(
  entries: readonly ProjectMemoryEntry[],
): string {
  if (entries.length === 0) return "";
  const lines: string[] = [];
  let length = 0;
  for (const entry of entries) {
    const line = entry.topic
      ? `- [${entry.topic}] ${entry.fact}`
      : `- ${entry.fact}`;
    if (length + line.length + 1 > MAX_MEMORY_PROMPT_CHARS) break;
    lines.push(line);
    length += line.length + 1;
  }
  if (lines.length === 0) return "";
  return `${MEMORY_INJECTION_TAG}\n${lines.join("\n")}\n</project_memory>`;
}

export async function applyProjectMemoryToTurn(
  text: string,
  cwd: string | undefined,
): Promise<string> {
  if (!cwd?.trim()) return text;
  if (!isProjectMemoryAutoInject(cwd)) return text;
  if (text.includes(MEMORY_INJECTION_TAG)) return text;
  const entries = await loadProjectMemory(cwd);
  const block = formatProjectMemoryContext(entries);
  if (!block) return text;
  return `${block}\n\n${text}`;
}
