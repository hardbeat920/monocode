// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: mocks.isTauri,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

import {
  cancelWorktreeSetupHook,
  dismissHookRun,
  getWorktreeHookState,
  prepareWorktreeWithHooks,
  resolvePendingWorktreeHookTrust,
  runWorktreeSetupHook,
  type WorktreeHookInspection,
} from "./worktreeHooks";

function sampleInspection(
  overrides: Partial<WorktreeHookInspection> = {},
): WorktreeHookInspection {
  return {
    repoRoot: "/repo",
    sha256: "abcdef1234567890",
    files: [".pulsecode/worktree.json"],
    copyFiles: [".env"],
    symlinkDirs: [],
    setupCommand: "npm ci",
    teardownCommand: null,
    trusted: true,
    ...overrides,
  };
}

describe("worktreeHooks", () => {
  beforeEach(() => {
    mocks.invoke.mockReset();
    mocks.isTauri.mockReturnValue(true);
    mocks.listen.mockClear();
    for (const run of getWorktreeHookState().runs) {
      dismissHookRun(run.runId);
    }
  });

  afterEach(() => {
    resolvePendingWorktreeHookTrust(false);
    for (const run of getWorktreeHookState().runs) {
      dismissHookRun(run.runId);
    }
  });

  it("skips hook checks when outside Tauri or on remote paths", async () => {
    mocks.isTauri.mockReturnValue(false);
    expect(
      await prepareWorktreeWithHooks("/repo", "/repo-worktrees/a", "mc/a"),
    ).toEqual({ status: "none" });
    expect(mocks.invoke).not.toHaveBeenCalled();

    mocks.isTauri.mockReturnValue(true);
    expect(
      await prepareWorktreeWithHooks(
        "remote://host/repo",
        "remote://host/repo-wt/a",
        "mc/a",
      ),
    ).toEqual({ status: "none" });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("skips untrusted hooks in non-interactive mode", async () => {
    mocks.invoke.mockResolvedValueOnce(sampleInspection({ trusted: false }));
    const res = await prepareWorktreeWithHooks(
      "/repo",
      "/repo-worktrees/a",
      "mc/a",
      { interactive: false },
    );
    expect(res).toEqual({ status: "skipped_untrusted" });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(getWorktreeHookState().pendingTrust).toBeNull();
  });

  it("prompts for trust interactively, records approval, and runs setup", async () => {
    const inspection = sampleInspection({ trusted: false });
    const runResult = {
      runId: "hook-1",
      copiedFiles: [".env"],
      linkedDirs: [],
      exitCode: 0,
      cancelled: false,
      logs: ["done"],
    };
    mocks.invoke
      .mockResolvedValueOnce(inspection)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(runResult);

    const promise = prepareWorktreeWithHooks(
      "/repo",
      "/repo-worktrees/a",
      "mc/a",
      { interactive: true },
    );

    await vi.waitFor(() => {
      expect(getWorktreeHookState().pendingTrust).not.toBeNull();
    });
    resolvePendingWorktreeHookTrust(true);

    const outcome = await promise;
    expect(outcome).toEqual({ status: "ran", result: runResult });
    expect(mocks.invoke).toHaveBeenNthCalledWith(1, "worktree_hooks_inspect", {
      cwd: "/repo",
    });
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, "worktree_hooks_trust", {
      cwd: "/repo",
      sha256: inspection.sha256,
    });
    expect(mocks.invoke).toHaveBeenNthCalledWith(
      3,
      "worktree_hooks_run_setup",
      expect.objectContaining({
        cwd: "/repo",
        worktreePath: "/repo-worktrees/a",
        branch: "mc/a",
      }),
    );
  });

  it("skips setup when user declines trust dialog", async () => {
    mocks.invoke.mockResolvedValueOnce(sampleInspection({ trusted: false }));
    const promise = prepareWorktreeWithHooks(
      "/repo",
      "/repo-worktrees/a",
      "mc/a",
      { interactive: true },
    );
    await vi.waitFor(() => {
      expect(getWorktreeHookState().pendingTrust).not.toBeNull();
    });
    resolvePendingWorktreeHookTrust(false);
    expect(await promise).toEqual({ status: "skipped_untrusted" });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("tracks active runs and supports cancelling a running setup hook", async () => {
    mocks.invoke.mockResolvedValueOnce({
      runId: "run-xyz",
      copiedFiles: [],
      linkedDirs: [],
      exitCode: null,
      cancelled: true,
      logs: [],
    });
    const res = await runWorktreeSetupHook(
      "/repo",
      "/repo-worktrees/a",
      "mc/a",
      "run-xyz",
    );
    expect(res.cancelled).toBe(true);
    expect(getWorktreeHookState().runs[0]?.status).toBe("cancelled");

    mocks.invoke.mockResolvedValueOnce(true);
    expect(await cancelWorktreeSetupHook("run-xyz")).toBe(true);
    expect(mocks.invoke).toHaveBeenLastCalledWith("worktree_hooks_cancel", {
      runId: "run-xyz",
    });
  });
});
