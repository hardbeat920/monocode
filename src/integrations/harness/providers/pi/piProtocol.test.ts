import { describe, expect, it } from "vitest";
import {
  addPiTurnUsage,
  agentEndWillRetry,
  assistantDeltaFromEvent,
  buildPiPrompt,
  buildPiSpawnArgs,
  buildPiSteer,
  closestPiThinkingLevel,
  forkMessagesFromRpcData,
  contextFromSessionStats,
  contextFromUsage,
  turnMetricsFromUsage,
  extensionUiResponse,
  extensionUiTitle,
  isAgentSettled,
  mergeToolInput,
  modelsFromRpcData,
  needsExtensionUiReply,
  parseAllowedThinkingLevelsFromError,
  parseExtensionUiRequest,
  parseJsonLine,
  parsePiModelRef,
  parsePiVersion,
  parseRpcResponse,
  piThinkingSpecFromModel,
  previewFromTool,
  providerSessionIdFromState,
  toolCallStartFromEvent,
  toolExecutionEndFromEvent,
  toolExecutionStartFromEvent,
  toolKindFromName,
  toolTitle,
  turnErrorFromEvent,
} from "./piProtocol";
import { OMP_FLAVOR, PI_FLAVOR } from "./piFlavor";

describe("buildPiSpawnArgs", () => {
  it("starts RPC without stripping the user's extensions", () => {
    expect(buildPiSpawnArgs(PI_FLAVOR, {})).toEqual(["--mode", "rpc"]);
    expect(
      buildPiSpawnArgs(PI_FLAVOR, { model: "anthropic/claude-sonnet-4" }),
    ).toEqual(["--mode", "rpc", "--model", "anthropic/claude-sonnet-4"]);
    expect(buildPiSpawnArgs(PI_FLAVOR, { resume: "abc123" })).toEqual([
      "--mode",
      "rpc",
      "--session",
      "abc123",
    ]);
  });

  it("can skip session files without disabling extensions", () => {
    expect(buildPiSpawnArgs(PI_FLAVOR, { noSession: true })).toEqual([
      "--mode",
      "rpc",
      "--no-session",
    ]);
  });

  it("strips extensions for throwaway catalog probes", () => {
    expect(
      buildPiSpawnArgs(PI_FLAVOR, { noSession: true, noExtensions: true }),
    ).toEqual(["--mode", "rpc", "--no-session", "--no-extensions"]);
  });

  it("isolates throwaway text jobs from tools and project context", () => {
    expect(buildPiSpawnArgs(PI_FLAVOR, { isolated: true })).toEqual([
      "--mode",
      "rpc",
      "--no-session",
      "--no-extensions",
      "--no-tools",
      "--no-skills",
      "--no-context-files",
    ]);
  });

  it("limits plan turns to each flavor's read-only tools", () => {
    expect(buildPiSpawnArgs(PI_FLAVOR, { plan: true })).toEqual([
      "--mode",
      "rpc",
      "--tools",
      "read,grep,find,ls",
    ]);
    expect(
      buildPiSpawnArgs(OMP_FLAVOR, {
        plan: true,
        runtimeMode: "full-access",
      }),
    ).toContain("--approval-mode");
    expect(
      buildPiSpawnArgs(OMP_FLAVOR, {
        plan: true,
        runtimeMode: "full-access",
      }),
    ).toContain("always-ask");
    expect(
      buildPiSpawnArgs(OMP_FLAVOR, { runtimeMode: "supervised" }),
    ).toContain("always-ask");
    expect(
      buildPiSpawnArgs(OMP_FLAVOR, { runtimeMode: "auto-accept-edits" }),
    ).toContain("write");
    expect(
      buildPiSpawnArgs(OMP_FLAVOR, { runtimeMode: "full-access" }),
    ).toContain("yolo");
    expect(
      buildPiSpawnArgs(PI_FLAVOR, { runtimeMode: "full-access" }),
    ).not.toContain("--approval-mode");
    expect(buildPiSpawnArgs(OMP_FLAVOR, { plan: true })).toEqual([
      "--mode",
      "rpc",
      "--tools",
      "read,grep,glob,lsp",
    ]);
  });

  it("uses omp's renamed resume and context flags", () => {
    expect(buildPiSpawnArgs(OMP_FLAVOR, { resume: "abc123" })).toEqual([
      "--mode",
      "rpc",
      "--resume",
      "abc123",
    ]);
    expect(buildPiSpawnArgs(OMP_FLAVOR, { isolated: true })).toEqual([
      "--mode",
      "rpc",
      "--no-session",
      "--no-extensions",
      "--no-tools",
      "--no-skills",
      "--no-rules",
    ]);
  });
});

describe("parsePiModelRef", () => {
  it("splits provider/model ids", () => {
    expect(parsePiModelRef("anthropic/claude-sonnet-4-20250514")).toEqual({
      provider: "anthropic",
      modelId: "claude-sonnet-4-20250514",
    });
    expect(parsePiModelRef("")).toBeNull();
    expect(parsePiModelRef("sonnet")).toBeNull();
  });
});

describe("parsePiVersion", () => {
  it("reads a semver from CLI output", () => {
    expect(parsePiVersion("0.49.2")).toBe("0.49.2");
    expect(parsePiVersion("@earendil-works/pi-coding-agent/0.30.1")).toBe(
      "0.30.1",
    );
  });
});

describe("buildPiPrompt", () => {
  it("attaches vision images and steers while streaming", () => {
    const prompt = buildPiPrompt({
      text: "look",
      streaming: true,
      attachments: [
        {
          id: "a",
          name: "shot.png",
          mimeType: "image/png",
          kind: "image",
          size: 12,
          data: "abc",
        },
      ],
    });
    expect(prompt).toMatchObject({
      type: "prompt",
      message: "look",
      streamingBehavior: "steer",
      images: [{ type: "image", data: "abc", mimeType: "image/png" }],
    });
  });

  it("builds a steer command", () => {
    expect(buildPiSteer({ text: "stop" })).toEqual({
      type: "steer",
      message: "stop",
    });
  });

  it("parses forkable user messages from rpc data", () => {
    expect(
      forkMessagesFromRpcData({
        messages: [
          { entryId: "u1", text: "first" },
          { entryId: "u2", text: "second" },
        ],
      }),
    ).toEqual([
      { entryId: "u1", text: "first" },
      { entryId: "u2", text: "second" },
    ]);
  });
});

describe("RPC frames", () => {
  it("displays colored extension labels without changing RPC values", () => {
    const option = "\u001b[32mProceed\u001b[39m";
    const request = parseExtensionUiRequest({
      type: "extension_ui_request",
      id: "colored-select",
      method: "select",
      title: "\u001b[1mChoose\u001b[22m",
      options: [option],
    })!;
    expect(extensionUiTitle(request)).toBe("Choose");
    expect(extensionUiResponse(request, "allow")).toEqual({
      type: "extension_ui_response",
      id: "colored-select",
      value: option,
    });
  });

  it("removes terminal styling and hyperlink controls from confirmation text", () => {
    const request = parseExtensionUiRequest({
      type: "extension_ui_request",
      id: "colored-confirm",
      method: "confirm",
      title: "\u001b[38;2;100;150;200mReview\u001b[0m",
      message:
        "Open \u001b]8;;https://example.com\u001b\\docs\u001b]8;;\u0007?\n\t[1, 2]",
    })!;
    expect(extensionUiTitle(request)).toBe("Review — Open docs?\n\t[1, 2]");
  });

  it("parses responses, events, and extension UI", () => {
    expect(parseJsonLine("not json")).toBeNull();
    const response = parseRpcResponse({
      type: "response",
      command: "prompt",
      success: true,
      id: "req-1",
    });
    expect(response).toEqual({
      id: "req-1",
      command: "prompt",
      success: true,
      data: undefined,
    });
    expect(
      parseRpcResponse({
        type: "response",
        command: "set_model",
        success: false,
        error: "missing",
      })?.error,
    ).toBe("missing");

    const confirm = parseExtensionUiRequest({
      type: "extension_ui_request",
      id: "ui-1",
      method: "confirm",
      title: "Dangerous",
      message: "Allow rm?",
    });
    expect(confirm).toEqual({
      id: "ui-1",
      method: "confirm",
      title: "Dangerous",
      message: "Allow rm?",
    });
    expect(needsExtensionUiReply(confirm!)).toBe(true);
    expect(extensionUiTitle(confirm!)).toBe("Dangerous — Allow rm?");
    expect(extensionUiResponse(confirm!, "allow")).toEqual({
      type: "extension_ui_response",
      id: "ui-1",
      confirmed: true,
    });
    expect(extensionUiResponse(confirm!, "deny")).toEqual({
      type: "extension_ui_response",
      id: "ui-1",
      cancelled: true,
    });

    const select = parseExtensionUiRequest({
      type: "extension_ui_request",
      id: "ui-2",
      method: "select",
      title: "Pick",
      options: ["a", "b"],
    });
    expect(extensionUiResponse(select!, "allow")).toEqual({
      type: "extension_ui_response",
      id: "ui-2",
      value: "a",
    });

    const notify = parseExtensionUiRequest({
      type: "extension_ui_request",
      id: "ui-3",
      method: "notify",
      message: "loaded",
    });
    expect(needsExtensionUiReply(notify!)).toBe(false);
  });
});

describe("streaming events", () => {
  it("maps text, thinking, tools, and turn completion", () => {
    expect(
      assistantDeltaFromEvent({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "Hello" },
      }),
    ).toEqual({ kind: "text", text: "Hello" });
    expect(
      assistantDeltaFromEvent({
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", delta: "hmm" },
      }),
    ).toEqual({ kind: "thinking", text: "hmm" });
    expect(
      assistantDeltaFromEvent({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "\n\n" },
      }),
    ).toEqual({ kind: "text", text: "\n\n" });

    expect(
      toolCallStartFromEvent({
        type: "message_update",
        assistantMessageEvent: {
          type: "toolcall_start",
          contentIndex: 1,
          id: "call_1",
          toolName: "write",
        },
      }),
    ).toEqual({ id: "call_1", name: "write", index: 1 });

    expect(
      toolExecutionStartFromEvent({
        type: "tool_execution_start",
        toolCallId: "call_1",
        toolName: "bash",
        args: { command: "ls -la" },
      }),
    ).toEqual({
      id: "call_1",
      name: "bash",
      input: { command: "ls -la" },
    });
    expect(
      toolExecutionStartFromEvent({
        type: "tool_execution_start",
        toolCallId: "call_2",
        toolName: "bash",
        args: '{"command":"pwd"}',
      }),
    ).toEqual({
      id: "call_2",
      name: "bash",
      input: { command: "pwd" },
    });

    expect(
      toolExecutionEndFromEvent({
        type: "tool_execution_end",
        toolCallId: "call_1",
        toolName: "bash",
        isError: false,
        result: { content: [{ type: "text", text: "ok" }] },
      }),
    ).toEqual({
      id: "call_1",
      name: "bash",
      detail: "ok",
      isError: false,
    });

    expect(isAgentSettled({ type: "agent_settled" })).toBe(true);
    expect(agentEndWillRetry({ type: "agent_end", willRetry: true })).toBe(
      true,
    );
    expect(agentEndWillRetry({ type: "agent_end" })).toBe(false);
  });
});

describe("tools and models", () => {
  it("titles built-in Pi tools", () => {
    expect(toolKindFromName("bash")).toBe("execute");
    expect(toolKindFromName("edit")).toBe("edit");
    expect(toolKindFromName("todo_write")).toBe("tasks");
    expect(toolTitle("bash", { command: "git status -s" })).toBe(
      "git status -s",
    );
    expect(toolTitle("read", { path: "src/a.ts" })).toMatch(/src\/a\.ts/);
    expect(previewFromTool("write", { path: "src/a.ts" })?.kind).toBe("write");
  });

  it("keeps earlier tool args when a later update is partial", () => {
    expect(
      mergeToolInput({ command: "git status -s" }, { timeout: 30 }),
    ).toEqual({ command: "git status -s", timeout: 30 });
    expect(mergeToolInput({ command: "ls" }, {})).toEqual({ command: "ls" });
  });

  it("flattens get_available_models payloads", () => {
    const models = modelsFromRpcData(PI_FLAVOR, {
      models: [
        {
          id: "claude-sonnet-4-20250514",
          name: "Claude Sonnet 4",
          provider: "anthropic",
          reasoning: true,
          contextWindow: 200000,
        },
        {
          id: "gpt-4o",
          name: "GPT-4o",
          provider: "openai",
          reasoning: false,
        },
      ],
    });
    expect(models.map((model) => model.id)).toEqual([
      "pi:anthropic/claude-sonnet-4-20250514",
      "pi:openai/gpt-4o",
    ]);
    expect(models[0]?.settings?.[0]?.id).toBe("thinking");
    expect(models[0]?.contextWindow).toBe(200000);
    expect(models.map((model) => model.provider)).toEqual([
      { id: "anthropic", name: "Anthropic" },
      { id: "openai", name: "OpenAI" },
    ]);
    expect(models[1]?.settings).toBeUndefined();
  });

  it("hides Copilot's internal and legacy snapshot models", () => {
    const ids = [
      "gpt-4o",
      "gpt-4.1",
      "gpt-5-mini",
      "claude-sonnet-4.6",
      "exec-agent-a",
      "copilot-search-b",
      "trajectory-compaction",
      "gpt-3.5-turbo-0613",
      "gpt-4",
      "gpt-4-0613",
      "gpt-4-o-preview",
      "gpt-4o-mini",
      "gpt-4o-2024-11-20",
      "gpt-4.1-2025-04-14",
    ];
    const models = modelsFromRpcData(OMP_FLAVOR, {
      models: [
        ...ids.map((id) => ({ id, name: id, provider: "github-copilot" })),
        { id: "gpt-4o-mini", name: "gpt-4o-mini", provider: "openai" },
      ],
    });
    expect(models.map((model) => model.nativeId).sort()).toEqual([
      "github-copilot/claude-sonnet-4.6",
      "github-copilot/gpt-4.1",
      "github-copilot/gpt-4o",
      "github-copilot/gpt-5-mini",
      "openai/gpt-4o-mini",
    ]);
  });

  it("adds fast mode to omp models without exposing it for Pi", () => {
    const data = {
      models: [
        {
          id: "claude-opus-4-1",
          name: "Claude Opus 4.1",
          provider: "anthropic",
          reasoning: true,
        },
      ],
    };
    const omp = modelsFromRpcData(OMP_FLAVOR, data)[0];
    const pi = modelsFromRpcData(PI_FLAVOR, data)[0];

    expect(omp?.settings?.map((setting) => setting.id)).toEqual([
      "thinking",
      "fast",
    ]);
    expect(
      omp?.settings?.find((setting) => setting.id === "fast"),
    ).toMatchObject({
      kind: "toggle",
      value: "false",
    });
    expect(pi?.settings?.some((setting) => setting.id === "fast")).toBe(false);
  });

  it("reads session and context stats", () => {
    expect(
      providerSessionIdFromState({
        sessionId: "abc",
        sessionFile: "/tmp/session.jsonl",
        model: { contextWindow: 1000 },
      }),
    ).toBe("abc");
    expect(
      providerSessionIdFromState({
        sessionFile: "/tmp/session.jsonl",
      }),
    ).toBeUndefined();
    expect(
      contextFromUsage(
        {
          usage: { totalTokens: 120 },
        },
        200,
      ),
    ).toEqual({ used: 120, window: 200 });
    // Live 0.80.x shapes: finished total on the assistant message, streaming
    // total on the nested partial. Tool-result usage is a nested LLM call, not
    // the context-window level.
    expect(
      contextFromUsage(
        {
          type: "message_end",
          message: { role: "assistant", usage: { totalTokens: 18014 } },
        },
        200000,
      ),
    ).toEqual({ used: 18014, window: 200000 });
    expect(
      contextFromUsage(
        {
          type: "message_update",
          assistantMessageEvent: {
            type: "text_delta",
            partial: { usage: { input: 3, output: 1, cacheWrite: 18007 } },
          },
        },
        200000,
      ),
    ).toEqual({ used: 18011, window: 200000 });
    expect(
      contextFromUsage(
        { type: "message_end", message: { role: "user" } },
        200000,
      ),
    ).toBeNull();
    expect(
      contextFromUsage(
        {
          type: "message_end",
          message: {
            role: "toolResult",
            usage: { totalTokens: 150 },
          },
        },
        200000,
      ),
    ).toBeNull();
    expect(
      contextFromSessionStats({
        contextUsage: { tokens: 60, contextWindow: 200000, percent: 30 },
      }),
    ).toEqual({ used: 60, window: 200000 });
  });

  it("normalizes cache usage from assistant frames", () => {
    expect(
      turnMetricsFromUsage({
        usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 50 },
      }),
    ).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 300,
      cacheWriteTokens: 50,
      cacheHitPercent: (300 / 450) * 100,
    });
  });
});

describe("addPiTurnUsage", () => {
  it("adds up every response in the turn, once each", () => {
    const spent = { done: {}, open: {} };
    const first = { input: 100, output: 20, cacheRead: 300, cacheWrite: 50 };
    const second = { input: 200, output: 40, cacheRead: 0, cacheWrite: 0 };
    const frames = [
      { type: "message_start", message: { role: "assistant" } },
      { type: "message_update", usage: { ...first, output: 5 } },
      { type: "message_end", message: { role: "assistant", usage: first } },
      { type: "turn_end", message: { role: "assistant", usage: first } },
      { type: "message_update", usage: { ...second, output: 10 } },
      { type: "message_end", message: { role: "assistant", usage: second } },
      { type: "turn_end", message: { role: "assistant", usage: second } },
    ];
    const metrics = frames.map((frame) => addPiTurnUsage(spent, frame));
    expect(metrics[1]).toMatchObject({ inputTokens: 100, outputTokens: 5 });
    expect(metrics[3]).toBeNull();
    expect(metrics[4]).toMatchObject({ inputTokens: 300, outputTokens: 30 });
    expect(metrics[5]).toEqual({
      inputTokens: 300,
      outputTokens: 60,
      cacheReadTokens: 300,
      cacheWriteTokens: 50,
      cacheHitPercent: (300 / 650) * 100,
    });
    expect(metrics[6]).toBeNull();
  });
});

describe("turnErrorFromEvent", () => {
  it("reads the reason a turn failed with no content", () => {
    expect(
      turnErrorFromEvent({
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "No API key for provider: openai-codex",
        },
      }),
    ).toBe("No API key for provider: openai-codex");
  });

  it("still reports a failure that carries no reason", () => {
    expect(
      turnErrorFromEvent({
        type: "message_end",
        message: { role: "assistant", stopReason: "error" },
      }),
    ).toBe("");
  });

  it("ignores healthy messages, other roles, and other frames", () => {
    expect(
      turnErrorFromEvent({
        type: "message_end",
        message: {
          role: "assistant",
          stopReason: "end_turn",
          content: [{ type: "text", text: "hi" }],
        },
      }),
    ).toBeNull();
    expect(
      turnErrorFromEvent({
        type: "message_end",
        message: {
          role: "toolResult",
          stopReason: "error",
          errorMessage: "tool failed",
        },
      }),
    ).toBeNull();
    expect(
      turnErrorFromEvent({
        type: "turn_end",
        message: {
          role: "assistant",
          stopReason: "error",
          errorMessage: "boom",
        },
      }),
    ).toBeNull();
  });
});

describe("dynamic Pi/OMP thinking levels", () => {
  it("parses explicit thinking.efforts, defaultLevel, and requiresEffort", () => {
    const models = modelsFromRpcData(PI_FLAVOR, {
      models: [
        {
          id: "Ultimate",
          name: "Ultimate",
          provider: "qoder",
          reasoning: true,
          thinking: {
            mode: "effort",
            efforts: ["low", "medium", "high", "xhigh", "max"],
            defaultLevel: "high",
            requiresEffort: true,
          },
        },
      ],
    });
    const thinking = models[0].settings?.find((s) => s.id === "thinking");
    expect(thinking?.value).toBe("high");
    expect(thinking?.options.map((o) => o.value)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("parses full and partial thinkingLevelMap and deduplicates aliased levels", () => {
    const deepseekFlash = piThinkingSpecFromModel({
      reasoning: true,
      thinkingLevelMap: {
        off: null,
        minimal: null,
        low: "low",
        medium: null,
        high: "high",
        xhigh: null,
        max: "max",
      },
    });
    expect(deepseekFlash).toEqual({
      levels: ["low", "high", "max"],
      defaultLevel: "high",
    });

    const gpt6Luna = piThinkingSpecFromModel({
      reasoning: true,
      thinkingLevelMap: {
        off: "none",
        minimal: "low",
        low: "low",
        medium: "medium",
        high: "high",
        xhigh: "xhigh",
        max: "max",
      },
    });
    expect(gpt6Luna).toEqual({
      levels: ["off", "low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
    });

    const opus46 = piThinkingSpecFromModel({
      reasoning: true,
      thinkingLevelMap: { max: "max" },
    });
    expect(opus46).toEqual({
      levels: ["off", "minimal", "low", "medium", "high", "max"],
      defaultLevel: "medium",
    });

    const fable5 = piThinkingSpecFromModel({
      reasoning: true,
      thinkingLevelMap: { xhigh: "xhigh", max: "max", off: null },
    });
    expect(fable5).toEqual({
      levels: ["minimal", "low", "medium", "high", "xhigh", "max"],
      defaultLevel: "medium",
    });
  });

  it("learns allowed levels from upstream reasoning_effort 400 errors and picks closest fallback", () => {
    const allowed = parseAllowedThinkingLevelsFromError(
      '400: {"message":"reasoning_effort must be one of: none, low, high, max (request id: 20261217155312300831594StA1KScg)","type":"invalid_request_error","param":"reasoning_effort","code":"invalid_parameter"}',
    );
    expect(allowed).toEqual(["off", "low", "high", "max"]);
    expect(closestPiThinkingLevel("medium", allowed!)).toBe("high");
    expect(closestPiThinkingLevel("xhigh", allowed!)).toBe("max");
    expect(closestPiThinkingLevel("minimal", allowed!)).toBe("low");
    expect(closestPiThinkingLevel("off", allowed!)).toBe("off");
  });
});
