import { describe, expect, it, vi } from "vitest";
import { handleAgentApp, type AgentAppHost } from "./agentApp";
import type { Session } from "../../sessions/model/session";

const source = {
  id: "s1",
  cwd: "C:/repo",
  title: "Chat",
  harness: "codex",
  model: "codex:gpt",
} as unknown as Session;

function host(overrides: Partial<AgentAppHost> = {}): AgentAppHost {
  return {
    isPulseAgent: () => false,
    agentFiles: async () => ({}) as never,
    readAgentFile: async () => ({ text: null, hash: "" }),
    writeAgentFile: async () => "",
    reminders: {
      list: vi.fn(async () => [
        { sessionId: "s1", dueAt: 2_000, firedAt: null, title: "Chat", harness: "codex", cwd: "C:/repo" },
        { sessionId: "s2", dueAt: 1_000, firedAt: 7, title: "Other", harness: "claude", cwd: "C:/repo" },
      ]),
      set: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    },
    confirm: vi.fn(async () => true),
    ...overrides,
  } as unknown as AgentAppHost;
}

describe("reminders app actions", () => {
  it("lists reminders in due order", async () => {
    const result = await handleAgentApp(source, "r1", "reminders.list", {}, host());
    expect((result as { reminders: { sessionId: string }[] }).reminders.map((r) => r.sessionId))
      .toEqual(["s2", "s1"]);
  });

  it("sets on the calling session and rejects another session", async () => {
    const h = host();
    await handleAgentApp(source, "r2", "reminders.set", { dueAt: "2999-01-01T00:00:00Z" }, h);
    expect(h.reminders!.set).toHaveBeenCalledWith(["s1"], Date.parse("2999-01-01T00:00:00Z"));
    await expect(
      handleAgentApp(source, "r3", "reminders.set", { sessionId: "s2", dueAt: "2999-01-01T00:00:00Z" }, h),
    ).rejects.toThrow(/conversation you are in/);
  });

  it("rejects past and malformed due times", async () => {
    const h = host();
    await expect(
      handleAgentApp(source, "r4", "reminders.set", { dueAt: "2000-01-01T00:00:00Z" }, h),
    ).rejects.toThrow(/future/);
    await expect(
      handleAgentApp(source, "r5", "reminders.set", { dueAt: "tomorrow" }, h),
    ).rejects.toThrow(/ISO-8601/);
  });

  it("clears own reminders without a dialog", async () => {
    const h = host();
    await handleAgentApp(source, "r6", "reminders.clear", { sessionId: "s1", expectedDueAt: 2_000 }, h);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.reminders!.clear).toHaveBeenCalledWith(["s1"], 2_000);
  });

  it("asks before clearing another chat's reminder and honors a decline", async () => {
    const h = host({ confirm: vi.fn(async () => false) });
    await expect(
      handleAgentApp(source, "r7", "reminders.clear", { sessionId: "s2" }, h),
    ).rejects.toThrow(/declined/);
    expect(h.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Remove reminder?" }),
    );
    expect(h.reminders!.clear).not.toHaveBeenCalled();
  });

  it("clears other-chat reminders after approval", async () => {
    const h = host({ confirm: vi.fn(async () => true) });
    await handleAgentApp(source, "r8", "reminders.clear", { sessionId: "s2" }, h);
    expect(h.reminders!.clear).toHaveBeenCalledWith(["s2"], undefined);
  });

  it("rejects an empty session list", async () => {
    const h = host();
    await expect(
      handleAgentApp(source, "r9", "reminders.clear", { sessionIds: [] }, h),
    ).rejects.toThrow(/at least one session/);
    expect(h.reminders!.clear).not.toHaveBeenCalled();
  });

  it("rejects a non-finite expected due time", async () => {
    const h = host();
    await expect(
      handleAgentApp(
        source,
        "r10",
        "reminders.clear",
        { sessionId: "s1", expectedDueAt: Number.NaN },
        h,
      ),
    ).rejects.toThrow(/number of milliseconds/);
    expect(h.reminders!.clear).not.toHaveBeenCalled();
  });
});
