// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RaceGroup } from "../model/abRace";
import { RaceMergeModal } from "./RaceMergeModal";

const GROUP: RaceGroup = {
  raceId: "race-modal-1",
  tabId: "tab-1",
  baseCwd: "/repo",
  baseSha: "base123",
  prompt: "Improve auth middleware",
  createdAt: 1000,
  entries: [
    {
      sessionId: "s-1",
      harness: "claude",
      model: "claude-sonnet",
      worktreeCwd: "/repo/.worktrees/1",
      branch: "race/1-claude",
      status: "done",
      diffStats: { files: 1, additions: 12, deletions: 2 },
      changedFiles: [
        {
          relative: "src/auth.ts",
          status: "modified",
          additions: 12,
          deletions: 2,
          binary: false,
        },
      ],
    },
    {
      sessionId: "s-2",
      harness: "codex",
      model: "gpt-5",
      worktreeCwd: "/repo/.worktrees/2",
      branch: "race/2-codex",
      status: "done",
      diffStats: { files: 1, additions: 8, deletions: 0 },
      changedFiles: [
        {
          relative: "tests/auth.test.ts",
          status: "added",
          additions: 8,
          deletions: 0,
          binary: false,
        },
      ],
    },
  ],
};

describe("RaceMergeModal", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("runs preflight preview, allows multi-candidate file override, and applies merge", async () => {
    const onClose = vi.fn();
    const onApplyMerge = vi.fn(async () => {});
    const onPickWithoutMerge = vi.fn();
    const previewMergeFn = vi.fn(async () => ({
      cleanFiles: ["src/auth.ts"],
      conflictedFiles: [],
      unchangedCount: 0,
    }));
    const loadFileDiffFn = vi.fn(async () => ({
      path: "/repo/.worktrees/1/src/auth.ts",
      relative: "src/auth.ts",
      status: "modified",
      original: "const a = 1;\n",
      current: "const a = 2;\n",
      binary: false,
      tooLarge: false,
    }));

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(RaceMergeModal, {
            group: GROUP,
            initialWinnerSessionId: "s-1",
            onClose,
            onApplyMerge,
            onPickWithoutMerge,
            previewMergeFn,
            loadFileDiffFn,
          }),
        );
      });

      await act(async () => {
        await Promise.resolve();
      });

      expect(previewMergeFn).toHaveBeenCalled();
      expect(
        document.querySelector("[data-race-preview-clean]")?.textContent,
      ).toContain("Clean merge ready");

      const combineToggle = [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Combine files from other candidates"),
      );
      expect(combineToggle).toBeDefined();
      await act(async () => {
        combineToggle?.click();
      });

      const overrideCheckbox = [
        ...document.querySelectorAll("input[type='checkbox']"),
      ].find((el) =>
        el.parentElement?.textContent?.includes("tests/auth.test.ts"),
      ) as HTMLInputElement | undefined;
      expect(overrideCheckbox).toBeDefined();
      await act(async () => {
        overrideCheckbox?.click();
      });

      const applyBtn = [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Apply Winner"),
      );
      expect(applyBtn).toBeDefined();
      await act(async () => {
        applyBtn?.click();
      });

      expect(onApplyMerge).toHaveBeenCalledWith(
        expect.objectContaining({
          winnerSessionId: "s-1",
          mode: "working_tree",
          pruneLosers: true,
          pruneWinner: false,
          overrides: [
            {
              relative: "tests/auth.test.ts",
              worktreeCwd: "/repo/.worktrees/2",
              label: "Codex · gpt-5",
            },
          ],
        }),
      );
      expect(onClose).toHaveBeenCalled();
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it("prompts AI conflict resolution when preflight reports conflicts", async () => {
    const previewMergeFn = vi.fn(async () => ({
      cleanFiles: [],
      conflictedFiles: [
        {
          relative: "src/auth.ts",
          kind: "content",
          sourceLabel: "Claude · claude-sonnet",
          conflictCount: 1,
          oursPreview: "ours",
          basePreview: "base",
          theirsPreview: "theirs",
        },
      ],
      unchangedCount: 0,
    }));
    const loadFileDiffFn = vi.fn(async () => ({
      path: "/repo/.worktrees/1/src/auth.ts",
      relative: "src/auth.ts",
      status: "modified",
      original: "a",
      current: "b",
      binary: false,
      tooLarge: false,
    }));

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(RaceMergeModal, {
            group: GROUP,
            onClose: vi.fn(),
            onApplyMerge: vi.fn(async () => {}),
            onPickWithoutMerge: vi.fn(),
            previewMergeFn,
            loadFileDiffFn,
          }),
        );
      });

      await act(async () => {
        await Promise.resolve();
      });

      expect(
        document.querySelector("[data-race-preview-conflicts]")?.textContent,
      ).toContain("AI Merge Assistant will launch");

      const applyConflictBtn = [...document.querySelectorAll("button")].find(
        (b) => b.textContent?.includes("Apply & Resolve Conflicts with AI"),
      );
      expect(applyConflictBtn).toBeDefined();
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
