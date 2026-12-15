import { describe, expect, it } from "vitest";

import { buildDiffHunks, diffSideLines } from "@/features/changes/diffHunks";

describe("diffHunks", () => {
  it("groups flat buildUnifiedFile lines around changed rows and keeps hunk pos", () => {
    const lines = Array.from({ length: 12 }, (_, index) => ({
      kind: index === 1 ? ("add" as const) : index === 9 ? ("del" as const) : ("context" as const),
      text: `line ${index + 1}`,
      oldNumber: index === 1 ? null : index + 1,
      newNumber: index === 9 ? null : index + 1,
      ...(index === 1 ? { pos: 10 } : index === 9 ? { pos: 140 } : {}),
    }));
    const hunks = buildDiffHunks("src/app.ts", lines);
    expect(hunks).toHaveLength(2);
    expect(hunks[0].pos).toBe(10);
    expect(hunks[0].additions).toBe(1);
    expect(hunks[0].promptSnippet).toContain("Regarding `src/app.ts`");
    expect(hunks[1].pos).toBe(140);
    expect(hunks[1].deletions).toBe(1);
  });

  it("selects stagedLines for partly-staged files", () => {
    const file = {
      relative: "src/app.ts",
      status: "modified" as const,
      additions: 2,
      deletions: 0,
      staged: true,
      unstaged: true,
      lines: [{ kind: "add" as const, text: "unstaged", oldNumber: null, newNumber: 1, pos: 0 }],
      stagedLines: [{ kind: "add" as const, text: "staged", oldNumber: null, newNumber: 1, pos: 0 }],
    };
    expect(diffSideLines(file, "unstaged").lines[0].text).toBe("unstaged");
    expect(diffSideLines(file, "staged").lines[0].text).toBe("staged");
  });
});
