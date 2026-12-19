// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  let listener: ((event: { payload: unknown }) => void) | undefined;
  return {
    invoke: vi.fn(),
    isTauri: vi.fn(() => true),
    listen: vi.fn(async (_event: string, cb: (event: { payload: unknown }) => void) => {
      listener = cb;
      return () => {
        listener = undefined;
      };
    }),
    emitHookEvent: (payload: unknown) => {
      listener?.({ payload });
    },
    listWorktrees: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: mocks.isTauri,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

vi.mock("../model/worktrees", async (original) => ({
  ...(await original<typeof import("../model/worktrees")>()),
  listWorktrees: mocks.listWorktrees,
  checkWorktreeRemoval: vi.fn(),
}));

vi.mock("../hooks/useProjectBranches", () => ({
  useProjectBranchesState: vi.fn(() => ({
    branches: {
      current: "main",
      detached: false,
      branches: [{ name: "main", remote: null, current: true }],
    },
    settled: true,
  })),
}));

import {
  dismissHookRun,
  getWorktreeHookState,
  requestWorktreeHookTrust,
  resolvePendingWorktreeHookTrust,
  runWorktreeSetupHook,
  type WorktreeHookInspection,
} from "../model/worktreeHooks";
import { WorktreeHookTrustDialog } from "./WorktreeHookTrustDialog";
import { WorktreeHookStatusBanner } from "./WorktreeHookStatusBanner";
import { WorktreesPage } from "./WorktreesPage";

function sampleInspection(
  overrides: Partial<WorktreeHookInspection> = {},
): WorktreeHookInspection {
  return {
    repoRoot: "/repo",
    sha256: "deadbeef1234567890",
    files: [".pulsecode/worktree.json", ".pulsecode/setup.sh"],
    copyFiles: [".env", ".env.local"],
    symlinkDirs: ["node_modules/.cache"],
    setupCommand: "npm ci",
    teardownCommand: "echo bye",
    trusted: false,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function buttonByText(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent?.trim() === label,
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.invoke.mockReset();
  mocks.isTauri.mockReturnValue(true);
  mocks.listen.mockClear();
  mocks.listWorktrees.mockResolvedValue({
    worktrees: [
      {
        path: "/repo",
        branch: "main",
        head: "abc",
        isMain: true,
        locked: false,
        prunable: false,
        missing: false,
        dirty: false,
        unpushed: 0,
        sessionIds: [],
      },
    ],
    defaultRoot: "/repo-worktrees",
  });
});

afterEach(async () => {
  resolvePendingWorktreeHookTrust(false);
  for (const run of getWorktreeHookState().runs) {
    dismissHookRun(run.runId);
  }
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

it("renders trust modal details and resolves user approval or skip", async () => {
  await act(async () => {
    root.render(createElement(WorktreeHookTrustDialog));
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  let approvedPromise: Promise<boolean>;
  await act(async () => {
    approvedPromise = requestWorktreeHookTrust("/repo", sampleInspection());
  });
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Trust repository worktree hooks?");
  expect(dialog?.textContent).toContain(".pulsecode/worktree.json");
  expect(dialog?.textContent).toContain(".env, .env.local");
  expect(dialog?.textContent).toContain("node_modules/.cache");
  expect(dialog?.textContent).toContain("npm ci");
  expect(dialog?.textContent).toContain("echo bye");
  expect(dialog?.textContent).toContain("deadbeef1234");

  await act(async () => {
    buttonByText("Trust & Run Setup")?.click();
  });
  expect(await approvedPromise!).toBe(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  let skippedPromise: Promise<boolean>;
  await act(async () => {
    skippedPromise = requestWorktreeHookTrust("/repo", sampleInspection());
  });
  await act(async () => {
    buttonByText("Skip setup")?.click();
  });
  expect(await skippedPromise!).toBe(false);
});

it("streams live hook logs, toggles expansion, and cancels active runs", async () => {
  let resolveRun!: (value: unknown) => void;
  mocks.invoke.mockImplementation((cmd: string) => {
    if (cmd === "worktree_hooks_run_setup") {
      return new Promise((resolve) => {
        resolveRun = resolve;
      });
    }
    if (cmd === "worktree_hooks_cancel") {
      return Promise.resolve(true);
    }
    return Promise.resolve(null);
  });

  await act(async () => {
    root.render(createElement(WorktreeHookStatusBanner));
  });

  let runPromise!: Promise<unknown>;
  await act(async () => {
    runPromise = runWorktreeSetupHook(
      "/repo",
      "/repo-worktrees/feat",
      "mc/feat",
      "run-ui-1",
    );
    await Promise.resolve();
  });

  expect(document.body.textContent).toContain("Setting up worktree…");
  expect(document.body.textContent).toContain("mc/feat");

  await act(async () => {
    mocks.emitHookEvent({
      runId: "run-ui-1",
      worktreePath: "/repo-worktrees/feat",
      phase: "setup",
      kind: "log",
      line: "Installing packages...",
    });
  });

  expect(document.body.textContent).toContain("Installing packages...");
  await act(async () => {
    buttonByText("Show logs (1)")?.click();
  });
  expect(document.body.textContent).toContain("Hide logs");

  await act(async () => {
    buttonByText("Cancel")?.click();
  });
  expect(mocks.invoke).toHaveBeenCalledWith("worktree_hooks_cancel", {
    runId: "run-ui-1",
  });

  await act(async () => {
    resolveRun({
      runId: "run-ui-1",
      copiedFiles: [],
      linkedDirs: [],
      exitCode: null,
      cancelled: true,
      logs: ["Installing packages..."],
    });
    await runPromise;
  });
  expect(document.body.textContent).toContain("Worktree setup cancelled");
});

it("shows worktree hook trust status and supports trust/revoke in WorktreesPage", async () => {
  let trusted = false;
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "worktree_hooks_inspect") {
      return sampleInspection({ trusted });
    }
    if (cmd === "worktree_hooks_trust") {
      trusted = true;
      return null;
    }
    if (cmd === "worktree_hooks_revoke") {
      trusted = false;
      return null;
    }
    return null;
  });

  await act(async () => {
    root.render(
      createElement(WorktreesPage, {
        cwd: "/repo",
        onRemove: vi.fn(),
      }),
    );
  });

  expect(container.textContent).toContain("Worktree hooks (Untrusted)");
  await act(async () => {
    buttonByText("Trust hooks")?.click();
  });
  expect(mocks.invoke).toHaveBeenCalledWith("worktree_hooks_trust", {
    cwd: "/repo",
    sha256: "deadbeef1234567890",
  });
  expect(container.textContent).toContain("Worktree hooks (Trusted)");

  await act(async () => {
    buttonByText("Revoke trust")?.click();
  });
  expect(mocks.invoke).toHaveBeenCalledWith("worktree_hooks_revoke", {
    cwd: "/repo",
  });
  expect(container.textContent).toContain("Worktree hooks (Untrusted)");
});
