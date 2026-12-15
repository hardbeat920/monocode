// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RaceGroup } from "../model/abRace";
import { RaceCompareBar } from "./RaceCompareBar";

const SAMPLE_GROUP: RaceGroup = {
  raceId: "race-1",
  tabId: "tab-1",
  baseCwd: "/repo",
  prompt: "Fix auth",
  createdAt: 1000,
  entries: [
    {
      sessionId: "s-1",
      harness: "claude",
      model: "claude-sonnet",
      worktreeCwd: "/repo/.worktrees/1",
      branch: "race/1-claude",
      status: "done",
      diffStats: { files: 3, additions: 42, deletions: 10 },
    },
    {
      sessionId: "s-2",
      harness: "codex",
      model: "gpt-5",
      worktreeCwd: "/repo/.worktrees/2",
      branch: "race/2-codex",
      status: "running",
      diffStats: { files: 1, additions: 5, deletions: 2 },
    },
  ],
};

describe("RaceCompareBar", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("displays candidate metrics and confirms winner selection", async () => {
    const onFocusSession = vi.fn();
    const onPickWinner = vi.fn();
    const onDismiss = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(RaceCompareBar, {
            group: SAMPLE_GROUP,
            focusedSessionId: "s-1",
            onFocusSession,
            onPickWinner,
            onDismiss,
          }),
        );
      });

      const bar = document.querySelector('[data-race-compare-bar="race-1"]');
      expect(bar?.textContent).toContain("3f · +42/-10");
      expect(bar?.textContent).toContain("Running");
      expect(bar?.textContent).toContain("Done");

      const pickButtons = [...document.querySelectorAll("button")].filter(
        (b) => b.textContent?.includes("Pick Winner"),
      );
      expect(pickButtons).toHaveLength(2);

      await act(async () => {
        pickButtons[0].click();
      });

      const confirmBtn = [...document.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Confirm",
      );
      expect(confirmBtn).toBeDefined();

      await act(async () => {
        confirmBtn?.click();
      });
      expect(onPickWinner).toHaveBeenCalledWith("race-1", "s-1", {
        forceDirty: false,
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it("opens merge modal trigger and supports undo merge control", async () => {
    const onFocusSession = vi.fn();
    const onPickWinner = vi.fn();
    const onOpenMerge = vi.fn();
    const onUndoMerge = vi.fn();
    const onDismiss = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    const mergedGroup: RaceGroup = {
      ...SAMPLE_GROUP,
      winnerSessionId: "s-1",
      mergeState: {
        winnerSessionId: "s-1",
        mode: "working_tree",
        appliedFiles: ["src/a.ts", "src/b.ts"],
        conflictedFiles: [],
        rollbackRef: "refs/pulsecode/race-rollback/race-1",
      },
    };

    try {
      await act(async () => {
        root.render(
          createElement(RaceCompareBar, {
            group: SAMPLE_GROUP,
            focusedSessionId: "s-1",
            onFocusSession,
            onPickWinner,
            onOpenMerge,
            onUndoMerge,
            onDismiss,
          }),
        );
      });

      const mergeButtons = [...document.querySelectorAll("button")].filter(
        (b) => b.textContent?.includes("Pick & Merge"),
      );
      expect(mergeButtons).toHaveLength(2);
      await act(async () => {
        mergeButtons[0].click();
      });
      expect(onOpenMerge).toHaveBeenCalledWith("race-1", "s-1");

      await act(async () => {
        root.render(
          createElement(RaceCompareBar, {
            group: mergedGroup,
            focusedSessionId: "s-1",
            onFocusSession,
            onPickWinner,
            onOpenMerge,
            onUndoMerge,
            onDismiss,
          }),
        );
      });

      const undoBtn = [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Undo Merge"),
      );
      expect(undoBtn).toBeDefined();
      await act(async () => {
        undoBtn?.click();
      });
      expect(onUndoMerge).toHaveBeenCalledWith("race-1");
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
