import { describe, expect, it } from "vitest";
import {
  AcpReplayCollector,
  normalizeAcpSessionListResult,
  supportsAcpDiscovery,
} from "./acpDiscovery";
import { HARNESSES } from "../../../features/sessions/model/session";

describe("acpDiscovery", () => {
  it("normalizes ACP session/list entries and deduplicates ids", () => {
    const listed = normalizeAcpSessionListResult(
      "gemini",
      {
        sessions: [
          {
            sessionId: "gem-1",
            cwd: "/repo/app",
            title: "Fix sidebar layout",
            updatedAt: "2026-12-10T12:00:00Z",
          },
          {
            sessionId: "gem-1",
            cwd: "/repo/app",
            title: "Duplicate entry",
          },
          {
            id: "gem-2",
            workingDirectory: "/repo/api",
            updated_at: 1765368000,
          },
        ],
      },
      "/fallback",
    );

    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatchObject({
      providerSessionId: "gem-1",
      harness: "gemini",
      cwd: "/repo/app",
      title: "Fix sidebar layout",
      sourceKind: "acp",
    });
    expect(listed[1]).toMatchObject({
      providerSessionId: "gem-2",
      cwd: "/repo/api",
      updatedAt: 1765368000 * 1000,
    });
  });

  it("collects replayed user chunks, reasoning, assistant text, and tool calls", () => {
    const collector = new AcpReplayCollector();
    collector.pushUpdate({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "Audit " },
    });
    collector.pushUpdate({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "sidebar.tsx" },
    });
    collector.pushUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Inspecting imports..." },
    });
    collector.pushUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      title: "Read Sidebar.tsx",
      kind: "read",
    });
    collector.pushUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "240 lines" } }],
    });
    collector.pushUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Looks clean overall." },
    });

    const messages = collector.finish();
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      role: "user",
      text: "Audit sidebar.tsx",
    });
    expect(messages[1]).toMatchObject({
      role: "assistant",
      text: "Looks clean overall.",
      reasoning: "Inspecting imports...",
    });
    expect(messages[1].toolCalls).toHaveLength(1);
    expect(messages[1].toolCalls?.[0]).toMatchObject({
      id: "tc-1",
      name: "Read Sidebar.tsx",
      status: "completed",
    });
  });

  it("excludes aider generic-only from ACP discovery while including all ACP harnesses", () => {
    expect(supportsAcpDiscovery("aider")).toBe(false);
    expect(supportsAcpDiscovery("claude")).toBe(false);
    for (const id of [
      "cursor",
      "fx",
      "grok",
      "hermes",
      "antigravity",
      "devin",
      "gemini",
      "copilot",
      "goose",
      "qwen",
      "amp",
      "cline",
      "kiro",
      "roo",
      "crush",
      "vibe",
      "kimi",
      "junie",
      "auggie",
      "qoder",
      "custom",
    ] as const) {
      if (id !== "custom") expect(HARNESSES).toContain(id);
      expect(supportsAcpDiscovery(id)).toBe(true);
    }
  });
});
