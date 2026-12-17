// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runHarnessTextPromptMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: {
      current: "feat/optimizer",
      detached: false,
      branches: [{ name: "feat/optimizer", remote: null, current: true }],
    },
    settled: true,
  }),
}));
vi.mock("../../../integrations/harness/core/availability", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../integrations/harness/core/availability")>();
  return {
    ...original,
    isHarnessAvailable: () => true,
  };
});
vi.mock("../../../integrations/harness/core/registry", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../integrations/harness/core/registry")>();
  return {
    ...original,
    canRunHarnessTextPrompt: () => true,
    runHarnessTextPrompt: (input: unknown) => runHarnessTextPromptMock(input),
  };
});

import { Composer } from "./Composer";
import { savePromptOptimizerEnabled } from "../model/promptOptimizerPrefs";

describe("Composer prompt optimizer", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    runHarnessTextPromptMock.mockReset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function renderComposer(
    overrides: Partial<Parameters<typeof Composer>[0]> = {},
  ) {
    await act(async () =>
      root.render(
        createElement(Composer, {
          focused: true,
          harness: "claude",
          model: "claude:opus-4.6",
          runtimeMode: "supervised",
          executionCwd: "/repo",
          hideProjectPicker: true,
          hideBranchPicker: true,
          onFocus: vi.fn(),
          onCwdChange: vi.fn(),
          onModelChange: vi.fn(),
          onRuntimeModeChange: vi.fn(),
          onSubmit: vi.fn(),
          ...overrides,
        }),
      ),
    );
  }

  it("hides optimize button on remote sessions, compact composers, or when disabled", async () => {
    await renderComposer({ remoteSession: true });
    expect(
      container.querySelector('[aria-label="Optimize your input"]'),
    ).toBeNull();

    await renderComposer({ remoteSession: false, compact: true });
    expect(
      container.querySelector('[aria-label="Optimize your input"]'),
    ).toBeNull();

    savePromptOptimizerEnabled(false);
    await renderComposer({ remoteSession: false, compact: false });
    expect(
      container.querySelector('[aria-label="Optimize your input"]'),
    ).toBeNull();
  });

  it("optimizes draft in-place and restores original draft via the Undo button", async () => {
    runHarnessTextPromptMock.mockResolvedValueOnce(
      "Refactor token refresh timing so sessions renew proactively.",
    );
    await renderComposer();

    const textarea = container.querySelector("textarea")!;
    await act(async () => {
      textarea.value = "/plan token refresh timing fix kro";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const optimizeBtn = container.querySelector<HTMLButtonElement>(
      '[aria-label="Optimize your input"]',
    )!;
    expect(optimizeBtn.disabled).toBe(false);

    await act(async () => {
      optimizeBtn.click();
    });

    expect(textarea.value).toBe(
      "/plan Refactor token refresh timing so sessions renew proactively.",
    );

    const undoBtn = container.querySelector<HTMLButtonElement>(
      '[aria-label="Undo prompt optimization"]',
    )!;
    expect(undoBtn).not.toBeNull();

    await act(async () => {
      undoBtn.click();
    });

    expect(textarea.value).toBe("/plan token refresh timing fix kro");
    expect(
      container.querySelector('[aria-label="Undo prompt optimization"]'),
    ).toBeNull();
  });

  it("runs current session model on Alt+click and ignores stale output if edited mid-flight", async () => {
    let resolveFirst!: (value: string) => void;
    runHarnessTextPromptMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    await renderComposer();
    const textarea = container.querySelector("textarea")!;
    await act(async () => {
      textarea.value = "optimize me";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const optimizeBtn = container.querySelector<HTMLButtonElement>(
      '[aria-label="Optimize your input"]',
    )!;
    await act(async () => {
      optimizeBtn.dispatchEvent(
        new MouseEvent("click", { bubbles: true, altKey: true }),
      );
    });

    expect(runHarnessTextPromptMock).toHaveBeenCalledTimes(1);
    expect(runHarnessTextPromptMock.mock.calls[0]?.[0]?.model).toBe(
      "claude:opus-4.6",
    );

    // User edits draft mid-flight -> cancels / invalidates stale rewrite.
    await act(async () => {
      textarea.value = "actually never mind";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      resolveFirst("Stale rewrite");
    });

    expect(textarea.value).toBe("actually never mind");
  });
});
