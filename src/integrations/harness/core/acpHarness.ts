import {
  getCustomClis,
  substituteArgsTemplate,
  type CustomCliConfig,
} from "../../../features/providers/model/customClis";
import { resolveProviderLaunchArgs } from "../../../features/providers/model/providerLaunchArgs";
import { promptBlocks } from "../../../features/sessions/model/attachments";
import {
  nativeModelId,
  setHarnessModels,
  type AgentModel,
} from "../../../features/sessions/model/models";
import {
  HARNESS_TITLE,
  type HarnessId,
  type RuntimeMode,
} from "../../../features/sessions/model/session";
import {
  auditPermissionDecision,
  evaluateAgentPolicy,
  loadAgentPolicy,
} from "../../../features/settings/model/agentPolicy";
import { AcpClient, type AcpHandlers } from "./acp";
import { AcpSubagents } from "./acpSubagents";
import {
  killChild,
  resolveCustomCliBinary,
  resolveSimpleProviderBinary,
  spawnChild,
  unwatchChild,
  watchChild,
  writeChild,
} from "./child";
import type { HarnessAdapter } from "./registry";
import type {
  ApprovalDecision,
  HarnessEvent,
  HarnessSessionInput,
  SendTurnInput,
  SteerTurnInput,
} from "./types";
import { TurnNotReadyError } from "./types";
import {
  asRecord,
  contextWindowFromSetup,
  currentModelId,
  eventsFromAcpUpdate,
  permissionOptionId,
  permissionRequestFromAcp,
  pickAutoOption,
  sessionIdFromResult,
} from "../providers/grok/grokProtocol";

export interface AcpHarnessConfig {
  id: HarnessId;
  /** Binary name on PATH (e.g. "gemini", "copilot", "goose"). */
  command: string;
  /** Arguments to start the binary in ACP stdio mode (e.g. ["--acp"]). */
  acpArgs: string[];
  /** Override protocol mode when a CLI does not speak ACP stdio (e.g. "generic"). */
  mode?: "acp" | "generic";
  /** Args template used when `mode === "generic"`. */
  genericArgsTemplate?: string;
}

export const ACP_BUILTIN_CONFIGS: AcpHarnessConfig[] = [
  { id: "gemini", command: "gemini", acpArgs: ["--acp"] },
  { id: "copilot", command: "copilot", acpArgs: ["--acp", "--stdio"] },
  {
    id: "aider",
    command: "aider",
    acpArgs: ["--yes-always"],
    mode: "generic",
    genericArgsTemplate: "--yes-always --message {prompt}",
  },
  { id: "goose", command: "goose", acpArgs: ["acp"] },
  { id: "qwen", command: "qwen", acpArgs: ["--acp"] },
  { id: "amp", command: "amp", acpArgs: ["--acp"] },
  { id: "cline", command: "cline", acpArgs: ["--acp"] },
  { id: "kiro", command: "kiro-cli", acpArgs: ["acp"] },
  { id: "roo", command: "roo", acpArgs: ["--acp"] },
  { id: "crush", command: "crush", acpArgs: ["--acp"] },
  { id: "vibe", command: "vibe-acp", acpArgs: [] },
  { id: "kimi", command: "kimi", acpArgs: ["acp"] },
  { id: "junie", command: "junie", acpArgs: ["--acp", "true"] },
  { id: "auggie", command: "auggie", acpArgs: ["--acp"] },
  { id: "qoder", command: "qoder", acpArgs: ["--acp"] },
];

type LiveAcp = {
  subagents: AcpSubagents;
  acp: AcpClient;
  acpSessionId: string;
  cwd: string;
  modelId: string;
  launchKey?: string;
  contextWindow?: number;
  muteUpdates: boolean;
  cancelled: boolean;
  runtimeMode: RuntimeMode;
  planning: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, (decision: ApprovalDecision) => void>;
  turns: Promise<void>;
};

type Resume = { acpSessionId: string; cwd: string };

const INIT_TIMEOUT_MS = 20_000;
const AUTH_TIMEOUT_MS = 15_000;
const SESSION_TIMEOUT_MS = 45_000;
const CONTROL_TIMEOUT_MS = 15_000;
const PROMPT_TIMEOUT_MS = 30 * 60_000;

const CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
};

function stringField(
  rec: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = rec[key];
  return typeof val === "string" && val.trim() ? val.trim() : undefined;
}

export function authMethodFromInit(init: unknown): string | null {
  const rec = asRecord(init);
  if (!rec) return null;
  const meta = asRecord(rec._meta);
  const preferred = meta ? stringField(meta, "defaultAuthMethodId") : undefined;
  const methods = Array.isArray(rec.authMethods) ? rec.authMethods : [];
  const ids = methods
    .map((m) => asRecord(m))
    .map((m) => (m ? stringField(m, "id") : undefined))
    .filter((id): id is string => Boolean(id));
  if (preferred && ids.includes(preferred)) return preferred;
  return ids[0] ?? null;
}

function advertiseAcpModels(
  harness: HarnessId,
  setup: unknown,
  init?: unknown,
): void {
  // Custom CLIs configure explicit model IDs (`custom:<cliId>:<model>`), so
  // global ACP model advertising must not clobber them.
  if (harness === "custom") return;
  const rec = asRecord(setup) ?? asRecord(init);
  const modelsRec = asRecord(rec?.models);
  const raw =
    (Array.isArray(modelsRec?.availableModels) && modelsRec.availableModels) ||
    (Array.isArray(rec?.availableModels) && rec.availableModels) ||
    [];
  const list: AgentModel[] = [];
  for (const entry of raw) {
    const item = asRecord(entry);
    if (!item) continue;
    const native =
      stringField(item, "modelId") ??
      stringField(item, "model_id") ??
      stringField(item, "id");
    if (!native) continue;
    const name =
      stringField(item, "name") ?? stringField(item, "displayName") ?? native;
    list.push({
      id: `${harness}:${native}`,
      harness,
      name,
      nativeId: native,
    });
  }
  if (list.length > 0) {
    setHarnessModels(harness, list);
  }
}

export function extractAcpTextUpdate(
  params: Record<string, unknown>,
): string | undefined {
  const update = params.update as Record<string, unknown> | undefined;
  if (!update) return undefined;
  if (update.sessionUpdate === "agent_message_chunk") {
    const content = update.content as Record<string, unknown> | undefined;
    if (content?.type === "text" && typeof content.text === "string") {
      return content.text;
    }
  }
  if (typeof update.text === "string") return update.text;
  return undefined;
}

const genericAborts = new Map<string, () => void>();

async function runGenericCliTurn(input: {
  sessionId: string;
  binaryPath: string;
  binaryProvider: HarnessId | "custom";
  explicitBinaryPath?: string | null;
  args: string[];
  cwd: string;
  onEvent: (event: HarnessEvent) => void;
  onAccepted?: () => void;
  cancelledSet: Set<string>;
}): Promise<void> {
  input.cancelledSet.delete(input.sessionId);
  let sawOutput = false;
  let settled = false;
  const stderrLines: string[] = [];

  await new Promise<void>((resolve, reject) => {
    const finishCancelled = () => {
      if (settled) return;
      settled = true;
      genericAborts.delete(input.sessionId);
      unwatchChild(input.sessionId);
      input.cancelledSet.delete(input.sessionId);
      input.onEvent({ type: "session.ended", code: null });
      resolve();
    };
    genericAborts.set(input.sessionId, finishCancelled);

    watchChild(
      input.sessionId,
      (line) => {
        if (settled || input.cancelledSet.has(input.sessionId)) return;
        sawOutput = true;
        input.onEvent({ type: "message.delta", text: `${line}\n` });
      },
      (code) => {
        if (settled) return;
        settled = true;
        genericAborts.delete(input.sessionId);
        unwatchChild(input.sessionId);
        if (input.cancelledSet.delete(input.sessionId)) {
          input.onEvent({ type: "session.ended", code });
          resolve();
          return;
        }
        if (code === 0 || (code == null && sawOutput)) {
          input.onEvent({ type: "message.completed" });
          input.onEvent({ type: "session.ended", code });
          resolve();
        } else {
          const detail = stderrLines.slice(-6).join("\n").trim();
          const msg = detail || `CLI exited with status ${code ?? "unknown"}`;
          input.onEvent({ type: "session.error", message: msg });
          input.onEvent({ type: "session.ended", code });
          reject(new Error(msg));
        }
      },
      (line) => {
        if (line.trim()) stderrLines.push(line);
      },
    );

    spawnChild(
      input.sessionId,
      input.binaryPath,
      [
        ...input.args,
        ...(input.binaryProvider
          ? resolveProviderLaunchArgs(input.binaryProvider)
          : []),
      ],
      input.cwd,
      undefined,
      input.binaryProvider,
      undefined,
      undefined,
      input.explicitBinaryPath,
    )
      .then(() => {
        input.onAccepted?.();
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        genericAborts.delete(input.sessionId);
        unwatchChild(input.sessionId);
        reject(err);
      });
  });
}

function createAcpTransportRuntime(harnessId: HarnessId) {
  const liveByThread = new Map<string, LiveAcp>();
  const resumeByThread = new Map<string, Resume>();
  const cancelledThreads = new Set<string>();

  const resolveApprovals = (live: LiveAcp) => {
    for (const [, resolve] of live.approvals) resolve("deny");
    live.approvals.clear();
  };

  const stopSession = async (sessionId: string): Promise<void> => {
    cancelledThreads.delete(sessionId);
    const live = liveByThread.get(sessionId);
    liveByThread.delete(sessionId);
    if (live) {
      live.muteUpdates = true;
      live.cancelled = true;
      resolveApprovals(live);
    }
    live?.acp.close();
    unwatchChild(sessionId);
    await killChild(sessionId).catch(() => undefined);
  };

  const handlePermission = async (
    live: LiveAcp,
    id: number,
    params: unknown,
  ) => {
    const request = permissionRequestFromAcp(params);
    if (request.callId) {
      live.onEvent({
        type: "tool.updated",
        callId: request.callId,
        title: request.title,
        kind: request.kind,
        preview: request.preview,
      });
    }

    if (live.planning) {
      const readOnly = request.kind === "read" || request.kind === "search";
      const decision = readOnly ? "allow" : "deny";
      auditPermissionDecision({
        harness: harnessId,
        runtimeMode: live.runtimeMode,
        decision,
        source: "plan",
        kind: request.kind,
        title: request.title,
        callId: request.callId,
      });
      const optionId = permissionOptionId(decision, request.optionIds);
      await live.acp
        .respond(id, { outcome: { outcome: "selected", optionId } })
        .catch(() => undefined);
      return;
    }

    const policyDecision = evaluateAgentPolicy(loadAgentPolicy(harnessId), {
      kind: request.kind,
      title: request.title,
      path: request.preview?.path,
      cwd: live.cwd,
    });
    if (policyDecision === "deny") {
      auditPermissionDecision({
        harness: harnessId,
        runtimeMode: live.runtimeMode,
        decision: "deny",
        source: "policy",
        kind: request.kind,
        title: request.title,
        callId: request.callId,
      });
      const optionId = permissionOptionId("deny", request.optionIds);
      await live.acp
        .respond(id, { outcome: { outcome: "selected", optionId } })
        .catch(() => undefined);
      return;
    }

    const auto =
      policyDecision === "requires_approval"
        ? null
        : pickAutoOption(live.runtimeMode, request.kind, request.optionIds);
    if (auto) {
      auditPermissionDecision({
        harness: harnessId,
        runtimeMode: live.runtimeMode,
        decision: "allow",
        source: "auto",
        kind: request.kind,
        title: request.title,
        callId: request.callId,
      });
      await live.acp
        .respond(id, { outcome: { outcome: "selected", optionId: auto } })
        .catch(() => undefined);
      return;
    }

    live.onEvent({
      type: "approval.requested",
      requestId: id,
      title: request.title,
      kind: request.kind,
      callId: request.callId,
      preview: request.preview,
    });

    const decision = await new Promise<ApprovalDecision>((resolve) => {
      live.approvals.set(id, resolve);
    });
    live.approvals.delete(id);
    live.onEvent({ type: "approval.resolved", requestId: id, decision });

    await live.acp
      .respond(id, {
        outcome: {
          outcome: "selected",
          optionId: permissionOptionId(decision, request.optionIds),
        },
      })
      .catch(() => undefined);
  };

  const ensureLive = async (
    input: HarnessSessionInput,
    resolveLaunch: () => Promise<{
      binaryPath: string;
      args: string[];
      binaryProvider: HarnessId | "custom";
      explicitBinaryPath?: string | null;
      title: string;
      launchKey?: string;
    }>,
    desiredLaunchKey?: string,
  ): Promise<LiveAcp> => {
    const wantPlanning = input.intent === "plan";
    const existing = liveByThread.get(input.sessionId);
    if (
      existing &&
      existing.cwd === input.cwd &&
      existing.planning === wantPlanning &&
      (!desiredLaunchKey || existing.launchKey === desiredLaunchKey)
    ) {
      existing.onEvent = input.onEvent;
      existing.runtimeMode = input.runtimeMode;
      return existing;
    }
    if (existing) {
      await stopSession(input.sessionId);
    }

    const resume = resumeByThread.get(input.sessionId);
    const canLoad = resume != null && resume.cwd === input.cwd;
    if (resume && resume.cwd !== input.cwd) {
      resumeByThread.delete(input.sessionId);
    }

    const launch = await resolveLaunch();
    const handlers: AcpHandlers = {};
    const acp = new AcpClient(input.sessionId, handlers);
    const liveRef: { current: LiveAcp | null } = { current: null };
    const muteGate = { current: false };
    const stderrLines: string[] = [];

    handlers.onNotification = (method, params) => {
      if (muteGate.current) return;
      const live = liveRef.current;
      if (!live || live.muteUpdates || method !== "session/update") return;
      for (const event of live.subagents.route(
        params,
        eventsFromAcpUpdate(params),
      )) {
        if (
          event.type === "context" &&
          event.window == null &&
          live.contextWindow
        ) {
          live.onEvent({ ...event, window: live.contextWindow });
        } else {
          live.onEvent(event);
        }
      }
    };

    handlers.onRequest = (id, method, params) => {
      const live = liveRef.current;
      if (!live) {
        void acp
          .respondError(id, {
            code: -32601,
            message: `Method not found: ${method}`,
          })
          .catch(() => undefined);
        return;
      }
      if (method === "session/request_permission") {
        void handlePermission(live, id, params).catch(() => undefined);
        return;
      }
      void acp
        .respondError(id, {
          code: -32601,
          message: `Method not found: ${method}`,
        })
        .catch(() => undefined);
    };

    const emit = (event: HarnessEvent) => {
      (liveRef.current?.onEvent ?? input.onEvent)(event);
    };

    watchChild(
      input.sessionId,
      (line) => acp.pushLine(line),
      (code) => {
        const live = liveRef.current;
        if (live) {
          live.cancelled = true;
          resolveApprovals(live);
        }
        const tail = stderrLines.slice(-4).join("\n").trim();
        acp.close(
          new Error(tail || `${launch.title} exited (${code ?? "unknown"})`),
        );
        liveByThread.delete(input.sessionId);
        emit({ type: "session.ended", code });
      },
      (line) => {
        console.debug(`[monocode] ${launch.title} stderr`, line);
        if (line.trim()) stderrLines.push(line);
      },
    );

    await spawnChild(
      input.sessionId,
      launch.binaryPath,
      [
        ...launch.args,
        ...(launch.binaryProvider
          ? resolveProviderLaunchArgs(launch.binaryProvider)
          : []),
      ],
      input.cwd,
      undefined,
      launch.binaryProvider,
      undefined,
      undefined,
      launch.explicitBinaryPath,
    );

    try {
      const init = await acp.request<unknown>(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: CLIENT_CAPABILITIES,
          clientInfo: { name: "monocode", version: "0.1.0" },
        },
        INIT_TIMEOUT_MS,
      );

      const methodId = authMethodFromInit(init);
      if (methodId) {
        await acp
          .request(
            "authenticate",
            { methodId, _meta: { headless: true } },
            AUTH_TIMEOUT_MS,
          )
          .catch((error: unknown) => {
            console.debug(`[monocode] ${launch.title} authenticate`, error);
          });
      }

      let setup: unknown;
      let acpSessionId: string | undefined;
      let didLoad = false;

      if (canLoad && resume) {
        muteGate.current = true;
        try {
          setup = await acp.request(
            "session/load",
            { sessionId: resume.acpSessionId, cwd: input.cwd, mcpServers: [] },
            SESSION_TIMEOUT_MS,
          );
          acpSessionId = sessionIdFromResult(setup) ?? resume.acpSessionId;
          didLoad = true;
        } catch {
          setup = undefined;
          acpSessionId = undefined;
          didLoad = false;
        } finally {
          muteGate.current = false;
        }
      }

      if (!acpSessionId) {
        setup = await acp.request(
          "session/new",
          { cwd: input.cwd, mcpServers: [] },
          SESSION_TIMEOUT_MS,
        );
        acpSessionId = sessionIdFromResult(setup);
      }

      if (!acpSessionId) {
        throw new Error(`${launch.title} did not return an ACP session id.`);
      }

      advertiseAcpModels(harnessId, setup, init);

      const live: LiveAcp = {
        subagents: new AcpSubagents(),
        acp,
        acpSessionId,
        cwd: input.cwd,
        modelId: currentModelId(setup) ?? nativeModelId(input.model),
        launchKey: launch.launchKey,
        contextWindow:
          contextWindowFromSetup(setup) ?? contextWindowFromSetup(init),
        muteUpdates: didLoad,
        cancelled: false,
        runtimeMode: input.runtimeMode,
        planning: wantPlanning,
        onEvent: input.onEvent,
        approvals: new Map(),
        turns: Promise.resolve(),
      };
      liveRef.current = live;
      liveByThread.set(input.sessionId, live);
      resumeByThread.set(input.sessionId, { acpSessionId, cwd: input.cwd });
      live.onEvent({
        type: "session.providerBound",
        providerSessionId: acpSessionId,
      });
      live.onEvent({ type: "session.started" });
      return live;
    } catch (error) {
      acp.close(error instanceof Error ? error : new Error(String(error)));
      await stopSession(input.sessionId);
      throw error;
    }
  };

  const sendAcpTurn = async (
    input: SendTurnInput,
    resolveLaunch: () => Promise<{
      binaryPath: string;
      args: string[];
      binaryProvider: HarnessId | "custom";
      explicitBinaryPath?: string | null;
      title: string;
      launchKey?: string;
    }>,
    desiredLaunchKey?: string,
  ): Promise<void> => {
    let live: LiveAcp;
    try {
      live = await ensureLive(input, resolveLaunch, desiredLaunchKey);
    } catch (error) {
      cancelledThreads.delete(input.sessionId);
      throw error;
    }
    if (cancelledThreads.delete(input.sessionId)) return;

    live.onEvent = input.onEvent;
    live.runtimeMode = input.runtimeMode;
    live.turns = live.turns
      .catch(() => undefined)
      .then(async () => {
        live.cancelled = false;
        live.muteUpdates = false;
        const base = nativeModelId(input.model);
        if (
          base &&
          base !== "default" &&
          base !== live.modelId &&
          !base.startsWith("custom-")
        ) {
          await live.acp
            .request(
              "session/set_model",
              { sessionId: live.acpSessionId, modelId: base },
              CONTROL_TIMEOUT_MS,
            )
            .then(() => {
              live.modelId = base;
            })
            .catch(() => undefined);
        }
        if (live.cancelled) return;
        const blocks = promptBlocks(input.text, input.attachments);
        if (blocks.length === 0) return;
        try {
          input.onAccepted?.();
          await live.acp.request(
            "session/prompt",
            { sessionId: live.acpSessionId, prompt: blocks },
            PROMPT_TIMEOUT_MS,
            { idle: true, held: () => live.approvals.size > 0 },
          );
          if (live.cancelled) return;
          live.onEvent({ type: "message.completed" });
          live.onEvent({ type: "reasoning.completed" });
        } catch (error) {
          if (live.cancelled) return;
          const detail = error instanceof Error ? error.message : String(error);
          live.onEvent({ type: "session.error", message: detail });
          throw error;
        }
      });

    try {
      await live.turns;
    } catch (error) {
      if (liveByThread.get(input.sessionId) === live) {
        await stopSession(input.sessionId);
      }
      throw error;
    }
  };

  const cancelTurn = async (sessionId: string): Promise<void> => {
    const live = liveByThread.get(sessionId);
    if (!live) {
      cancelledThreads.add(sessionId);
      return;
    }
    live.cancelled = true;
    live.muteUpdates = true;
    resolveApprovals(live);
    await live.acp
      .notify("session/cancel", { sessionId: live.acpSessionId })
      .catch(() => undefined);
    live.acp.rejectPending(new Error("cancelled"));
  };

  const forgetSession = async (sessionId: string): Promise<void> => {
    resumeByThread.delete(sessionId);
    await stopSession(sessionId);
  };

  const bindSession = (
    threadId: string,
    providerSessionId: string,
    cwd: string,
  ): void => {
    const trimmed = providerSessionId.trim();
    if (!threadId || !trimmed || !cwd.trim()) return;
    resumeByThread.set(threadId, { acpSessionId: trimmed, cwd });
  };

  const respondApproval = (
    sessionId: string,
    requestId: number,
    decision: ApprovalDecision,
  ) => {
    liveByThread.get(sessionId)?.approvals.get(requestId)?.(decision);
  };

  const steerTurn = async (_input: SteerTurnInput): Promise<void> => {
    throw new TurnNotReadyError(
      "This CLI does not support steering an in-flight turn",
    );
  };

  return {
    cancelledThreads,
    sendAcpTurn,
    steerTurn,
    cancelTurn,
    respondApproval,
    stopSession,
    forgetSession,
    bindSession,
  };
}

function appendGenericAttachmentsToPrompt(
  text: string,
  attachments: SendTurnInput["attachments"],
): string {
  if (!attachments || attachments.length === 0) return text;
  const refs = attachments
    .map((att) => (att.path || att.name || "").trim())
    .filter(Boolean);
  if (refs.length === 0) return text;
  const note = `[Attached files: ${refs.join(", ")}]`;
  return text.trim() ? `${text}\n\n${note}` : note;
}

/** Create a HarnessAdapter backed by ACP stdio JSON-RPC (or generic CLI streaming). */
export function createAcpHarnessAdapter(
  config: AcpHarnessConfig,
): HarnessAdapter {
  const runtime = createAcpTransportRuntime(config.id);
  const title = HARNESS_TITLE[config.id] ?? config.command;

  return {
    id: config.id,
    live: true,
    canSteer: false,
    sendTurn: async (input: SendTurnInput) => {
      if (config.mode === "generic") {
        if (loadAgentPolicy(config.id) !== "full") {
          throw new Error(
            `${title} runs as a single non-interactive process and cannot ask for per-action approval. Set its permission policy to Full before running it.`,
          );
        }
        const resolved = await resolveSimpleProviderBinary(config.id);
        const promptText = appendGenericAttachmentsToPrompt(
          input.text,
          input.attachments,
        );
        const args = config.genericArgsTemplate
          ? substituteArgsTemplate(config.genericArgsTemplate, {
              prompt: promptText,
              model: nativeModelId(input.model),
              cwd: input.cwd,
            })
          : [...config.acpArgs, promptText];
        if (config.id === "aider") {
          const modelId = nativeModelId(input.model).trim();
          if (modelId && modelId !== "default") {
            args.push("--model", modelId);
          }
          if (input.attachments?.length) {
            for (const att of input.attachments) {
              if (att.path) args.push("--file", att.path);
            }
          }
        }
        await runGenericCliTurn({
          sessionId: input.sessionId,
          binaryPath: resolved.path,
          binaryProvider: config.id,
          args,
          cwd: input.cwd,
          onEvent: input.onEvent,
          onAccepted: input.onAccepted,
          cancelledSet: runtime.cancelledThreads,
        });
        return;
      }

      await runtime.sendAcpTurn(input, async () => {
        const resolved = await resolveSimpleProviderBinary(config.id);
        return {
          binaryPath: resolved.path,
          args: config.acpArgs,
          binaryProvider: config.id,
          title,
        };
      });
    },
    steerTurn: runtime.steerTurn,
    cancelTurn: async (sessionId) => {
      await runtime.cancelTurn(sessionId);
      if (config.mode === "generic") {
        await runtime.stopSession(sessionId);
        genericAborts.get(sessionId)?.();
      }
    },
    respondApproval: runtime.respondApproval,
    bindSession: runtime.bindSession,
    stopSession: runtime.stopSession,
    forgetSession: runtime.forgetSession,
  };
}

function resolveCustomCliFromModel(modelId?: string): {
  cli: CustomCliConfig;
  modelName: string;
} {
  const enabled = getCustomClis().filter((item) => item.enabled);
  const raw = modelId ?? "";
  if (raw.startsWith("custom:")) {
    const rest = raw.slice("custom:".length);
    const colon = rest.indexOf(":");
    const cliId = colon >= 0 ? rest.slice(0, colon) : rest;
    const modelName = colon >= 0 ? rest.slice(colon + 1) : "";
    const matched = enabled.find((item) => item.id === cliId);
    if (matched) {
      return {
        cli: matched,
        modelName:
          modelName === "default" ? (matched.models[0] ?? "") : modelName,
      };
    }
  }
  const first = enabled[0];
  if (!first) {
    throw new Error(
      "No enabled Custom CLI configured. Add one in Settings → Providers.",
    );
  }
  return { cli: first, modelName: first.models[0] ?? "" };
}

/** Create the live HarnessAdapter for user-defined Custom CLIs (`acp` + `generic`). */
export function createCustomCliHarnessAdapter(): HarnessAdapter {
  const runtime = createAcpTransportRuntime("custom");
  const genericSessions = new Set<string>();

  return {
    id: "custom",
    live: true,
    canSteer: false,
    sendTurn: async (input: SendTurnInput) => {
      const { cli, modelName } = resolveCustomCliFromModel(input.model);
      if (cli.protocol === "generic") {
        if (loadAgentPolicy("custom") !== "full") {
          throw new Error(
            `${cli.name} runs as a single non-interactive process and cannot ask for per-action approval. Set the Custom CLIs permission policy to Full before running it.`,
          );
        }
        const resolved = await resolveCustomCliBinary(cli.command);
        const promptText = appendGenericAttachmentsToPrompt(
          input.text,
          input.attachments,
        );
        const hasPromptVar = cli.argsTemplate.includes("{prompt}");
        const args = substituteArgsTemplate(cli.argsTemplate, {
          prompt: promptText,
          model: modelName,
          cwd: input.cwd,
        });
        if (!hasPromptVar && promptText.trim()) {
          args.push(promptText);
        }
        genericSessions.add(input.sessionId);
        try {
          await runGenericCliTurn({
            sessionId: input.sessionId,
            binaryPath: resolved.path,
            binaryProvider: "custom",
            explicitBinaryPath: cli.command,
            args,
            cwd: input.cwd,
            onEvent: input.onEvent,
            onAccepted: input.onAccepted,
            cancelledSet: runtime.cancelledThreads,
          });
        } finally {
          genericSessions.delete(input.sessionId);
        }
        return;
      }

      const desiredKey = `custom:${cli.id}:${modelName}:${cli.command}:${cli.argsTemplate}`;
      await runtime.sendAcpTurn(
        input,
        async () => {
          const resolved = await resolveCustomCliBinary(cli.command);
          const args = substituteArgsTemplate(cli.argsTemplate, {
            model: modelName,
            cwd: input.cwd,
          });
          return {
            binaryPath: resolved.path,
            args,
            binaryProvider: "custom",
            explicitBinaryPath: cli.command,
            title: cli.name,
            launchKey: desiredKey,
          };
        },
        desiredKey,
      );
    },
    steerTurn: runtime.steerTurn,
    cancelTurn: async (sessionId) => {
      await runtime.cancelTurn(sessionId);
      if (genericSessions.has(sessionId)) {
        await runtime.stopSession(sessionId);
        genericAborts.get(sessionId)?.();
      }
    },
    respondApproval: runtime.respondApproval,
    bindSession: runtime.bindSession,
    stopSession: runtime.stopSession,
    forgetSession: runtime.forgetSession,
  };
}

export { watchChild, writeChild };
