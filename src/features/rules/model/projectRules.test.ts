import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeRuleSyncStatus,
  loadProjectRuleFiles,
  RULE_TARGETS,
  syncCanonicalRules,
} from "./projectRules";

const files = new Map<string, string>();

vi.mock("../../../platform/tauri/fs", () => ({
  readTextFile: vi.fn(async (path: string) => {
    const value = files.get(path.replace(/\\/g, "/"));
    if (value === undefined) throw new Error("ENOENT");
    return value;
  }),
  writeTextFile: vi.fn(async (path: string, content: string) => {
    files.set(path.replace(/\\/g, "/"), content);
  }),
}));

describe("projectRules", () => {
  beforeEach(() => {
    files.clear();
  });

  it("computes canonical, in-sync, out-of-sync, and missing statuses", () => {
    const [agents, claude, cursor, copilot] = RULE_TARGETS;
    expect(computeRuleSyncStatus(agents, "abc", true, "abc")).toBe("canonical");
    expect(computeRuleSyncStatus(claude, "abc\r\n", true, "abc\n")).toBe("in-sync");
    expect(computeRuleSyncStatus(cursor, "abc", true, "xyz")).toBe("out-of-sync");
    expect(computeRuleSyncStatus(copilot, "abc", false, "")).toBe("missing");
  });

  it("loads rule files and syncs AGENTS.md to selected targets", async () => {
    files.set("/repo/AGENTS.md", "# Rules\nAlways test.");
    files.set("/repo/CLAUDE.md", "# Rules\nAlways test.");
    files.set("/repo/.cursorrules", "stale");

    const initial = await loadProjectRuleFiles("/repo");
    expect(initial.map((f) => [f.id, f.status])).toEqual([
      ["agents", "canonical"],
      ["claude", "in-sync"],
      ["cursor", "out-of-sync"],
      ["copilot", "missing"],
    ]);

    await syncCanonicalRules("/repo", "# Rules\nUse vitest.", [
      "claude",
      "cursor",
      "copilot",
    ]);

    const after = await loadProjectRuleFiles("/repo");
    expect(after.map((f) => [f.id, f.status])).toEqual([
      ["agents", "canonical"],
      ["claude", "in-sync"],
      ["cursor", "in-sync"],
      ["copilot", "in-sync"],
    ]);
    expect(files.get("/repo/.github/copilot-instructions.md")).toBe(
      "# Rules\nUse vitest.",
    );
  });
});
