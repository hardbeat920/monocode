import { afterEach, describe, expect, it, vi } from "vitest";
import {
  daemonPulseStatusLabel,
  daemonPulsesForParent,
  daemonPulsesStore,
  type DaemonPulseMessage,
  type DaemonPulseNode,
} from "./daemonPulses";
import type { DaemonRpcTransport } from "../../../platform/daemon";

function makeNode(overrides: Partial<DaemonPulseNode> = {}): DaemonPulseNode {
  return {
    id: "pulse-child-1",
    parentPulseId: "lead-1",
    rootSessionId: "lead-1",
    role: "frontend",
    title: "UI Worker",
    harness: "claude",
    model: "claude-sonnet-4-6",
    cwd: "/repo",
    worktreeCwd: "/repo/.worktrees/wt-1",
    status: "working",
    blockedReason: null,
    leasedPort: 4100,
    pid: 1234,
    providerSessionId: null,
    turnsUsed: 1,
    maxTurns: 24,
    tokensUsed: 500,
    maxTokens: 500000,
    timeoutSecs: 900,
    isolateCredentials: true,
    resultText: null,
    errorText: null,
    createdAtMs: 1000,
    updatedAtMs: 2000,
    ...overrides,
  };
}

function createFakeClient(initialNodes: DaemonPulseNode[] = [], initialInbox: DaemonPulseMessage[] = []) {
  const listeners = new Map<string, Set<(params: unknown) => void>>();
  const calls: { method: string; params: unknown }[] = [];

  const transport: DaemonRpcTransport & {
    emitNotification: (method: string, params: unknown) => void;
    calls: { method: string; params: unknown }[];
  } = {
    calls,
    call: vi.fn(async <T>(method: string, params?: unknown) => {
      calls.push({ method, params });
      if (method === "pulses.list") return initialNodes as unknown as T;
      if (method === "pulses.inbox") return initialInbox as unknown as T;
      if (method === "pulses.respond") {
        return makeNode({ status: "working", blockedReason: null }) as unknown as T;
      }
      if (method === "pulses.stop") {
        return makeNode({ status: "cancelled" }) as unknown as T;
      }
      return {} as T;
    }),
    onNotification<T>(method: string, handler: (params: T) => void) {
      const set = listeners.get(method) ?? new Set();
      set.add(handler as (params: unknown) => void);
      listeners.set(method, set);
      return () => {
        set.delete(handler as (params: unknown) => void);
      };
    },
    emitNotification(method: string, params: unknown) {
      for (const handler of listeners.get(method) ?? []) {
        handler(params);
      }
    },
    close: vi.fn(),
  };

  return transport;
}

describe("daemonPulsesStore", () => {
  afterEach(() => {
    daemonPulsesStore.resetForTests();
  });

  it("formats blocked reasons including loop detection and budget caps", () => {
    expect(daemonPulseStatusLabel(makeNode({ status: "working" }))).toBe("Working");
    expect(
      daemonPulseStatusLabel(
        makeNode({
          status: "blocked",
          blockedReason: {
            kind: "loop_detected",
            tool: "bash",
            consecutive_failures: 4,
          },
        }),
      ),
    ).toBe("Loop detected (4x)");
    expect(
      daemonPulseStatusLabel(
        makeNode({
          status: "blocked",
          blockedReason: {
            kind: "budget_exceeded",
            metric: "max_turns",
            limit: 24,
            used: 24,
          },
        }),
      ),
    ).toBe("Budget limit (max_turns)");
  });

  it("hydrates from daemon and updates reactively via notifications", async () => {
    const initial = makeNode();
    const client = createFakeClient([initial], []);
    await daemonPulsesStore.attach(client);

    const snap1 = daemonPulsesStore.snapshot();
    expect(snap1.connected).toBe(true);
    expect(daemonPulsesForParent(snap1.nodes, "lead-1")).toHaveLength(1);

    // Live loop detection event updates node cleanly.
    client.emitNotification(
      "pulse.statusChanged",
      makeNode({
        status: "blocked",
        blockedReason: {
          kind: "loop_detected",
          tool: "bash",
          consecutive_failures: 4,
        },
      }),
    );

    client.emitNotification("pulse.message", {
      id: "msg-1",
      threadId: "lead-1",
      fromPulseId: "pulse-child-1",
      toPulseId: "lead-1",
      kind: "ask",
      payload: { question: "Approve port?" },
      createdAtMs: 2500,
    });

    const snap2 = daemonPulsesStore.snapshot();
    expect(snap2.nodes[0]?.status).toBe("blocked");
    expect(snap2.unreadByPulse["lead-1"]).toHaveLength(1);

    await daemonPulsesStore.respondApproval("pulse-child-1", "req-1", "allow");
    expect(client.calls.some((c) => c.method === "pulses.respond")).toBe(true);
    expect(daemonPulsesStore.snapshot().nodes[0]?.status).toBe("working");
  });
});
