import { describe, expect, it } from "vitest";
import type { Block } from "./session";
import { pulseAgentWorkStatus } from "./monoWorkStatus";

const tool = (kind: string): Block => ({
  id: kind,
  role: "tool",
  text: "Private activity details",
  tool: { kind, status: "in_progress" },
});

describe("Mono work status", () => {
  it.each([
    ["shell", "Running command…"],
    ["edit", "Editing file…"],
    ["search", "Exploring project…"],
    ["read", "Reading file…"],
    ["agent", "Running agent…"],
    ["other", "Using tool…"],
  ])("uses a short label for %s work", (kind, label) => {
    expect(pulseAgentWorkStatus([tool(kind)], true).label).toBe(label);
  });

  it("follows the latest narration and varies labels between messages, not chunks", () => {
    const first: Block = {
      id: "first",
      role: "assistant",
      text: "Private progress note",
      streaming: true,
    };
    const firstStatus = pulseAgentWorkStatus([tool("shell"), first], true);
    expect(firstStatus.label).toBe("Thinking…");
    expect(
      pulseAgentWorkStatus(
        [tool("shell"), { ...first, text: `${first.text} with another chunk` }],
        true,
      ),
    ).toEqual(firstStatus);
    expect(
      pulseAgentWorkStatus(
        [
          first,
          tool("shell"),
          { id: "second", role: "reasoning", text: "Private reasoning" },
        ],
        true,
      ).label,
    ).toBe("Pondering…");
  });

  it("prioritizes an unresolved approval over later narration", () => {
    expect(
      pulseAgentWorkStatus(
        [
          { ...tool("edit"), approval: { requestId: 1 } },
          { id: "note", role: "assistant", text: "Waiting" },
        ],
        true,
      ).label,
    ).toBe("Waiting for approval…");
  });

  it("keeps the finished summary and failed delegation visible", () => {
    expect(
      pulseAgentWorkStatus([tool("shell"), { ...tool("shell"), id: "second" }], false)
        .label,
    ).toBe("Ran 2 commands");
    const failed = {
      ...tool("agent"),
      tool: { kind: "agent", status: "failed" },
    };
    expect(pulseAgentWorkStatus([failed], false).label).toBe("Subagent failed");
  });
});
