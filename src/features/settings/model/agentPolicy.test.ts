import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AGENT_POLICY_DEFAULT,
  auditPermissionDecision,
  effectiveRuntimeModeForAgentPolicy,
  evaluateAgentPolicy,
  loadAgentPolicy,
  policyActionForTool,
  runtimeModesForAgentPolicy,
  saveAgentPolicy,
  subscribeAgentPolicyAudit,
  type AgentPolicyAuditEvent,
} from "./agentPolicy";

function mockLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
      clear: () => data.clear(),
      key: (index: number) => [...data.keys()][index] ?? null,
      get length() {
        return data.size;
      },
    },
    configurable: true,
  });
}

describe("agent permission policy", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.clear();
  });

  it("defaults every provider to standard", () => {
    expect(AGENT_POLICY_DEFAULT).toBe("standard");
    expect(loadAgentPolicy("claude")).toBe("standard");
    expect(loadAgentPolicy("codex")).toBe("standard");
  });

  it("persists policies per provider", () => {
    saveAgentPolicy("claude", "safe");
    saveAgentPolicy("codex", "full");
    expect(loadAgentPolicy("claude")).toBe("safe");
    expect(loadAgentPolicy("codex")).toBe("full");
    expect(loadAgentPolicy("grok")).toBe("standard");
  });

  it("maps tool kinds to policy actions", () => {
    expect(policyActionForTool("edit", "Write src/App.tsx")).toBe("write");
    expect(policyActionForTool("execute", "Run npm test")).toBe("shell");
    expect(policyActionForTool("fetch", "Fetch docs")).toBe("network");
    expect(policyActionForTool("read", "Read package.json")).toBe("read");
    expect(policyActionForTool(undefined, "Search files")).toBe("read");
    // OpenCode's external-directory request is not a normal read, even when
    // its display title mentions reading a path.
    expect(
      policyActionForTool("external_directory", "Read /home/user/.gitconfig"),
    ).toBe("other");
  });

  it("safe requires approval for writes and shell", () => {
    expect(evaluateAgentPolicy("safe", { kind: "edit" })).toBe(
      "requires_approval",
    );
    expect(evaluateAgentPolicy("safe", { kind: "execute" })).toBe(
      "requires_approval",
    );
    expect(evaluateAgentPolicy("safe", { kind: "fetch" })).toBe(
      "requires_approval",
    );
    expect(evaluateAgentPolicy("safe", { kind: "read" })).toBe("allow");
  });

  it("standard allows project writes and asks for shell or network", () => {
    expect(
      evaluateAgentPolicy("standard", {
        kind: "edit",
        path: "/repo/src/App.tsx",
        cwd: "/repo",
      }),
    ).toBe("allow");
    expect(
      evaluateAgentPolicy("standard", {
        kind: "edit",
        path: "/outside/secret.txt",
        cwd: "/repo",
      }),
    ).toBe("requires_approval");
    expect(
      evaluateAgentPolicy("standard", {
        kind: "edit",
        path: "c:\\Repo\\src\\App.tsx",
        cwd: "C:\\repo",
      }),
    ).toBe("allow");
    expect(
      evaluateAgentPolicy("standard", {
        kind: "edit",
        path: "C:\\repo\\..\\outside.txt",
        cwd: "C:\\repo",
      }),
    ).toBe("requires_approval");
    expect(evaluateAgentPolicy("standard", { kind: "execute" })).toBe(
      "requires_approval",
    );
    expect(evaluateAgentPolicy("standard", { kind: "fetch" })).toBe(
      "requires_approval",
    );
  });

  it("full allows all actions", () => {
    expect(evaluateAgentPolicy("full", { kind: "edit" })).toBe("allow");
    expect(evaluateAgentPolicy("full", { kind: "execute" })).toBe("allow");
    expect(evaluateAgentPolicy("full", { kind: "fetch" })).toBe("allow");
  });

  it("caps runtime modes at the provider policy ceiling", () => {
    expect(effectiveRuntimeModeForAgentPolicy("claude", "full-access")).toBe(
      "auto-accept-edits",
    );
    expect(effectiveRuntimeModeForAgentPolicy("claude", "supervised")).toBe(
      "supervised",
    );
    expect(effectiveRuntimeModeForAgentPolicy("claude", "auto")).toBe(
      "auto-accept-edits",
    );

    saveAgentPolicy("claude", "safe");
    expect(effectiveRuntimeModeForAgentPolicy("claude", "full-access")).toBe(
      "supervised",
    );

    saveAgentPolicy("claude", "full");
    expect(effectiveRuntimeModeForAgentPolicy("claude", "full-access")).toBe(
      "full-access",
    );
    expect(effectiveRuntimeModeForAgentPolicy("claude", "auto")).toBe("auto");
  });

  it("filters session picker modes by the provider policy ceiling", () => {
    const all = [
      "supervised",
      "auto-accept-edits",
      "auto",
      "full-access",
    ] as const;
    expect(runtimeModesForAgentPolicy("claude", all)).toEqual([
      "supervised",
      "auto-accept-edits",
    ]);

    saveAgentPolicy("claude", "safe");
    expect(runtimeModesForAgentPolicy("claude", all)).toEqual(["supervised"]);

    saveAgentPolicy("claude", "full");
    expect(runtimeModesForAgentPolicy("claude", all)).toEqual(all);
  });

  it("emits audit events for every decision and unsubscribes", () => {
    const events: AgentPolicyAuditEvent[] = [];
    const unsubscribe = subscribeAgentPolicyAudit((event) =>
      events.push(event),
    );
    auditPermissionDecision({
      harness: "claude",
      runtimeMode: "auto-accept-edits",
      decision: "allow",
      source: "auto",
      kind: "edit",
      title: "Write src/App.tsx",
      callId: "call-1",
    });
    unsubscribe();
    auditPermissionDecision({
      harness: "claude",
      runtimeMode: "auto-accept-edits",
      decision: "requires_approval",
      source: "user",
      kind: "execute",
      title: "Run npm test",
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      harness: "claude",
      profile: "standard",
      runtimeMode: "auto-accept-edits",
      action: "write",
      decision: "allow",
      source: "auto",
      callId: "call-1",
    });
  });
});
