import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
  type AgentModel,
} from "./models";
import {
  buildOptimizePrompt,
  collectPreservedTokens,
  extractOptimizableDraft,
  minimizeThinkingSettings,
  optimizeComposerPrompt,
  resolveOptimizerTargets,
  sanitizeOptimizedPrompt,
  summarizeRecentTurns,
} from "./promptOptimizer";
import {
  loadPromptOptimizerCustomTarget,
  loadPromptOptimizerEnabled,
  loadPromptOptimizerModelMode,
  savePromptOptimizerCustomTarget,
  savePromptOptimizerEnabled,
  savePromptOptimizerModelMode,
} from "./promptOptimizerPrefs";
import type { Block, HarnessId } from "./session";
import type { ProjectFile } from "../../../platform/tauri/fs";
import * as registry from "../../../integrations/harness/core/registry";
import * as availability from "../../../integrations/harness/core/availability";

function stubLocalStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
}

describe("promptOptimizerPrefs", () => {
  beforeEach(stubLocalStorage);
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("loads defaults and persists enabled, mode, and custom target", () => {
    expect(loadPromptOptimizerEnabled()).toBe(true);
    expect(loadPromptOptimizerModelMode()).toBe("smart");
    expect(loadPromptOptimizerCustomTarget()).toBeNull();

    savePromptOptimizerEnabled(false);
    expect(loadPromptOptimizerEnabled()).toBe(false);

    savePromptOptimizerModelMode("current");
    expect(loadPromptOptimizerModelMode()).toBe("current");

    savePromptOptimizerCustomTarget({
      harness: "claude",
      model: "claude:haiku-4.5",
    });
    expect(loadPromptOptimizerCustomTarget()).toEqual({
      harness: "claude",
      model: "claude:haiku-4.5",
    });
  });
});

describe("minimizeThinkingSettings", () => {
  afterEach(() => {
    resetHarnessModelOverlays();
  });

  it("dials advertised reasoning settings down to the lowest safe option", () => {
    const opencodeModel: AgentModel = {
      id: "opencode:deepseek-v4",
      harness: "opencode",
      name: "DeepSeek V4",
      nativeId: "tokenrouter/deepseek-v4",
      settings: [
        {
          id: "variant",
          label: "Thinking",
          kind: "select",
          value: "high",
          options: [
            { value: "none", label: "None" },
            { value: "low", label: "Low" },
            { value: "high", label: "High" },
          ],
        },
      ],
    };
    setHarnessModels("opencode", [opencodeModel]);

    expect(
      minimizeThinkingSettings("opencode", "opencode:deepseek-v4", {
        variant: "high",
        agent: "build",
      }),
    ).toEqual({ variant: "none", agent: "build" });
  });

  it("omits OpenCode variant instead of inventing an unsupported level", () => {
    const strictModel: AgentModel = {
      id: "opencode:strict",
      harness: "opencode",
      name: "Strict",
      nativeId: "provider/strict",
      settings: [
        {
          id: "variant",
          label: "Thinking",
          kind: "select",
          value: "high",
          options: [{ value: "high", label: "High" }],
        },
      ],
    };
    setHarnessModels("opencode", [strictModel]);

    expect(
      minimizeThinkingSettings("opencode", "opencode:strict", {
        variant: "high",
      }),
    ).toEqual({});
  });

  it("sets grok low effort and claude fast/no-thinking defaults", () => {
    expect(
      minimizeThinkingSettings("grok", "grok:grok-4.6", { effort: "xhigh" }),
    ).toEqual({ effort: "low" });
    expect(
      minimizeThinkingSettings("claude", "claude:opus-4.6", {
        thinking: "true",
        effort: "high",
      }),
    ).toEqual({ thinking: "false", fast: "true" });
  });
});

describe("resolveOptimizerTargets", () => {
  const allAvailable = () => true;
  const textCapable = (id: HarnessId) => id !== "fx" && id !== "antigravity";

  it("smart mode picks fast default first then falls back to current model and others", () => {
    const targets = resolveOptimizerTargets({
      sessionHarness: "claude",
      sessionModel: "claude:opus-4.6",
      sessionModelSettings: { thinking: "true" },
      mode: "smart",
      isAvailable: allAvailable,
      canRunTextPrompt: textCapable,
      pickFallbackHarness: () => "codex",
    });

    expect(targets[0]).toMatchObject({
      harness: "claude",
      model: undefined,
      label: "Fast default",
    });
    expect(targets[1]).toMatchObject({
      harness: "claude",
      model: "claude:opus-4.6",
      label: "Current model",
      modelSettings: { thinking: "false", fast: "true" },
    });
    expect(targets[2]?.harness).toBe("codex");
  });

  it("current mode prioritizes the session model with minimized thinking", () => {
    const targets = resolveOptimizerTargets({
      sessionHarness: "grok",
      sessionModel: "grok:grok-4.6",
      sessionModelSettings: { effort: "xhigh" },
      mode: "current",
      isAvailable: allAvailable,
      canRunTextPrompt: textCapable,
      pickFallbackHarness: () => "claude",
    });

    expect(targets[0]).toEqual({
      harness: "grok",
      model: "grok:grok-4.6",
      modelSettings: { effort: "low" },
      label: "Current model",
    });
    expect(targets[1]).toMatchObject({
      harness: "grok",
      model: undefined,
      label: "Fast fallback",
    });
  });

  it("custom mode prioritizes pinned target then falls back cleanly", () => {
    const targets = resolveOptimizerTargets({
      sessionHarness: "claude",
      sessionModel: "claude:sonnet-5",
      mode: "custom",
      customTarget: { harness: "codex", model: "codex:gpt-5.6-luna" },
      isAvailable: allAvailable,
      canRunTextPrompt: textCapable,
      pickFallbackHarness: () => "cursor",
    });

    expect(targets[0]).toMatchObject({
      harness: "codex",
      model: "codex:gpt-5.6-luna",
      label: "Pinned optimizer model",
    });
    expect(targets[1]).toMatchObject({
      harness: "claude",
      model: undefined,
      label: "Fast default",
    });
  });

  it("falls back to pickTextHarness when session harness cannot run text prompts", () => {
    const targets = resolveOptimizerTargets({
      sessionHarness: "fx",
      sessionModel: "fx:glm",
      mode: "smart",
      isAvailable: (id) => id === "claude" || id === "fx",
      canRunTextPrompt: textCapable,
      pickFallbackHarness: () => "claude",
    });

    expect(targets[0]?.harness).toBe("claude");
  });
});

describe("draft extraction, context & sanitization", () => {
  const skillNames = new Set(["plan", "operator", "orchestrator", "draft"]);

  it("preserves leading mode prefix and rejects empty or control commands", () => {
    expect(extractOptimizableDraft("/compact", skillNames).canOptimize).toBe(
      false,
    );
    expect(extractOptimizableDraft("/plan   ", skillNames).canOptimize).toBe(
      false,
    );
    expect(
      extractOptimizableDraft("/plan fix auth token expiry", skillNames),
    ).toEqual({
      leadingCommand: "/plan",
      body: "fix auth token expiry",
      canOptimize: true,
    });
  });

  it("collects and restores @mentions and strips fences/quotes", () => {
    const files: ProjectFile[] = [
      {
        path: "/repo/src/auth/token.ts",
        relative: "src/auth/token.ts",
        name: "token.ts",
        isDir: false,
      },
    ];
    const tokens = collectPreservedTokens("fix @token.ts expiry", files, [], []);
    expect(tokens).toEqual(["@token.ts"]);

    const sanitized = sanitizeOptimizedPrompt(
      '```markdown\n"Refresh expired auth tokens cleanly."\n```',
      {
        leadingCommand: "/plan",
        preservedTokens: tokens,
      },
    );
    expect(sanitized).toBe(
      "/plan Refresh expired auth tokens cleanly.\n\n@token.ts",
    );
  });

  it("builds a zero-I/O prompt with recent files, branch, matched files, and recent turns", () => {
    const blocks: Block[] = [
      { id: "u1", role: "user", text: "Check auth timeout" },
      {
        id: "t1",
        role: "tool",
        text: "edit",
        tool: {
          title: "Edit",
          kind: "edit",
          preview: { path: "/repo/src/auth/token.ts" },
        },
      },
      {
        id: "a1",
        role: "assistant",
        text: "Token expiry was hardcoded to 60s.",
      },
    ];
    const recentTurns = summarizeRecentTurns(blocks, "/repo");
    const files: ProjectFile[] = [
      {
        path: "/repo/src/auth/token.ts",
        relative: "src/auth/token.ts",
        name: "token.ts",
        isDir: false,
      },
      {
        path: "/repo/src/auth/session.ts",
        relative: "src/auth/session.ts",
        name: "session.ts",
        isDir: false,
      },
    ];
    const prompt = buildOptimizePrompt({
      body: "isko refresh token ke saath fix kro",
      cwd: "/repo",
      branch: "fix/auth",
      recentTurns,
      projectFiles: files,
      recentFiles: ["/repo/src/auth/session.ts"],
    });

    expect(prompt).toContain("Git branch: fix/auth");
    expect(prompt).toContain("src/auth/session.ts");
    expect(prompt).toContain("src/auth/token.ts");
    expect(prompt).toContain("Turn 1 User: Check auth timeout");
    expect(prompt).toContain("Draft Input\nisko refresh token ke saath fix kro");
  });
});

describe("optimizeComposerPrompt execution & fallback", () => {
  beforeEach(stubLocalStorage);
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("falls back to current session model when smart default fails", async () => {
    vi.spyOn(availability, "isHarnessAvailable").mockReturnValue(true);
    const spy = vi
      .spyOn(registry, "runHarnessTextPrompt")
      .mockRejectedValueOnce(new Error("Haiku rate limited"))
      .mockResolvedValueOnce(
        "Update auth refresh handling in @token.ts to renew before expiry.",
      );
    // Note: canRunHarnessTextPrompt inspects adapters; stub it via spyOn if unregistered.
    vi.spyOn(registry, "canRunHarnessTextPrompt").mockReturnValue(true);

    const result = await optimizeComposerPrompt({
      draft: "/plan @token.ts expire issue fix kro",
      skillNames: new Set(["plan"]),
      cwd: "/repo",
      harness: "claude",
      model: "claude:opus-4.6",
      modelSettings: { thinking: "true" },
      files: [
        {
          path: "/repo/src/auth/token.ts",
          relative: "src/auth/token.ts",
          name: "token.ts",
          isDir: false,
        },
      ],
    });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[0]?.[0]?.model).toBeUndefined();
    expect(spy.mock.calls[1]?.[0]?.model).toBe("claude:opus-4.6");
    expect(spy.mock.calls[1]?.[0]?.modelSettings).toEqual({
      thinking: "false",
      fast: "true",
    });
    expect(result.text).toBe(
      "/plan Update auth refresh handling in @token.ts to renew before expiry.",
    );
  });

  it("stops immediately when aborted without trying fallbacks", async () => {
    vi.spyOn(availability, "isHarnessAvailable").mockReturnValue(true);
    vi.spyOn(registry, "canRunHarnessTextPrompt").mockReturnValue(true);
    const controller = new AbortController();
    const spy = vi
      .spyOn(registry, "runHarnessTextPrompt")
      .mockImplementation(async () => {
        controller.abort();
        throw new Error("By-the-way request cancelled");
      });

    await expect(
      optimizeComposerPrompt({
        draft: "fix bug",
        skillNames: new Set(["plan"]),
        cwd: "/repo",
        harness: "claude",
        model: "claude:opus-4.6",
        signal: controller.signal,
      }),
    ).rejects.toThrow(/cancelled/i);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
