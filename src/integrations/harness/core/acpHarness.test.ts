import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  createAcpHarnessAdapter,
  createCustomCliHarnessAdapter,
} from "./acpHarness";
import {
  addCustomCli,
  getCustomClis,
  saveCustomClis,
  substituteArgsTemplate,
  testCustomCliBinary,
} from "../../../features/providers/model/customClis";
import { modelsFor } from "../../../features/sessions/model/models";
import { startHarnessBridge } from "./child";
import { isHarnessAvailable } from "./availability";
import { saveAgentPolicy } from "../../../features/settings/model/agentPolicy";

const { eventHandlers } = vi.hoisted(() => ({
  eventHandlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

const policyStorage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => policyStorage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    policyStorage.set(key, String(value));
  },
  removeItem: (key: string) => {
    policyStorage.delete(key);
  },
  clear: () => policyStorage.clear(),
  key: (index: number) => [...policyStorage.keys()][index] ?? null,
  get length() {
    return policyStorage.size;
  },
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (event: string, cb: (payload: { payload: unknown }) => void) => {
      eventHandlers.set(event, cb);
      return () => {
        eventHandlers.delete(event);
      };
    },
  ),
}));

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  saveCustomClis([]);
  saveAgentPolicy("aider", "full");
  saveAgentPolicy("custom", "full");
});

describe("customClis", () => {
  it("exposes enabled custom CLI models and updates availability", () => {
    expect(modelsFor("custom")).toEqual([]);
    expect(isHarnessAvailable("custom")).toBe(false);

    const added = addCustomCli({
      name: "My Agent",
      command: "my-agent",
      argsTemplate: "--acp",
      protocol: "acp",
      models: ["fast", "smart"],
      enabled: true,
    });

    expect(getCustomClis()).toHaveLength(1);
    expect(isHarnessAvailable("custom")).toBe(true);
    expect(modelsFor("custom")).toEqual([
      {
        id: `custom:${added.id}:fast`,
        harness: "custom",
        name: "fast",
        nativeId: "fast",
        provider: { id: added.id, name: "My Agent" },
      },
      {
        id: `custom:${added.id}:smart`,
        harness: "custom",
        name: "smart",
        nativeId: "smart",
        provider: { id: added.id, name: "My Agent" },
      },
    ]);
  });

  it("requires Full policy for a generic CLI that cannot request approvals", async () => {
    saveAgentPolicy("aider", "standard");
    const adapter = createAcpHarnessAdapter({
      id: "aider",
      command: "aider",
      acpArgs: ["--yes-always"],
      mode: "generic",
      genericArgsTemplate: "--yes-always --message {prompt}",
    });
    await expect(
      adapter.sendTurn({
        sessionId: "s-policy",
        cwd: "/repo",
        model: "aider:default",
        text: "fix bug",
        runtimeMode: "auto",
        onEvent: () => undefined,
      }),
    ).rejects.toThrow(/permission policy to Full/);
  });

  it("substitutes template tokens in custom args", () => {
    expect(
      substituteArgsTemplate('-p "{prompt}" --model {model} --dir "{cwd}"', {
        prompt: "hello world",
        model: "fast",
        cwd: "/my repo/path",
      }),
    ).toEqual([
      "-p",
      "hello world",
      "--model",
      "fast",
      "--dir",
      "/my repo/path",
    ]);
  });

  it("tests custom CLI binaries via harness_resolve_provider", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      path: "/usr/local/bin/my-agent",
    });
    const ok = await testCustomCliBinary("my-agent");
    expect(invoke).toHaveBeenCalledWith("harness_resolve_provider", {
      provider: "custom",
      command: "my-agent",
    });
    expect(ok).toEqual({ ok: true, path: "/usr/local/bin/my-agent" });
  });
});

describe("acpHarness", () => {
  it("streams generic CLI turns to completion", async () => {
    const release = startHarnessBridge();
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "harness_resolve_provider") return { path: "/usr/bin/aider" };
      if (cmd === "harness_spawn") {
        setTimeout(() => {
          eventHandlers.get("harness-stdout")?.({
            payload: { sessionId: "s-1", line: "Applied fix" },
          });
          eventHandlers.get("harness-exit")?.({
            payload: { sessionId: "s-1", code: 0, pid: 42 },
          });
        }, 10);
        return 42;
      }
      return undefined;
    });

    const adapter = createAcpHarnessAdapter({
      id: "aider",
      command: "aider",
      acpArgs: ["--yes-always"],
      mode: "generic",
      genericArgsTemplate: "--yes-always --message {prompt}",
    });

    const events: string[] = [];
    await adapter.sendTurn({
      sessionId: "s-1",
      cwd: "/repo",
      model: "aider:default",
      text: "fix bug",
      runtimeMode: "auto",
      onEvent: (event) => {
        if (event.type === "message.delta") events.push(`delta:${event.text}`);
        else events.push(event.type);
      },
    });

    expect(events).toEqual([
      "delta:Applied fix\n",
      "message.completed",
      "session.ended",
    ]);
    release();
  });

  it("throws a clear error when custom CLI adapter has no enabled CLIs", async () => {
    const adapter = createCustomCliHarnessAdapter();
    await expect(
      adapter.sendTurn({
        sessionId: "s-2",
        cwd: "/repo",
        model: "custom:default",
        text: "hi",
        runtimeMode: "auto",
        onEvent: () => undefined,
      }),
    ).rejects.toThrow("No enabled Custom CLI configured");
  });

  it("kills generic custom CLI children on cancelTurn and includes attachment paths", async () => {
    const release = startHarnessBridge();
    const added = addCustomCli({
      name: "My Generic",
      command: "my-generic",
      argsTemplate: "-p {prompt}",
      protocol: "generic",
      models: ["default"],
      enabled: true,
    });
    const invoked: string[] = [];
    let capturedArgs: unknown[] = [];

    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      invoked.push(cmd);
      if (cmd === "harness_resolve_provider")
        return { path: "/usr/bin/my-generic" };
      if (cmd === "harness_spawn") {
        capturedArgs = (args as { args: unknown[] }).args;
        return 77;
      }
      if (cmd === "harness_kill") {
        eventHandlers.get("harness-exit")?.({
          payload: { sessionId: "s-gen", code: null, pid: 77 },
        });
      }
      return undefined;
    });

    const adapter = createCustomCliHarnessAdapter();
    const turn = adapter.sendTurn({
      sessionId: "s-gen",
      cwd: "/repo",
      model: `custom:${added.id}:default`,
      text: "check file",
      attachments: [
        { name: "a.ts", path: "/repo/a.ts", mediaType: "text/plain" },
      ],
      runtimeMode: "auto",
      onEvent: () => undefined,
      onAccepted: () => {
        void adapter.cancelTurn("s-gen");
      },
    });

    await turn;
    expect(invoked).toContain("harness_kill");
    expect(capturedArgs).toEqual([
      "-p",
      "check file\n\n[Attached files: /repo/a.ts]",
    ]);
    release();
  });
});
