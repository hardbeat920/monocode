import { TurnNotReadyError } from "../../core/types";
import { resolveProviderLaunchArgs } from "../../../../features/providers/model/providerLaunchArgs";
import {
  nativeModelId,
  resolveModel,
  updateHarnessModelSetting,
} from "../../../../features/sessions/model/models";
import { taskListFromToolInput } from "../../../../features/sessions/model/taskList";
import { normalizeProjectPath } from "../../../../features/projects/model/recents";
import {
  auditPermissionDecision,
  evaluateAgentPolicyForRuntime,
} from "../../../../features/settings/model/agentPolicy";
import type { RuntimeMode } from "../../../../features/sessions/model/session";
import type { UserQuestionReply } from "../../../../features/sessions/model/userQuestion";
import type {
  CommandContext,
  NativeCommand,
  NativeCommandProvider,
} from "../../core/nativeCommands";
import { discoverOmpCommands, ompCommandsFromRpcData } from "./piSkills";
import { OMP_FLAVOR } from "./piFlavor";
import {
  killChild,
  spawnChild,
  unwatchChild,
  watchChild,
  writeChild,
} from "../../core/child";
import type { PiFlavor } from "./piFlavor";
import { PiRpc } from "./piClient";
import {
  piSubagentEvents,
  registerAsyncSubagentJobs,
  waitSubagentEvents,
  type AsyncAgentJobRef,
} from "./piSubagents";
import {
  addPiTurnUsage,
  agentEndWillRetry,
  asRecord,
  assistantDeltaFromEvent,
  buildPiPrompt,
  buildPiSpawnArgs,
  buildPiSteer,
  closestPiThinkingLevel,
  contextFromSessionStats,
  autoApproveExtensionUiRequest,
  contextFromUsage,
  defaultPiThinkingLevel,
  extensionUiResponse,
  extensionUiTitle,
  forkMessagesFromRpcData,
  isAgentSettled,
  isPiThinkingLevel,
  loadLearnedPiThinkingLevels,
  mergeToolInput,
  needsExtensionUiReply,
  parseAllowedThinkingLevelsFromError,
  parseExtensionUiRequest,
  parsePiModelRef,
  piNativeId,
  previewFromTool,
  providerSessionIdFromState,
  saveLearnedPiThinkingLevels,
  sessionFromState,
  statusFromPiEvent,
  stringField,
  summarizeToolRequest,
  thinkingSetting,
  toolCallDeltaFromEvent,
  toolCallEndFromEvent,
  toolCallStartFromEvent,
  toolExecutionEndFromEvent,
  toolExecutionStartFromEvent,
  toolExecutionUpdateFromEvent,
  toolKindFromName,
  toolTitle,
  tryParseJsonRecord,
  turnErrorFromEvent,
  type PiExtensionUiRequest,
  type PiThinkingLevel,
  type PiTurnUsage,
} from "./piProtocol";
import type {
  ApprovalDecision,
  CompactContextInput,
  HarnessEvent,
  HarnessSessionInput,
  RewindLastTurnInput,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";

type PendingApproval = {
  request: PiExtensionUiRequest;
  resolve: (decision: ApprovalDecision) => void;
};

type InFlightTool = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  partialJson: string;
  title: string;
  /** Set on `tool_execution_end`; later progress updates are stale. */
  finished?: boolean;
};

type Live = {
  rpc: PiRpc;
  cwd: string;
  providerSessionId: string;
  contextWindow?: number;
  nativeModel: string;
  thinking: string;
  fastModeEnabled?: boolean;
  fastModeRequested?: boolean;
  planning: boolean;
  runtimeMode: RuntimeMode;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, PendingApproval>;
  questions: Map<
    number,
    { id: string; resolve: (reply: UserQuestionReply) => void }
  >;
  /** OMP can ask several tool approvals at once; surface them one at a time. */
  uiQueue: Promise<void>;
  uiGeneration: number;
  queuedUiIds: Set<string>;
  cancelledUiIds: Set<string>;
  availableCommands?: NativeCommand[];
  promptId: string | null;
  nextApprovalUiId: number;
  toolsByIndex: Map<number, InFlightTool>;
  toolsById: Map<string, InFlightTool>;
  asyncAgentJobs: Map<string, AsyncAgentJobRef>;
  cancelled: boolean;
  muteUpdates: boolean;
  compacting: boolean;
  retrying: boolean;
  settling: boolean;
  settleToken: number;
  turns: Promise<void>;
  turnDone: (() => void) | null;
  turnFailed: ((error: Error) => void) | null;
  turnEndPending: boolean;
  activeTurn: boolean;
  emittedAssistant: string;
  emittedReasoning: string;
  /** Reason the turn failed, held until we know it is not being retried. */
  turnError: string | null;
  thinkingRecoveredThisTurn: boolean;
  pendingThinkingRecovery: PiThinkingLevel | null;
  turnUsage: PiTurnUsage;
};

type Resume = {
  sessionId: string;
  cwd: string;
};

const INIT_TIMEOUT_MS = 45_000;
const STATS_TIMEOUT_MS = 4_000;
const COMPACT_TIMEOUT_MS = 30 * 60_000;

type FlavorState = {
  liveByThread: Map<string, Live>;
  resumeByThread: Map<string, Resume>;
  cancelledThreads: Set<string>;
  resolveBinary: () => Promise<{ path: string }>;
  commandListeners: Map<string, Set<(commands: NativeCommand[]) => void>>;
};

/**
 * Pi and omp each get their own child processes and resume tables, so a live
 * session on one never collides with the other.
 */
const stateByFlavor = new Map<string, FlavorState>();

function stateFor(flavor: PiFlavor): FlavorState {
  let state = stateByFlavor.get(flavor.id);
  if (!state) {
    state = {
      liveByThread: new Map(),
      resumeByThread: new Map(),
      cancelledThreads: new Set(),
      resolveBinary: flavor.resolveBinary,
      commandListeners: new Map(),
    };
    stateByFlavor.set(flavor.id, state);
  }
  return state;
}

function commandContextKey(context: CommandContext): string {
  return `${context.sessionId ?? ""}\0${normalizeProjectPath(context.cwd)}`;
}

export const ompCommandProvider: NativeCommandProvider = {
  rawSlashCommands: true,
  async discover(context) {
    const live = context.sessionId
      ? stateFor(OMP_FLAVOR).liveByThread.get(context.sessionId)
      : undefined;
    if (
      !live ||
      normalizeProjectPath(live.cwd) !== normalizeProjectPath(context.cwd)
    ) {
      return discoverOmpCommands(context.cwd);
    }
    if (live.availableCommands) return live.availableCommands;
    const response = await live.rpc.request(
      { type: "get_available_commands" },
      INIT_TIMEOUT_MS,
    );
    return live.availableCommands ?? ompCommandsFromRpcData(response.data);
  },
  subscribe(context, onCommands) {
    const state = stateFor(OMP_FLAVOR);
    const key = commandContextKey(context);
    let listeners = state.commandListeners.get(key);
    if (!listeners) state.commandListeners.set(key, (listeners = new Set()));
    listeners.add(onCommands);
    const live = context.sessionId
      ? state.liveByThread.get(context.sessionId)
      : undefined;
    if (
      live?.availableCommands &&
      normalizeProjectPath(live.cwd) === normalizeProjectPath(context.cwd)
    ) {
      onCommands(live.availableCommands);
    }
    return () => {
      listeners.delete(onCommands);
      if (!listeners.size) state.commandListeners.delete(key);
    };
  },
};

/** Test seam. */
export function setPiBinaryResolver(
  flavor: PiFlavor,
  fn: () => Promise<{ path: string }>,
): void {
  stateFor(flavor).resolveBinary = fn;
}

/**
 * Live Pi adapter. Spawns `pi --mode rpc` with the user's config and extensions
 * loaded (no `--no-extensions`). Todos/subagents packages in `~/.pi/agent`
 * keep working; TUI-only widgets do not appear in MonoCode.
 */
export async function sendTurn(
  flavor: PiFlavor,
  input: SendTurnInput,
): Promise<void> {
  const { cancelledThreads } = stateFor(flavor);
  let live: Live;
  try {
    live = await ensureLive(flavor, input);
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
      try {
        await runTurn(flavor, live, input);
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      }
    });
  await live.turns;
}

export async function compactContext(
  flavor: PiFlavor,
  input: CompactContextInput,
): Promise<void> {
  const state = stateFor(flavor);
  let live = state.liveByThread.get(input.sessionId);
  if (!live || live.cwd !== input.cwd) {
    live = await ensureLive(flavor, input);
  } else {
    live.onEvent = input.onEvent;
    await applyModel(flavor, live, input);
  }
  if (state.cancelledThreads.delete(input.sessionId)) return;

  live.onEvent = input.onEvent;
  live.runtimeMode = input.runtimeMode;
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      live.cancelled = false;
      live.muteUpdates = false;
      const response = await live.rpc.request(
        { type: "compact" },
        COMPACT_TIMEOUT_MS,
      );
      const data = asRecord(response.data);
      const used = data?.estimatedTokensAfter;
      if (typeof used === "number" && Number.isFinite(used) && used > 0) {
        live.onEvent({
          type: "context",
          used,
          ...(live.contextWindow ? { window: live.contextWindow } : {}),
        });
      }
    });
  await live.turns;
}

export async function rewindLastTurn(
  flavor: PiFlavor,
  input: RewindLastTurnInput,
): Promise<{ submitted: boolean }> {
  const state = stateFor(flavor);
  let live = state.liveByThread.get(input.sessionId);
  if (!live || live.cwd !== input.cwd) {
    live = await ensureLive(flavor, input);
  } else {
    live.onEvent = input.onEvent;
    await applyModel(flavor, live, input);
  }
  if (live.activeTurn) {
    throw new Error("Stop the current turn before editing the last message");
  }

  const forkMessages = await live.rpc.request({
    type: flavor.forkMessagesCommand,
  });
  const messages = forkMessagesFromRpcData(forkMessages.data);
  const last = messages[messages.length - 1];
  if (!last) throw new Error("No user message to edit");

  const fork = await live.rpc.request({ type: "fork", entryId: last.entryId });
  if (asRecord(fork.data)?.cancelled === true) {
    throw new Error("Edit cancelled");
  }
  const forkState = await live.rpc.request({ type: "get_state" });
  const providerSessionId = providerSessionIdFromState(forkState.data);
  if (!providerSessionId) {
    throw new Error("Pi did not expose the forked session");
  }
  bindState(flavor, input.sessionId, live, forkState.data);
  live.onEvent({ type: "session.providerBound", providerSessionId });
  return { submitted: false };
}

export async function steerTurn(
  flavor: PiFlavor,
  input: SteerTurnInput,
): Promise<void> {
  const live = stateFor(flavor).liveByThread.get(input.sessionId);
  if (!live?.activeTurn) throw new TurnNotReadyError("No active turn to steer");
  const message = input.text.trim();
  const buildCommand =
    flavor.id === "omp" && message.startsWith("/")
      ? (input: Parameters<typeof buildPiPrompt>[0]) =>
          buildPiPrompt({ ...input, streaming: true })
      : buildPiSteer;
  const command = buildCommand({
    text: message,
    attachments: input.attachments,
  });
  if (!command.message && !Array.isArray(command.images)) return;
  await live.rpc.request(command);
}

export function respondApproval(
  flavor: PiFlavor,
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
): void {
  const live = stateFor(flavor).liveByThread.get(sessionId);
  const pending = live?.approvals.get(requestId);
  if (!pending) return;
  pending.resolve(decision);
}

export function respondQuestion(
  flavor: PiFlavor,
  sessionId: string,
  requestId: number,
  reply: UserQuestionReply,
): void {
  stateFor(flavor)
    .liveByThread.get(sessionId)
    ?.questions.get(requestId)
    ?.resolve(reply);
}

export async function cancelTurn(
  flavor: PiFlavor,
  sessionId: string,
): Promise<void> {
  const { liveByThread, cancelledThreads } = stateFor(flavor);
  const live = liveByThread.get(sessionId);
  if (!live) {
    cancelledThreads.add(sessionId);
    return;
  }
  live.cancelled = true;
  live.muteUpdates = true;
  live.uiGeneration += 1;
  live.settleToken += 1;
  for (const [, pending] of live.approvals) pending.resolve("deny");
  live.approvals.clear();
  for (const question of live.questions.values())
    question.resolve({ kind: "skipped" });
  live.questions.clear();
  live.queuedUiIds.clear();
  live.cancelledUiIds.clear();
  await live.rpc.request({ type: "abort" }, 5_000).catch(() => undefined);
  finishActiveTurn(live, [
    { type: "message.completed" },
    { type: "reasoning.completed" },
  ]);
}

export async function stopSession(
  flavor: PiFlavor,
  sessionId: string,
): Promise<void> {
  const { liveByThread, cancelledThreads } = stateFor(flavor);
  cancelledThreads.delete(sessionId);
  const live = liveByThread.get(sessionId);
  liveByThread.delete(sessionId);
  if (live) {
    live.muteUpdates = true;
    live.uiGeneration += 1;
    live.settleToken += 1;
    for (const [, pending] of live.approvals) pending.resolve("deny");
    live.approvals.clear();
    for (const question of live.questions.values())
      question.resolve({ kind: "skipped" });
    live.questions.clear();
    live.queuedUiIds.clear();
    live.cancelledUiIds.clear();
    live.asyncAgentJobs.clear();
    live.activeTurn = false;
    live.turnDone?.();
    live.turnDone = null;
    live.turnFailed = null;
    live.rpc.close();
  }
  unwatchChild(sessionId);
  await killChild(sessionId).catch(() => undefined);
}

export async function forgetSession(
  flavor: PiFlavor,
  sessionId: string,
): Promise<void> {
  stateFor(flavor).resumeByThread.delete(sessionId);
  await stopSession(flavor, sessionId);
}

export function bindSession(
  flavor: PiFlavor,
  threadId: string,
  providerSessionId: string,
  cwd: string,
): void {
  const sessionId = providerSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  stateFor(flavor).resumeByThread.set(threadId, { sessionId, cwd });
}

class PiStartupTimeoutError extends Error {
  constructor(
    message: string,
    readonly sawRpcOutput: boolean,
  ) {
    super(message);
    this.name = "PiStartupTimeoutError";
  }
}

async function ensureLive(
  flavor: PiFlavor,
  input: HarnessSessionInput,
): Promise<Live> {
  const { liveByThread, resumeByThread } = stateFor(flavor);
  const existing = liveByThread.get(input.sessionId);
  const wantPlanning = input.intent === "plan";
  if (
    existing &&
    existing.cwd === input.cwd &&
    existing.planning === wantPlanning
  ) {
    existing.onEvent = input.onEvent;
    existing.runtimeMode = input.runtimeMode;
    await applyModel(flavor, existing, input);
    return existing;
  }
  if (existing) {
    if (existing.cwd !== input.cwd) resumeByThread.delete(input.sessionId);
    await stopSession(flavor, input.sessionId);
  }

  const resume = resumeByThread.get(input.sessionId);
  const canResume = resume != null && resume.cwd === input.cwd;
  if (resume && resume.cwd !== input.cwd) {
    resumeByThread.delete(input.sessionId);
  }

  try {
    return await startLive(
      flavor,
      input,
      canResume ? resume?.sessionId : undefined,
    );
  } catch (error) {
    if (!canResume) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof PiStartupTimeoutError && !error.sawRpcOutput) {
      throw error;
    }
    if (/timed out/i.test(message) && !/session|resume/i.test(message)) {
      throw error;
    }
    resumeByThread.delete(input.sessionId);
    await stopSession(flavor, input.sessionId);
    return startLive(flavor, input, undefined);
  }
}

async function startLive(
  flavor: PiFlavor,
  input: HarnessSessionInput,
  resume: string | undefined,
): Promise<Live> {
  const state = stateFor(flavor);
  const { liveByThread } = state;
  const { path } = await state.resolveBinary();
  const native = nativeModelId(input.model);
  const modelRef = parsePiModelRef(native);
  const liveRef: { current: Live | null } = { current: null };

  const rpc = new PiRpc(
    input.sessionId,
    (rec) => {
      const current = liveRef.current;
      if (!current) return;
      handleFrame(flavor, input.sessionId, current, rec);
    },
    flavor.label,
  );

  const live: Live = {
    rpc,
    cwd: input.cwd,
    providerSessionId: resume ?? "",
    nativeModel: native,
    // Leave unset until `get_state` / `set_thinking_level` confirms Pi's real level;
    // otherwise `applyModel` thinks Pi already matches `input.modelSettings.thinking`
    // and skips sending `set_thinking_level` on startup.
    thinking: "",
    fastModeEnabled: undefined,
    fastModeRequested: undefined,
    planning: input.intent === "plan",
    runtimeMode: input.runtimeMode,
    onEvent: input.onEvent,
    approvals: new Map(),
    questions: new Map(),
    uiQueue: Promise.resolve(),
    uiGeneration: 0,
    queuedUiIds: new Set(),
    cancelledUiIds: new Set(),
    promptId: null,
    nextApprovalUiId: 1,
    toolsByIndex: new Map(),
    toolsById: new Map(),
    asyncAgentJobs: new Map(),
    cancelled: false,
    muteUpdates: false,
    compacting: false,
    retrying: false,
    settling: false,
    settleToken: 0,
    turns: Promise.resolve(),
    turnDone: null,
    turnFailed: null,
    turnEndPending: false,
    activeTurn: false,
    emittedAssistant: "",
    emittedReasoning: "",
    turnError: null,
    thinkingRecoveredThisTurn: false,
    pendingThinkingRecovery: null,
    turnUsage: { done: {}, open: {} },
  };
  liveRef.current = live;

  const startupDiagnostics: string[] = [];
  let sawRpcOutput = false;
  const recordStartupLine = (source: "stderr" | "stdout", line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (startupDiagnostics.length >= 6) startupDiagnostics.shift();
    startupDiagnostics.push(`${source}: ${trimmed.slice(0, 200)}`);
  };

  watchChild(
    input.sessionId,
    (line) => {
      if (line.trim().startsWith("{")) sawRpcOutput = true;
      else recordStartupLine("stdout", line);
      rpc.pushLine(line);
    },
    (code) => {
      rpc.close(new Error(`${flavor.label} exited`));
      liveByThread.delete(input.sessionId);
      const current = liveRef.current;
      if (!current?.muteUpdates) {
        (current?.onEvent ?? input.onEvent)({ type: "session.ended", code });
      }
      if (current) {
        for (const question of current.questions.values())
          question.resolve({ kind: "skipped" });
        for (const approval of current.approvals.values())
          approval.resolve("deny");
      }
      if (current) {
        current.cancelled = true;
        current.muteUpdates = true;
        current.uiGeneration += 1;
        current.queuedUiIds.clear();
        current.cancelledUiIds.clear();
      }
      current?.turnFailed?.(new Error(`${flavor.label} exited`));
      if (current) {
        current.turnDone = null;
        current.turnFailed = null;
      }
    },
    (line) => {
      recordStartupLine("stderr", line);
      console.debug(`[${flavor.id}]`, line);
    },
  );

  try {
    await spawnChild(
      input.sessionId,
      path,
      [
        ...buildPiSpawnArgs(flavor, {
          resume,
          model: modelRef ? native : undefined,
          plan: input.intent === "plan",
          runtimeMode: input.runtimeMode,
        }),
        ...resolveProviderLaunchArgs(flavor.id),
      ],
      input.cwd,
      undefined,
      flavor.id,
    );
  } catch (error) {
    unwatchChild(input.sessionId);
    rpc.close(error instanceof Error ? error : new Error(String(error)));
    throw error;
  }

  liveByThread.set(input.sessionId, live);

  try {
    const stateFrame = await rpc.request(
      { type: "get_state" },
      INIT_TIMEOUT_MS,
    );
    bindState(flavor, input.sessionId, live, stateFrame.data);
    await applyModel(flavor, live, input);
    if (live.providerSessionId) {
      live.onEvent({
        type: "session.providerBound",
        providerSessionId: live.providerSessionId,
      });
    }
    live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    await stopSession(flavor, input.sessionId);
    const message = error instanceof Error ? error.message : String(error);
    if (/timed out/i.test(message)) {
      const detail =
        startupDiagnostics.length > 0
          ? ` (${startupDiagnostics.slice(-3).join(" | ")})`
          : !sawRpcOutput
            ? " — Pi did not respond to RPC during startup (check extensions or run `pi --mode rpc` in a terminal to see where it blocks)"
            : "";
      throw new PiStartupTimeoutError(`${message}${detail}`, sawRpcOutput);
    }
    throw error;
  }
}

async function runTurn(
  flavor: PiFlavor,
  live: Live,
  input: SendTurnInput,
): Promise<void> {
  await applyModel(flavor, live, input);
  live.thinkingRecoveredThisTurn = false;
  live.pendingThinkingRecovery = null;
  live.uiGeneration += 1;
  live.queuedUiIds.clear();
  live.cancelledUiIds.clear();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    live.emittedAssistant = "";
    live.emittedReasoning = "";
    live.turnError = null;
    live.turnUsage = { done: {}, open: {} };
    live.toolsByIndex.clear();
    live.toolsById.clear();
    live.compacting = false;
    live.retrying = false;
    live.settleToken += 1;
    live.settling = false;
    const promptId = `mc_turn_${crypto.randomUUID()}`;
    live.promptId = promptId;

    const turnPromise = new Promise<void>((resolve, reject) => {
      live.turnDone = resolve;
      live.turnFailed = reject;
    });
    live.activeTurn = true;
    settlePendingTurn(live);

    try {
      const response = await Promise.race([
        live.rpc.request(
          {
            ...buildPiPrompt({
              text: input.text,
              attachments: input.attachments,
            }),
            id: promptId,
          },
          flavor.id === "omp" ? COMPACT_TIMEOUT_MS : 15_000,
        ),
        turnPromise.then(() => null),
      ]);
      if (attempt === 0) input.onAccepted?.();
      if (
        flavor.id === "omp" &&
        asRecord(response?.data)?.agentInvoked === false
      ) {
        finishActiveTurn(live, [
          { type: "message.completed" },
          { type: "reasoning.completed" },
        ]);
      }
      settlePendingTurn(live);
      await turnPromise;
    } catch (error) {
      if (live.cancelled) return;
      live.onEvent({
        type: "session.error",
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      live.activeTurn = false;
      live.promptId = null;
      live.rpc.cancelRequest(promptId);
      live.turnDone = null;
      live.turnFailed = null;
    }

    const recoveryLevel = live.pendingThinkingRecovery;
    if (recoveryLevel && !live.cancelled && attempt === 0) {
      live.pendingThinkingRecovery = null;
      live.thinkingRecoveredThisTurn = true;
      const applied = await live.rpc
        .request({ type: "set_thinking_level", level: recoveryLevel })
        .then(
          () => true,
          () => false,
        );
      if (applied) {
        live.thinking = recoveryLevel;
        live.onEvent({
          type: "session.configChanged",
          modelSettings: { thinking: recoveryLevel },
        });
        live.onEvent({
          type: "status",
          text: `Adjusted thinking to ${recoveryLevel} for this model`,
        });
      }
      continue;
    }
    break;
  }
}

/**
 * OMP's advisor and extensions interject mid-turn. Frames marked display:true
 * exist so clients can show them: structured advisor notes replace the raw
 * advisory envelope when present, and even a blank body stays a labeled
 * boundary so the segments around it never silently merge.
 */
function customMessageText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((part) => {
      const record = asRecord(part);
      return record?.type === "text" && typeof record.text === "string"
        ? [record.text]
        : [];
    })
    .join("\n");
}

function interjectionFromCustomMessage(
  message: Record<string, unknown>,
): Extract<HarnessEvent, { type: "interjection" }> | undefined {
  if (message.display !== true) return undefined;
  const customType = stringField(message, "customType") ?? "custom";
  if (customType === "advisor") {
    const notes = asRecord(message.details)?.notes;
    const bodies: string[] = [];
    let severity: Extract<HarnessEvent, { type: "interjection" }>["severity"];
    if (Array.isArray(notes)) {
      for (const raw of notes) {
        const note = asRecord(raw);
        const body = stringField(note, "note");
        if (!body) continue;
        bodies.push(body);
        // Keep the highest severity the retained notes actually carry.
        const level = note?.severity;
        if (level === "blocker") severity = "blocker";
        else if (level === "concern" && severity !== "blocker") {
          severity = "concern";
        } else if (level === "nit" && !severity) severity = "nit";
      }
    }
    if (bodies.length > 0) {
      return {
        type: "interjection",
        text: bodies.join("\n\n"),
        customType,
        ...(severity ? { severity } : {}),
      };
    }
  }
  return {
    type: "interjection",
    text: customMessageText(message.content),
    customType,
  };
}

function handleFrame(
  flavor: PiFlavor,
  sessionId: string,
  live: Live,
  rec: Record<string, unknown>,
): void {
  if (flavor.id === "omp" && rec.type === "available_commands_update") {
    try {
      live.availableCommands = ompCommandsFromRpcData(rec);
      const listeners = stateFor(flavor).commandListeners.get(
        commandContextKey({ sessionId, cwd: live.cwd }),
      );
      for (const listener of listeners ?? []) listener(live.availableCommands);
    } catch {
      // Preserve the last valid inventory when a runtime emits a malformed update.
    }
    return;
  }
  if (
    flavor.id === "omp" &&
    rec.type === "extension_ui_request" &&
    rec.method === "cancel"
  ) {
    const id = stringField(rec, "id");
    if (id) {
      if (live.queuedUiIds.has(id)) live.cancelledUiIds.add(id);
      for (const question of live.questions.values()) {
        if (question.id === id) question.resolve({ kind: "skipped" });
      }
    }
    return;
  }
  const ui = parseExtensionUiRequest(rec);
  if (ui) {
    const ompInteractive =
      flavor.id === "omp" &&
      (ui.method === "select" ||
        ui.method === "input" ||
        ui.method === "editor");
    if (ompInteractive && !live.cancelled && !live.muteUpdates) {
      const autoDecision =
        evaluateAgentPolicyForRuntime(
          flavor.id,
          live.runtimeMode,
          piPolicyRequest(ui),
        ) === "allow"
          ? autoApproveExtensionUiRequest(live.runtimeMode, ui)
          : null;
      if (!autoDecision) {
        const generation = live.uiGeneration;
        live.queuedUiIds.add(ui.id);
        live.uiQueue = live.uiQueue
          .then(() => {
            live.queuedUiIds.delete(ui.id);
            if (live.uiGeneration !== generation) {
              return writeChild(
                sessionId,
                JSON.stringify(extensionUiResponse(ui, "deny")),
              ).catch(() => undefined);
            }
            return handleExtensionUi(flavor, sessionId, live, ui);
          })
          .catch(() => undefined);
        return;
      }
    }
    void handleExtensionUi(flavor, sessionId, live, ui);
    return;
  }
  if (live.muteUpdates) return;

  const type = stringField(rec, "type");
  if (flavor.id === "omp") {
    // OMP emits persisted custom_message entries on the live RPC stream as a
    // message_start/message_end pair. Render the start once; consume the end
    // and hidden custom messages so none can leak through a generic path.
    if (type === "message_start" || type === "message_end") {
      const message = asRecord(rec.message);
      if (message?.role === "custom") {
        if (type === "message_start") {
          const interjection = interjectionFromCustomMessage(message);
          if (interjection) live.onEvent(interjection);
        }
        return;
      }
    }
    if (type === "advisor_yielded") {
      live.onEvent({ type: "status", text: "Advisor reviewed this turn" });
      return;
    }
    if (type === "session_info_update") {
      const providerSessionId = stringField(rec, "sessionId");
      if (providerSessionId) {
        bindState(flavor, sessionId, live, { sessionId: providerSessionId });
        live.onEvent({ type: "session.providerBound", providerSessionId });
      }
      return;
    }
    if (type === "config_update") {
      const model = asRecord(rec.model);
      const provider = stringField(model, "provider");
      const modelId = stringField(model, "id");
      const thinking = stringField(rec, "thinkingLevel");
      const fastModeEnabled =
        typeof rec.fastModeEnabled === "boolean"
          ? rec.fastModeEnabled
          : undefined;
      const native =
        provider && modelId ? piNativeId(provider, modelId) : undefined;
      if (native) live.nativeModel = native;
      if (isPiThinkingLevel(thinking)) live.thinking = thinking;
      if (fastModeEnabled != null) {
        live.fastModeEnabled = fastModeEnabled;
        live.fastModeRequested = fastModeEnabled;
      }
      live.onEvent({
        type: "session.configChanged",
        ...(native ? { model: `${flavor.id}:${native}` } : {}),
        ...(isPiThinkingLevel(thinking) || fastModeEnabled != null
          ? {
              modelSettings: {
                ...(isPiThinkingLevel(thinking) ? { thinking } : {}),
                ...(fastModeEnabled != null
                  ? { fast: String(fastModeEnabled) }
                  : {}),
              },
            }
          : {}),
      });
      return;
    }
    if (type === "command_output") {
      const text = stringField(rec, "text");
      if (text)
        live.onEvent({
          type: "status",
          text: extensionUiTitle({
            id: "output",
            method: "notify",
            title: text,
          }),
        });
      return;
    }
    if (type === "prompt_result") {
      if (
        live.activeTurn &&
        rec.id === live.promptId &&
        rec.agentInvoked === false
      ) {
        finishActiveTurn(live, [
          { type: "message.completed" },
          { type: "reasoning.completed" },
        ]);
      }
      return;
    }
    // OMP can acknowledge a prompt and later report an asynchronous error.
    if (
      type === "response" &&
      rec.command === "prompt" &&
      rec.id === live.promptId &&
      rec.success === false
    ) {
      live.turnFailed?.(
        new Error(stringField(rec, "error") ?? "OMP command failed"),
      );
      return;
    }
    if (type === "agent_end" && rec.isTerminal === false) {
      if (agentEndWillRetry(rec) === true) live.turnError = null;
      return;
    }
  }
  if (type === "compaction_start") live.compacting = true;
  if (type === "compaction_end") live.compacting = false;
  if (type === "auto_retry_start") {
    live.retrying = true;
    live.turnError = null;
  }
  if (type === "auto_retry_end") {
    live.retrying = false;
    if (rec.success === false && live.turnError === null) {
      const finalError = stringField(rec, "finalError");
      if (finalError) live.turnError = finalError;
    }
  }

  const status = statusFromPiEvent(rec);
  if (status) live.onEvent({ type: "status", text: status });

  const message = asRecord(rec.message);
  if (
    type === "message_start" &&
    stringField(message, "role") === "assistant"
  ) {
    live.turnError = null;
  }
  const turnError = turnErrorFromEvent(rec);
  if (turnError !== null) {
    live.turnError = turnError;
  } else if (
    type === "message_end" &&
    stringField(message, "role") === "assistant"
  ) {
    live.turnError = null;
  }

  const context = contextFromUsage(rec, live.contextWindow);
  if (context) live.onEvent({ type: "context", ...context });
  const metrics = addPiTurnUsage(live.turnUsage, rec);
  if (metrics) live.onEvent({ type: "turn.metrics", ...metrics });

  const delta = assistantDeltaFromEvent(rec);
  if (delta) {
    if (delta.kind === "text") {
      live.emittedAssistant += delta.text;
      live.onEvent({ type: "message.delta", text: delta.text });
    } else {
      live.emittedReasoning += delta.text;
      live.onEvent({ type: "reasoning.delta", text: delta.text });
    }
  }

  const started = toolCallStartFromEvent(rec);
  if (started) {
    upsertTool(live, started.id, started.name, {}, started.index);
  }

  const jsonDelta = toolCallDeltaFromEvent(rec);
  if (jsonDelta) {
    const tool = live.toolsByIndex.get(jsonDelta.index);
    if (tool) {
      tool.partialJson += jsonDelta.delta;
      const parsed = tryParseJsonRecord(tool.partialJson);
      if (parsed) updateTool(live, tool, parsed);
    }
  }

  const ended = toolCallEndFromEvent(rec);
  if (ended) {
    upsertTool(live, ended.id, ended.name, ended.input);
  }

  const execStart = toolExecutionStartFromEvent(rec);
  if (execStart) {
    upsertTool(live, execStart.id, execStart.name, execStart.input);
    const tool = live.toolsById.get(execStart.id);
    if (tool) {
      live.onEvent({
        type: "tool.updated",
        callId: tool.id,
        title: tool.title,
        kind: toolKindFromName(tool.name),
        status: "running",
        preview: previewFromTool(tool.name, tool.input),
      });
    }
  }

  const execUpdate = toolExecutionUpdateFromEvent(rec);
  if (execUpdate) {
    const tool = live.toolsById.get(execUpdate.id);
    // omp can deliver an update after the tool's end (omp#12875, steer during
    // bash); replaying it would flip the finished card back to "running".
    if (tool && !tool.finished) {
      if (Object.keys(execUpdate.input).length > 0) {
        tool.input = mergeToolInput(tool.input, execUpdate.input);
        tool.title = toolTitle(tool.name, tool.input);
      }
      live.onEvent({
        type: "tool.updated",
        callId: tool.id,
        title: tool.title,
        kind: toolKindFromName(tool.name),
        status: "running",
        detail: execUpdate.detail,
        preview: previewFromTool(tool.name, tool.input, execUpdate.detail),
      });
      emitToolSubagentUpdates(live, tool, rec.partialResult, false, false);
    }
  }

  const execEnd = toolExecutionEndFromEvent(rec);
  if (execEnd) {
    const tool = live.toolsById.get(execEnd.id);
    if (tool) {
      tool.finished = true;
      live.onEvent({
        type: "tool.updated",
        callId: tool.id,
        title: tool.title,
        kind: toolKindFromName(tool.name),
        status: execEnd.isError ? "failed" : "completed",
        detail: execEnd.detail,
        preview: previewFromTool(tool.name, tool.input, execEnd.detail),
      });
      emitToolSubagentUpdates(live, tool, rec.result, true, execEnd.isError);
    }
  }

  if (isAgentSettled(rec)) {
    flushTurnError(flavor, live);
    void settleTurn(live);
    return;
  }
  const willRetry = agentEndWillRetry(rec);
  // The retry carries the real answer, so the attempt it replaces stays quiet.
  if (willRetry === true) live.turnError = null;
  if (willRetry === false && !live.compacting && !live.retrying) {
    flushTurnError(flavor, live);
    void settleTurn(live);
  }
}

function flushTurnError(flavor: PiFlavor, live: Live): void {
  const message = live.turnError;
  if (message === null) return;
  live.turnError = null;
  const allowed = parseAllowedThinkingLevelsFromError(message);
  if (
    allowed &&
    live.nativeModel &&
    !live.emittedAssistant &&
    !live.thinkingRecoveredThisTurn &&
    !live.cancelled
  ) {
    const saved = saveLearnedPiThinkingLevels(
      flavor.id,
      live.nativeModel,
      allowed,
    );
    const updatedSetting = thinkingSetting(true, {
      levels: saved,
      defaultLevel: defaultPiThinkingLevel(saved),
    });
    if (updatedSetting) {
      updateHarnessModelSetting(flavor.id, live.nativeModel, updatedSetting);
    }
    const current = isPiThinkingLevel(live.thinking) ? live.thinking : "medium";
    const alternatives = saved.filter((level) => level !== current);
    const pool = alternatives.length > 0 ? alternatives : saved;
    live.pendingThinkingRecovery = closestPiThinkingLevel(current, pool);
    return;
  }
  live.onEvent({
    type: "session.error",
    message: message || `${flavor.label} turn failed`,
  });
}

async function settleTurn(live: Live): Promise<void> {
  if (live.settling || live.cancelled || live.muteUpdates) return;
  if (!live.activeTurn && !live.turnDone) return;
  if (live.pendingThinkingRecovery) {
    finishActiveTurn(live, []);
    return;
  }
  live.settling = true;
  const token = live.settleToken;
  try {
    const stats = await live.rpc.request(
      { type: "get_session_stats" },
      STATS_TIMEOUT_MS,
    );
    if (live.settleToken === token && !live.cancelled) {
      const context = contextFromSessionStats(stats.data);
      if (context) live.onEvent({ type: "context", ...context });
    }
  } catch {
    // meter stays on the last streamed usage
  }
  if (live.settleToken === token && !live.cancelled) {
    finishActiveTurn(live, [
      { type: "message.completed" },
      { type: "reasoning.completed" },
    ]);
  }
  if (live.settleToken === token) live.settling = false;
}

function piPolicyRequest(request: PiExtensionUiRequest) {
  const title = extensionUiTitle(request);
  if (request.method === "select") {
    const tool = /^allow tool:\s*([^\n]+)/i.exec(title)?.[1]?.trim();
    if (tool) return { kind: tool, title };
  }
  const kind = /\b(edit|write|patch|create|delete|move|rename)\b/i.test(title)
    ? "edit"
    : /\b(run|exec|shell|bash|command|terminal)\b/i.test(title)
      ? "execute"
      : /\b(fetch|web|http|browse)\b/i.test(title)
        ? "fetch"
        : "other";
  const path = title.match(
    /(?:[A-Za-z]:[\\/]|\/)?[\w.-]+(?:[\\/][\w.-]+)+/,
  )?.[0];
  return { kind, title, path };
}

async function handleExtensionUi(
  flavor: PiFlavor,
  sessionId: string,
  live: Live,
  request: PiExtensionUiRequest,
): Promise<void> {
  if (!needsExtensionUiReply(request)) {
    const text = request.title ? extensionUiTitle(request) : "";
    if (request.method === "setStatus" && request.statusKey)
      live.onEvent({ type: "status", key: request.statusKey, text });
    else if (text.trim()) live.onEvent({ type: "status", text });
    return;
  }

  if (
    live.cancelled ||
    live.muteUpdates ||
    live.cancelledUiIds.delete(request.id)
  ) {
    await writeChild(
      sessionId,
      JSON.stringify(extensionUiResponse(request, "deny")),
    ).catch(() => undefined);
    return;
  }

  const policyDecision = evaluateAgentPolicyForRuntime(
    flavor.id,
    live.runtimeMode,
    piPolicyRequest(request),
  );
  const autoDecision =
    policyDecision === "allow"
      ? autoApproveExtensionUiRequest(live.runtimeMode, request)
      : null;
  if (autoDecision) {
    auditPermissionDecision({
      harness: flavor.id,
      runtimeMode: live.runtimeMode,
      decision: autoDecision === "allow" ? "allow" : "deny",
      source: "auto",
      kind: "other",
      title: extensionUiTitle(request),
    });
    await writeChild(
      sessionId,
      JSON.stringify(extensionUiResponse(request, autoDecision)),
    ).catch(() => undefined);
    return;
  }
  if (
    flavor.id === "omp" &&
    (request.method === "select" ||
      request.method === "input" ||
      request.method === "editor")
  ) {
    const uiId = live.nextApprovalUiId++;
    const replyPromise = new Promise<UserQuestionReply>((resolve) => {
      live.questions.set(uiId, { id: request.id, resolve });
    });
    live.onEvent({
      type: "question.asked",
      requestId: uiId,
      title: extensionUiTitle(request),
      questions: [
        {
          id: request.id,
          prompt: extensionUiTitle(request),
          multiSelect: false,
          allowCustom: request.method !== "select",
          options:
            request.method === "select"
              ? request.options.map((label, index) => ({
                  id: String(index),
                  label: extensionUiTitle({
                    id: request.id,
                    method: "notify",
                    title: label,
                  }),
                }))
              : [],
        },
      ],
    });
    const reply = await replyPromise;
    live.questions.delete(uiId);
    live.cancelledUiIds.delete(request.id);
    let value: string | undefined;
    if (reply.kind === "answered") {
      if (request.method === "select") {
        const selected = reply.answers[request.id]?.[0];
        if (selected !== undefined && /^\d+$/.test(selected))
          value = request.options[Number(selected)];
      } else {
        value = reply.custom?.[request.id];
      }
    }
    live.onEvent({
      type: "question.resolved",
      requestId: uiId,
      decision: value === undefined ? "skipped" : "answered",
    });
    await writeChild(
      sessionId,
      JSON.stringify({
        type: "extension_ui_response",
        id: request.id,
        ...(value === undefined ? { cancelled: true } : { value }),
      }),
    ).catch(() => undefined);
    return;
  }

  const uiId = live.nextApprovalUiId++;
  live.onEvent({
    type: "approval.requested",
    requestId: uiId,
    title: extensionUiTitle(request),
    kind: "other",
  });
  const decision = await new Promise<ApprovalDecision>((resolve) => {
    live.approvals.set(uiId, { request, resolve });
  });
  live.approvals.delete(uiId);
  live.onEvent({ type: "approval.resolved", requestId: uiId, decision });
  await writeChild(
    sessionId,
    JSON.stringify(extensionUiResponse(request, decision)),
  ).catch(() => undefined);
}

function supportedPiThinkingLevels(
  flavor: PiFlavor,
  modelId: string,
  nativeId: string,
): PiThinkingLevel[] {
  const learned = loadLearnedPiThinkingLevels(flavor.id, nativeId);
  if (learned && learned.length > 0) return learned;
  const resolved = resolveModel(flavor.id, modelId);
  const setting = resolved.settings?.find((entry) => entry.id === "thinking");
  if (!setting) return [];
  return setting.options
    .map((option) => option.value)
    .filter((value): value is PiThinkingLevel => isPiThinkingLevel(value));
}

async function applyModel(
  flavor: PiFlavor,
  live: Live,
  input: HarnessSessionInput,
): Promise<void> {
  const native = nativeModelId(input.model);
  const ref = parsePiModelRef(native);
  if (ref && native !== live.nativeModel) {
    const result = await live.rpc.request({
      type: "set_model",
      provider: ref.provider,
      modelId: ref.modelId,
    });
    live.nativeModel = native;
    const model = asRecord(result.data);
    const window =
      model && typeof model.contextWindow === "number"
        ? model.contextWindow
        : undefined;
    if (window && window > 0) live.contextWindow = window;
  } else if (ref) {
    live.nativeModel = native;
  }

  const supportedLevels = supportedPiThinkingLevels(
    flavor,
    input.model,
    live.nativeModel,
  );
  const rawThinking = input.modelSettings?.thinking;
  let targetThinking: PiThinkingLevel | undefined;
  let clampedThinking = false;
  if (isPiThinkingLevel(rawThinking)) {
    if (supportedLevels.length > 0 && !supportedLevels.includes(rawThinking)) {
      targetThinking = closestPiThinkingLevel(rawThinking, supportedLevels);
      clampedThinking = targetThinking !== rawThinking;
    } else {
      targetThinking = rawThinking;
    }
  } else if (
    supportedLevels.length > 0 &&
    isPiThinkingLevel(live.thinking) &&
    !supportedLevels.includes(live.thinking)
  ) {
    targetThinking = closestPiThinkingLevel(live.thinking, supportedLevels);
    clampedThinking = true;
  }

  let appliedThinking = false;
  if (targetThinking && targetThinking !== live.thinking) {
    appliedThinking = await live.rpc
      .request({ type: "set_thinking_level", level: targetThinking })
      .then(
        () => true,
        () => false,
      );
    if (appliedThinking) {
      live.thinking = targetThinking;
    }
  }
  if (clampedThinking && appliedThinking && targetThinking && !live.muteUpdates) {
    live.onEvent({
      type: "session.configChanged",
      modelSettings: { thinking: targetThinking },
    });
  }

  const fast = input.modelSettings?.fast;
  if (
    flavor.id === "omp" &&
    (fast === "true" || fast === "false") &&
    (fast === "true") !== live.fastModeRequested
  ) {
    const enabled = fast === "true";
    live.fastModeRequested = enabled;
    try {
      const response = await live.rpc.request({
        type: "set_fast_mode",
        enabled,
      });
      const data = asRecord(response.data);
      live.fastModeEnabled =
        typeof data?.enabled === "boolean" ? data.enabled : enabled;
    } catch (error) {
      if (enabled) {
        live.fastModeEnabled = false;
        live.onEvent({
          type: "session.configChanged",
          modelSettings: { fast: "false" },
        });
        live.onEvent({
          type: "status",
          text:
            error instanceof Error
              ? error.message
              : "Fast mode is unavailable for the current model.",
        });
      }
    }
  }

  if (
    flavor.id === "pi" &&
    parsePiModelRef(live.nativeModel) &&
    input.model !== `pi:${live.nativeModel}` &&
    stateFor(flavor).liveByThread.get(input.sessionId) === live &&
    !live.muteUpdates
  ) {
    live.onEvent({
      type: "session.configChanged",
      model: `pi:${live.nativeModel}`,
    });
  }
}

function bindState(
  flavor: PiFlavor,
  sessionId: string,
  live: Live,
  data: unknown,
): void {
  const state = sessionFromState(data);
  const thinking = stringField(asRecord(data), "thinkingLevel");
  if (isPiThinkingLevel(thinking)) {
    live.thinking = thinking;
  }
  const providerSessionId = providerSessionIdFromState(data);
  if (state.contextWindow) live.contextWindow = state.contextWindow;
  if (providerSessionId) {
    live.providerSessionId = providerSessionId;
    stateFor(flavor).resumeByThread.set(sessionId, {
      sessionId: providerSessionId,
      cwd: live.cwd,
    });
  }
  const model = asRecord(asRecord(data)?.model);
  const provider = stringField(model, "provider");
  const modelId = stringField(model, "id");
  if (provider && modelId && (flavor.id === "pi" || !live.nativeModel)) {
    live.nativeModel = piNativeId(provider, modelId);
  }
  const fastModeEnabled = asRecord(data)?.fastModeEnabled;
  if (flavor.id === "omp" && typeof fastModeEnabled === "boolean") {
    live.fastModeEnabled = fastModeEnabled;
    live.fastModeRequested = fastModeEnabled;
  }
}

function upsertTool(
  live: Live,
  id: string,
  name: string,
  input: Record<string, unknown>,
  index?: number,
): void {
  let tool = live.toolsById.get(id);
  if (!tool) {
    tool = {
      id,
      name,
      input,
      partialJson: "",
      title: toolTitle(name, input),
    };
    live.toolsById.set(id, tool);
    live.onEvent({
      type: "tool.started",
      callId: id,
      title: tool.title,
      kind: toolKindFromName(name),
      status: "pending",
      preview: previewFromTool(name, input),
    });
    emitTaskListIfNeeded(live, tool);
  } else if (Object.keys(input).length > 0) {
    updateTool(live, tool, input);
  }
  if (index != null && index >= 0) live.toolsByIndex.set(index, tool);
}

function updateTool(
  live: Live,
  tool: InFlightTool,
  input: Record<string, unknown>,
): void {
  tool.input = mergeToolInput(tool.input, input);
  tool.title = toolTitle(tool.name, tool.input);
  live.onEvent({
    type: "tool.updated",
    callId: tool.id,
    title: tool.title,
    kind: toolKindFromName(tool.name),
    status: "pending",
    detail: summarizeToolRequest(tool.name, tool.input),
    preview: previewFromTool(tool.name, tool.input),
  });
  emitTaskListIfNeeded(live, tool);
}

function emitTaskListIfNeeded(live: Live, tool: InFlightTool): void {
  const items = taskListFromToolInput(tool.name, tool.input);
  if (items) live.onEvent({ type: "tasks.updated", items });
}

function finishActiveTurn(live: Live, extraEvents: HarnessEvent[] = []): void {
  if (!live.activeTurn && !live.turnDone) return;
  live.turnEndPending = false;
  live.activeTurn = false;
  for (const event of extraEvents) live.onEvent(event);
  const done = live.turnDone;
  const failed = live.turnFailed;
  live.turnDone = null;
  live.turnFailed = null;
  if (done) {
    done();
    return;
  }
  if (!failed) live.turnEndPending = true;
}

function emitToolSubagentUpdates(
  live: Live,
  tool: InFlightTool,
  result: unknown,
  completed: boolean,
  isError: boolean,
): void {
  if (toolKindFromName(tool.name) === "agent") {
    registerAsyncSubagentJobs(
      tool.id,
      tool.input,
      result,
      completed,
      isError,
      live.asyncAgentJobs,
    );
    for (const event of piSubagentEvents(
      tool.id,
      tool.input,
      result,
      completed,
      isError,
    )) {
      live.onEvent(event);
    }
    return;
  }
  if (tool.name.toLowerCase() === "wait") {
    for (const event of waitSubagentEvents(live.asyncAgentJobs, result)) {
      live.onEvent(event);
    }
  }
}

function settlePendingTurn(live: Live): void {
  if (!live.turnEndPending || !live.turnDone) return;
  finishActiveTurn(live);
}
