import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyCodebaseIndexToTurn,
  codebaseAsProjectFile,
  extractCodebaseQuery,
  formatCodebaseContext,
  hasCodebaseMention,
  isCodebaseMentionPath,
} from "./codebaseMentions";

const { searchCodebaseMock } = vi.hoisted(() => ({
  searchCodebaseMock: vi.fn(),
}));

vi.mock("../../platform/tauri/codebaseIndex", () => ({
  searchCodebase: searchCodebaseMock,
}));

describe("codebaseMentions", () => {
  beforeEach(() => {
    searchCodebaseMock.mockReset();
  });

  it("detects @codebase mentions outside blockquotes", () => {
    expect(hasCodebaseMention("How does @codebase handle auth?")).toBe(true);
    expect(hasCodebaseMention("@codebase explain lsp diagnostics")).toBe(true);
    expect(hasCodebaseMention("> @codebase quoted")).toBe(false);
    expect(hasCodebaseMention("no mention here")).toBe(false);
    expect(isCodebaseMentionPath(codebaseAsProjectFile().path)).toBe(true);
  });

  it("extracts clean search query from prompt", () => {
    expect(
      extractCodebaseQuery("@codebase how does @App.tsx route auth?"),
    ).toBe("how does route auth?");
  });

  it("injects formatted codebase chunks when @codebase is present", async () => {
    searchCodebaseMock.mockResolvedValue([
      {
        path: "C:/repo/src/auth.ts",
        relative: "src/auth.ts",
        symbol: "verifyJwt",
        kind: "function",
        startLine: 10,
        endLine: 18,
        snippet: "export function verifyJwt(token: string) { return true; }",
        score: 4.2,
      },
    ]);

    const out = await applyCodebaseIndexToTurn(
      "@codebase how is jwt verified?",
      "C:/repo",
    );
    expect(searchCodebaseMock).toHaveBeenCalledWith(
      "C:/repo",
      "how is jwt verified?",
      8,
    );
    expect(out).toContain("Relevant codebase context (@codebase):");
    expect(out).toContain("### src/auth.ts:10-18 (function verifyJwt)");
    expect(out).toContain("verifyJwt");
  });

  it("bounds formatted context size", () => {
    const big = "x".repeat(5000);
    const formatted = formatCodebaseContext([
      {
        path: "a.ts",
        relative: "a.ts",
        symbol: "fnA",
        kind: "function",
        startLine: 1,
        endLine: 50,
        snippet: big,
        score: 2,
      },
      {
        path: "b.ts",
        relative: "b.ts",
        symbol: "fnB",
        kind: "function",
        startLine: 1,
        endLine: 50,
        snippet: big,
        score: 1,
      },
    ]);
    expect(formatted).toContain("a.ts");
    expect(formatted).not.toContain("b.ts");
  });
});
