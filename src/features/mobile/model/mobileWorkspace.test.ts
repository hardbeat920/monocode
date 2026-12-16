// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  mobileCatalog,
  mobileChoice,
  mobileQuestionReply,
  mobileSessionWaiting,
} from "./mobileWorkspace";
import { newSession } from "../../sessions/model/session";
import { createPulseAgent } from "../../pulses/model/mono";

describe("mobile catalog wire shape", () => {
  it("publishes the roster under pulses and the legacy monos key", async () => {
    createPulseAgent(["/code/app"]);
    const catalog = await mobileCatalog([]);
    expect(catalog.pulses.length).toBeGreaterThan(0);
    expect(catalog.monos).toEqual(catalog.pulses);
    expect(catalog).not.toHaveProperty("pulseAgents");
  });
});

describe("mobile choice validation", () => {
  it("accepts built-in and custom harnesses", () => {
    expect(mobileChoice({ harness: "claude", model: "claude-sonnet-4-5" })).toEqual({
      harness: "claude",
      model: "claude-sonnet-4-5",
    });
    expect(mobileChoice({ harness: "custom", model: "custom:my-cli:default" })).toEqual({
      harness: "custom",
      model: "custom:my-cli:default",
    });
    expect(mobileChoice({ harness: "unknown", model: "x" })).toEqual({});
  });
});

const toolApproval = {
  id: "tool",
  role: "tool" as const,
  text: "Run command",
  tool: { title: "Run command", kind: "execute" as const },
};

describe("mobile session waiting", () => {
  it("carries the approval the phone can answer, by request id", () => {
    const session = newSession();
    session.blocks = [{ ...toolApproval, approval: { requestId: 7 } }];
    expect(mobileSessionWaiting(session)).toEqual({
      waiting: "approval",
      approval: {
        requestId: 7,
        title: "Shell",
        taskId: "tool",
        command: "Run command",
      },
    });
  });

  it("asks for a question with no approval, and nothing when idle", () => {
    const session = newSession();
    session.pendingQuestion = {
      requestId: 9,
      title: "Which file?",
      questions: [
        {
          id: "q1",
          prompt: "Which file?",
          multiSelect: false,
          allowCustom: true,
          options: [{ id: "a.ts", label: "a.ts" }],
        },
      ],
    };
    expect(mobileSessionWaiting(session)).toEqual({ waiting: "question" });
    session.pendingQuestion = undefined;
    expect(mobileSessionWaiting(session)).toEqual({});
  });
});

const prompt = {
  requestId: 1,
  questions: [
    {
      id: "colour",
      prompt: "Which colour?",
      multiSelect: false,
      allowCustom: true,
      options: [
        { id: "red", label: "Red" },
        { id: "blue", label: "Blue" },
      ],
    },
    {
      id: "size",
      prompt: "Which sizes?",
      multiSelect: true,
      allowCustom: false,
      options: [
        { id: "s", label: "Small" },
        { id: "l", label: "Large" },
      ],
    },
  ],
};

describe("mobile question replies", () => {
  it("keeps the questions and options asked, and a deliberate partial answer", () => {
    expect(
      mobileQuestionReply(
        { kind: "answered", answers: { colour: ["red"], size: ["s", "xl"], other: ["x"] } },
        prompt,
      ),
    ).toEqual({ kind: "answered", answers: { colour: ["red"], size: ["s"] } });
    expect(
      mobileQuestionReply(
        { kind: "answered", answers: { colour: ["__custom__"] }, custom: { colour: " Teal " } },
        prompt,
      ),
    ).toEqual({ kind: "answered", answers: { colour: ["__custom__"] }, custom: { colour: "Teal" } });
  });

  it("skips only when asked to, rejecting answers that leave nothing answered", () => {
    expect(mobileQuestionReply({ kind: "skipped" }, prompt)).toEqual({ kind: "skipped" });
    expect(mobileQuestionReply({ kind: "answered", answers: { colour: ["green"] } }, prompt)).toBeUndefined();
    expect(
      mobileQuestionReply(
        { kind: "answered", answers: { colour: ["__custom__"] }, custom: { colour: "x".repeat(10_001) } },
        prompt,
      ),
    ).toBeUndefined();
    expect(mobileQuestionReply({ kind: "maybe" }, prompt)).toBeUndefined();
    expect(mobileQuestionReply(null, prompt)).toBeUndefined();
  });
});

describe("mobile hunk stage and revert", () => {
  it("stages and reverts single hunks identically using LINE_DIFF_CONFIG", async () => {
    const { buildUnifiedFile } = await import("../../source-control/model/unifiedDiff");
    const { LINE_DIFF_CONFIG } = await import("../../source-control/model/lineDiff");
    const { stageChunkText, revertChunkText } = await import("../../files/editor/editorGit");
    const original = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n";
    const current = "one\ntwo-edited\nthree\nfour\nfive\nsix\nseven\neight\nnine-edited\nten\n";
    const unified = buildUnifiedFile(original, current);
    const secondPos = unified.lines.find((l) => l.kind === "add" && l.text.includes("nine-edited"))?.pos;
    expect(typeof secondPos).toBe("number");

    const stagedSecondOnly = stageChunkText(original, current, secondPos!, null, LINE_DIFF_CONFIG);
    expect(stagedSecondOnly).toContain("nine-edited");
    expect(stagedSecondOnly).not.toContain("two-edited");

    const revertedSecondOnly = revertChunkText(original, current, secondPos!, null, LINE_DIFF_CONFIG);
    expect(revertedSecondOnly).toContain("two-edited");
    expect(revertedSecondOnly).toContain("\nnine\n");
    expect(revertedSecondOnly).not.toContain("nine-edited");
  });
});
