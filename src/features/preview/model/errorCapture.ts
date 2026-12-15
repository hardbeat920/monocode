import type { PreviewConsoleErrorPayload, PreviewErrorKind } from "./preview";

export type { PreviewErrorKind };

export type PreviewErrorEntry = Omit<PreviewConsoleErrorPayload, "kind"> & {
  id: string;
  at: number;
  kind: PreviewErrorKind;
  count: number;
};

export type PreviewErrorFilter = "all" | PreviewErrorKind;

export type PreviewRecheckPhase =
  | "idle"
  | "reloading"
  | "settling"
  | "clean"
  | "issues";

export type PreviewErrorCounts = {
  total: number;
  runtime: number;
  console: number;
  network: number;
  resource: number;
};

const VALID_KINDS = new Set<PreviewErrorKind>([
  "runtime",
  "console",
  "network",
  "resource",
]);

export const MAX_PREVIEW_ERROR_ENTRIES = 50;
export const MAX_PROMPT_PREVIEW_ERRORS = 12;

export function normalizePreviewErrorKind(kind?: string): PreviewErrorKind {
  if (!kind) return "runtime";
  const normalized = kind.trim().toLowerCase() as PreviewErrorKind;
  return VALID_KINDS.has(normalized) ? normalized : "runtime";
}

export function normalizePreviewErrorPayload(
  payload: PreviewConsoleErrorPayload,
): Omit<PreviewErrorEntry, "id" | "at" | "count"> {
  const kind = normalizePreviewErrorKind(payload.kind);
  const method = payload.method?.trim()
    ? payload.method.trim().toUpperCase().slice(0, 16)
    : undefined;
  const requestUrl = payload.requestUrl?.trim()
    ? payload.requestUrl.trim().slice(0, 256)
    : undefined;
  return {
    previewId: payload.previewId,
    message: payload.message.trim() || "Runtime error",
    source: payload.source?.trim() || undefined,
    line:
      typeof payload.line === "number" && Number.isFinite(payload.line)
        ? Math.max(0, Math.trunc(payload.line))
        : undefined,
    kind,
    method,
    status:
      typeof payload.status === "number" && Number.isFinite(payload.status)
        ? Math.max(0, Math.trunc(payload.status))
        : undefined,
    durationMs:
      typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)
        ? Math.max(0, Math.round(payload.durationMs))
        : undefined,
    requestUrl,
  };
}

export function previewErrorSignature(
  entry: Pick<
    PreviewErrorEntry,
    "kind" | "message" | "method" | "status" | "requestUrl" | "source" | "line"
  >,
): string {
  return [
    entry.kind,
    entry.message,
    entry.method ?? "",
    entry.status ?? "",
    entry.requestUrl ?? "",
    entry.source ?? "",
    entry.line ?? "",
  ].join("|");
}

export function appendPreviewError(
  entries: readonly PreviewErrorEntry[],
  payload: PreviewConsoleErrorPayload,
  options?: {
    maxEntries?: number;
    now?: number;
    id?: string;
  },
): PreviewErrorEntry[] {
  const normalized = normalizePreviewErrorPayload(payload);
  const signature = previewErrorSignature(normalized);
  const now = options?.now ?? Date.now();
  const maxEntries = options?.maxEntries ?? MAX_PREVIEW_ERROR_ENTRIES;

  const existingIndex = entries.findIndex(
    (item) => previewErrorSignature(item) === signature,
  );

  if (existingIndex !== -1) {
    const existing = entries[existingIndex];
    const updated: PreviewErrorEntry = {
      ...existing,
      at: now,
      durationMs: normalized.durationMs ?? existing.durationMs,
      count: existing.count + 1,
    };
    const next = entries.filter((_, idx) => idx !== existingIndex);
    next.push(updated);
    return next.slice(-maxEntries);
  }

  const created: PreviewErrorEntry = {
    ...normalized,
    id: options?.id ?? `${now}-${Math.random().toString(36).slice(2, 8)}`,
    at: now,
    count: 1,
  };
  return [...entries, created].slice(-maxEntries);
}

export function filterPreviewErrors(
  entries: readonly PreviewErrorEntry[],
  filter: PreviewErrorFilter,
): PreviewErrorEntry[] {
  if (filter === "all") return [...entries];
  return entries.filter((entry) => entry.kind === filter);
}

export function countPreviewErrors(
  entries: readonly PreviewErrorEntry[],
): PreviewErrorCounts {
  const counts: PreviewErrorCounts = {
    total: entries.length,
    runtime: 0,
    console: 0,
    network: 0,
    resource: 0,
  };
  for (const entry of entries) {
    counts[entry.kind] += 1;
  }
  return counts;
}

export function formatPreviewErrorCountsSummary(
  counts: PreviewErrorCounts,
): string {
  const parts: string[] = [];
  if (counts.runtime > 0) parts.push(`${counts.runtime} runtime`);
  if (counts.console > 0) parts.push(`${counts.console} console`);
  if (counts.network > 0) parts.push(`${counts.network} network`);
  if (counts.resource > 0) {
    parts.push(`${counts.resource} ${counts.resource === 1 ? "asset" : "assets"}`);
  }
  return parts.join(", ");
}

function formatEntryPromptLine(entry: PreviewErrorEntry): string {
  const repeat = entry.count > 1 ? ` (x${entry.count})` : "";
  if (entry.kind === "network") {
    const method = entry.method ?? "REQ";
    const statusPart = entry.status !== undefined ? ` ${entry.status}` : "";
    const urlPart = entry.requestUrl ? ` ${entry.requestUrl}` : "";
    const timingPart =
      entry.durationMs !== undefined ? ` (${entry.durationMs}ms)` : "";
    return `- [NET ${method}${statusPart}${urlPart}${timingPart}] ${entry.message}${repeat}`;
  }
  if (entry.kind === "resource") {
    const urlPart = entry.requestUrl ? ` src=${entry.requestUrl}` : "";
    return `- [ASSET${urlPart}] ${entry.message}${repeat}`;
  }
  const location = entry.source
    ? ` (${entry.source}${entry.line !== undefined ? `:${entry.line}` : ""})`
    : "";
  const tag = entry.kind === "console" ? "[CONSOLE] " : "[RUNTIME] ";
  return `- ${tag}${entry.message}${location}${repeat}`;
}

export function formatPreviewErrorsPrompt(
  url: string,
  entries: readonly PreviewErrorEntry[],
): string {
  const recent = entries.slice(-MAX_PROMPT_PREVIEW_ERRORS);
  const lines = recent.map(formatEntryPromptLine);
  return `Fix these preview errors on ${url}:\n${lines.join("\n")}`;
}
