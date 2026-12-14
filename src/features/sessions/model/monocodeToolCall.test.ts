import { describe, expect, it } from "vitest";
import type { Block } from "./session";
import { pulseAgentCodeToolCall, pulseAgentCodeWorkSummary } from "./monocodeToolCall";

function shell(text: string): Block {
  return { id: text, role: "tool", text, tool: { kind: "shell" } };
}

describe("MonoCode CLI tool calls", () => {
  it("recognizes app actions with absolute, quoted, or bare executables", () => {
    expect(
      pulseAgentCodeToolCall(
        shell(
          "/repo/target/debug/MonoCode.app/Contents/MacOS/monocode app notes.list --json '{}'",
        ),
      )?.label,
    ).toBe("List notes");
    expect(
      pulseAgentCodeToolCall(
        shell(
          "'/Applications/MonoCode App/monocode' app folders.move --input -",
        ),
      )?.label,
    ).toBe("Move a session");
    expect(
      pulseAgentCodeToolCall(
        shell('"C:\\Program Files\\MonoCode\\monocode.exe" app notes.list'),
      )?.label,
    ).toBe("List notes");
    expect(pulseAgentCodeToolCall(shell("monocode app --help"))?.label).toBe(
      "View CLI commands",
    );
    expect(
      pulseAgentCodeToolCall(shell("monocode app sessions.read --json '{}'"))?.label,
    ).toBe("Read a session");
    expect(
      pulseAgentCodeToolCall(shell("monocode app sessions.send --json '{}'"))?.label,
    ).toBe("Continue a session");
    expect(
      pulseAgentCodeToolCall(shell("monocode app sessions.draft --json '{}'"))?.label,
    ).toBe("Save a draft");
    for (const [action, label] of [
      ["sessions.stop", "Stop a session"],
      ["sessions.archive", "Archive a session"],
      ["sessions.delete", "Delete a session"],
    ]) {
      expect(
        pulseAgentCodeToolCall(shell(`monocode app ${action} --json '{}'`))?.label,
      ).toBe(label);
    }
    expect(
      pulseAgentCodeToolCall(shell("monocode app notes.write --input -"))?.label,
    ).toBe("Write a note");
    expect(
      pulseAgentCodeToolCall({
        id: "generic",
        role: "tool",
        text: "Run command:",
        tool: { kind: "other", title: "monocode app sessions.start" },
      })?.label,
    ).toBe("Start a session");
    expect(
      pulseAgentCodeToolCall({
        id: "codex-action",
        role: "tool",
        text: "List",
        tool: {
          kind: "execute",
          preview: { kind: "shell", title: "monocode app notes.list" },
        },
      })?.label,
    ).toBe("List notes");
  });

  it("does not restyle unrelated commands or text mentioning the CLI", () => {
    expect(
      pulseAgentCodeToolCall(shell("echo monocode app notes.list")),
    ).toBeUndefined();
    expect(pulseAgentCodeToolCall(shell("monocode control list"))).toBeUndefined();
    expect(
      pulseAgentCodeToolCall({
        id: "prose",
        role: "assistant",
        text: "monocode app notes.list",
      }),
    ).toBeUndefined();
  });

  it("does not compact compound shell commands or hide a longer shell preview", () => {
    for (const command of [
      "monocode app notes.list && echo extra",
      "monocode app notes.list; echo extra",
      "monocode app notes.list | cat",
      "monocode app notes.list\necho extra",
      "monocode app notes.list --json \"$(echo extra)\"",
    ]) {
      expect(pulseAgentCodeToolCall(shell(command))).toBeUndefined();
    }
    expect(
      pulseAgentCodeToolCall({
        id: "short-title",
        role: "tool",
        text: "monocode app notes.list",
        tool: {
          kind: "shell",
          title: "monocode app notes.list",
          preview: {
            kind: "shell",
            title: "monocode app notes.list && echo extra",
          },
        },
      }),
    ).toBeUndefined();
    expect(
      pulseAgentCodeToolCall(
        shell("monocode app sessions.send --json '{\"prompt\":\"a; b\"}'"),
      )?.command,
    ).toBe("monocode app sessions.send --json '{\"prompt\":\"a; b\"}'");
  });

  it("names a group only when all its tool calls use MonoCode", () => {
    const calls = [
      shell("monocode app --help"),
      shell("monocode app notes.list"),
    ];
    expect(pulseAgentCodeWorkSummary(calls, true)).toBe("Using PulseCode");
    expect(pulseAgentCodeWorkSummary(calls, false)).toBe("Used PulseCode");
    expect(
      pulseAgentCodeWorkSummary([...calls, shell("git status")], true),
    ).toBeUndefined();
  });
});
