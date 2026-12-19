// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "../../notes/notes";
import type { InboxItem } from "../model/githubTasks";
import { KanbanBoardView } from "./KanbanBoardView";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

const SAMPLE_ITEMS: InboxItem[] = [
  {
    provider: "github",
    kind: "issue",
    repo: "acme/app",
    number: 12,
    title: "Add OAuth callback",
    state: "open",
    author: "alice",
    updatedAt: "2026-12-07T10:00:00Z",
    url: "https://github.com/acme/app/issues/12",
    reason: "assign",
    projectPath: "/repo/app",
    labels: [{ name: "auth", color: "0e8a16" }],
  },
  {
    provider: "github",
    kind: "pr",
    repo: "acme/app",
    number: 19,
    title: "Fix sidebar layout",
    state: "open",
    author: "bob",
    updatedAt: "2026-12-07T11:00:00Z",
    url: "https://github.com/acme/app/pull/19",
    reason: "review_requested",
    projectPath: "/repo/app",
    labels: [],
  },
];

const SAMPLE_NOTES: Note[] = [
  {
    id: "n-1",
    slug: "cleanup-css",
    title: "Cleanup unused CSS",
    body: "Audit globals",
    tags: ["kanban"],
    sourceCwd: "/repo/app",
    slugPending: false,
    createdAt: 100,
    updatedAt: 200,
  },
];

describe("KanbanBoardView", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("renders 4 columns, launches agents with worktree option, and moves cards", async () => {
    const onMoveColumn = vi.fn();
    const onStartAgent = vi.fn();
    const onInspectCard = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(KanbanBoardView, {
            inboxItems: SAMPLE_ITEMS,
            notes: SAMPLE_NOTES,
            boardStates: [],
            searchInput: "",
            onSearchChange: vi.fn(),
            onMoveColumn,
            onStartAgent,
            onInspectCard,
            viewModeToggle: createElement("button", { type: "button" }, "List"),
          }),
        );
      });

      const readyCol = document.querySelector('[data-board-column="ready"]');
      const reviewCol = document.querySelector(
        '[data-board-column="needs_review"]',
      );
      expect(readyCol?.textContent).toContain("Add OAuth callback");
      expect(readyCol?.textContent).toContain("Cleanup unused CSS");
      expect(reviewCol?.textContent).toContain("Fix sidebar layout");

      const startButtons = [...document.querySelectorAll("button")].filter(
        (btn) => btn.textContent?.includes("Start Agent"),
      );
      expect(startButtons.length).toBeGreaterThan(0);

      await act(async () => {
        startButtons[0].click();
      });
      expect(onStartAgent).toHaveBeenCalledTimes(1);
      expect(onStartAgent.mock.calls[0]?.[1]).toEqual({ useWorktree: true });

      const moveRightBtn = document.querySelector(
        'button[aria-label="Move Add OAuth callback right"]',
      ) as HTMLButtonElement | null;
      expect(moveRightBtn).not.toBeNull();
      await act(async () => {
        moveRightBtn?.click();
      });
      expect(onMoveColumn).toHaveBeenCalledTimes(1);
      expect(onMoveColumn.mock.calls[0]?.[1]).toBe("agent_working");
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
