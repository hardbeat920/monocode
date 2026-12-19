import { describe, expect, it } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import { leaf, newTab } from "../../workspace/model/layout";
import { attentionTabsById, buildAttentionQueue } from "./attentionQueue";

function sessionWith(overrides: Partial<Session>): Session {
  return {
    ...newSession("claude", "/repo/monocode"),
    ...overrides,
  };
}

describe("buildAttentionQueue", () => {
  it("orders approvals > questions > ci failures > unread completed turns", () => {
    const approvalSession = sessionWith({
      id: "s-approval",
      title: "Fix auth",
      blocks: [
        {
          id: "b1",
          role: "assistant",
          text: "",
          startedAt: 100,
          tool: { title: "Run tests" },
          approval: { requestId: 7 },
        },
      ],
    });
    const questionSession = sessionWith({
      id: "s-question",
      title: "Choose DB",
      pendingQuestions: [
        {
          requestId: 9,
          title: "Select migration mode",
          questions: [],
        },
      ],
      blocks: [{ id: "q1", role: "assistant", text: "?", startedAt: 200 }],
    });
    const unreadSession = sessionWith({
      id: "s-unread",
      title: "Refactor utils",
      blocks: [{ id: "u1", role: "assistant", text: "Done", startedAt: 500 }],
    });
    const decidedSession = sessionWith({
      id: "s-decided",
      title: "Already approved",
      blocks: [
        {
          id: "d1",
          role: "assistant",
          text: "",
          startedAt: 600,
          tool: { title: "Lint" },
          approval: { requestId: 12, decided: "allow" },
        },
      ],
    });

    const tabs = [
      { ...newTab(approvalSession.id), id: "tab-approval", layout: leaf(approvalSession.id) },
      { ...newTab(questionSession.id), id: "tab-question", layout: leaf(questionSession.id) },
    ];

    const queue = buildAttentionQueue({
      sessions: [unreadSession, questionSession, decidedSession, approvalSession],
      tabs,
      unseenFinishedIds: new Set(["s-unread", "s-approval"]),
      failedPrChecks: [
        {
          key: "acme/app#42",
          cwd: "/repo/monocode",
          repo: "acme/app",
          number: 42,
          headOid: "abc",
          failedChecks: ["test-unit", "clippy"],
          updatedAt: 300,
        },
      ],
    });

    expect(queue.map((item) => item.priority)).toEqual([
      "awaiting_approval",
      "awaiting_question",
      "ci_failed",
      "completed_unread",
    ]);
    expect(queue[0].target).toEqual({
      kind: "session",
      sessionId: "s-approval",
      tabId: "tab-approval",
      projectCwd: "/repo/monocode",
    });
    // Sessions with an active approval/question are not duplicated in completed_unread.
    expect(queue.some((item) => item.id === "unread:s-approval")).toBe(false);
    // Decided approvals do not enter the queue.
    expect(queue.some((item) => item.id.includes("s-decided"))).toBe(false);

    const byTab = attentionTabsById(queue);
    expect(byTab.get("tab-approval")).toBe("approval");
    expect(byTab.get("tab-question")).toBe("question");
  });

  it("emits one item per pending approval and queued question", () => {
    const session = sessionWith({
      id: "s-multi",
      blocks: [
        {
          id: "a1",
          role: "assistant",
          text: "",
          startedAt: 100,
          tool: { title: "First run" },
          approval: { requestId: 1 },
        },
        {
          id: "a2",
          role: "assistant",
          text: "",
          startedAt: 200,
          tool: { title: "Second run" },
          approval: { requestId: 2 },
        },
      ],
      pendingQuestions: [
        { requestId: 10, title: "First question", questions: [] },
        { requestId: 11, title: "Second question", questions: [] },
      ],
    });
    const queue = buildAttentionQueue({
      sessions: [session],
      tabs: [],
      unseenFinishedIds: new Set(["s-multi"]),
      failedPrChecks: [],
    });
    expect(queue.map((item) => item.id).sort()).toEqual([
      "approval:s-multi:1",
      "approval:s-multi:2",
      "question:s-multi:10",
      "question:s-multi:11",
    ]);
    expect(queue.some((item) => item.id === "unread:s-multi")).toBe(false);
  });

  it("clears items when approvals decide, questions answer, and unread sessions are viewed", () => {
    const s = sessionWith({
      id: "s1",
      blocks: [
        {
          id: "b1",
          role: "assistant",
          text: "",
          approval: { requestId: 1, decided: "allow" },
        },
      ],
    });
    const queue = buildAttentionQueue({
      sessions: [s],
      tabs: [],
      unseenFinishedIds: new Set(),
      failedPrChecks: [],
    });
    expect(queue).toEqual([]);
  });
});
