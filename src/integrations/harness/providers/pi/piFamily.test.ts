import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../core/types";

const mocks = vi.hoisted(() => ({
  requests: [] as Array<Record<string, unknown>>,
  handlers: {
    onLine: undefined as ((line: string) => void) | undefined,
    onExit: undefined as ((code: number | null) => void) | undefined,
    onStderr: undefined as ((line: string) => void) | undefined,
  },
  requestImpl: vi.fn(),
  killCount: 0,
  spawnCount: 0,
}));

vi.mock("../../core/child", () => ({
  killChild: async () => {
    mocks.killCount += 1;
  },
  resolveOmpBinary: async () => ({ path: "/fake/omp" }),
  resolvePiBinary: async () => ({ path: "/fake/pi" }),
  spawnChild: async () => {
    mocks.spawnCount += 1;
  },
  unwatchChild: () => undefined,
  watchChild: (
    _id: string,
    onLine: (line: string) => void,
    onExit: (code: number | null) => void,
    onStderr?: (line: string) => void,
  ) => {
    mocks.handlers.onLine = onLine;
    mocks.handlers.onExit = onExit;
    mocks.handlers.onStderr = onStderr;
  },
  writeChild: async () => undefined,
}));

vi.mock("./piClient", () => ({
  PiRpc: class {
    constructor(
      _sessionId: string,
      private readonly onFrame: (rec: Record<string, unknown>) => void,
    ) {}

    request = (command: Record<string, unknown>, timeoutMs?: number) => {
      mocks.requests.push(command);
      return mocks.requestImpl(command, timeoutMs, this.onFrame);
    };

    close = vi.fn();
    pushLine = vi.fn();
    cancelRequest = vi.fn();
  },
}));

const { bindSession, sendTurn, stopSession } = await import("./piFamily");
const { PI_FLAVOR } = await import("./piFlavor");

describe("piFamily startup thinking & error recovery", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", (() => {
      const data = new Map<string, string>();
      return {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => data.set(k, v),
        removeItem: (k: string) => data.delete(k),
        clear: () => data.clear(),
      };
    })());
    mocks.requests = [];
    mocks.killCount = 0;
    mocks.spawnCount = 0;
    mocks.requestImpl.mockReset();
    mocks.handlers.onLine = undefined;
    mocks.handlers.onExit = undefined;
    mocks.handlers.onStderr = undefined;
  });

  afterEach(async () => {
    await stopSession(PI_FLAVOR, "sess-1");
    await stopSession(PI_FLAVOR, "sess-2");
    await stopSession(PI_FLAVOR, "sess-3");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("syncs thinkingLevel from get_state and applies requested level on fresh start", async () => {
    mocks.requestImpl.mockImplementation(
      async (
        cmd: Record<string, unknown>,
        _timeoutMs: number | undefined,
        onFrame: (rec: Record<string, unknown>) => void,
      ) => {
        if (cmd.type === "get_state") {
          return {
            data: { sessionId: "pi-123", thinkingLevel: "medium" },
          };
        }
        if (cmd.type === "prompt") {
          queueMicrotask(() => {
            onFrame({ type: "agent_settled" });
          });
        }
        return { data: {} };
      },
    );

    const events: HarnessEvent[] = [];
    await sendTurn(PI_FLAVOR, {
      sessionId: "sess-1",
      cwd: "/repo",
      model: "pi:tokenrouter/deepseek-v4.1-flash-1214:free",
      modelSettings: { thinking: "off" },
      runtimeMode: "auto-accept-edits",
      text: "hello",
      attachments: [],
      onEvent: (event) => events.push(event),
    });

    const thinkingCalls = mocks.requests.filter(
      (req) => req.type === "set_thinking_level",
    );
    expect(thinkingCalls.length).toBeGreaterThanOrEqual(1);
    expect(thinkingCalls[0]?.level).toBe("off");
    expect(events.some((event) => event.type === "session.error")).toBe(false);
  });

  it("excludes the failed thinking level when recovering from a 400 reasoning_effort error", async () => {
    let promptAttempt = 0;
    mocks.requestImpl.mockImplementation(
      async (
        cmd: Record<string, unknown>,
        _timeoutMs: number | undefined,
        onFrame: (rec: Record<string, unknown>) => void,
      ) => {
        if (cmd.type === "get_state") {
          return {
            data: { sessionId: "pi-456", thinkingLevel: "high" },
          };
        }
        if (cmd.type === "prompt") {
          promptAttempt += 1;
          queueMicrotask(() => {
            if (promptAttempt === 1) {
              onFrame({
                type: "message_end",
                message: {
                  role: "assistant",
                  stopReason: "error",
                  errorMessage:
                    '400: {"message":"reasoning_effort must be one of: none, low, high, max (request id: abc)","type":"invalid_request_error"}',
                },
              });
              onFrame({ type: "agent_end", willRetry: false });
            } else {
              onFrame({
                type: "message_update",
                assistantMessageEvent: { type: "text_delta", delta: "ok" },
              });
              onFrame({ type: "agent_settled" });
            }
          });
        }
        return { data: {} };
      },
    );

    const events: HarnessEvent[] = [];
    await sendTurn(PI_FLAVOR, {
      sessionId: "sess-2",
      cwd: "/repo",
      model: "pi:tokenrouter/deepseek-v4.1-flash-1214:free",
      modelSettings: { thinking: "high" },
      runtimeMode: "auto-accept-edits",
      text: "hello",
      attachments: [],
      onEvent: (event) => events.push(event),
    });

    const recoveryLevels = mocks.requests
      .filter((req) => req.type === "set_thinking_level")
      .map((req) => req.level);
    expect(recoveryLevels).not.toEqual(["high"]);
    expect(["low", "max", "off"]).toContain(
      recoveryLevels[recoveryLevels.length - 1],
    );
    expect(events).toContainEqual({ type: "message.delta", text: "ok" });
  });

  it("does not double-wait on get_state timeout and surfaces stderr diagnostics", async () => {
    bindSession(PI_FLAVOR, "sess-3", "stale-pi-id", "/repo");

    mocks.requestImpl.mockImplementation(async (cmd: Record<string, unknown>) => {
      if (cmd.type === "get_state") {
        mocks.handlers.onStderr?.("TokenRouter extension blocked on prompt");
        throw new Error("Pi get_state timed out");
      }
      return { data: {} };
    });

    await expect(
      sendTurn(PI_FLAVOR, {
        sessionId: "sess-3",
        cwd: "/repo",
        model: "pi:tokenrouter/deepseek-v4.1-flash-1214:free",
        modelSettings: { thinking: "off" },
        runtimeMode: "auto-accept-edits",
        text: "hello",
        attachments: [],
        onEvent: vi.fn(),
      }),
    ).rejects.toThrow(/stderr: TokenRouter extension blocked on prompt/);

    // Spawned only once instead of waiting another 45s without --session.
    expect(mocks.spawnCount).toBe(1);
  });
});
