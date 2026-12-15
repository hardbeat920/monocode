import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildInlineEditPrompt,
  buildNextEditPrompt,
  clearNextEditCache,
  extractCodeFromAiResponse,
  requestInlineEdit,
  requestNextEdit,
  setPreferredInlineHarness,
} from "./editorAi";

const runHarnessTextPromptMock = vi.fn();

vi.mock("../../../integrations/harness", () => ({
  pickTextHarness: vi.fn((preferred?: string) => preferred ?? "claude"),
  runHarnessTextPrompt: (...args: unknown[]) =>
    runHarnessTextPromptMock(...args),
}));

beforeEach(() => {
  clearNextEditCache();
  setPreferredInlineHarness(undefined);
  runHarnessTextPromptMock.mockReset();
});

describe("extractCodeFromAiResponse", () => {
  it("strips single fenced markdown code block", () => {
    const raw = "```ts\nconst x = 1;\nconsole.log(x);\n```";
    expect(extractCodeFromAiResponse(raw)).toBe(
      "const x = 1;\nconsole.log(x);",
    );
  });

  it("extracts fenced block surrounded by brief prose", () => {
    const raw = "Here is the update:\n\n```rust\nlet a = 2;\n```\n\nDone.";
    expect(extractCodeFromAiResponse(raw)).toBe("let a = 2;");
  });

  it("returns trimmed raw text when no fences are present", () => {
    expect(extractCodeFromAiResponse("\n  return x + 1;\r\n")).toBe(
      "return x + 1;",
    );
  });
});

describe("buildInlineEditPrompt", () => {
  it("includes file metadata, nearby diagnostics, and previous proposal", () => {
    const prompt = buildInlineEditPrompt({
      path: "src/math.ts",
      instruction: "Fix return type",
      prefix: "export function add(a: number, b: number) {\n",
      targetText: '  return "bad";',
      suffix: "\n}",
      startLine: 2,
      endLine: 2,
      diagnostics: [
        {
          path: "src/math.ts",
          startLine: 2,
          startCol: 3,
          endLine: 2,
          endCol: 15,
          severity: "error",
          code: "TS2322",
          message: "Type 'string' is not assignable to type 'number'.",
        },
        {
          path: "src/math.ts",
          startLine: 50,
          startCol: 1,
          endLine: 50,
          endCol: 5,
          severity: "warning",
          message: "Far away warning",
        },
      ],
      previousProposal: "  return Number(a) + Number(b);",
    });

    expect(prompt).toContain('<file path="src/math.ts" language="typescript" lines="2-2" />');
    expect(prompt).toContain("TS2322");
    expect(prompt).not.toContain("Far away warning");
    expect(prompt).toContain("<previous_proposal>");
    expect(prompt).toContain("Fix return type");
  });
});

describe("requestInlineEdit & requestNextEdit", () => {
  it("caches next-edit completions for identical prefix/suffix", async () => {
    runHarnessTextPromptMock.mockResolvedValue("```ts\nreturn a + b;\n```");

    const first = await requestNextEdit({
      cwd: "/repo",
      path: "src/sum.ts",
      prefix: "function sum(a: number, b: number) {\n  ",
      suffix: "\n}",
    });
    const second = await requestNextEdit({
      cwd: "/repo",
      path: "src/sum.ts",
      prefix: "function sum(a: number, b: number) {\n  ",
      suffix: "\n}",
    });

    expect(first).toBe("return a + b;");
    expect(second).toBe("return a + b;");
    expect(runHarnessTextPromptMock).toHaveBeenCalledTimes(1);
  });

  it("uses preferred inline harness when set", async () => {
    setPreferredInlineHarness("codex");
    runHarnessTextPromptMock.mockResolvedValue("const ok = true;");

    const result = await requestInlineEdit({
      cwd: "/repo",
      path: "src/flag.ts",
      instruction: "Rename to ok",
      prefix: "",
      targetText: "const ready = true;",
      suffix: "",
      startLine: 1,
      endLine: 1,
    });

    expect(result).toBe("const ok = true;");
    expect(runHarnessTextPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        harness: "codex",
        cwd: "/repo",
        ephemeral: true,
      }),
    );
  });

  it("builds cursor completion prompt with prefix and suffix", () => {
    const prompt = buildNextEditPrompt({
      path: "src/app.py",
      prefix: "def greet(name):\n    ",
      suffix: "\n\ngreet('world')",
    });
    expect(prompt).toContain('<file path="src/app.py" language="python" />');
    expect(prompt).toContain("<CURSOR>");
  });
});
