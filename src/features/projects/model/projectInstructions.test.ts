import { describe, expect, it } from "vitest";
import {
  AGENTS_FILE,
  CLAUDE_FILE,
  CLAUDE_IMPORT,
  instructionFiles,
  instructionsTarget,
  isAgentsImport,
  projectNameError,
} from "./projectInstructions";

describe("projectNameError", () => {
  it("accepts ordinary folder names", () => {
    expect(projectNameError("vai-card")).toBeNull();
    expect(projectNameError("Preventivo Rossi 2026")).toBeNull();
  });

  it("rejects empty, dot and separator names", () => {
    expect(projectNameError("   ")).not.toBeNull();
    expect(projectNameError("..")).not.toBeNull();
    expect(projectNameError(".hidden")).not.toBeNull();
    expect(projectNameError("a/b")).not.toBeNull();
    expect(projectNameError("a\\b")).not.toBeNull();
    expect(projectNameError("a:b")).not.toBeNull();
  });
});

describe("instructionsTarget", () => {
  it("creates AGENTS.md and the CLAUDE.md import in an empty folder", () => {
    expect(instructionsTarget({ agents: false, claude: null })).toEqual({
      file: AGENTS_FILE,
      addClaudeImport: true,
    });
  });

  it("edits AGENTS.md and adds the import when CLAUDE.md is missing", () => {
    expect(instructionsTarget({ agents: true, claude: null })).toEqual({
      file: AGENTS_FILE,
      addClaudeImport: true,
    });
  });

  it("leaves an existing CLAUDE.md alone when AGENTS.md exists", () => {
    expect(instructionsTarget({ agents: true, claude: "# Rules\n" })).toEqual({
      file: AGENTS_FILE,
      addClaudeImport: false,
    });
  });

  it("edits a CLAUDE.md that has its own text", () => {
    expect(instructionsTarget({ agents: false, claude: "# Rules\n" })).toEqual(
      { file: CLAUDE_FILE, addClaudeImport: false },
    );
  });

  it("treats a bare import as pointing at AGENTS.md", () => {
    expect(
      instructionsTarget({ agents: false, claude: CLAUDE_IMPORT }),
    ).toEqual({ file: AGENTS_FILE, addClaudeImport: false });
  });
});

describe("instructionFiles", () => {
  it("ends the text with a newline and adds the import when asked", () => {
    expect(
      instructionFiles({ file: AGENTS_FILE, addClaudeImport: true }, "Hi"),
    ).toEqual([
      { name: AGENTS_FILE, content: "Hi\n" },
      { name: CLAUDE_FILE, content: CLAUDE_IMPORT },
    ]);
  });

  it("writes only the target file otherwise", () => {
    expect(
      instructionFiles({ file: CLAUDE_FILE, addClaudeImport: false }, "Hi\n"),
    ).toEqual([{ name: CLAUDE_FILE, content: "Hi\n" }]);
  });
});

describe("isAgentsImport", () => {
  it("ignores surrounding whitespace", () => {
    expect(isAgentsImport("  @AGENTS.md  \n")).toBe(true);
    expect(isAgentsImport("@AGENTS.md\nmore")).toBe(false);
  });
});
