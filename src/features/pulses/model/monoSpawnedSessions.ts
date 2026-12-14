import { unwrapShellCommand } from "../../../integrations/harness/core/shellIntent";
import { pulseAgentCodeToolCall } from "../../sessions/model/monocodeToolCall";
import {
  isProseBlock,
  type TurnItem,
} from "../../sessions/model/transcriptActivity";
import {
  HARNESSES,
  sessionDraftBlock,
  sessionNeedsInput,
  type Block,
  type PulseAgentSpawnedSession,
  type Session,
} from "../../sessions/model/session";

export function sanitizePulseAgentSpawnedSessions(
  value: unknown,
): PulseAgentSpawnedSession[] {
  if (!Array.isArray(value)) return [];
  const result = new Map<string, PulseAgentSpawnedSession>();
  for (const item of value) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.sessionId !== "string" ||
      !/^[A-Za-z0-9_-]{1,512}$/.test(item.sessionId) ||
      typeof item.cwd !== "string" ||
      !item.cwd.trim() ||
      typeof item.title !== "string" ||
      !HARNESSES.includes(item.harness) ||
      typeof item.model !== "string" ||
      !item.model.trim()
    )
      continue;
    if (!result.has(item.sessionId))
      result.set(item.sessionId, {
        sessionId: item.sessionId,
        cwd: item.cwd,
        title: item.title.trim().slice(0, 300) || "Agent session",
        harness: item.harness,
        model: item.model,
      });
  }
  return [...result.values()];
}

/** Record accepted launches and follow-ups; retries never duplicate a card. */
export function recordPulseAgentSpawnedSession(
  pulseAgent: Session,
  turnId: string,
  launched: PulseAgentSpawnedSession,
): Session {
  const index = pulseAgent.blocks.findIndex(
    (block) => block.id === turnId && block.role === "user",
  );
  if (index < 0) return pulseAgent;
  const block = pulseAgent.blocks[index];
  if (
    block.pulseAgentSpawnedSessions?.some(
      (entry) => entry.sessionId === launched.sessionId,
    )
  )
    return pulseAgent;
  const blocks = pulseAgent.blocks.slice();
  blocks[index] = {
    ...block,
    pulseAgentSpawnedSessions: [...(block.pulseAgentSpawnedSessions ?? []), launched],
  };
  return { ...pulseAgent, blocks };
}

type SessionReceipt = {
  launches: PulseAgentSpawnedSession[];
  listed: PulseAgentSpawnedSession[];
  sentSessionId?: string;
};

const blockReceipts = new WeakMap<Block, SessionReceipt>();

/** Blocks are immutable, so old receipts only need to be parsed once. */
function sessionReceipt(block: Block): SessionReceipt {
  const cached = blockReceipts.get(block);
  if (cached) return cached;
  const found: SessionReceipt = {
    launches: sanitizePulseAgentSpawnedSessions(block.pulseAgentSpawnedSessions),
    listed: [],
  };
  if (
    block.tool &&
    ["completed", "success"].includes(block.tool.status ?? "")
  ) {
    const command =
      block.tool.preview?.kind === "shell"
        ? block.tool.preview.title
        : (block.tool.title ?? block.text);
    const call = command
      ? pulseAgentCodeToolCall({
          ...block,
          tool: {
            ...block.tool,
            preview: { kind: "shell", title: unwrapShellCommand(command) },
          },
        })
      : undefined;
    if (
      call &&
      ["sessions.start", "sessions.list", "sessions.send"].includes(call.action)
    ) {
      try {
        const receipt = JSON.parse(block.tool.detail ?? "");
        if (
          call.action === "sessions.start" &&
          receipt?.ok === true &&
          typeof receipt.result?.id === "string" &&
          receipt.result.id.startsWith("app-")
        ) {
          const entry = sanitizePulseAgentSpawnedSessions([
            {
              ...receipt.result,
              sessionId: receipt.result.id,
              title: receipt.result.title ?? "Agent session",
            },
          ])[0];
          if (
            entry &&
            !found.launches.some(
              (existing) => existing.sessionId === entry.sessionId,
            )
          )
            found.launches.push(entry);
        } else if (
          call.action === "sessions.list" &&
          receipt?.ok === true &&
          Array.isArray(receipt.result?.sessions)
        ) {
          found.listed = sanitizePulseAgentSpawnedSessions(
            receipt.result.sessions.map((session: Record<string, unknown>) => ({
              ...session,
              sessionId: session?.id,
              cwd: receipt.result.cwd,
            })),
          );
        } else if (
          call.action === "sessions.send" &&
          receipt?.ok === true &&
          receipt.result?.submitted === true &&
          typeof receipt.result.sessionId === "string"
        ) {
          found.sentSessionId = receipt.result.sessionId;
        }
      } catch {
        // Incomplete or truncated output is not a confirmed launch.
      }
    }
  }
  blockReceipts.set(block, found);
  return found;
}

/** Saved chats predate launch metadata, so recover successful CLI receipts too. */
export function pulseAgentSpawnedSessions(
  blocks: readonly Block[],
  knownSessions: readonly PulseAgentSpawnedSession[] = [],
): PulseAgentSpawnedSession[] {
  const known = new Map(knownSessions.map((entry) => [entry.sessionId, entry]));
  const receipts = blocks.map(sessionReceipt);
  // A listing provides the details for an older accepted follow-up, but
  // listing or reading a session alone never puts a card in the chat.
  for (const receipt of receipts) {
    for (const entry of [...receipt.listed, ...receipt.launches]) {
      known.set(entry.sessionId, entry);
    }
  }
  const found = new Map<string, PulseAgentSpawnedSession>();
  for (const receipt of receipts) {
    for (const entry of receipt.launches) {
      if (!found.has(entry.sessionId)) found.set(entry.sessionId, entry);
    }
    const sent = receipt.sentSessionId && known.get(receipt.sentSessionId);
    if (sent && !found.has(sent.sessionId)) found.set(sent.sessionId, sent);
  }
  return [...found.values()];
}

/** Where a launched session stands, for its card in the Mono's chat. */
export type LaunchedSessionState =
  "working" | "input" | "draft" | "failed" | "stopped" | "done";

export type LaunchedSessionView = {
  state: LaunchedSessionState;
  title: string;
};

export function launchedSessionState(session: Session): LaunchedSessionState {
  if (sessionNeedsInput(session)) return "input";
  if (session.busy) return "working";
  if (sessionDraftBlock(session)) return "draft";
  const notice = session.blocks[session.blocks.length - 1]?.notice;
  if (notice === "error") return "failed";
  if (notice === "interrupt") return "stopped";
  return "done";
}

/**
 * Where a turn's launched sessions go: each after the first reply that came
 * after its launch, so a Mono reporting back later in the same turn writes
 * below them, as it happened. A launch no reply has followed goes at the end.
 */
export function launchAnchors(
  items: readonly TurnItem[],
  launches: readonly PulseAgentSpawnedSession[],
): {
  afterItem: Map<number, PulseAgentSpawnedSession[]>;
  atEnd: PulseAgentSpawnedSession[];
} {
  const afterItem = new Map<number, PulseAgentSpawnedSession[]>();
  const atEnd: PulseAgentSpawnedSession[] = [];
  if (launches.length === 0) return { afterItem, atEnd };
  const launched = items.map((item) =>
    pulseAgentSpawnedSessions(
      item.type === "block" ? [item.block] : item.blocks,
      launches,
    ).map((entry) => entry.sessionId),
  );
  for (const launch of launches) {
    // The tool call that started it; the prompt also lists it, as a fallback.
    const isPrompt = (index: number) => {
      const item = items[index];
      return item.type === "block" && item.block.role === "user";
    };
    const has = (index: number) => launched[index].includes(launch.sessionId);
    let at = items.findIndex((_, index) => has(index) && !isPrompt(index));
    if (at < 0) at = items.findIndex((_, index) => has(index));
    const reply =
      at < 0
        ? -1
        : items.findIndex(
            (item, index) =>
              index > at && item.type === "block" && isProseBlock(item.block),
          );
    if (reply < 0) atEnd.push(launch);
    else afterItem.set(reply, [...(afterItem.get(reply) ?? []), launch]);
  }
  return { afterItem, atEnd };
}
