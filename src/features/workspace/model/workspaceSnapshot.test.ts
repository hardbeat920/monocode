import { describe, expect, it } from "vitest";
import { appendUser } from "../../../integrations/harness/core/apply";
import {
  CONTINUE_PROMPT,
  INTERRUPT_MESSAGE,
  canAutoContinue,
} from "../../sessions/model/inFlight";
import {
  leaf,
  leafIds,
  newAgentTab,
  newAppPreviewTab,
  newChangesTab,
  newCommitTab,
  newFileTab,
  newEditorWorkspaceTab,
  newReleaseNotesWorkspaceTab,
  newSessionChangesTab,
  newSubagentTab,
  newTab,
  newTerminalFile,
  splitPane,
} from "./layout";
import { createProjectTerminal } from "../../projects/model/projectTerminal";
import { newSession, type Session } from "../../sessions/model/session";
import {
  collectWorkspaceSnapshot,
  hydrateWorkspaceSnapshot,
  parseWorkspaceSnapshot,
} from "./workspaceSnapshot";

function chat(id: string, cwd: string): Session {
  const session = newSession("cursor", cwd);
  session.id = id;
  session.blocks = [{ id: "u1", role: "user", text: "hello" }];
  session.providerSessionId = "p1";
  return session;
}

describe("project return snapshots", () => {
  it("migrates saved host file tabs to shared remote paths", () => {
    const project = "remote://env/repo";
    const file = {
      ...newFileTab("/repo/src/index.ts", "/repo", false, undefined, project),
      remoteFile: {
        machineId: "machine",
        projectId: "project",
        relativePath: "src/index.ts",
      },
    };
    const tab = newEditorWorkspaceTab(file);
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      tab.id,
      project,
      new Map(),
    );
    const restored = parseWorkspaceSnapshot(snapshot);
    expect(restored?.tabs[0].editorPanes[0].files[0]).toMatchObject({
      path: "remote://env/repo/src/index.ts",
      cwd: project,
    });
    expect(restored?.tabs[0].editorPanes[0].files[0].remoteFile).toBeUndefined();
    const malformed = JSON.parse(JSON.stringify(snapshot));
    malformed.tabs[0].editorPanes[0].files[0].remoteFile = { machineId: 42 };
    expect(parseWorkspaceSnapshot(malformed)).toBeNull();
  });
  it("restores a host diff tab with its review state", () => {
    const project = "remote://env/repo";
    const file = {
      ...newFileTab("/repo/a.ts", "/repo", true, "staged", project),
      remoteFile: {
        machineId: "machine",
        projectId: "project",
        relativePath: "a.ts",
      },
    };
    const tab = newEditorWorkspaceTab(file);
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      tab.id,
      project,
      new Map(),
    );
    const restored = parseWorkspaceSnapshot(snapshot);
    expect(restored?.tabs[0].editorPanes[0].files[0]).toMatchObject({
      review: true,
      changeKind: "staged",
      path: "remote://env/repo/a.ts",
    });
  });
  function saved() {
    const sessions = [
      chat("a1", "/alpha"),
      chat("a2", "/alpha"),
      chat("b1", "/beta"),
      chat("b2", "/beta"),
    ];
    const tabs = sessions.map((session) => ({
      ...newTab(session.id),
      id: `tab-${session.id}`,
    }));
    return {
      ...collectWorkspaceSnapshot(tabs, sessions, "tab-b2", "/beta", new Map()),
      projectReturnTargets: [
        { projectPath: "/alpha", tabId: "a2" },
        { projectPath: "/beta", tabId: "b2" },
      ],
    };
  }

  it("collects and round-trips choices while rejecting stale references", () => {
    const sessions = [
      chat("a1", "/alpha"),
      chat("a2", "/alpha"),
      chat("b2", "/beta"),
    ];
    const tabs = sessions.map((session) => ({
      ...newTab(session.id),
      id: `tab-${session.id}`,
    }));
    const memory = new Map([
      ["/alpha", "a2"],
      ["/beta", "b2"],
      ["/gone", "missing"],
    ]);
    const snapshot = collectWorkspaceSnapshot(
      tabs,
      sessions,
      "tab-b2",
      "/beta",
      memory,
    );
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect([...(restored?.projectReturnMemory ?? [])]).toEqual([
      ["/alpha", "a2"],
      ["/beta", "b2"],
    ]);
    expect(memory.size).toBe(3);
  });

  it("restores both project choices, not just the active tab", () => {
    const restored = hydrateWorkspaceSnapshot(saved(), new Map());
    expect(restored?.projectReturnMemory?.get("/alpha")).toBe("a2");
    expect(restored?.projectReturnMemory?.get("/beta")).toBe("b2");
  });

  it("loads old snapshots and seeds only the active project", () => {
    const { projectReturnTargets: _targets, ...old } = saved();
    const restored = hydrateWorkspaceSnapshot(old, new Map());
    expect([...(restored?.projectReturnMemory ?? [])]).toEqual([
      ["/beta", "b2"],
    ]);
  });

  it("prunes invalid entries and uses the last valid duplicate", () => {
    const raw = saved();
    const parsed = parseWorkspaceSnapshot({
      ...raw,
      projectReturnTargets: [
        null,
        42,
        {},
        { projectPath: "/alpha", tabId: 12 },
        { projectPath: "/alpha/", tabId: "a1" },
        { projectPath: "/alpha", tabId: "a2" },
        { projectPath: "/gone", tabId: "missing" },
        { projectPath: "/beta", tabId: "a1" },
      ],
    });
    expect(parsed?.projectReturnTargets).toEqual([
      { projectPath: "/alpha", tabId: "a2" },
    ]);
  });

  it("lets the restored active tab override inconsistent saved preference", () => {
    const raw = saved();
    raw.projectReturnTargets[1].tabId = "tab-b1";
    expect(
      hydrateWorkspaceSnapshot(raw, new Map())?.projectReturnMemory?.get(
        "/beta",
      ),
    ).toBe("b2");
  });

  it.each([null, "broken", {}])(
    "ignores a malformed choice list: %j",
    (projectReturnTargets) => {
      const restored = hydrateWorkspaceSnapshot(
        { ...saved(), projectReturnTargets },
        new Map(),
      );
      expect(restored?.tabs).toHaveLength(4);
      expect([...(restored?.projectReturnMemory ?? [])]).toEqual([
        ["/beta", "b2"],
      ]);
    },
  );

  it("rechecks project membership against loaded sessions", () => {
    const restored = hydrateWorkspaceSnapshot(
      saved(),
      new Map([["a2", chat("a2", "/moved")]]),
    );
    expect(restored?.projectReturnMemory?.has("/alpha")).toBe(false);
    expect(restored?.projectReturnMemory?.get("/beta")).toBe("b2");
  });
});

describe("collectWorkspaceSnapshot", () => {
  it("stores tabs, stubs, and the focused tab — not transcripts", () => {
    const session = chat("s1", "/tmp/a");
    session.worktreeCwd = "/tmp/a-worktrees/feature";
    session.worktreeRemoved = true;
    session.blocks.push({ id: "a1", role: "assistant", text: "hi" });
    const file = newFileTab("/tmp/a/README.md", "/tmp/a");
    const tab = {
      ...newTab("s1"),
      id: "t1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [session],
      "t1",
      "/tmp/a",
      new Map(),
    );
    expect(snapshot.activeTabId).toBe("t1");
    expect(snapshot.tabs[0]?.editorPanes[0]?.files[0]?.path).toBe(
      "/tmp/a/README.md",
    );
    expect(snapshot.sessions).toEqual([
      expect.objectContaining({
        id: "s1",
        cwd: "/tmp/a",
        providerSessionId: "p1",
        worktreeCwd: "/tmp/a-worktrees/feature",
        worktreeRemoved: true,
      }),
    ]);
    expect("blocks" in snapshot.sessions[0]!).toBe(false);
    expect(snapshot.projectTerminals).toEqual([]);
  });

  it("round-trips a subagent tab in workspace snapshots", () => {
    const subagent = newSubagentTab("s1", "b1", "Security audit", "/tmp/a");
    const tab = {
      ...newTab("s1"),
      id: "t1",
      editorPanes: [{ id: "e1", files: [subagent], activeFileId: subagent.id }],
    };
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      "t1",
      "/tmp/a",
      new Map(),
    );
    const parsed = parseWorkspaceSnapshot(JSON.parse(JSON.stringify(snapshot)));
    expect(parsed?.tabs[0]?.editorPanes[0]?.files[0]).toMatchObject({
      subagent: {
        sessionId: "s1",
        blockId: "b1",
        title: "Security audit",
      },
    });
  });

  it("drops agent tabs, and the pane holding only them", () => {
    const file = newFileTab("/tmp/a/README.md", "/tmp/a");
    const agent = newAgentTab("Audit the UI", "/tmp/a", {
      sessionId: "worker",
      leadId: "s1",
      harness: "codex",
    });
    const mixed = newAgentTab("Audit the engine", "/tmp/a", {
      sessionId: "worker-2",
      leadId: "s1",
      harness: "codex",
    });
    const tab = {
      ...newTab("s1"),
      id: "t1",
      layout: splitPane(newTab("s1").layout, "s1", "right", "e1"),
      editorPanes: [
        { id: "e1", files: [agent], activeFileId: agent.id },
        { id: "e2", files: [file, mixed], activeFileId: mixed.id },
      ],
    };
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      "t1",
      "/tmp/a",
      new Map(),
    );
    const panes = snapshot.tabs[0]!.editorPanes;
    // The agent-only pane is gone along with its leaf; the mixed one keeps its
    // file and falls back to it as the active tab.
    expect(panes.map((pane) => pane.id)).toEqual(["e2"]);
    expect(panes[0]!.files.map((entry) => entry.path)).toEqual([
      "/tmp/a/README.md",
    ]);
    expect(panes[0]!.activeFileId).toBe(file.id);
    expect(leafIds(snapshot.tabs[0]!.layout)).toEqual(["s1"]);
  });

  it("round-trips a unified Changes tab", () => {
    const file = newChangesTab("/tmp/a", "/tmp/a/src/lib.rs", "staged");
    const tab = {
      ...newTab("s1"),
      id: "t1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      "t1",
      "/tmp/a",
      new Map(),
    );
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    const restored = workspace?.tabs[0]?.editorPanes[0]?.files[0];
    expect(restored?.changes).toBe(true);
    expect(restored?.review).toBe(true);
    expect(restored?.path).toBe("/tmp/a/src/lib.rs");
    expect(restored?.changeKind).toBe("staged");
  });

  it("round-trips a session-scoped Changes tab", () => {
    const file = newSessionChangesTab(
      "/tmp/a",
      "session-a",
      "/tmp/a/src/lib.rs",
    );
    const tab = {
      ...newTab("s1"),
      id: "t1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      "t1",
      "/tmp/a",
      new Map(),
    );
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map())?.tabs[0]
      ?.editorPanes[0]?.files[0];
    expect(restored?.sessionChanges).toEqual({ sessionId: "session-a" });
    expect(restored?.review).toBe(true);
    expect(restored?.path).toBe("/tmp/a/src/lib.rs");
  });

  it("preserves a worktree editor's execution directory and owning project", () => {
    const file = newFileTab(
      "/repo-worktrees/feature/readme.md",
      "/repo-worktrees/feature",
      false,
      undefined,
      "/repo",
    );
    const tab = {
      ...newTab("editor"),
      editorPanes: [{ id: "editor", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      tab.id,
      "/repo",
      new Map(),
    );
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map())?.tabs[0]
      ?.editorPanes[0]?.files[0];
    expect(restored).toMatchObject({
      cwd: "/repo-worktrees/feature",
      projectCwd: "/repo",
    });
  });

  it("round-trips a commit review tab", () => {
    const file = newCommitTab("/tmp/a", {
      sha: "abc1234deadbeef",
      shortSha: "abc1234",
      subject: "Fix the graph",
    });
    const tab = {
      ...newTab("s1"),
      id: "t1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      "t1",
      "/tmp/a",
      new Map(),
    );
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    const restored = workspace?.tabs[0]?.editorPanes[0]?.files[0];
    expect(restored?.commit).toEqual({
      sha: "abc1234deadbeef",
      shortSha: "abc1234",
      subject: "Fix the graph",
    });
  });

  it("round-trips a release-note descriptor", () => {
    const tab = newReleaseNotesWorkspaceTab({ version: "0.1.22" });
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      tab.id,
      "~",
      new Map(),
    );
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());

    expect(workspace?.tabs[0]?.editorPanes[0]?.files[0]?.releaseNotes).toEqual({
      version: "0.1.22",
    });
    expect(workspace?.sessions).toEqual([]);
  });

  it("stores the project terminal dock", () => {
    const term = newTerminalFile("/tmp/a", "zsh");
    const dock = createProjectTerminal("/tmp/a", term);
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [dock],
    );
    expect(snapshot.projectTerminals).toEqual([
      expect.objectContaining({
        projectPath: "/tmp/a",
        side: "bottom",
        open: true,
      }),
    ]);
    expect(snapshot.projectTerminals[0]?.pane.files[0]?.id).toBe(term.id);
  });

  it("stores the last dock side for new projects", () => {
    const term = newTerminalFile("/tmp/a", "zsh");
    const dock = createProjectTerminal("/tmp/a", term);
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [dock],
      "right",
    );
    expect(snapshot.lastDockSide).toBe("right");
    expect(
      collectWorkspaceSnapshot(
        [{ ...newTab("s1"), id: "t1" }],
        [],
        "t1",
        "/tmp/a",
        new Map(),
      ).lastDockSide,
    ).toBeUndefined();
  });
});

describe("parseWorkspaceSnapshot", () => {
  it("returns null for empty or invalid payloads", () => {
    expect(parseWorkspaceSnapshot(null)).toBeNull();
    expect(parseWorkspaceSnapshot({ tabs: [], activeTabId: "t1" })).toBeNull();
    expect(
      parseWorkspaceSnapshot({ tabs: [{}], activeTabId: "t1" }),
    ).toBeNull();
  });

  it("keeps a valid last dock side and drops an invalid one", () => {
    const term = newTerminalFile("/tmp/a", "zsh");
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [createProjectTerminal("/tmp/a", term)],
      "right",
    );
    const raw = JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>;
    expect(parseWorkspaceSnapshot(raw)?.lastDockSide).toBe("right");
    raw.lastDockSide = "diagonal";
    expect(parseWorkspaceSnapshot(raw)?.lastDockSide).toBeUndefined();
  });

  it("drops unknown fields and repairs a missing active tab", () => {
    const tab = { ...newTab("s1"), id: "t1" };
    const parsed = parseWorkspaceSnapshot({
      tabs: [{ ...tab, extra: true }],
      sessions: [
        {
          id: "s1",
          harness: "cursor",
          runtimeMode: "supervised",
          cwd: "/tmp/a",
        },
      ],
      activeTabId: "missing",
      projectCwd: "/tmp/a",
    });
    expect(parsed?.activeTabId).toBe("t1");
    expect(parsed?.tabs[0] && "extra" in parsed.tabs[0]).toBe(false);
  });

  it.each([
    { releaseNotes: { version: "" } },
    { releaseNotes: { version: 123 } },
    {
      releaseNotes: { version: "0.1.22" },
      plan: { sessionId: "s", blockId: "b", title: "Plan" },
    },
    { releaseNotes: { version: "0.1.22" }, review: true },
    { releaseNotes: { version: "0.1.22" }, changes: true },
    { releaseNotes: { version: "0.1.22" }, terminal: true },
    {
      releaseNotes: { version: "0.1.22" },
      commit: { sha: "abc", shortSha: "abc", subject: "x" },
    },
  ])("rejects a tab whose release pane is invalid: %j", (descriptor) => {
    const valid = { ...newTab("session-a"), id: "valid-tab" };
    const invalidPaneId = "invalid-release-pane";
    const invalid = {
      kind: "session",
      id: "invalid-tab",
      layout: leaf(invalidPaneId),
      focusedId: invalidPaneId,
      editorPanes: [
        {
          id: invalidPaneId,
          activeFileId: "release-file",
          files: [
            {
              id: "release-file",
              path: "release-notes:0.1.22",
              cwd: "~",
              ...descriptor,
            },
          ],
        },
      ],
      terminalPanes: [],
    };

    const parsed = parseWorkspaceSnapshot({
      tabs: [valid, invalid],
      sessions: [],
      activeTabId: "invalid-tab",
      projectCwd: "~",
    });
    expect(parsed?.tabs.map((tab) => tab.id)).toEqual(["valid-tab"]);

    const workspace = parsed && hydrateWorkspaceSnapshot(parsed, new Map());
    expect(
      workspace?.sessions.some((session) => session.id === invalidPaneId),
    ).toBe(false);
  });
});

describe("hydrateWorkspaceSnapshot", () => {
  it("reopens splits, file panes, and stored transcripts", () => {
    const left = chat("s1", "/tmp/a");
    const right = chat("s2", "/tmp/a");
    const file = newFileTab("/tmp/a/src/lib.rs", "/tmp/a");
    const tab = {
      ...newTab("s1"),
      id: "t1",
      layout: {
        type: "split" as const,
        id: "split1",
        dir: "right" as const,
        children: [leaf("s1"), leaf("e1")],
        sizes: [0.5, 0.5],
      },
      focusedId: "e1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [left, right],
      "t1",
      "/tmp/a",
      new Map(),
    );
    const loaded = new Map([
      [
        "s1",
        {
          ...left,
          blocks: [
            ...left.blocks,
            { id: "a1", role: "assistant" as const, text: "stored" },
          ],
        },
      ],
    ]);
    const workspace = hydrateWorkspaceSnapshot(snapshot, loaded);
    expect(workspace?.tabs).toHaveLength(1);
    expect(workspace?.tabs[0]?.layout).toEqual(tab.layout);
    expect(workspace?.tabs[0]?.editorPanes[0]?.files[0]?.path).toBe(
      "/tmp/a/src/lib.rs",
    );
    expect(
      workspace?.sessions.find((session) => session.id === "s1")?.blocks,
    ).toEqual(loaded.get("s1")?.blocks);
    expect(
      workspace?.sessions.find((session) => session.id === "s2")?.blocks,
    ).toEqual([]);
  });

  it("marks in-flight chats interrupted and adds a tab if they were parked", () => {
    const open = chat("s1", "/tmp/a");
    const parked = chat("s2", "/tmp/a");
    parked.busy = true;
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [open, parked],
      "t1",
      "/tmp/a",
      new Map(),
    );
    const workspace = hydrateWorkspaceSnapshot(
      snapshot,
      new Map([
        ["s1", open],
        ["s2", parked],
      ]),
      new Set(["s2"]),
    );
    expect(workspace?.tabs).toHaveLength(2);
    const resumed = workspace?.sessions.find((session) => session.id === "s2");
    expect(resumed?.busy).toBe(false);
    expect(
      resumed?.blocks.some((block) => block.text === INTERRUPT_MESSAGE),
    ).toBe(true);
  });

  it("continues a Codex snapshot with its saved model and settings before discovery", () => {
    const session: Session = {
      ...chat("s1", "/tmp/a"),
      harness: "codex",
      model: "codex:gpt-5.6-sol",
      modelSettings: { reasoningEffort: "high", serviceTier: "priority" },
    };
    const tab = newTab(session.id);
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [session],
      tab.id,
      session.cwd,
      new Map(),
    );
    const restored = hydrateWorkspaceSnapshot(
      snapshot,
      new Map(),
      new Set([session.id]),
    )?.sessions[0];
    expect(restored).toBeDefined();
    expect(restored?.model).toBe("codex:gpt-5.6-sol");
    expect(restored?.modelSettings).toEqual(session.modelSettings);
    expect(canAutoContinue(restored!)).toBe(true);
    const continued = appendUser(restored!, CONTINUE_PROMPT);
    expect(continued.blocks.at(-1)?.turnModel).toEqual({
      harness: "codex",
      id: "codex:gpt-5.6-sol",
      name: "GPT-5.6-Sol",
    });
  });

  it("keeps terminal-only tabs", () => {
    const term = newTerminalFile("/tmp/a");
    const tab = {
      kind: "session" as const,
      id: "t1",
      layout: leaf("p1"),
      focusedId: "p1",
      editorPanes: [],
      terminalPanes: [{ id: "p1", files: [term], activeFileId: term.id }],
    };
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      "t1",
      "/tmp/a",
      new Map(),
    );
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(workspace?.tabs[0]?.terminalPanes[0]?.files[0]?.terminal).toBe(true);
  });

  it("restores a project terminal dock", () => {
    const term = { ...newTerminalFile("/tmp/a"), foreground: "vite" };
    const dock = {
      ...createProjectTerminal("/tmp/a", term),
      side: "left" as const,
      size: 300,
      open: false,
    };
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [dock],
    );
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(workspace?.projectTerminals).toEqual([
      expect.objectContaining({
        projectPath: "/tmp/a",
        side: "left",
        size: 300,
        open: false,
      }),
    ]);
    expect(workspace?.projectTerminals?.[0]?.pane.files[0]?.terminal).toBe(
      true,
    );
    expect(
      workspace?.projectTerminals?.[0]?.pane.files[0]?.foreground,
    ).toBeUndefined();
  });

  it("restores the last dock side", () => {
    const term = newTerminalFile("/tmp/a", "zsh");
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [createProjectTerminal("/tmp/a", term)],
      "left",
    );
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(workspace?.lastDockSide).toBe("left");
  });
});

describe("worktree tab cleanup", () => {
  it("drops tabs the caller leaves out, with sessions only they showed", () => {
    const main = chat("main", "/repo");
    const feature = { ...chat("feature", "/repo"), worktreeCwd: "/trees/a" };
    const mainTab = { ...newTab("main"), id: "tab-main" };
    const featureTab = { ...newTab("feature"), id: "tab-feature" };
    const snapshot = collectWorkspaceSnapshot(
      [mainTab, featureTab],
      [main, feature],
      "tab-feature",
      "/repo",
      new Map(),
      [],
      undefined,
      (tab) => tab.id !== "tab-feature",
    );
    expect(snapshot.tabs.map((tab) => tab.id)).toEqual(["tab-main"]);
    expect(snapshot.sessions.map((stub) => stub.id)).toEqual(["main"]);
  });

  it("round-trips and validates appPreview workspace tabs", () => {
    const previewFile = newAppPreviewTab("http://localhost:4100/app", "/repo", {
      id: "prev-1",
      title: "Local App",
      worktreeCwd: "/repo/wt-a",
      device: "mobile",
      autoQa: true,
    });
    const tab = newEditorWorkspaceTab(previewFile);
    const snapshot = collectWorkspaceSnapshot(
      [tab],
      [],
      tab.id,
      "/repo",
      new Map(),
    );
    const restored = parseWorkspaceSnapshot(snapshot);
    expect(restored?.tabs[0].editorPanes[0].files[0]?.appPreview).toEqual({
      id: "prev-1",
      url: "http://localhost:4100/app",
      title: "Local App",
      worktreeCwd: "/repo/wt-a",
      device: "mobile",
      autoQa: true,
    });

    const malformed = JSON.parse(JSON.stringify(snapshot));
    malformed.tabs[0].editorPanes[0].files[0].appPreview.url = "javascript:alert(1)";
    expect(parseWorkspaceSnapshot(malformed)).toBeNull();
  });
});
