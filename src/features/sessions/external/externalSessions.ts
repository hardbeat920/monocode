import {
  bindHarnessSession,
  listAcpExternalSessions,
  replayAcpExternalSession,
  supportsAcpDiscovery,
  type ExternalSessionMessage,
  type ExternalSessionSummary,
  type ExternalSessionTranscript,
} from "../../../integrations/harness";
import {
  listDiskExternalSessions,
  readDiskExternalSession,
} from "../../../platform/tauri/externalSessions";
import { getCustomClis } from "../../providers/model/customClis";
import {
  isPersistableProviderSessionId,
  upsertSession,
  type SessionSummary,
} from "../data/sessionStore";
import { preferredModelId, resolveModel } from "../model/models";
import {
  DEFAULT_RUNTIME_MODE,
  HARNESS_TITLE,
  newSession,
  type Block,
  type HarnessId,
  type Session,
} from "../model/session";

export type HarnessExternalCapability =
  | "disk+resume"
  | "acp+resume"
  | "stateless";

const TIER1_DISK_HARNESSES = new Set<HarnessId>([
  "claude",
  "codex",
  "opencode",
  "cursor",
  "pi",
  "omp",
]);

const TIER2_LOCAL_DISK_HARNESSES = new Set<HarnessId>([
  "gemini",
  "qwen",
  "goose",
  "hermes",
  "kimi",
  "grok",
  "copilot",
  "crush",
]);

export function harnessHasLocalDiskScanner(harness: HarnessId): boolean {
  return (
    TIER1_DISK_HARNESSES.has(harness) ||
    TIER2_LOCAL_DISK_HARNESSES.has(harness)
  );
}

export function harnessExternalCapability(
  harness: HarnessId,
): HarnessExternalCapability {
  if (TIER1_DISK_HARNESSES.has(harness)) return "disk+resume";
  if (harness === "aider") return "stateless";
  if (harness === "custom") {
    const hasAcpCustom = getCustomClis().some(
      (cli) => cli.enabled && cli.protocol !== "generic",
    );
    return hasAcpCustom ? "acp+resume" : "stateless";
  }
  return supportsAcpDiscovery(harness) ? "acp+resume" : "stateless";
}

export function capabilityLabel(capability: HarnessExternalCapability): string {
  switch (capability) {
    case "disk+resume":
      return "Local history + resume";
    case "acp+resume":
      return "ACP list & load";
    case "stateless":
      return "Stateless CLI";
  }
}

export function mergeExternalSessions(
  ...groups: ExternalSessionSummary[][]
): ExternalSessionSummary[] {
  const byKey = new Map<string, ExternalSessionSummary>();
  for (const group of groups) {
    for (const item of group) {
      const key = `${item.harness}:${item.providerSessionId}`;
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, item);
        continue;
      }
      // Prefer disk entries when message counts / previews are richer, or newer timestamp.
      const prevScore =
        (prev.sourceKind === "disk" ? 2 : 0) + (prev.messageCount > 0 ? 1 : 0);
      const nextScore =
        (item.sourceKind === "disk" ? 2 : 0) + (item.messageCount > 0 ? 1 : 0);
      if (nextScore > prevScore || item.updatedAt > prev.updatedAt) {
        byKey.set(key, {
          ...prev,
          ...item,
          messageCount: Math.max(prev.messageCount, item.messageCount),
          cwd: item.cwd || prev.cwd,
          cwdExists: item.cwdExists || prev.cwdExists,
        });
      }
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      a.providerSessionId.localeCompare(b.providerSessionId),
  );
}

export function findExistingPulseCodeSession(
  sessions: readonly Pick<
    SessionSummary,
    "id" | "harness" | "providerSessionId" | "cwd"
  >[],
  summary: Pick<ExternalSessionSummary, "harness" | "providerSessionId">,
): Pick<SessionSummary, "id" | "harness" | "providerSessionId" | "cwd"> | null {
  const targetId = summary.providerSessionId.trim();
  if (!targetId) return null;
  return (
    sessions.find(
      (s) =>
        s.harness === summary.harness &&
        s.providerSessionId?.trim() === targetId,
    ) ?? null
  );
}

export async function listAllDiskExternalSessions(options?: {
  projectCwd?: string;
  harnesses?: HarnessId[];
  query?: string;
  limit?: number;
}): Promise<ExternalSessionSummary[]> {
  return listDiskExternalSessions({
    projectCwd: options?.projectCwd,
    harnesses: options?.harnesses,
    query: options?.query,
    limit: options?.limit,
  });
}

export async function probeHarnessAcpSessions(
  harness: HarnessId,
  cwd: string,
): Promise<ExternalSessionSummary[]> {
  if (!supportsAcpDiscovery(harness)) return [];
  return listAcpExternalSessions(harness, cwd);
}

export async function loadExternalTranscript(
  summary: ExternalSessionSummary,
  fallbackCwd: string,
): Promise<ExternalSessionTranscript> {
  if (harnessHasLocalDiskScanner(summary.harness)) {
    try {
      return await readDiskExternalSession(
        summary.harness,
        summary.providerSessionId,
        summary.cwd || fallbackCwd,
      );
    } catch {
      if (supportsAcpDiscovery(summary.harness)) {
        const replayed = await replayAcpExternalSession(
          summary.harness,
          summary.providerSessionId,
          summary.cwd || fallbackCwd,
        );
        if (replayed) return replayed;
      }
      throw new Error(
        `Could not read session '${summary.providerSessionId}' from ${HARNESS_TITLE[summary.harness]}`,
      );
    }
  }

  if (supportsAcpDiscovery(summary.harness)) {
    const replayed = await replayAcpExternalSession(
      summary.harness,
      summary.providerSessionId,
      summary.cwd || fallbackCwd,
    );
    if (replayed) return replayed;
  }

  return { summary, messages: [] };
}

export function externalMessagesToBlocks(
  messages: readonly ExternalSessionMessage[],
  harness: HarnessId,
): Block[] {
  const blocks: Block[] = [];
  let seq = 0;

  for (const msg of messages) {
    const baseId = msg.id || `ext-${harness}-${seq++}`;
    if (msg.role === "user") {
      if (!msg.text.trim()) continue;
      blocks.push({
        id: `${baseId}:u`,
        role: "user",
        text: msg.text,
        ...(msg.timestamp ? { startedAt: msg.timestamp } : {}),
        ...(msg.model
          ? {
              turnModel: {
                harness,
                id: msg.model,
                name: msg.model,
              },
            }
          : {}),
      });
      continue;
    }

    if (msg.reasoning?.trim()) {
      blocks.push({
        id: `${baseId}:r`,
        role: "reasoning",
        text: msg.reasoning.trim(),
      });
    }

    if (msg.toolCalls?.length) {
      for (const tc of msg.toolCalls) {
        const detail = [tc.argsPreview, tc.outputPreview]
          .filter((part): part is string => Boolean(part?.trim()))
          .join("\n\n");
        blocks.push({
          id: `${baseId}:t:${tc.id}`,
          role: "tool",
          text: tc.name,
          tool: {
            callId: tc.id,
            title: tc.name,
            status: tc.status ?? "completed",
            ...(detail ? { detail } : {}),
          },
        });
      }
    }

    if (msg.text.trim()) {
      blocks.push({
        id: `${baseId}:a`,
        role: "assistant",
        text: msg.text.trim(),
      });
    }
  }

  return blocks;
}

export function buildImportedSession(input: {
  summary: ExternalSessionSummary;
  messages: readonly ExternalSessionMessage[];
  targetCwd: string;
  targetWorktreeCwd?: string;
  targetBranch?: string;
}): Session {
  const { summary, messages, targetCwd, targetWorktreeCwd, targetBranch } = input;
  const resolved = resolveModel(
    summary.harness,
    summary.model ?? preferredModelId(summary.harness),
  );
  const created = newSession(
    summary.harness,
    targetCwd,
    resolved.id,
    DEFAULT_RUNTIME_MODE,
  );
  const blocks = externalMessagesToBlocks(messages, summary.harness);
  const finalBlocks: Block[] =
    blocks.length > 0
      ? blocks
      : [
          {
            id: `ext-sys-${Date.now()}`,
            role: "system",
            text: `Linked external ${HARNESS_TITLE[summary.harness]} session (${summary.providerSessionId}). Send a message to continue this conversation.`,
          },
        ];

  return {
    ...created,
    title: summary.title.trim() || `${HARNESS_TITLE[summary.harness]} session`,
    providerSessionId: summary.providerSessionId,
    blocks: finalBlocks,
    ...(targetWorktreeCwd ? { worktreeCwd: targetWorktreeCwd } : {}),
    ...(targetBranch ? { branch: targetBranch } : {}),
  };
}

export async function importExternalSession(input: {
  summary: ExternalSessionSummary;
  transcript?: ExternalSessionTranscript | null;
  targetCwd: string;
  targetWorktreeCwd?: string;
  targetBranch?: string;
}): Promise<Session> {
  const id = input.summary.providerSessionId.trim();
  if (!isPersistableProviderSessionId(id)) {
    throw new Error(
      "This provider session id contains unsupported characters or path separators and cannot be persisted.",
    );
  }
  const transcript =
    input.transcript ??
    (await loadExternalTranscript(
      input.summary,
      input.targetWorktreeCwd ?? input.targetCwd,
    ));

  const session = buildImportedSession({
    summary: { ...transcript.summary, providerSessionId: id },
    messages: transcript.messages,
    targetCwd: input.targetCwd,
    targetWorktreeCwd: input.targetWorktreeCwd,
    targetBranch: input.targetBranch,
  });

  await upsertSession(session);
  bindHarnessSession(
    session.harness,
    session.id,
    id,
    input.targetWorktreeCwd ?? input.targetCwd,
  );
  return session;
}

export async function importManualExternalSession(input: {
  harness: HarnessId;
  providerSessionId: string;
  targetCwd: string;
  targetWorktreeCwd?: string;
  targetBranch?: string;
  title?: string;
}): Promise<Session> {
  const id = input.providerSessionId.trim();
  if (!id) {
    throw new Error("Enter a session id to resume.");
  }
  if (!isPersistableProviderSessionId(id)) {
    throw new Error(
      "Session id cannot contain spaces, '..', or path separators (/ or \\).",
    );
  }
  if (harnessExternalCapability(input.harness) === "stateless") {
    throw new Error(
      `${HARNESS_TITLE[input.harness]} runs in single-turn stateless mode and cannot resume an external session id.`,
    );
  }

  const now = Date.now();
  const baseSummary: ExternalSessionSummary = {
    providerSessionId: id,
    harness: input.harness,
    cwd: input.targetWorktreeCwd ?? input.targetCwd,
    title:
      input.title?.trim() || `${HARNESS_TITLE[input.harness]} (${id.slice(0, 12)})`,
    preview: "",
    messageCount: 0,
    createdAt: now,
    updatedAt: now,
    cwdExists: true,
    sourceKind: harnessHasLocalDiskScanner(input.harness) ? "disk" : "acp",
  };

  let transcript: ExternalSessionTranscript | null = null;
  try {
    transcript = await loadExternalTranscript(
      baseSummary,
      input.targetWorktreeCwd ?? input.targetCwd,
    );
  } catch {
    transcript = { summary: baseSummary, messages: [] };
  }

  if (input.title?.trim()) {
    transcript = {
      ...transcript,
      summary: { ...transcript.summary, title: input.title.trim() },
    };
  }

  return importExternalSession({
    summary: transcript.summary,
    transcript,
    targetCwd: input.targetCwd,
    targetWorktreeCwd: input.targetWorktreeCwd,
    targetBranch: input.targetBranch,
  });
}

export function nativeResumeCommand(
  harness: HarnessId,
  providerSessionId: string,
): string | null {
  switch (harness) {
    case "claude":
      return `claude --resume ${providerSessionId}`;
    case "codex":
      return `codex resume ${providerSessionId}`;
    case "pi":
      return `pi --session ${providerSessionId}`;
    case "omp":
      return `omp --resume ${providerSessionId}`;
    case "opencode":
      return `opencode -s ${providerSessionId}`;
    default:
      return null;
  }
}
