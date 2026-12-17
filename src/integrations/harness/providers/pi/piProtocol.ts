import type {
  Attachment,
  RuntimeMode,
  ToolPreview,
  TurnMetrics,
} from "../../../../features/sessions/model/session";
import {
  attachmentPathText,
  promptText,
} from "../../../../features/sessions/model/attachments";
import type { AgentModel, ModelSetting } from "../../../../features/sessions/model/models";
import { isTaskListToolName } from "../../../../features/sessions/model/taskList";
import type { PiFlavor } from "./piFlavor";
import { extractToolPreview, titleFromToolInput } from "../../core/preview";
import type { ApprovalDecision } from "../../core/types";
import { upstreamProviderName } from "../../core/providerNames";
import { streamTextDelta } from "../../core/streamText";

/** Images Pi RPC accepts on `prompt` / `steer`. */
export const SUPPORTED_PI_IMAGE_MIME_TYPES = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const PI_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];

export type PiModelRef = {
  provider: string;
  modelId: string;
};

export type PiImage = {
  type: "image";
  data: string;
  mimeType: string;
};

export type PiExtensionUiRequest =
  | {
      id: string;
      method: "select";
      title: string;
      options: string[];
    }
  | {
      id: string;
      method: "confirm";
      title: string;
      message: string;
    }
  | {
      id: string;
      method: "input" | "editor";
      title: string;
    }
  | {
      id: string;
      method:
        "notify" | "setStatus" | "setWidget" | "setTitle" | "set_editor_text";
      title?: string;
      statusKey?: string;
    };

export type PiRpcResponse = {
  id?: string;
  command: string;
  success: boolean;
  error?: string;
  data?: unknown;
};

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function stringField(
  rec: Record<string, unknown> | null | undefined,
  key: string,
): string | undefined {
  if (!rec) return undefined;
  const value = rec[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function toolArgsFromEvent(
  rec: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return (
    parseArgBag(rec?.args) ??
    parseArgBag(rec?.arguments) ??
    parseArgBag(rec?.input) ??
    {}
  );
}

function parseArgBag(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string" && value.trim()) {
    return tryParseJsonRecord(value);
  }
  return asRecord(value);
}

/** Later execution updates can be partial; keep keys we already have. */
export function mergeToolInput(
  current: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  if (Object.keys(next).length === 0) return current;
  return { ...current, ...next };
}

export function parseJsonLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

export function parsePiVersion(output: string): string | null {
  const match = output.match(/\d+\.\d+\.\d+/);
  return match?.[0] ?? null;
}

/**
 * Spawn args for a live session. Intentionally omits `--no-extensions` so the
 * user's global Pi packages (todos, subagents, custom tools) still load.
 * Project-local `.pi` resources follow Pi's saved trust.json; RPC never prompts.
 */
export function buildPiSpawnArgs(
  flavor: PiFlavor,
  input: {
    model?: string;
    resume?: string;
    /** Catalog probes and isolated jobs: do not write a session file. */
    noSession?: boolean;
    /** Throwaway text jobs — never for live chat or catalog probes. */
    noExtensions?: boolean;
    /** Titles and other one-shot prompts: no tools, skills, or project context. */
    isolated?: boolean;
    plan?: boolean;
    runtimeMode?: RuntimeMode;
  },
): string[] {
  const args = ["--mode", "rpc"];
  if (input.isolated || input.noSession) args.push("--no-session");
  if (input.isolated || input.noExtensions) args.push("--no-extensions");
  if (input.isolated) {
    args.push(...flavor.isolateFlags);
  } else if (input.plan) {
    args.push("--tools", flavor.planTools.join(","));
  }
  if (flavor.id === "omp" && input.runtimeMode) {
    args.push(
      "--approval-mode",
      input.plan ? "always-ask" : ompApprovalMode(input.runtimeMode),
    );
  }
  if (input.resume?.trim()) {
    args.push(flavor.resumeFlag, input.resume.trim());
  }
  const model = input.model?.trim();
  if (model) args.push("--model", model);
  return args;
}

/** OMP's global config may be yolo; the session mode must override it. */
function ompApprovalMode(mode: RuntimeMode): string {
  if (mode === "full-access") return "yolo";
  if (mode === "auto-accept-edits" || mode === "auto") return "write";
  return "always-ask";
}

export function parsePiModelRef(
  nativeId: string | undefined,
): PiModelRef | null {
  if (!nativeId) return null;
  const trimmed = nativeId.trim();
  if (!trimmed) return null;
  const separator = trimmed.indexOf("/");
  if (separator <= 0 || separator === trimmed.length - 1) return null;
  return {
    provider: trimmed.slice(0, separator),
    modelId: trimmed.slice(separator + 1),
  };
}

export function piNativeId(provider: string, modelId: string): string {
  return `${provider}/${modelId}`;
}

function piPromptContent(text: string, attachments: Attachment[] = []) {
  const images: PiImage[] = [];
  const body = promptText(text, attachments);
  const parts = body ? [body] : [];
  for (const attachment of attachments) {
    const mimeType = attachment.mimeType.trim().toLowerCase();
    if (
      attachment.kind === "image" &&
      attachment.data &&
      SUPPORTED_PI_IMAGE_MIME_TYPES.has(mimeType)
    ) {
      images.push({ type: "image", data: attachment.data, mimeType });
    } else {
      parts.push(attachmentPathText(attachment));
    }
  }
  return {
    message: parts.join("\n\n"),
    ...(images.length > 0 ? { images } : {}),
  };
}

export function buildPiPrompt(input: {
  text: string;
  attachments?: Attachment[];
  streaming?: boolean;
}): Record<string, unknown> {
  const command: Record<string, unknown> = {
    type: "prompt",
    ...piPromptContent(input.text, input.attachments),
  };
  if (input.streaming) command.streamingBehavior = "steer";
  return command;
}

export type PiForkMessage = {
  entryId: string;
  text: string;
};

export function forkMessagesFromRpcData(data: unknown): PiForkMessage[] {
  const rec = asRecord(data);
  const messages = Array.isArray(rec?.messages) ? rec.messages : [];
  const parsed: PiForkMessage[] = [];
  for (const item of messages) {
    const row = asRecord(item);
    const entryId = stringField(row, "entryId");
    const text = stringField(row, "text") ?? "";
    if (entryId) parsed.push({ entryId, text });
  }
  return parsed;
}

export function buildPiSteer(input: {
  text: string;
  attachments?: Attachment[];
}): Record<string, unknown> {
  return {
    type: "steer",
    ...piPromptContent(input.text, input.attachments),
  };
}

export function parseRpcResponse(
  rec: Record<string, unknown>,
): PiRpcResponse | null {
  if (stringField(rec, "type") !== "response") return null;
  const command = stringField(rec, "command") ?? "unknown";
  const id = stringField(rec, "id");
  const success = rec.success === true;
  const error = stringField(rec, "error");
  return {
    ...(id ? { id } : {}),
    command,
    success,
    ...(error ? { error } : {}),
    data: rec.data,
  };
}

export function parseExtensionUiRequest(
  rec: Record<string, unknown>,
): PiExtensionUiRequest | null {
  if (stringField(rec, "type") !== "extension_ui_request") return null;
  const id = stringField(rec, "id");
  const method = stringField(rec, "method");
  if (!id || !method) return null;
  if (method === "select") {
    const options = Array.isArray(rec.options)
      ? rec.options.filter((item): item is string => typeof item === "string")
      : [];
    return {
      id,
      method,
      title: stringField(rec, "title") ?? "Choose an option",
      options,
    };
  }
  if (method === "confirm") {
    return {
      id,
      method,
      title: stringField(rec, "title") ?? "Confirm",
      message: stringField(rec, "message") ?? "",
    };
  }
  if (method === "input" || method === "editor") {
    return { id, method, title: stringField(rec, "title") ?? method };
  }
  if (
    method === "notify" ||
    method === "setStatus" ||
    method === "setWidget" ||
    method === "setTitle" ||
    method === "set_editor_text"
  ) {
    const statusKey =
      method === "setStatus" ? stringField(rec, "statusKey") : undefined;
    return {
      id,
      method,
      title:
        stringField(rec, "message") ??
        stringField(rec, "statusText") ??
        stringField(rec, "title") ??
        stringField(rec, "text"),
      ...(statusKey ? { statusKey } : {}),
    };
  }
  return null;
}

/**
 * Pi has no native permission-mode switch. Apply the runtime mode at the
 * confirmation boundary instead, and never answer select/input prompts.
 */
export function autoApproveExtensionUiRequest(
  runtimeMode: RuntimeMode,
  request: PiExtensionUiRequest,
): ApprovalDecision | null {
  if (request.method === "select" && isOmpToolApproval(request)) {
    if (runtimeMode === "full-access") return "allow";
    if (runtimeMode === "supervised") return null;
    const tool = /^allow tool:\s*([^\n]+)/i.exec(extensionUiTitle(request))?.[1];
    return tool && /\b(edit|write|patch|create|delete|move|rename)\b/i.test(tool)
      ? "allow"
      : null;
  }
  if (request.method !== "confirm") return null;
  if (runtimeMode === "full-access") return "allow";
  if (runtimeMode === "supervised") return null;
  const text = `${request.title} ${request.message}`;
  return /\b(edit|write|patch|create|delete|move|rename)\b/i.test(text)
    ? "allow"
    : null;
}

function isOmpToolApproval(request: PiExtensionUiRequest): boolean {
  if (request.method !== "select") return false;
  if (!/^allow tool:\s*\S+/i.test(extensionUiTitle(request))) return false;
  return (
    request.options.some((option) => /^approve\b/i.test(option.trim())) &&
    request.options.some((option) => /^(deny|reject)\b/i.test(option.trim()))
  );
}

export function extensionUiResponse(
  request: PiExtensionUiRequest,
  decision: "allow" | "deny",
): Record<string, unknown> {
  if (decision === "deny") {
    return { type: "extension_ui_response", id: request.id, cancelled: true };
  }
  if (request.method === "confirm") {
    return { type: "extension_ui_response", id: request.id, confirmed: true };
  }
  if (request.method === "select") {
    const value =
      request.options.find((option) => /^approve$/i.test(option.trim())) ??
      request.options.find((option) => /^approve\b/i.test(option.trim())) ??
      request.options[0] ??
      "";
    return { type: "extension_ui_response", id: request.id, value };
  }
  return { type: "extension_ui_response", id: request.id, cancelled: true };
}

export function extensionUiTitle(request: PiExtensionUiRequest): string {
  const text =
    request.method === "confirm"
      ? [request.title, request.message].filter(Boolean).join(" — ")
      : (request.title ?? "Pi extension");
  // Pi's theme helpers emit ANSI even in RPC mode (e.g. Ponytail setStatus).
  // These labels use native UI styling. Strip CSI and OSC sequences only at
  // the display boundary: select replies must retain the original option.
  return text
    .replace(
      /(?:\u001b\]|\u009d)[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)/g,
      "",
    )
    .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, "");
}

export function needsExtensionUiReply(request: PiExtensionUiRequest): boolean {
  return (
    request.method === "confirm" ||
    request.method === "select" ||
    request.method === "input" ||
    request.method === "editor"
  );
}

export function sessionFromState(data: unknown): {
  sessionId?: string;
  sessionFile?: string;
  contextWindow?: number;
} {
  const rec = asRecord(data);
  const model = asRecord(rec?.model);
  const window = numberField(model, "contextWindow");
  return {
    sessionId: stringField(rec, "sessionId"),
    sessionFile: stringField(rec, "sessionFile"),
    ...(window && window > 0 ? { contextWindow: window } : {}),
  };
}

/**
 * Session-store ids may only be ASCII letters, digits, `-`, and `_`.
 * Pi's `sessionFile` is a filesystem path, so persist would reject the whole
 * upsert (and the sidebar would never get a git snapshot). `--session` accepts
 * the UUID `sessionId` as well, so that's what we bind.
 */
export function providerSessionIdFromState(data: unknown): string | undefined {
  const sessionId = sessionFromState(data).sessionId?.trim();
  if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId)) return undefined;
  return sessionId;
}

/**
 * Current Pi puts streaming usage on the frame. 0.80.x put a finished
 * assistant total on `message` and a live total on `assistantMessageEvent.partial`.
 * Tool-result messages can carry nested LLM usage for a sub-call; that is not
 * the context-window level, so only assistant `message.usage` counts.
 */
export function contextFromUsage(
  rec: Record<string, unknown>,
  window?: number,
): { used?: number; window?: number } | null {
  const usage = frameUsage(rec);
  if (!usage) return null;
  const used =
    numberField(usage, "totalTokens") ||
    (numberField(usage, "input") ?? 0) +
      (numberField(usage, "output") ?? 0) +
      (numberField(usage, "cacheRead") ?? 0) +
      (numberField(usage, "cacheWrite") ?? 0);
  if (!used) return window && window > 0 ? { window } : null;
  return window && window > 0 ? { used, window } : { used };
}

export function turnMetricsFromUsage(
  rec: Record<string, unknown>,
): TurnMetrics | null {
  const usage = frameUsage(rec);
  if (!usage) return null;
  const inputTokens = numberField(usage, "input") ?? 0;
  const outputTokens = numberField(usage, "output") ?? 0;
  const cacheReadTokens = numberField(usage, "cacheRead") ?? 0;
  const cacheWriteTokens = numberField(usage, "cacheWrite") ?? 0;
  const cacheReported = "cacheRead" in usage || "cacheWrite" in usage;
  const cacheableInput = inputTokens + cacheReadTokens + cacheWriteTokens;
  if (!inputTokens && !outputTokens && !cacheableInput) return null;
  return {
    ...(inputTokens ? { inputTokens } : {}),
    ...(outputTokens ? { outputTokens } : {}),
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    ...(cacheReported && cacheableInput
      ? { cacheHitPercent: (cacheReadTokens / cacheableInput) * 100 }
      : {}),
  };
}

/** What the current Pi turn has spent, summed response by response. */
export type PiTurnUsage = {
  done: Record<string, number>;
  open: Record<string, number>;
};

const PI_USAGE_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const;

/**
 * Pi reports usage per assistant response: streaming frames restate that
 * response's running count, `message_end` settles it, and `turn_end` repeats
 * it. A turn with tool calls makes several responses, so add each settled one
 * to the turn instead of letting the latest replace it.
 */
export function addPiTurnUsage(
  spent: PiTurnUsage,
  rec: Record<string, unknown>,
): TurnMetrics | null {
  if (stringField(rec, "type") === "turn_end") return null;
  const usage = frameUsage(rec);
  if (!usage) return null;
  const response: Record<string, number> = {};
  for (const key of PI_USAGE_KEYS) {
    if (key in usage) response[key] = numberField(usage, key) ?? 0;
  }
  if (stringField(rec, "type") === "message_end") {
    spent.done = sumUsage(spent.done, response);
    spent.open = {};
  } else {
    spent.open = response;
  }
  return turnMetricsFromUsage({ usage: sumUsage(spent.done, spent.open) });
}

function sumUsage(
  a: Record<string, number>,
  b: Record<string, number>,
): Record<string, number> {
  const sum = { ...a };
  for (const [key, value] of Object.entries(b)) {
    sum[key] = (sum[key] ?? 0) + value;
  }
  return sum;
}

export function contextFromSessionStats(data: unknown): {
  used?: number;
  window?: number;
} | null {
  const rec = asRecord(data);
  const usage = asRecord(rec?.contextUsage);
  if (!usage) return null;
  const used = numberField(usage, "tokens");
  const window = numberField(usage, "contextWindow");
  if (!used && !window) return null;
  return {
    ...(used ? { used } : {}),
    ...(window && window > 0 ? { window } : {}),
  };
}

export function assistantDeltaFromEvent(
  rec: Record<string, unknown>,
): { kind: "text" | "thinking"; text: string } | null {
  if (stringField(rec, "type") !== "message_update") return null;
  const event = asRecord(rec.assistantMessageEvent);
  const type = stringField(event, "type");
  const delta = streamTextDelta(event?.delta);
  if (!delta) return null;
  if (type === "text_delta") return { kind: "text", text: delta };
  if (type === "thinking_delta") return { kind: "thinking", text: delta };
  return null;
}

export function toolCallStartFromEvent(
  rec: Record<string, unknown>,
): { id: string; name: string; index: number } | null {
  if (stringField(rec, "type") !== "message_update") return null;
  const event = asRecord(rec.assistantMessageEvent);
  if (stringField(event, "type") !== "toolcall_start") return null;
  const id = stringField(event, "id");
  const name = stringField(event, "toolName") ?? stringField(event, "name");
  if (!id || !name) return null;
  const index = numberField(event, "contentIndex") ?? -1;
  return { id, name, index };
}

export function toolCallDeltaFromEvent(
  rec: Record<string, unknown>,
): { index: number; delta: string } | null {
  if (stringField(rec, "type") !== "message_update") return null;
  const event = asRecord(rec.assistantMessageEvent);
  if (stringField(event, "type") !== "toolcall_delta") return null;
  const delta = streamTextDelta(event?.delta);
  if (!delta) return null;
  return {
    index: numberField(event, "contentIndex") ?? -1,
    delta,
  };
}

export function toolCallEndFromEvent(
  rec: Record<string, unknown>,
): { id: string; name: string; input: Record<string, unknown> } | null {
  if (stringField(rec, "type") !== "message_update") return null;
  const event = asRecord(rec.assistantMessageEvent);
  if (stringField(event, "type") !== "toolcall_end") return null;
  const call = asRecord(event?.toolCall) ?? event;
  const id = stringField(call, "id") ?? stringField(event, "id");
  const name =
    stringField(call, "name") ??
    stringField(call, "toolName") ??
    stringField(event, "toolName");
  if (!id || !name) return null;
  const input =
    parseArgBag(call?.arguments) ??
    parseArgBag(call?.args) ??
    parseArgBag(event?.arguments) ??
    toolArgsFromEvent(call);
  return { id, name, input };
}

export function toolExecutionStartFromEvent(
  rec: Record<string, unknown>,
): { id: string; name: string; input: Record<string, unknown> } | null {
  if (stringField(rec, "type") !== "tool_execution_start") return null;
  const id = stringField(rec, "toolCallId");
  const name = stringField(rec, "toolName") ?? "tool";
  if (!id) return null;
  return { id, name, input: toolArgsFromEvent(rec) };
}

export function toolExecutionUpdateFromEvent(rec: Record<string, unknown>): {
  id: string;
  name?: string;
  detail?: string;
  input: Record<string, unknown>;
} | null {
  if (stringField(rec, "type") !== "tool_execution_update") return null;
  const id = stringField(rec, "toolCallId");
  if (!id) return null;
  const partial = asRecord(rec.partialResult);
  return {
    id,
    name: stringField(rec, "toolName"),
    detail: textFromContent(partial?.content) || undefined,
    input: toolArgsFromEvent(rec),
  };
}

export function toolExecutionEndFromEvent(rec: Record<string, unknown>): {
  id: string;
  name?: string;
  detail?: string;
  isError: boolean;
} | null {
  if (stringField(rec, "type") !== "tool_execution_end") return null;
  const id = stringField(rec, "toolCallId");
  if (!id) return null;
  const result = asRecord(rec.result);
  return {
    id,
    name: stringField(rec, "toolName"),
    detail: textFromContent(result?.content) || undefined,
    isError: rec.isError === true,
  };
}

/**
 * A failed turn is reported inside the assistant message, not as an error
 * frame: `stopReason: "error"` with the reason in `errorMessage`. Empty string
 * means "failed, no reason".
 */
export function turnErrorFromEvent(
  rec: Record<string, unknown>,
): string | null {
  if (stringField(rec, "type") !== "message_end") return null;
  const message = asRecord(rec.message);
  if (stringField(message, "role") !== "assistant") return null;
  if (stringField(message, "stopReason") !== "error") return null;
  return stringField(message, "errorMessage") ?? "";
}

export function isAgentSettled(rec: Record<string, unknown>): boolean {
  return stringField(rec, "type") === "agent_settled";
}

export function agentEndWillRetry(
  rec: Record<string, unknown>,
): boolean | null {
  if (stringField(rec, "type") !== "agent_end") return null;
  return rec.willRetry === true;
}

export function statusFromPiEvent(rec: Record<string, unknown>): string | null {
  const type = stringField(rec, "type");
  if (type === "compaction_start") return "Compacting context…";
  if (type === "auto_retry_start") {
    const attempt = numberField(rec, "attempt");
    const max = numberField(rec, "maxAttempts");
    if (attempt && max) return `Retrying (${attempt}/${max})…`;
    return "Retrying…";
  }
  if (type === "extension_error") {
    return stringField(rec, "error") ?? "Pi extension error";
  }
  return null;
}

export function tryParseJsonRecord(
  partial: string,
): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(partial));
  } catch {
    return null;
  }
}

export function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      parts.push(item);
      continue;
    }
    const rec = asRecord(item);
    const text = stringField(rec, "text");
    if (text) parts.push(text);
  }
  return parts.join("");
}

export function toolKindFromName(toolName: string): string {
  const normalized = toolName.toLowerCase();
  if (isTaskListToolName(toolName)) return "tasks";
  if (
    normalized.includes("bash") ||
    normalized.includes("command") ||
    normalized.includes("shell")
  ) {
    return "execute";
  }
  if (
    normalized.includes("edit") ||
    normalized.includes("write") ||
    normalized.includes("patch") ||
    normalized.includes("replace")
  ) {
    return "edit";
  }
  if (normalized === "read" || normalized.includes("read")) return "read";
  if (
    normalized.includes("grep") ||
    normalized.includes("glob") ||
    normalized.includes("search") ||
    normalized.includes("find") ||
    normalized === "ls"
  ) {
    return "search";
  }
  if (normalized === "skill" || normalized === "skills") return "skill";
  if (
    normalized === "agent" ||
    normalized === "task" ||
    normalized === "subagent"
  ) {
    return "agent";
  }
  return toolName;
}

export function toolTitle(
  name: string,
  input: Record<string, unknown>,
): string {
  return titleFromToolInput(name, toolKindFromName(name), input);
}

export function previewFromTool(
  name: string,
  input: Record<string, unknown>,
  output?: string,
): ToolPreview | undefined {
  const kind = toolKindFromName(name);
  return extractToolPreview(
    {
      title: name,
      name,
      kind,
      input,
      rawInput: input,
      content: output,
    },
    {
      title: name,
      name,
      kind,
      rawInput: input,
    },
  );
}

export function summarizeToolRequest(
  toolName: string,
  input: Record<string, unknown>,
): string {
  const command = stringField(input, "command") ?? stringField(input, "cmd");
  if (command) return `${toolName}: ${command.slice(0, 400)}`;
  const path =
    stringField(input, "path") ??
    stringField(input, "file_path") ??
    stringField(input, "filePath");
  if (path) return `${toolName}: ${path}`;
  try {
    const serialized = JSON.stringify(input);
    if (serialized.length <= 400) return `${toolName}: ${serialized}`;
    return `${toolName}: ${serialized.slice(0, 397)}...`;
  } catch {
    return toolName;
  }
}

/**
 * Copilot's /models endpoint also returns internal agents and dated legacy
 * snapshots that never appear in its own model picker. omp drops the
 * picker/policy flags, so hide those ids by name.
 */
const COPILOT_HIDDEN_MODELS = [
  /^(exec-agent|copilot-search)-/,
  /^trajectory-compaction$/,
  /^gpt-3\.5-turbo/,
  /^gpt-4(-0613|-o-preview)?$/,
  /^gpt-4o-mini/,
  /^gpt-4o-\d{4}-/,
  /^gpt-4\.1-\d{4}-/,
];

export function isHiddenCopilotModel(provider: string, modelId: string) {
  return (
    provider === "github-copilot" &&
    COPILOT_HIDDEN_MODELS.some((pattern) => pattern.test(modelId))
  );
}

/** Build the Pi/omp picker catalog with provider labels, sorted by model name. */
export function modelsFromRpcData(
  flavor: PiFlavor,
  data: unknown,
): AgentModel[] {
  const rec = asRecord(data);
  const list = Array.isArray(rec?.models)
    ? rec.models
    : Array.isArray(data)
      ? data
      : [];
  const models: AgentModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const model = asRecord(item);
    if (!model) continue;
    const modelId = stringField(model, "id");
    const provider = stringField(model, "provider");
    if (!modelId || !provider) continue;
    if (isHiddenCopilotModel(provider, modelId)) continue;
    const nativeId = piNativeId(provider, modelId);
    if (seen.has(nativeId)) continue;
    seen.add(nativeId);
    const name = stringField(model, "name") || modelId;
    const contextWindow = numberField(model, "contextWindow");
    const learned = loadLearnedPiThinkingLevels(flavor.id, nativeId);
    const thinkingSpec = piThinkingSpecFromModel(model, learned);
    const settings = [
      thinkingSetting(thinkingSpec != null, thinkingSpec),
      flavor.id === "omp" ? fastModeSetting() : undefined,
    ].filter((setting): setting is ModelSetting => setting != null);
    models.push({
      id: `${flavor.id}:${nativeId}`,
      harness: flavor.id,
      name,
      nativeId,
      provider: { id: provider, name: upstreamProviderName(provider) },
      ...(settings.length > 0 ? { settings } : {}),
      ...(contextWindow && contextWindow > 0 ? { contextWindow } : {}),
    });
  }
  return models.sort((left, right) => left.name.localeCompare(right.name));
}

export type PiThinkingSpec = {
  levels: PiThinkingLevel[];
  defaultLevel: PiThinkingLevel;
};

const LEARNED_THINKING_KEY = "pulsecode.piThinkingLevels.v1";
const BASE_PI_THINKING_LEVELS: readonly PiThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
];

function canonicalOrder(levels: Iterable<PiThinkingLevel>): PiThinkingLevel[] {
  const set = new Set(levels);
  return PI_THINKING_LEVELS.filter((level) => set.has(level));
}

export function normalizePiThinkingLevel(raw: unknown): PiThinkingLevel | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase().replace(/^["'`]+|["'`]+$/g, "");
  if (!cleaned) return null;
  if (cleaned === "none" || cleaned === "disabled" || cleaned === "false") {
    return "off";
  }
  return isPiThinkingLevel(cleaned) ? cleaned : null;
}

export function defaultPiThinkingLevel(
  levels: readonly PiThinkingLevel[],
): PiThinkingLevel {
  if (levels.includes("medium")) return "medium";
  if (levels.includes("high")) return "high";
  if (levels.includes("low")) return "low";
  const firstNonOff = levels.find((level) => level !== "off");
  return firstNonOff ?? levels[0] ?? "medium";
}

export function closestPiThinkingLevel(
  requested: PiThinkingLevel,
  allowed: readonly PiThinkingLevel[],
): PiThinkingLevel {
  if (allowed.length === 0) return requested;
  if (allowed.includes(requested)) return requested;
  const candidates =
    requested === "off"
      ? allowed
      : allowed.filter((level) => level !== "off").length > 0
        ? allowed.filter((level) => level !== "off")
        : allowed;
  const targetIdx = PI_THINKING_LEVELS.indexOf(requested);
  let best = candidates[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const idx = PI_THINKING_LEVELS.indexOf(candidate);
    const dist = Math.abs(idx - targetIdx);
    // On an exact tie (e.g. medium between low and high), prefer the higher level.
    if (
      dist < bestDist ||
      (dist === bestDist && idx > PI_THINKING_LEVELS.indexOf(best))
    ) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

function readLearnedThinkingStore(): Record<string, PiThinkingLevel[]> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(LEARNED_THINKING_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, PiThinkingLevel[]> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      const levels = canonicalOrder(
        value
          .map((item) => normalizePiThinkingLevel(item))
          .filter((item): item is PiThinkingLevel => item !== null),
      );
      if (levels.length > 0) out[key] = levels;
    }
    return out;
  } catch {
    return {};
  }
}

export function loadLearnedPiThinkingLevels(
  harness: string,
  nativeId: string,
): PiThinkingLevel[] | undefined {
  if (!nativeId) return undefined;
  return readLearnedThinkingStore()[`${harness}:${nativeId}`];
}

export function saveLearnedPiThinkingLevels(
  harness: string,
  nativeId: string,
  levels: readonly PiThinkingLevel[],
): PiThinkingLevel[] {
  const ordered = canonicalOrder(levels);
  if (!nativeId || ordered.length === 0) return ordered;
  try {
    if (typeof localStorage !== "undefined") {
      const store = readLearnedThinkingStore();
      store[`${harness}:${nativeId}`] = ordered;
      localStorage.setItem(LEARNED_THINKING_KEY, JSON.stringify(store));
    }
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  return ordered;
}

/**
 * Extract per-model thinking levels advertised by Pi/OMP (`thinking` object or
 * `thinkingLevelMap`), falling back to learned runtime constraints or the full
 * 7-level set when a proxy only exposes `reasoning: true`.
 */
export function piThinkingSpecFromModel(
  model: Record<string, unknown>,
  learnedLevels?: readonly PiThinkingLevel[],
): PiThinkingSpec | null {
  const thinkingObj = asRecord(model.thinking);
  const levelMap = asRecord(model.thinkingLevelMap);
  const hasReasoning =
    model.reasoning === true || thinkingObj != null || levelMap != null;
  if (!hasReasoning) return null;

  if (learnedLevels && learnedLevels.length > 0) {
    const levels = canonicalOrder(learnedLevels);
    return { levels, defaultLevel: defaultPiThinkingLevel(levels) };
  }

  // 1. Explicit `thinking` descriptor (e.g. `{ efforts: [...], defaultLevel, requiresEffort }`).
  if (thinkingObj) {
    const rawEfforts =
      (Array.isArray(thinkingObj.efforts) && thinkingObj.efforts) ||
      (Array.isArray(thinkingObj.levels) && thinkingObj.levels) ||
      (Array.isArray(thinkingObj.supportedLevels) &&
        thinkingObj.supportedLevels) ||
      null;
    if (rawEfforts) {
      const parsed = rawEfforts
        .map((item) => normalizePiThinkingLevel(item))
        .filter((item): item is PiThinkingLevel => item !== null);
      if (parsed.length > 0) {
        const allowOff =
          thinkingObj.requiresEffort !== true &&
          !(levelMap && "off" in levelMap && levelMap.off === null);
        const levels = canonicalOrder(allowOff ? ["off", ...parsed] : parsed);
        const explicitDefault = normalizePiThinkingLevel(
          thinkingObj.defaultLevel,
        );
        const defaultLevel =
          explicitDefault && levels.includes(explicitDefault)
            ? explicitDefault
            : defaultPiThinkingLevel(levels);
        return { levels, defaultLevel };
      }
    }
  }

  // 2. `thinkingLevelMap` (either a full 7-key map or partial overrides like `{ max: "max" }`).
  if (levelMap) {
    const mapKeys = Object.keys(levelMap).filter((key) =>
      isPiThinkingLevel(key),
    ) as PiThinkingLevel[];
    if (mapKeys.length > 0) {
      const isFullMap =
        "low" in levelMap ||
        "medium" in levelMap ||
        "high" in levelMap ||
        mapKeys.length >= 4;

      let candidates: PiThinkingLevel[];
      if (isFullMap) {
        candidates = PI_THINKING_LEVELS.filter((level) => {
          const mapped = levelMap[level];
          return typeof mapped === "string" && mapped.trim().length > 0;
        });
      } else {
        const set = new Set<PiThinkingLevel>(BASE_PI_THINKING_LEVELS);
        for (const key of mapKeys) {
          const mapped = levelMap[key];
          if (typeof mapped === "string" && mapped.trim().length > 0) {
            set.add(key);
          } else if (mapped === null || mapped === false || mapped === "") {
            set.delete(key);
          }
        }
        candidates = canonicalOrder(set);
      }

      // Deduplicate levels that map to the exact same upstream target (e.g. minimal -> "low" when low -> "low").
      const targetToCanonical = new Map<string, PiThinkingLevel>();
      for (const level of candidates) {
        const mapped = levelMap[level];
        const target =
          typeof mapped === "string" && mapped.trim().length > 0
            ? mapped.trim().toLowerCase()
            : level;
        const existing = targetToCanonical.get(target);
        if (!existing || level === target) {
          targetToCanonical.set(target, level);
        }
      }
      const deduped = canonicalOrder(targetToCanonical.values());
      if (deduped.length > 0) {
        return {
          levels: deduped,
          defaultLevel: defaultPiThinkingLevel(deduped),
        };
      }
    }
  }

  // 3. Fallback when only `reasoning: true` is reported.
  return {
    levels: [...PI_THINKING_LEVELS],
    defaultLevel: "medium",
  };
}

/**
 * Parse allowed reasoning/thinking levels from upstream 400 validation errors such as:
 * `reasoning_effort must be one of: none, low, high, max`
 */
export function parseAllowedThinkingLevelsFromError(
  message: string,
): PiThinkingLevel[] | null {
  if (!message) return null;
  if (
    !/(reasoning[._\s-]?effort|thinking[._\s-]?level|thinking[._\s-]?effort)/i.test(
      message,
    )
  ) {
    return null;
  }
  const match =
    /(?:must be one of|one of|supported values(?:\s+are)?|valid values(?:\s+are)?|allowed values(?:\s+are)?|expected(?:\s+one\s+of)?)\s*:?\s*\[?([^()}\]"\n.;]+)/i.exec(
      message,
    );
  if (!match?.[1]) return null;
  const tokens = match[1]
    .split(/[,|/]|\bor\b/i)
    .map((part) => normalizePiThinkingLevel(part))
    .filter((level): level is PiThinkingLevel => level !== null);
  const ordered = canonicalOrder(tokens);
  return ordered.length > 0 ? ordered : null;
}

export function thinkingSetting(
  reasoning: boolean,
  spec?: PiThinkingSpec | null,
): ModelSetting | undefined {
  if (!reasoning) return undefined;
  const levels =
    spec && spec.levels.length > 0 ? spec.levels : [...PI_THINKING_LEVELS];
  const value =
    spec && levels.includes(spec.defaultLevel)
      ? spec.defaultLevel
      : defaultPiThinkingLevel(levels);
  return {
    id: "thinking",
    label: "Thinking",
    kind: "select",
    value,
    options: levels.map((level) => ({
      value: level,
      label: thinkingLabel(level),
    })),
  };
}

export function fastModeSetting(): ModelSetting {
  return {
    id: "fast",
    label: "Fast",
    description: "Use priority processing when the current model supports it",
    kind: "toggle",
    value: "false",
    options: [
      { value: "true", label: "On" },
      { value: "false", label: "Off" },
    ],
  };
}

export function isPiThinkingLevel(
  value: string | undefined,
): value is PiThinkingLevel {
  return !!value && (PI_THINKING_LEVELS as readonly string[]).includes(value);
}

function thinkingLabel(level: PiThinkingLevel): string {
  if (level === "xhigh") return "Extra High";
  if (level === "off") return "Off";
  return level.slice(0, 1).toUpperCase() + level.slice(1);
}

function frameUsage(
  rec: Record<string, unknown>,
): Record<string, unknown> | null {
  return (
    asRecord(rec.usage) ??
    assistantMessageUsage(rec) ??
    asRecord(asRecord(asRecord(rec.assistantMessageEvent)?.partial)?.usage)
  );
}

function assistantMessageUsage(
  rec: Record<string, unknown>,
): Record<string, unknown> | null {
  const message = asRecord(rec.message);
  if (stringField(message, "role") !== "assistant") return null;
  return asRecord(message?.usage);
}

function numberField(
  rec: Record<string, unknown> | null | undefined,
  key: string,
): number | undefined {
  const value = rec?.[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}
