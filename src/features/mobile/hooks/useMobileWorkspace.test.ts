// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { newSession } from "../../sessions/model/session";
import { setWindowFocused } from "../../notifications/model/notifications";
import { useMobileWorkspace } from "./useMobileWorkspace";

const desktop = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  catalog: vi.fn(),
  usage: vi.fn(),
  transcribe: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: desktop.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: desktop.listen }));
vi.mock("../model/mobileWorkspace", () => ({
  APPROVAL_NOTIFICATION_TTL_MS: 5 * 60 * 1000,
  mobileCatalog: desktop.catalog,
  mobileProjectId: (path: string) => encodeURIComponent(path),
  mobileTranscribeVoice: desktop.transcribe,
}));
vi.mock("../model/mobileAccountUsage", () => ({
  mobileAccountUsage: desktop.usage,
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const catalog = (id: string) => ({
  projects: [],
  pulseAgents: [],
  sessions: [{ id }],
});

describe("new mobile session publication", () => {
  let root: ReturnType<typeof createRoot>;
  let request: (event: { payload: object }) => void;
  const command = vi.fn();
  const flush = () =>
    act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
  const send = (id = "request") =>
    request({
      payload: {
        id,
        commandId: "same-start",
        method: "session.start",
        params: { text: "Hello" },
      },
    });
  function Probe() {
    useMobileWorkspace({ sessions: [], command });
    return null;
  }
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    command.mockResolvedValue({ sessionId: "new" });
    desktop.catalog.mockResolvedValue(catalog("new"));
    desktop.invoke.mockImplementation(async (method: string) =>
      method === "mobile_status" ? { enabled: false } : undefined,
    );
    desktop.listen.mockImplementation(
      async (event: string, handler: typeof request) => {
        if (event === "monocode-mobile-request") request = handler;
        return () => {};
      },
    );
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it("routes account usage reads and refreshes to the shared desktop usage cache", async () => {
    desktop.usage.mockResolvedValue({ accounts: {} });
    act(() => root.render(createElement(Probe)));
    request({
      payload: {
        id: "usage",
        commandId: "refresh",
        method: "accounts.usage",
        params: { projectId: "p", provider: "codex", refresh: true },
      },
    });
    await flush();
    expect(desktop.usage).toHaveBeenCalledWith("codex", true);
    expect(command).not.toHaveBeenCalled();
    expect(desktop.invoke).toHaveBeenCalledWith("mobile_reply", {
      id: "usage",
      response: { ok: true, result: { accounts: {} } },
    });
  });

  it("makes a new session routable before returning its ID to the phone", async () => {
    const published = deferred<void>();
    desktop.invoke.mockImplementation(async (method: string) => {
      if (method === "mobile_status") return { enabled: false };
      if (method === "mobile_publish") return published.promise;
    });
    act(() => root.render(createElement(Probe)));
    send();
    await flush();
    expect(desktop.invoke).toHaveBeenCalledWith("mobile_publish", {
      catalog: catalog("new"),
    });
    expect(
      desktop.invoke.mock.calls.filter(([method]) => method === "mobile_reply"),
    ).toHaveLength(0);

    published.resolve();
    await flush();
    expect(desktop.invoke).toHaveBeenCalledWith("mobile_reply", {
      id: "request",
      response: { ok: true, result: { sessionId: "new" } },
    });
  });

  it("finishes an older catalog publication before publishing the created session", async () => {
    const older = deferred<object>();
    desktop.invoke.mockImplementation(async (method: string) =>
      method === "mobile_status" ? { enabled: true } : undefined,
    );
    desktop.catalog.mockReturnValueOnce(older.promise);
    act(() => root.render(createElement(Probe)));
    await flush();
    send();
    await flush();
    expect(desktop.catalog).toHaveBeenCalledTimes(1);
    expect(
      desktop.invoke.mock.calls.filter(([method]) => method === "mobile_reply"),
    ).toHaveLength(0);

    older.resolve(catalog("old"));
    await flush();
    const publications = desktop.invoke.mock.calls.filter(
      ([method]) => method === "mobile_publish",
    );
    expect(
      publications.map(([, params]) => params.catalog.sessions[0].id),
    ).toEqual(["old", "new"]);
    expect(desktop.invoke).toHaveBeenLastCalledWith("mobile_reply", {
      id: "request",
      response: { ok: true, result: { sessionId: "new" } },
    });
  });

  it("retries a failed publication without creating the session twice", async () => {
    let publications = 0;
    desktop.invoke.mockImplementation(async (method: string) => {
      if (method === "mobile_status") return { enabled: false };
      if (method === "mobile_publish" && ++publications === 1)
        throw new Error("Publish failed");
    });
    act(() => root.render(createElement(Probe)));
    send("first");
    await flush();
    expect(desktop.invoke).toHaveBeenCalledWith("mobile_reply", {
      id: "first",
      response: { ok: false, error: "Publish failed" },
    });
    send("retry");
    await flush();
    expect(command).toHaveBeenCalledTimes(1);
    expect(desktop.invoke).toHaveBeenCalledWith("mobile_reply", {
      id: "retry",
      response: { ok: true, result: { sessionId: "new" } },
    });
  });

  it("routes voice.transcribe RPCs and pushes approval notifications on transitions", async () => {
    desktop.transcribe.mockResolvedValue({ text: "fix the build" });
    desktop.invoke.mockImplementation(async (method: string) =>
      method === "mobile_status" ? { enabled: true } : undefined,
    );

    const { newSession } = await import("../../sessions/model/session");
    const { setWindowFocused } = await import("../../notifications/model/notifications");
    setWindowFocused(false);

    const initial = { ...newSession("/code/app"), id: "s-push", title: "Build API", busy: true };
    function NotifyProbe({ sessions }: { sessions: (typeof initial)[] }) {
      useMobileWorkspace({ sessions, activeSessionId: "s-push", command });
      return null;
    }

    act(() => root.render(createElement(NotifyProbe, { sessions: [initial] })));
    await flush();

    request({
      payload: {
        id: "v1",
        commandId: "v1",
        method: "voice.transcribe",
        params: { audioBase64: "YQ==", mimeType: "audio/mp4" },
      },
    });
    await flush();
    expect(desktop.transcribe).toHaveBeenCalledWith({
      audioBase64: "YQ==",
      mimeType: "audio/mp4",
    });
    expect(desktop.invoke).toHaveBeenCalledWith("mobile_reply", {
      id: "v1",
      response: { ok: true, result: { text: "fix the build" } },
    });

    const waiting = {
      ...initial,
      blocks: [
        {
          id: "tool-1",
          role: "tool" as const,
          text: "Run tests",
          tool: { title: "Run tests", kind: "execute" as const },
          approval: { requestId: 42 },
        },
      ],
    };
    act(() => root.render(createElement(NotifyProbe, { sessions: [waiting] })));
    await flush();
    expect(desktop.invoke).toHaveBeenCalledWith(
      "mobile_notify",
      expect.objectContaining({
        category: "agentInput",
        data: expect.objectContaining({
          sessionId: "s-push",
          conversationId: "s-push",
          requestId: 42,
          categoryId: "approval",
          taskId: "tool-1",
          command: "Run tests",
          expiresAt: expect.any(Number),
        }),
      }),
    );
    const approvalNotice = desktop.invoke.mock.calls.find(
      ([method]) => method === "mobile_notify",
    );
    expect(approvalNotice?.[1].data.expiresAt).toBeGreaterThanOrEqual(Date.now());
    expect(approvalNotice?.[1].data.expiresAt).toBeLessThanOrEqual(
      Date.now() + 5 * 60 * 1000,
    );
    setWindowFocused(true);
  });

  it("pushes each newly appeared approval with its own request id", async () => {
    desktop.invoke.mockImplementation(async (method: string) =>
      method === "mobile_status" ? { enabled: true } : undefined,
    );
    setWindowFocused(false);

    const initial = {
      ...newSession("/code/app"),
      id: "s-push",
      title: "Build API",
      busy: true,
    };
    function NotifyProbe({ sessions }: { sessions: (typeof initial)[] }) {
      useMobileWorkspace({ sessions, activeSessionId: "s-push", command });
      return null;
    }
    const approvalBlock = (requestId: number, title: string) => ({
      id: `tool-${requestId}`,
      role: "tool" as const,
      text: title,
      tool: { title, kind: "execute" as const },
      approval: { requestId },
    });
    const approvalNotices = () =>
      desktop.invoke.mock.calls
        .filter(([method]) => method === "mobile_notify")
        .map(([, params]) => params.data)
        .filter((data) => data.categoryId === "approval");

    act(() => root.render(createElement(NotifyProbe, { sessions: [initial] })));
    await flush();
    const both = {
      ...initial,
      blocks: [
        approvalBlock(41, "First run"),
        approvalBlock(42, "Second run"),
      ],
    };
    act(() => root.render(createElement(NotifyProbe, { sessions: [both] })));
    await flush();
    expect(approvalNotices().map((data) => data.requestId).sort()).toEqual([
      41, 42,
    ]);
    expect(
      approvalNotices().find((data) => data.requestId === 41),
    ).toMatchObject({ taskId: "tool-41", command: "First run" });
    expect(
      approvalNotices().find((data) => data.requestId === 42),
    ).toMatchObject({ taskId: "tool-42", command: "Second run" });

    const resolved = {
      ...both,
      blocks: [
        approvalBlock(41, "First run"),
        {
          ...approvalBlock(42, "Second run"),
          approval: { requestId: 42, decided: "allow" as const },
        },
      ],
    };
    act(() => root.render(createElement(NotifyProbe, { sessions: [resolved] })));
    await flush();
    expect(approvalNotices()).toHaveLength(2);

    const third = {
      ...resolved,
      blocks: [...resolved.blocks, approvalBlock(43, "Third run")],
    };
    act(() => root.render(createElement(NotifyProbe, { sessions: [third] })));
    await flush();
    expect(approvalNotices().map((data) => data.requestId).sort()).toEqual([
      41, 42, 43,
    ]);
    setWindowFocused(true);
  });
});
