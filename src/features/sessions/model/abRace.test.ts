import { describe, expect, it, vi } from "vitest";
import {
  availableRaceHarnesses,
  buildRaceConflictPrompt,
  deriveRaceEntryStatus,
  planWinnerSelection,
  pruneRaceLosers,
  raceBranchName,
  raceSummaryToDiffStats,
  suggestRaceVerifyCommand,
  type RaceEntry,
  type RaceGroup,
} from "./abRace";

function sampleEntry(overrides: Partial<RaceEntry> = {}): RaceEntry {
  return {
    sessionId: "s-1",
    harness: "claude",
    model: "claude-sonnet",
    worktreeCwd: "/repo/.worktrees/race-1",
    branch: "race/abc-1-claude",
    status: "done",
    ...overrides,
  };
}

describe("abRace", () => {
  it("generates unique branch names per candidate", () => {
    expect(raceBranchName("abc12345-def", "claude", 0)).toBe(
      "race/abc12345-1-claude",
    );
    expect(raceBranchName("abc12345-def", "codex", 1)).toBe(
      "race/abc12345-2-codex",
    );
  });

  it("handles partial failure while other candidates complete", () => {
    expect(
      deriveRaceEntryStatus({ busy: true, blocks: [] }, "running"),
    ).toBe("running");

    expect(
      deriveRaceEntryStatus(
        { busy: false, blocks: [{ id: "e1", role: "system", text: "error: rate limit" }] },
        "running",
      ),
    ).toBe("error");

    expect(
      deriveRaceEntryStatus(
        { busy: false, blocks: [{ id: "a1", role: "assistant", text: "done" }] },
        "running",
      ),
    ).toBe("done");
  });

  it("never deletes the winning worktree or dirty unconfirmed losers", async () => {
    const entries: RaceEntry[] = [
      sampleEntry({
        sessionId: "s-win",
        harness: "claude",
        worktreeCwd: "/repo/.worktrees/win",
      }),
      sampleEntry({
        sessionId: "s-clean-loser",
        harness: "codex",
        worktreeCwd: "/repo/.worktrees/clean-loser",
      }),
      sampleEntry({
        sessionId: "s-dirty-loser",
        harness: "cursor",
        worktreeCwd: "/repo/.worktrees/dirty-loser",
      }),
    ];

    const group: RaceGroup = {
      raceId: "r-1",
      tabId: "t-1",
      baseCwd: "/repo",
      prompt: "Implement feature X",
      createdAt: 1000,
      entries,
    };

    const plan = planWinnerSelection(group, "s-win");
    expect(plan?.winner.sessionId).toBe("s-win");
    expect(plan?.losers.map((l) => l.sessionId)).toEqual([
      "s-clean-loser",
      "s-dirty-loser",
    ]);

    const removeWorktreeFn = vi.fn(async () => ({}));
    const outcomes = await pruneRaceLosers({
      baseCwd: "/repo",
      winnerSessionId: "s-win",
      entries,
      dirtyByWorktree: {
        "/repo/.worktrees/dirty-loser": true,
      },
      forceDirty: false,
      removeWorktreeFn,
    });

    expect(removeWorktreeFn).toHaveBeenCalledTimes(1);
    expect(removeWorktreeFn).toHaveBeenCalledWith(
      "/repo",
      "/repo/.worktrees/clean-loser",
      false,
      false,
    );
    expect(outcomes).toEqual([
      {
        sessionId: "s-clean-loser",
        worktreeCwd: "/repo/.worktrees/clean-loser",
        outcome: "removed",
      },
      {
        sessionId: "s-dirty-loser",
        worktreeCwd: "/repo/.worktrees/dirty-loser",
        outcome: "skipped_dirty",
      },
    ]);
  });

  it("filters available harnesses by visibility and installation", () => {
    const list = availableRaceHarnesses({
      installed: (id) => id === "claude" || id === "codex",
      visible: (id) => id !== "grok",
      probed: true,
    });
    expect(list).toEqual(["claude", "codex"]);
  });

  it("maps candidate summaries, suggests checks, and builds conflict prompts", () => {
    expect(
      raceSummaryToDiffStats({
        baseSha: "abc",
        files: [
          { relative: "a.ts", status: "modified", additions: 10, deletions: 2, binary: false },
          { relative: "b.ts", status: "added", additions: 5, deletions: 0, binary: false },
        ],
        totalAdditions: 15,
        totalDeletions: 2,
      }),
    ).toEqual({ files: 2, additions: 15, deletions: 2 });

    expect(
      suggestRaceVerifyCommand({
        packageScripts: { test: "vitest run", typecheck: "tsc --noEmit" },
      }),
    ).toBe("npm run typecheck");

    expect(suggestRaceVerifyCommand({ hasCargoToml: true })).toBe(
      "cargo check --workspace",
    );

    const prompt = buildRaceConflictPrompt({
      racePrompt: "Add rate limiter",
      winnerLabel: "Claude · claude-sonnet",
      winnerBranch: "race/abc-1-claude",
      overrides: [
        { relative: "tests/rate.test.ts", worktreeCwd: "/wt-b", label: "Codex" },
      ],
      appliedFiles: ["src/config.ts"],
      conflicts: [
        {
          relative: "src/server.ts",
          kind: "content",
          sourceLabel: "Claude · claude-sonnet",
          conflictCount: 2,
          oursPreview: "ours",
          basePreview: "base",
          theirsPreview: "theirs",
        },
        {
          relative: "src/legacy.ts",
          kind: "delete_modify",
          sourceLabel: "Claude · claude-sonnet",
          conflictCount: 1,
          oursPreview: "kept locally",
          basePreview: "old",
          theirsPreview: "",
        },
      ],
      verifyCommand: "npm test",
    });

    expect(prompt).toContain("Add rate limiter");
    expect(prompt).toContain("tests/rate.test.ts (from Codex)");
    expect(prompt).toContain("src/server.ts [content, 2 conflict(s)");
    expect(prompt).toContain("kept locally");
    expect(prompt).toContain("Run `npm test`");
  });
});
