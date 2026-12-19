import { beforeEach, describe, expect, it, vi } from "vitest";

const storageMap = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storageMap.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storageMap.set(key, String(value));
  },
  removeItem: (key: string) => {
    storageMap.delete(key);
  },
  clear: () => {
    storageMap.clear();
  },
});
import type { Note } from "../../notes/notes";
import type { InboxItem } from "./githubTasks";
import {
  boardCardBranchName,
  buildKanbanBoard,
  deriveBoardColumn,
  isBoardEligibleNote,
  loadBoardTrackerSyncOptIn,
  loadInboxViewMode,
  noteBoardItemKey,
  saveBoardTrackerSyncOptIn,
  saveInboxViewMode,
  type BoardItemState,
} from "./kanbanBoard";

function sampleInboxItem(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    provider: "github",
    kind: "issue",
    repo: "acme/app",
    number: 42,
    title: "Fix login redirect loop",
    state: "open",
    author: "alice",
    updatedAt: "2026-12-07T10:00:00Z",
    url: "https://github.com/acme/app/issues/42",
    reason: "assign",
    projectPath: "/repo/app",
    labels: [{ name: "bug", color: "d73a4a" }],
    ...overrides,
  };
}

function sampleNote(overrides: Partial<Note> = {}): Note {
  return {
    id: "n-1",
    slug: "auth-cleanup",
    title: "Refactor auth middleware",
    body: "Simplify session verification",
    tags: ["kanban"],
    sourceCwd: "/repo/app",
    slugPending: false,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

describe("kanbanBoard", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("derives columns from live session status, PR state, and manual overrides", () => {
    const issue = sampleInboxItem();
    expect(deriveBoardColumn({ inboxItem: issue })).toBe("ready");

    const openPr = sampleInboxItem({ kind: "pr", number: 99, state: "open" });
    expect(deriveBoardColumn({ inboxItem: openPr })).toBe("needs_review");

    const closedIssue = sampleInboxItem({ state: "closed" });
    expect(deriveBoardColumn({ inboxItem: closedIssue })).toBe("done");

    // Running session overrides to agent_working
    expect(
      deriveBoardColumn({
        inboxItem: issue,
        boardState: {
          itemKey: "github:issue:acme/app:42",
          source: "github",
          boardColumn: "ready",
          updatedAt: 10,
        },
        linkedSession: { id: "s1", turnStatus: "running" },
      }),
    ).toBe("agent_working");

    // Linked session finished -> auto-moves from agent_working to needs_review
    expect(
      deriveBoardColumn({
        inboxItem: issue,
        boardState: {
          itemKey: "github:issue:acme/app:42",
          source: "github",
          boardColumn: "agent_working",
          sessionId: "s1",
          updatedAt: 10,
        },
        linkedSession: { id: "s1", turnStatus: "idle" },
      }),
    ).toBe("needs_review");

    // Explicit Done persists when session is idle
    expect(
      deriveBoardColumn({
        inboxItem: issue,
        boardState: {
          itemKey: "github:issue:acme/app:42",
          source: "github",
          boardColumn: "done",
          sessionId: "s1",
          updatedAt: 10,
        },
        linkedSession: { id: "s1", turnStatus: "idle" },
      }),
    ).toBe("done");
  });

  it("merges inbox items and tagged/persisted notes into 4 columns", () => {
    const taggedNote = sampleNote({ id: "n-tagged", tags: ["todo"] });
    const plainNote = sampleNote({
      id: "n-plain",
      tags: ["scratch"],
      title: "Scratchpad",
    });
    const persistedNote = sampleNote({
      id: "n-persisted",
      tags: [],
      title: "Pinned note",
    });

    const persistedKey = noteBoardItemKey("n-persisted");
    expect(isBoardEligibleNote(plainNote, new Set([persistedKey]))).toBe(false);
    expect(isBoardEligibleNote(persistedNote, new Set([persistedKey]))).toBe(
      true,
    );

    const boardStates: BoardItemState[] = [
      {
        itemKey: persistedKey,
        source: "note",
        boardColumn: "agent_working",
        sessionId: "s-note",
        worktreeCwd: "/repo/app/.worktrees/note",
        updatedAt: 5000,
      },
    ];

    const board = buildKanbanBoard({
      inboxItems: [
        sampleInboxItem({ number: 1, title: "Ready issue" }),
        sampleInboxItem({ number: 2, kind: "pr", title: "Open PR" }),
      ],
      notes: [taggedNote, plainNote, persistedNote],
      boardStates,
      liveSessions: [{ id: "s-note", turnStatus: "running" }],
    });

    expect(board.ready.map((c) => c.title)).toEqual([
      "Ready issue",
      "Refactor auth middleware",
    ]);
    expect(board.agent_working.map((c) => c.title)).toEqual(["Pinned note"]);
    expect(board.agent_working[0]?.worktreeCwd).toBe(
      "/repo/app/.worktrees/note",
    );
    expect(board.needs_review.map((c) => c.title)).toEqual(["Open PR"]);
    expect(board.done).toHaveLength(0);
  });

  it("persists view mode and keeps external trackers read-only by default", () => {
    expect(loadInboxViewMode()).toBe("list");
    saveInboxViewMode("board");
    expect(loadInboxViewMode()).toBe("board");

    expect(loadBoardTrackerSyncOptIn("github")).toBe(false);
    saveBoardTrackerSyncOptIn("github", true);
    expect(loadBoardTrackerSyncOptIn("github")).toBe(true);
  });

  it("generates clean git branch names for cards", () => {
    const branch = boardCardBranchName({
      itemKey: "github:issue:acme/app:42",
      kind: "inbox",
      source: "github",
      title: "Fix login redirect loop!",
      refLabel: "#42",
      tags: [],
      updatedAt: 0,
      column: "ready",
    });
    expect(branch).toBe("task/42-fix-login-redirect-loop");
  });
});
