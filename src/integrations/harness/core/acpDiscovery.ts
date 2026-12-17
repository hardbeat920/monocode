import { getCustomClis, substituteArgsTemplate } from "../../../features/providers/model/customClis";
import type { ConfigurableBinaryProvider } from "../../../features/providers/model/providerBinaryPaths";
import { HARNESS_TITLE, type HarnessId } from "../../../features/sessions/model/session";
import {
  antigravitySpawnCwd,
} from "../providers/antigravity/antigravityProtocol";
import {
  asRecord,
  eventsFromAcpUpdate,
  grokAuthMethodId,
  grokSpawnArgs,
} from "../providers/grok/grokProtocol";
import { AcpClient } from "./acp";
import { ACP_BUILTIN_CONFIGS, authMethodFromInit } from "./acpHarness";
import {
  killChild,
  resolveAntigravityBinary,
  resolveCursorBinary,
  resolveCustomCliBinary,
  resolveDevinBinary,
  resolveFxBinary,
  resolveGrokBinary,
  resolveHermesBinary,
  resolveSimpleProviderBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "./child";
import type { HarnessEvent } from "./types";

export type ExternalSessionSummary = {
  providerSessionId: string;
  harness: HarnessId;
  cwd: string;
  title: string;
  preview: string;
  model?: string;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
  cwdExists: boolean;
  sourceKind: "disk" | "acp";
};

export type ExternalSessionToolCall = {
  id: string;
  name: string;
  argsPreview?: string;
  outputPreview?: string;
  status?: "completed" | "failed" | "in_progress";
};

export type ExternalSessionMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  reasoning?: string;
  model?: string;
  timestamp?: number;
  toolCalls?: ExternalSessionToolCall[];
};

export type ExternalSessionTranscript = {
  summary: ExternalSessionSummary;
  messages: ExternalSessionMessage[];
};

type AcpLaunchTarget = {
  binaryPath: string;
  args: string[];
  binaryProvider: HarnessId | "custom";
  explicitBinaryPath?: string;
  spawnCwd: string;
  authMethod: (init: unknown) => string | null;
};

const INIT_TIMEOUT_MS = 10_000;
const LIST_TIMEOUT_MS = 8_000;
const LOAD_TIMEOUT_MS = 15_000;

/** Ordered precedence for ACP discovery; includes every ACP-capable harness. */
const ACP_HARNESS_SET = new Set<HarnessId>([
  "cursor",
  "fx",
  "grok",
  "hermes",
  "antigravity",
  "devin",
  ...ACP_BUILTIN_CONFIGS.filter((cfg) => cfg.mode !== "generic").map(
    (cfg) => cfg.id,
  ),
  "custom",
]);

export function supportsAcpDiscovery(harness: HarnessId): boolean {
  return ACP_HARNESS_SET.has(harness);
}

async function resolveAcpLaunchTargets(
  harness: HarnessId,
  cwd: string,
): Promise<AcpLaunchTarget[]> {
  if (harness === "cursor") {
    const { path } = await resolveCursorBinary();
    return [
      {
        binaryPath: path,
        args: ["acp"],
        binaryProvider: "cursor",
        spawnCwd: cwd,
        authMethod: authMethodFromInit,
      },
    ];
  }
  if (harness === "fx") {
    const { path } = await resolveFxBinary();
    return [
      {
        binaryPath: path,
        args: ["acp"],
        binaryProvider: "fx",
        spawnCwd: cwd,
        authMethod: authMethodFromInit,
      },
    ];
  }
  if (harness === "grok") {
    const { path } = await resolveGrokBinary();
    return [
      {
        binaryPath: path,
        args: grokSpawnArgs({ model: "" }),
        binaryProvider: "grok",
        spawnCwd: cwd,
        authMethod: grokAuthMethodId,
      },
    ];
  }
  if (harness === "hermes") {
    const { path } = await resolveHermesBinary();
    return [
      {
        binaryPath: path,
        args: ["acp"],
        binaryProvider: "hermes",
        spawnCwd: cwd,
        authMethod: authMethodFromInit,
      },
    ];
  }
  if (harness === "devin") {
    const { path } = await resolveDevinBinary();
    return [
      {
        binaryPath: path,
        args: ["acp"],
        binaryProvider: "devin",
        spawnCwd: cwd,
        authMethod: authMethodFromInit,
      },
    ];
  }
  if (harness === "antigravity") {
    const { path, args } = await resolveAntigravityBinary();
    return [
      {
        binaryPath: path,
        args,
        binaryProvider: "antigravity",
        spawnCwd: antigravitySpawnCwd(path, cwd),
        authMethod: authMethodFromInit,
      },
    ];
  }
  if (harness === "custom") {
    const acpClis = getCustomClis().filter(
      (cli) => cli.enabled && cli.protocol !== "generic",
    );
    const resolved = await Promise.all(
      acpClis.map(async (cli): Promise<AcpLaunchTarget | null> => {
        try {
          const bin = await resolveCustomCliBinary(cli.command);
          return {
            binaryPath: bin.path,
            args: substituteArgsTemplate(cli.argsTemplate, {
              model: cli.models[0] ?? "",
              cwd,
            }),
            binaryProvider: "custom",
            explicitBinaryPath: cli.command,
            spawnCwd: cwd,
            authMethod: authMethodFromInit,
          };
        } catch {
          return null;
        }
      }),
    );
    return resolved.filter((item): item is AcpLaunchTarget => item !== null);
  }

  const builtin = ACP_BUILTIN_CONFIGS.find(
    (cfg) => cfg.id === harness && cfg.mode !== "generic",
  );
  if (!builtin) return [];
  const { path } = await resolveSimpleProviderBinary(
    builtin.id as ConfigurableBinaryProvider,
  );
  return [
    {
      binaryPath: path,
      args: builtin.acpArgs,
      binaryProvider: builtin.id,
      spawnCwd: cwd,
      authMethod: authMethodFromInit,
    },
  ];
}

function stringVal(rec: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

function timestampMs(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 10_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 10_000_000_000
        ? Math.round(numeric * 1000)
        : Math.round(numeric);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

export function normalizeAcpSessionListResult(
  harness: HarnessId,
  result: unknown,
  fallbackCwd: string,
): ExternalSessionSummary[] {
  const rec = asRecord(result);
  const rawSessions = Array.isArray(rec?.sessions)
    ? rec.sessions
    : Array.isArray(result)
      ? result
      : [];
  const now = Date.now();
  const seen = new Set<string>();
  const out: ExternalSessionSummary[] = [];

  for (const item of rawSessions) {
    const entry = asRecord(item);
    if (!entry) continue;
    const providerSessionId = stringVal(entry, "sessionId", "session_id", "id");
    if (!providerSessionId || seen.has(providerSessionId)) continue;
    seen.add(providerSessionId);
    const cwd =
      stringVal(entry, "cwd", "workingDirectory", "directory", "projectPath") ??
      fallbackCwd;
    const title =
      stringVal(entry, "title", "name", "summary", "firstPrompt") ??
      `${HARNESS_TITLE[harness]} session`;
    const preview =
      stringVal(entry, "preview", "firstPrompt", "description", "title") ?? title;
    const updatedAt = timestampMs(
      entry.updatedAt ?? entry.updated_at ?? entry.lastUpdated,
      now,
    );
    const createdAt = timestampMs(
      entry.createdAt ?? entry.created_at ?? entry.startTime,
      updatedAt,
    );
    const model = stringVal(entry, "model", "modelId");
    const messageCount =
      typeof entry.messageCount === "number" && Number.isFinite(entry.messageCount)
        ? Math.max(0, Math.round(entry.messageCount))
        : 0;

    out.push({
      providerSessionId,
      harness,
      cwd,
      title,
      preview,
      ...(model ? { model } : {}),
      messageCount,
      createdAt,
      updatedAt,
      cwdExists: Boolean(cwd.trim()),
      sourceKind: "acp",
    });
  }

  return out;
}

/** Collects `session/update` notifications emitted by ACP `session/load` into normalized messages. */
export class AcpReplayCollector {
  private messages: ExternalSessionMessage[] = [];
  private toolsById = new Map<string, ExternalSessionToolCall>();
  private seq = 0;

  pushUpdate(params: unknown): void {
    const rec = asRecord(params);
    const update = asRecord(rec?.update) ?? rec;
    if (!update) return;
    const kind = String(
      update.sessionUpdate ?? update.session_update ?? update.type ?? "",
    );

    if (kind === "user_message_chunk" || kind === "user_message") {
      const text = extractTextContent(update.content ?? update.text);
      if (!text) return;
      const last = this.messages[this.messages.length - 1];
      const separator = kind === "user_message" ? "\n" : "";
      if (last && last.role === "user") {
        last.text =
          last.text && separator ? `${last.text}${separator}${text}` : `${last.text}${text}`;
      } else {
        this.messages.push({
          id: `acp-u-${this.seq++}`,
          role: "user",
          text,
        });
      }
      return;
    }

    const events = eventsFromAcpUpdate(params);
    for (const event of events) {
      this.applyEvent(event);
    }
  }

  private ensureAssistantMessage(): ExternalSessionMessage {
    const last = this.messages[this.messages.length - 1];
    if (last && last.role === "assistant") return last;
    const created: ExternalSessionMessage = {
      id: `acp-a-${this.seq++}`,
      role: "assistant",
      text: "",
    };
    this.messages.push(created);
    return created;
  }

  private applyEvent(event: HarnessEvent): void {
    if (event.type === "message.delta") {
      const msg = this.ensureAssistantMessage();
      msg.text += event.text;
      return;
    }
    if (event.type === "reasoning.delta") {
      const msg = this.ensureAssistantMessage();
      msg.reasoning = (msg.reasoning ?? "") + event.text;
      return;
    }
    if (event.type === "tool.started") {
      const msg = this.ensureAssistantMessage();
      const tool: ExternalSessionToolCall = {
        id: event.callId,
        name: event.title,
        status: "in_progress",
      };
      msg.toolCalls = [...(msg.toolCalls ?? []), tool];
      this.toolsById.set(event.callId, tool);
      return;
    }
    if (event.type === "tool.updated") {
      const existing = this.toolsById.get(event.callId);
      if (!existing) {
        const msg = this.ensureAssistantMessage();
        const tool: ExternalSessionToolCall = {
          id: event.callId,
          name: event.title ?? "Tool",
          status:
            event.status === "failed"
              ? "failed"
              : event.status === "completed"
                ? "completed"
                : "in_progress",
          ...(event.detail ? { outputPreview: event.detail } : {}),
        };
        msg.toolCalls = [...(msg.toolCalls ?? []), tool];
        this.toolsById.set(event.callId, tool);
        return;
      }
      if (event.title) existing.name = event.title;
      if (event.detail) existing.outputPreview = event.detail;
      if (event.status === "failed") existing.status = "failed";
      else if (event.status === "completed") existing.status = "completed";
    }
  }

  finish(): ExternalSessionMessage[] {
    return this.messages
      .map((msg) => ({
        ...msg,
        text: msg.text.trim(),
        ...(msg.reasoning?.trim() ? { reasoning: msg.reasoning.trim() } : { reasoning: undefined }),
      }))
      .filter(
        (msg) =>
          msg.text.length > 0 ||
          Boolean(msg.reasoning) ||
          (msg.toolCalls?.length ?? 0) > 0,
      );
  }
}

function extractTextContent(value: unknown): string {
  if (typeof value === "string") return value;
  const rec = asRecord(value);
  if (rec) {
    if (typeof rec.text === "string") return rec.text;
    if (typeof rec.content === "string") return rec.content;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => extractTextContent(item))
      .filter(Boolean)
      .join("");
  }
  return "";
}

async function withEphemeralAcpSession<T>(
  harness: HarnessId,
  target: AcpLaunchTarget,
  fn: (
    acp: AcpClient,
    init: unknown,
    collector: AcpReplayCollector,
  ) => Promise<T>,
): Promise<T> {
  const probeId = `monocode-ext-${harness}-${crypto.randomUUID()}`;
  const collector = new AcpReplayCollector();
  const acp = new AcpClient(probeId, {
    onNotification: (method, params) => {
      if (method === "session/update") {
        collector.pushUpdate(params);
      }
    },
    onRequest: (id, method) => {
      const reply =
        method === "session/request_permission"
          ? acp.respond(id, { outcome: { outcome: "cancelled" } })
          : acp.respondError(id, {
              code: -32601,
              message: `Method not found: ${method}`,
            });
      void reply.catch(() => undefined);
    },
  });

  watchChild(
    probeId,
    (line) => acp.pushLine(line),
    () => acp.close(new Error(`${HARNESS_TITLE[harness]} exited`)),
  );

  try {
    await spawnChild(
      probeId,
      target.binaryPath,
      target.args,
      target.spawnCwd,
      undefined,
      target.binaryProvider,
      undefined,
      undefined,
      target.explicitBinaryPath,
    );
    const init = await acp.request<unknown>(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "monocode", version: "0.1.0" },
      },
      INIT_TIMEOUT_MS,
    );
    const methodId = target.authMethod(init);
    if (methodId) {
      await acp
        .request(
          "authenticate",
          { methodId, _meta: { headless: true } },
          INIT_TIMEOUT_MS,
        )
        .catch(() => undefined);
    }
    return await fn(acp, init, collector);
  } finally {
    acp.close();
    unwatchChild(probeId);
    await killChild(probeId).catch(() => undefined);
  }
}

export async function listAcpExternalSessions(
  harness: HarnessId,
  cwd: string,
): Promise<ExternalSessionSummary[]> {
  if (!supportsAcpDiscovery(harness)) return [];
  let targets: AcpLaunchTarget[];
  try {
    targets = await resolveAcpLaunchTargets(harness, cwd);
  } catch {
    return [];
  }
  if (targets.length === 0) return [];

  const results: ExternalSessionSummary[] = [];
  for (const target of targets) {
    try {
      const items = await withEphemeralAcpSession(
        harness,
        target,
        async (acp, init) => {
          const caps = asRecord(asRecord(init)?.agentCapabilities);
          const sessionCaps = asRecord(caps?.sessionCapabilities);
          if (sessionCaps && sessionCaps.list === undefined && sessionCaps.list !== true) {
            return [];
          }
          const listed = await acp.request<unknown>(
            "session/list",
            cwd.trim() ? { cwd } : {},
            LIST_TIMEOUT_MS,
          );
          return normalizeAcpSessionListResult(harness, listed, cwd);
        },
      );
      results.push(...items);
    } catch {
      // Harnesses without `session/list` simply yield an empty list cleanly.
    }
  }
  return results;
}

export async function replayAcpExternalSession(
  harness: HarnessId,
  providerSessionId: string,
  cwd: string,
): Promise<ExternalSessionTranscript | null> {
  if (!supportsAcpDiscovery(harness)) return null;
  let targets: AcpLaunchTarget[];
  try {
    targets = await resolveAcpLaunchTargets(harness, cwd);
  } catch {
    return null;
  }
  if (targets.length === 0) return null;

  for (const target of targets) {
    try {
      const transcript = await withEphemeralAcpSession(
        harness,
        target,
        async (acp, _init, collector) => {
          try {
            await acp.request(
              "session/load",
              { sessionId: providerSessionId, cwd, mcpServers: [] },
              LOAD_TIMEOUT_MS,
            );
          } catch {
            await acp.request(
              "session/resume",
              { sessionId: providerSessionId, cwd },
              LOAD_TIMEOUT_MS,
            );
          }
          const messages = collector.finish();
          const firstUser =
            messages.find((m) => m.role === "user" && m.text)?.text ?? "";
          const now = Date.now();
          const summary: ExternalSessionSummary = {
            providerSessionId,
            harness,
            cwd,
            title: firstUser
              ? firstUser.replace(/\s+/g, " ").slice(0, 88)
              : `${HARNESS_TITLE[harness]} session`,
            preview: firstUser.replace(/\s+/g, " ").slice(0, 88),
            messageCount: messages.length,
            createdAt: now,
            updatedAt: now,
            cwdExists: Boolean(cwd.trim()),
            sourceKind: "acp",
          };
          return { summary, messages };
        },
      );
      return transcript;
    } catch {
      // Try next custom target if applicable.
    }
  }
  return null;
}
