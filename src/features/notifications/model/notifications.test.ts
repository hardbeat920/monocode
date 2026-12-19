import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadNotificationsEnabled,
  NOTIFICATIONS_DEFAULT,
  notificationText,
  pendingInputNotifications,
  saveNotificationsEnabled,
  shouldNotify,
} from "./notifications";
import { newSession, type Session } from "../../sessions/model/session";

const KEY = "pulsecode.notifications";

describe("pendingInputNotifications", () => {
  it("detects a second approval without an intervening idle render", () => {
    const session = chat({
      blocks: [
        { id: "p1", role: "tool", text: "first", approval: { requestId: 1 } },
      ],
    });
    const before = pendingInputNotifications([session]);
    const next = {
      ...session,
      blocks: [
        ...session.blocks,
        {
          id: "p2",
          role: "tool" as const,
          text: "second",
          approval: { requestId: 2 },
        },
      ],
    };
    const after = pendingInputNotifications([next]);
    expect([...after.keys()].filter((key) => !before.has(key))).toHaveLength(1);
    // An ordinary transcript update must not repeat either notification.
    expect([
      ...pendingInputNotifications([{ ...next, title: "changed" }]).keys(),
    ]).toEqual([...after.keys()]);
    const resolved = {
      ...next,
      blocks: next.blocks.map((block) => ({
        ...block,
        approval: { ...block.approval!, decided: "allow" as const },
      })),
    };
    expect(pendingInputNotifications([resolved]).size).toBe(0);
  });

  it("keeps questions and approvals in different sessions distinct", () => {
    const first = chat({
      blocks: [
        { id: "p1", role: "tool", text: "approve", approval: { requestId: 1 } },
      ],
      pendingQuestions: [{ requestId: 1, questions: [] }],
    });
    const second = { ...first, id: "other" };
    expect(pendingInputNotifications([first, second]).size).toBe(4);
    expect(
      [
        ...pendingInputNotifications([
          { ...first, pendingQuestions: [{ requestId: 2, questions: [] }] },
        ]).keys(),
      ].filter((key) => !pendingInputNotifications([first]).has(key)),
    ).toHaveLength(1);
  });

  it("emits a key for every queued question and approval", () => {
    const session = chat({
      blocks: [
        { id: "p1", role: "tool", text: "approve", approval: { requestId: 1 } },
      ],
      pendingQuestions: [
        { requestId: 2, questions: [] },
        { requestId: 3, questions: [] },
      ],
    });
    const before = pendingInputNotifications([session]);
    expect(before.size).toBe(3);
    const added = [
      ...pendingInputNotifications([
        {
          ...session,
          pendingQuestions: [
            ...session.pendingQuestions!,
            { requestId: 4, questions: [] },
          ],
        },
      ]).keys(),
    ].filter((key) => !before.has(key));
    expect(added).toHaveLength(1);
    expect(added[0]).toContain("4");
  });
});

function chat(patch: Partial<Session> = {}): Session {
  const session = newSession("claude", "/tmp/a");
  session.title = "claude · Fix the sidebar";
  session.blocks = [{ id: "u1", role: "user", text: "hello" }];
  return { ...session, ...patch, blocks: patch.blocks ?? session.blocks };
}

describe("notifications setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => localStorage.removeItem(KEY));

  it("is off until the user opts in", () => {
    expect(NOTIFICATIONS_DEFAULT).toBe(false);
    expect(loadNotificationsEnabled()).toBe(false);
  });

  it("round-trips", () => {
    saveNotificationsEnabled(true);
    expect(loadNotificationsEnabled()).toBe(true);
    saveNotificationsEnabled(false);
    expect(loadNotificationsEnabled()).toBe(false);
  });
});

describe("shouldNotify", () => {
  it("stays quiet while the session is on screen in a focused window", () => {
    expect(
      shouldNotify({
        enabled: true,
        permission: "granted",
        windowFocused: true,
        sessionVisible: true,
      }),
    ).toBe(false);
  });

  it("fires for a session that is not on screen even when focused", () => {
    expect(
      shouldNotify({
        enabled: true,
        permission: "granted",
        windowFocused: true,
        sessionVisible: false,
      }),
    ).toBe(true);
  });

  it("respects the toggle and the OS decision", () => {
    expect(
      shouldNotify({
        enabled: false,
        permission: "granted",
        windowFocused: false,
        sessionVisible: true,
      }),
    ).toBe(false);
    expect(
      shouldNotify({
        enabled: true,
        permission: "denied",
        windowFocused: false,
        sessionVisible: true,
      }),
    ).toBe(false);
    expect(
      shouldNotify({
        enabled: true,
        permission: "unsupported",
        windowFocused: false,
        sessionVisible: true,
      }),
    ).toBe(false);
  });

  it("fires when unfocused and allowed, or still undecided", () => {
    expect(
      shouldNotify({
        enabled: true,
        permission: "granted",
        windowFocused: false,
        sessionVisible: true,
      }),
    ).toBe(true);
    expect(
      shouldNotify({
        enabled: true,
        permission: "prompt",
        windowFocused: false,
        sessionVisible: true,
      }),
    ).toBe(true);
  });
});

describe("notificationText", () => {
  it("leads with the app, then the session title, then the reply", () => {
    const session = chat({
      blocks: [
        { id: "u1", role: "user", text: "hello" },
        {
          id: "a1",
          role: "assistant",
          text: "\n\nDone. Sidebar\nfixed.\n\nDetails below.",
        },
      ],
    });
    expect(notificationText(session, "finished")).toEqual({
      title: "PulseCode",
      subtitle: "Fix the sidebar",
      body: "Done. Sidebar fixed.",
    });
  });

  it("falls back to a generic body without a reply", () => {
    expect(notificationText(chat(), "finished").body).toBe(
      "Claude Code finished",
    );
  });

  it("clips long bodies", () => {
    const session = chat({
      blocks: [{ id: "a1", role: "assistant", text: "x".repeat(400) }],
    });
    const body = notificationText(session, "finished").body;
    expect(body.length).toBe(240);
    expect(body.endsWith("…")).toBe(true);
  });

  it("names the pending approval", () => {
    const session = chat({
      blocks: [
        {
          id: "p1",
          role: "approval",
          text: "Run npm test",
          tool: { title: "Run npm test" },
          approval: { requestId: 1 },
        },
      ],
    });
    expect(notificationText(session, { kind: "approval", requestId: 1 })).toEqual({
      title: "PulseCode",
      subtitle: "Fix the sidebar",
      body: "Approve: Run npm test",
    });
  });

  it("names the requested question among queued questions", () => {
    const session = chat({
      pendingQuestions: [
        {
          requestId: 1,
          title: "First question",
          questions: [
            {
              id: "q1",
              prompt: "Which editor?",
              multiSelect: false,
              allowCustom: false,
              options: [],
            },
          ],
        },
        {
          requestId: 2,
          questions: [
            {
              id: "q2",
              prompt: "Which database?",
              multiSelect: false,
              allowCustom: false,
              options: [],
            },
          ],
        },
      ],
    });
    expect(notificationText(session, { kind: "question", requestId: 2 })).toEqual({
      title: "PulseCode",
      subtitle: "Fix the sidebar",
      body: "Which database?",
    });
  });
});

function mockLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
    },
  });
}
