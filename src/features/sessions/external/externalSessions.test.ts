import { beforeEach, describe, expect, it, vi } from "vitest";
import { HARNESSES } from "../model/session";

const { invokeMock, bindMock, listAcpMock, replayAcpMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  bindMock: vi.fn(),
  listAcpMock: vi.fn(async () => []),
  replayAcpMock: vi.fn(async () => null),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

vi.mock("../../../integrations/harness", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../integrations/harness")>();
  return {
    ...actual,
    bindHarnessSession: bindMock,
    listAcpExternalSessions: listAcpMock,
    replayAcpExternalSession: replayAcpMock,
  };
});

import {
  buildImportedSession,
  externalMessagesToBlocks,
  findExistingPulseCodeSession,
  harnessExternalCapability,
  importExternalSession,
  importManualExternalSession,
  mergeExternalSessions,
  nativeResumeCommand,
} from "./externalSessions";

describe("externalSessions", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    bindMock.mockReset();
    listAcpMock.mockReset();
    replayAcpMock.mockReset();
  });

  it("assigns explicit external capabilities to all built-in harnesses", () => {
    for (const id of HARNESSES) {
      const cap = harnessExternalCapability(id);
      if (id === "aider") {
        expect(cap).toBe("stateless");
      } else {
        expect(["disk+resume", "acp+resume"]).toContain(cap);
      }
    }
  });

  it("converts external transcript messages into user, reasoning, tool, and assistant blocks", () => {
    const blocks = externalMessagesToBlocks(
      [
        {
          id: "m1",
          role: "user",
          text: "Inspect auth.ts",
          timestamp: 1000,
        },
        {
          id: "m2",
          role: "assistant",
          text: "Updated the token check.",
          reasoning: "Checked expiry branch",
          toolCalls: [
            {
              id: "tc1",
              name: "Read auth.ts",
              argsPreview: '{"path":"auth.ts"}',
              outputPreview: "ok",
              status: "completed",
            },
          ],
        },
      ],
      "claude",
    );

    expect(blocks.map((b) => b.role)).toEqual([
      "user",
      "reasoning",
      "tool",
      "assistant",
    ]);
    expect(blocks[2].tool).toMatchObject({
      callId: "tc1",
      title: "Read auth.ts",
      status: "completed",
    });
  });

  it("merges disk and acp lists preferring disk entries with richer counts", () => {
    const merged = mergeExternalSessions(
      [
        {
          providerSessionId: "s1",
          harness: "gemini",
          cwd: "/repo",
          title: "ACP title",
          preview: "ACP",
          messageCount: 0,
          createdAt: 100,
          updatedAt: 200,
          cwdExists: true,
          sourceKind: "acp",
        },
      ],
      [
        {
          providerSessionId: "s1",
          harness: "gemini",
          cwd: "/repo",
          title: "Disk title",
          preview: "Disk",
          messageCount: 4,
          createdAt: 100,
          updatedAt: 200,
          cwdExists: true,
          sourceKind: "disk",
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0].sourceKind).toBe("disk");
    expect(merged[0].messageCount).toBe(4);
  });

  it("imports, persists, and binds external session into target project cwd", async () => {
    invokeMock.mockResolvedValue({
      id: "new-id",
      cwd: "/target/worktree",
      harness: "claude",
      model: "claude:claude-sonnet-4-6",
      runtimeMode: "supervised",
      title: "Imported session",
      createdAt: 1,
      updatedAt: 2,
      additions: 0,
      deletions: 0,
    });

    const session = await importExternalSession({
      summary: {
        providerSessionId: "ext-claude-1",
        harness: "claude",
        cwd: "/deleted/worktree",
        title: "Fix sidebar bug",
        preview: "Fix sidebar bug",
        messageCount: 2,
        createdAt: 100,
        updatedAt: 200,
        cwdExists: false,
        sourceKind: "disk",
      },
      transcript: {
        summary: {
          providerSessionId: "ext-claude-1",
          harness: "claude",
          cwd: "/deleted/worktree",
          title: "Fix sidebar bug",
          preview: "Fix sidebar bug",
          messageCount: 1,
          createdAt: 100,
          updatedAt: 200,
          cwdExists: false,
          sourceKind: "disk",
        },
        messages: [{ id: "u1", role: "user", text: "Fix sidebar bug" }],
      },
      targetCwd: "/repo",
      targetWorktreeCwd: "/repo/.worktrees/fix",
      targetBranch: "fix/sidebar",
    });

    expect(session.providerSessionId).toBe("ext-claude-1");
    expect(session.cwd).toBe("/repo");
    expect(session.worktreeCwd).toBe("/repo/.worktrees/fix");
    expect(session.branch).toBe("fix/sidebar");
    expect(invokeMock).toHaveBeenCalledWith(
      "session_upsert",
      expect.anything(),
    );
    expect(bindMock).toHaveBeenCalledWith(
      "claude",
      session.id,
      "ext-claude-1",
      "/repo/.worktrees/fix",
    );
  });

  it("rejects manual import with invalid ids or stateless harnesses, and allows fallback system block", async () => {
    await expect(
      importManualExternalSession({
        harness: "claude",
        providerSessionId: "../bad/path",
        targetCwd: "/repo",
      }),
    ).rejects.toThrow(/path separators/i);

    await expect(
      importManualExternalSession({
        harness: "aider",
        providerSessionId: "abc-123",
        targetCwd: "/repo",
      }),
    ).rejects.toThrow(/stateless/i);

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "external_session_read") throw new Error("not on disk");
      return {
        id: "manual-1",
        cwd: "/repo",
        harness: "gemini",
        model: "gemini:auto",
        runtimeMode: "supervised",
        title: "Gemini session",
        createdAt: 1,
        updatedAt: 2,
        additions: 0,
        deletions: 0,
      };
    });

    const manual = await importManualExternalSession({
      harness: "gemini",
      providerSessionId: "gem:123.v2",
      targetCwd: "/repo",
    });
    expect(manual.providerSessionId).toBe("gem:123.v2");
    expect(manual.blocks[0].role).toBe("system");
    expect(bindMock).toHaveBeenCalledWith(
      "gemini",
      manual.id,
      "gem:123.v2",
      "/repo",
    );
  });

  it("detects already-imported sessions and formats native resume commands", () => {
    const built = buildImportedSession({
      summary: {
        providerSessionId: "codex-t1",
        harness: "codex",
        cwd: "/repo",
        title: "Refactor",
        preview: "Refactor",
        messageCount: 0,
        createdAt: 1,
        updatedAt: 2,
        cwdExists: true,
        sourceKind: "disk",
      },
      messages: [],
      targetCwd: "/repo",
    });
    expect(built.blocks[0].role).toBe("system");
    expect(
      findExistingPulseCodeSession(
        [{ id: "s1", harness: "codex", providerSessionId: "codex-t1", cwd: "/repo" }],
        { harness: "codex", providerSessionId: "codex-t1" },
      )?.id,
    ).toBe("s1");
    expect(nativeResumeCommand("claude", "c1")).toBe("claude --resume c1");
    expect(nativeResumeCommand("codex", "c2")).toBe("codex resume c2");
  });
});
