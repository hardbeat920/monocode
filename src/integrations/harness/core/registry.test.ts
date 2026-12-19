import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
} from "../../../features/sessions/model/models";
import type { HarnessId, Session } from "../../../features/sessions/model/session";
import { setSessionBudget } from "../../../features/usage/model/budget";
import {
  HARNESS_IDLE_PARK_MS,
  bindHarnessSession,
  canCompactHarnessContext,
  canRunHarnessTextPrompt,
  runHarnessTextPrompt,
  canRewindHarnessLastTurn,
  compactHarnessContext,
  configureHarnessIdlePark,
  enforceHarnessIdleLimit,
  isLiveHarness,
  listHarnesses,
  refreshHarnessCatalogs,
  registerHarness,
  resetHarnessIdlePark,
  sendHarnessTurn,
  type HarnessAdapter,
} from "./registry";
import type { SendTurnInput, SteerTurnInput } from "./types";
import {
  subscribeAgentPolicyAudit,
  type AgentPolicyAuditEvent,
} from "../../../features/settings/model/agentPolicy";
import { registerBuiltinHarnesses } from "./register";

function stub(
  id: "cursor" | "codex" | "claude" | "pi",
  extra: Partial<HarnessAdapter> = {},
): HarnessAdapter {
  return {
    id,
    live: true,
    async sendTurn(_input: SendTurnInput) {},
    async steerTurn(_input: SteerTurnInput) {},
    async cancelTurn() {},
    respondApproval() {},
    async stopSession() {},
    async forgetSession() {},
    bindSession() {},
    ...extra,
  };
}

describe("harness registry", () => {
  afterEach(() => {
    resetHarnessModelOverlays();
    resetHarnessIdlePark();
    vi.useRealTimers();
  });

  it("tracks live adapters", () => {
    registerHarness(stub("cursor"));
    registerHarness(stub("codex"));
    registerHarness(stub("claude"));
    expect(isLiveHarness("cursor")).toBe(true);
    expect(isLiveHarness("codex")).toBe(true);
    expect(isLiveHarness("claude")).toBe(true);
    expect(
      listHarnesses()
        .map((a) => a.id)
        .filter((id) => id === "claude" || id === "codex" || id === "cursor")
        .sort(),
    ).toEqual(["claude", "codex", "cursor"]);
  });

  it("announces readiness when the provider accepts, while preserving the caller's acceptance callback", async () => {
    let accepted!: () => void;
    let finish!: () => void;
    registerHarness(
      stub("codex", {
        async sendTurn(input) {
          accepted = () => input.onAccepted?.();
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        },
      }),
    );
    const onEvent = vi.fn();
    const onAccepted = vi.fn();
    const sending = sendHarnessTurn({
      harness: "codex",
      sessionId: "readiness",
      cwd: "/tmp",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      text: "Hello",
      onEvent,
      onAccepted,
    });
    await vi.waitFor(() => expect(accepted).toBeDefined());
    expect(onEvent).not.toHaveBeenCalled();
    accepted();
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: "turn.ready" });
    expect(onAccepted).toHaveBeenCalledOnce();
    finish();
    await sending;
  });

  it("caps runtime mode at the provider policy and audits approval decisions", async () => {
    let receivedMode: string | undefined;
    registerHarness(
      stub("codex", {
        async sendTurn(input) {
          receivedMode = input.runtimeMode;
          input.onEvent({
            type: "approval.requested",
            requestId: 1,
            title: "Run npm test",
            kind: "execute",
          });
          input.onEvent({
            type: "approval.resolved",
            requestId: 1,
            decision: "allow",
          });
        },
      }),
    );
    const audits: AgentPolicyAuditEvent[] = [];
    const unsubscribe = subscribeAgentPolicyAudit((event) =>
      audits.push(event),
    );
    try {
      await sendHarnessTurn({
        harness: "codex",
        sessionId: "policy-ceiling",
        cwd: "/tmp",
        model: "codex:gpt-5.4",
        runtimeMode: "full-access",
        text: "Run the tests",
        onEvent: () => undefined,
      });
    } finally {
      unsubscribe();
    }
    expect(receivedMode).toBe("auto-accept-edits");
    expect(audits.map((event) => [event.decision, event.source])).toEqual([
      ["requires_approval", "policy"],
      ["allow", "user"],
    ]);
  });

  it("stops a turn before the adapter when the session budget is exhausted", async () => {
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    });
    const sendTurn = vi.fn(async () => undefined);
    registerHarness(stub("codex", { sendTurn }));
    const budgetSession = {
      id: "budgeted-session",
      harness: "codex",
      model: "codex:gpt-5.4",
      blocks: [
        {
          id: "turn-1",
          role: "user",
          text: "work",
          turnMetrics: { inputTokens: 80, outputTokens: 20 },
        },
      ],
    } as Session;
    setSessionBudget("budgeted-session", { unit: "tokens", limit: 100 });
    try {
      await expect(
        sendHarnessTurn({
          harness: "codex",
          sessionId: "budgeted-session",
          cwd: "/tmp",
          model: "codex:gpt-5.4",
          runtimeMode: "supervised",
          text: "next turn",
          budgetSession,
          onEvent: () => undefined,
        }),
      ).rejects.toThrow("Budget exceeded");
      expect(sendTurn).not.toHaveBeenCalled();
    } finally {
      setSessionBudget("budgeted-session", null);
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  it("advertises isolated text prompt support by harness", () => {
    registerBuiltinHarnesses();
    const ids: HarnessId[] = [
      "claude",
      "codex",
      "cursor",
      "grok",
      "opencode",
      "pi",
      "omp",
      "fx",
      "hermes",
      "antigravity",
    ];

    expect(
      Object.fromEntries(ids.map((id) => [id, canRunHarnessTextPrompt(id)])),
    ).toEqual({
      claude: true,
      codex: true,
      cursor: true,
      grok: true,
      opencode: true,
      pi: true,
      omp: true,
      fx: false,
      hermes: false,
      antigravity: false,
    });
  });

  it("exposes the native compaction support matrix", () => {
    registerBuiltinHarnesses();
    const ids: HarnessId[] = [
      "claude",
      "codex",
      "cursor",
      "grok",
      "opencode",
      "pi",
      "omp",
      "fx",
      "antigravity",
    ];

    expect(
      Object.fromEntries(ids.map((id) => [id, canCompactHarnessContext(id)])),
    ).toEqual({
      claude: true,
      codex: true,
      cursor: false,
      grok: true,
      opencode: true,
      pi: true,
      omp: true,
      fx: false,
      antigravity: false,
    });
  });
  it("advertises and dispatches compaction only when an adapter supports it", async () => {
    const compactContext = vi.fn(async () => undefined);
    registerHarness(stub("codex", { compactContext }));
    registerHarness(stub("claude"));

    expect(canCompactHarnessContext("codex")).toBe(true);
    expect(canCompactHarnessContext("claude")).toBe(false);

    await compactHarnessContext({
      harness: "codex",
      sessionId: "compact-1",
      cwd: "/tmp",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });

    expect(compactContext).toHaveBeenCalledOnce();
    await expect(
      compactHarnessContext({
        harness: "claude",
        sessionId: "compact-2",
        cwd: "/tmp",
        model: "claude:sonnet",
        runtimeMode: "supervised",
        onEvent: () => undefined,
      }),
    ).rejects.toThrow("does not support manual compaction");
  });
  it("cancels an isolated text prompt through the adapter lifecycle", async () => {
    const runTextPrompt = vi.fn(() => new Promise<string>(() => undefined));
    const stopTextPrompt = vi.fn(async () => undefined);
    registerHarness(stub("claude", { runTextPrompt, stopTextPrompt }));
    const controller = new AbortController();
    const request = runHarnessTextPrompt({
      harness: "claude",
      cwd: "/tmp",
      prompt: "read-only question",
      signal: controller.signal,
    });

    controller.abort();

    await expect(request).rejects.toThrow("By-the-way request cancelled");
    expect(runTextPrompt).toHaveBeenCalledOnce();
    expect(stopTextPrompt).not.toHaveBeenCalled();
  });

  it("does not stop the shared text backend while another prompt is active", async () => {
    const runTextPrompt = vi.fn(() => new Promise<string>(() => undefined));
    const stopTextPrompt = vi.fn(async () => undefined);
    registerHarness(stub("claude", { runTextPrompt, stopTextPrompt }));
    const first = new AbortController();
    const second = new AbortController();
    const firstRequest = runHarnessTextPrompt({
      harness: "claude",
      cwd: "/tmp",
      prompt: "first",
      signal: first.signal,
    });
    const secondRequest = runHarnessTextPrompt({
      harness: "claude",
      cwd: "/tmp",
      prompt: "second",
      signal: second.signal,
    });
    first.abort();
    await expect(firstRequest).rejects.toThrow("By-the-way request cancelled");
    expect(stopTextPrompt).not.toHaveBeenCalled();
    second.abort();
    await expect(secondRequest).rejects.toThrow("By-the-way request cancelled");
    expect(stopTextPrompt).not.toHaveBeenCalled();
  });

  it("exposes the edit-last-turn support matrix", () => {
    registerBuiltinHarnesses();
    const ids: HarnessId[] = [
      "claude",
      "codex",
      "cursor",
      "grok",
      "opencode",
      "pi",
      "omp",
      "fx",
    ];

    expect(
      Object.fromEntries(ids.map((id) => [id, canRewindHarnessLastTurn(id)])),
    ).toEqual({
      claude: false,
      codex: true,
      cursor: false,
      grok: false,
      opencode: true,
      pi: true,
      omp: true,
      fx: false,
    });
  });

  it("registers Antigravity as a live fx-tier harness", () => {
    registerBuiltinHarnesses();
    expect(isLiveHarness("antigravity")).toBe(true);
    const adapter = listHarnesses().find(
      (adapter) => adapter.id === "antigravity",
    )!;
    expect(adapter.canSteer).toBe(false);
    expect(adapter.bindSession).toBeTypeOf("function");
    expect(adapter.refreshCatalog).toBeTypeOf("function");
    expect(adapter.generateTitle).toBeUndefined();
    expect(adapter.generateCommitMessage).toBeUndefined();
  });

  it("refreshes only the requested catalogs", async () => {
    const pi = vi.fn(async () => undefined);
    const claude = vi.fn(async () => undefined);
    registerHarness(stub("pi", { refreshCatalog: pi }));
    registerHarness(stub("claude", { refreshCatalog: claude }));

    await refreshHarnessCatalogs(["claude"]);

    expect(claude).toHaveBeenCalledOnce();
    expect(pi).not.toHaveBeenCalled();
  });

  it("does not spawn a catalog probe twice after a live list lands", async () => {
    const pi = vi.fn(async () => {
      setHarnessModels("pi", [
        {
          id: "pi:opus",
          harness: "pi",
          name: "Opus",
          nativeId: "anthropic/opus",
        },
      ]);
    });
    registerHarness(stub("pi", { refreshCatalog: pi }));

    await refreshHarnessCatalogs(["pi"]);
    await refreshHarnessCatalogs(["pi"]);

    expect(pi).toHaveBeenCalledOnce();
  });

  it("forces a catalog probe past the live-list skip on request", async () => {
    const pi = vi.fn(async () => {
      setHarnessModels("pi", [
        {
          id: "pi:opus",
          harness: "pi",
          name: "Opus",
          nativeId: "anthropic/opus",
        },
      ]);
    });
    registerHarness(stub("pi", { refreshCatalog: pi }));

    await refreshHarnessCatalogs(["pi"]);
    await refreshHarnessCatalogs(["pi"], { force: true });

    expect(pi).toHaveBeenCalledTimes(2);
  });

  it("skips catalog refresh when no harness is in use", async () => {
    const pi = vi.fn(async () => undefined);
    registerHarness(stub("pi", { refreshCatalog: pi }));
    await refreshHarnessCatalogs([]);
    expect(pi).not.toHaveBeenCalled();
  });

  it("parks a live child a few minutes after the turn settles", async () => {
    vi.useFakeTimers();
    const stopSession = vi.fn(async () => undefined);
    registerHarness(stub("cursor", { stopSession }));

    await sendHarnessTurn({
      harness: "cursor",
      sessionId: "s1",
      cwd: "/tmp",
      model: "cursor:composer-2.5",
      text: "hi",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });

    expect(stopSession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(HARNESS_IDLE_PARK_MS - 1);
    expect(stopSession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stopSession).toHaveBeenCalledWith("s1");
  });
  describe("idle limit", () => {
    const turn = (sessionId: string) =>
      sendHarnessTurn({
        harness: "cursor",
        sessionId,
        cwd: "/tmp",
        model: "cursor:composer-2.5",
        text: "hi",
        runtimeMode: "supervised",
        onEvent: () => undefined,
      });

    it("parks the longest-idle child once too many are warm", async () => {
      vi.useFakeTimers();
      const stopSession = vi.fn(async () => undefined);
      registerHarness(stub("cursor", { stopSession }));
      configureHarnessIdlePark({ limit: () => 2, keep: () => false });

      for (const id of ["s1", "s2", "s3"]) await turn(id);
      await vi.advanceTimersByTimeAsync(0);
      expect(stopSession.mock.calls).toEqual([["s1"]]);

      // The rest still park on the idle timer.
      await vi.advanceTimersByTimeAsync(HARNESS_IDLE_PARK_MS);
      expect(stopSession.mock.calls.flat().sort()).toEqual(["s1", "s2", "s3"]);
    });

    it("spares the conversation on screen and never counts a running turn", async () => {
      vi.useFakeTimers();
      const stopSession = vi.fn(async () => undefined);
      let finishRunning!: () => void;
      registerHarness(
        stub("cursor", {
          stopSession,
          async sendTurn(input) {
            if (input.sessionId !== "running") return;
            await new Promise<void>((resolve) => {
              finishRunning = resolve;
            });
          },
        }),
      );
      configureHarnessIdlePark({
        limit: () => 1,
        keep: (id) => id === "viewed",
      });

      const running = turn("running");
      await turn("viewed");
      await turn("other");
      await vi.advanceTimersByTimeAsync(0);
      expect(stopSession.mock.calls).toEqual([["other"]]);

      finishRunning();
      await running;
      await vi.advanceTimersByTimeAsync(0);
      expect(stopSession.mock.calls).toEqual([["other"], ["running"]]);
    });

    it("parks every idle child at a limit of zero, including the one on screen", async () => {
      vi.useFakeTimers();
      const stopSession = vi.fn(async () => undefined);
      registerHarness(stub("cursor", { stopSession }));
      configureHarnessIdlePark({ limit: () => 0, keep: () => true });

      await turn("viewed");
      await vi.advanceTimersByTimeAsync(0);
      expect(stopSession).toHaveBeenCalledWith("viewed");
    });

    it("applies a lowered limit straight away", async () => {
      vi.useFakeTimers();
      const stopSession = vi.fn(async () => undefined);
      registerHarness(stub("cursor", { stopSession }));
      let limit = 3;
      configureHarnessIdlePark({ limit: () => limit, keep: () => false });

      for (const id of ["s1", "s2", "s3"]) await turn(id);
      await vi.advanceTimersByTimeAsync(0);
      expect(stopSession).not.toHaveBeenCalled();

      limit = 1;
      enforceHarnessIdleLimit();
      expect(stopSession.mock.calls).toEqual([["s1"], ["s2"]]);
    });
  });

  it("serializes provider-state operations per session", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const compactContext = vi.fn(async (input: { sessionId: string }) => {
      order.push(`start:${input.sessionId}`);
      if (input.sessionId === "s1") {
        markFirstStarted();
        await firstGate;
      }
      order.push(`end:${input.sessionId}`);
    });
    registerHarness(stub("codex", { compactContext }));

    const compact1 = compactHarnessContext({
      harness: "codex",
      sessionId: "s1",
      cwd: "/tmp",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    await firstStarted;
    const compact2 = compactHarnessContext({
      harness: "codex",
      sessionId: "s1",
      cwd: "/tmp",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    const independent = compactHarnessContext({
      harness: "codex",
      sessionId: "s2",
      cwd: "/tmp",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });

    await independent;
    expect(order).toEqual(["start:s1", "start:s2", "end:s2"]);
    releaseFirst();
    await Promise.all([compact1, compact2]);
    expect(order).toEqual([
      "start:s1",
      "start:s2",
      "end:s2",
      "end:s1",
      "start:s1",
      "end:s1",
    ]);
  });

  it("binds a restored session and forwards its task panels", () => {
    const bindSession = vi.fn();
    const restoreTaskLists = vi.fn();
    registerHarness(stub("claude", { bindSession, restoreTaskLists }));
    const taskList = {
      key: "claude-tasks",
      items: [{ id: "1", text: "Write tests", status: "pending" as const }],
    };

    bindHarnessSession("claude", "s1", "sess_1", "/repo", "work", [
      { id: "b1", role: "user", text: "go" },
      { id: "b2", role: "tasks", text: "Write tests", taskList },
    ]);
    bindHarnessSession("claude", "s2", "sess_2", "/repo");

    expect(bindSession).toHaveBeenCalledWith("s1", "sess_1", "/repo", "work");
    expect(bindSession).toHaveBeenCalledWith(
      "s2",
      "sess_2",
      "/repo",
      undefined,
    );
    expect(restoreTaskLists).toHaveBeenCalledTimes(1);
    expect(restoreTaskLists).toHaveBeenCalledWith("s1", [taskList]);
  });
});
