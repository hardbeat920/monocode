import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  lspDiagnosticsField,
  lspLanguageIdForPath,
  mergeDiagnostics,
  setLspDiagnosticsEffect,
  toCodeMirrorDiagnostics,
} from "./editorLint";

describe("editorLint LSP helpers", () => {
  it("maps file extensions to LSP language ids", () => {
    expect(lspLanguageIdForPath("/repo/src/App.tsx")).toBe("typescriptreact");
    expect(lspLanguageIdForPath("C:\\repo\\src\\main.rs")).toBe("rust");
    expect(lspLanguageIdForPath("/repo/script.py")).toBe("python");
    expect(lspLanguageIdForPath("/repo/README.md")).toBeNull();
  });

  it("clamps LSP diagnostic ranges within document bounds and widens zero-width spans", () => {
    const state = EditorState.create({
      doc: "const x: number = 'hi';\nconst y = 1;\n",
      extensions: [lspDiagnosticsField],
    });

    const diags = toCodeMirrorDiagnostics(state, [
      {
        path: "/repo/a.ts",
        startLine: 0,
        startCol: 6,
        endLine: 0,
        endCol: 6,
        severity: "error",
        code: "TS2322",
        source: "typescript",
        message: "Type 'string' is not assignable to type 'number'.",
      },
      {
        path: "/repo/a.ts",
        startLine: 99,
        startCol: 200,
        endLine: 99,
        endCol: 210,
        severity: "warning",
        message: "Out of bounds warning",
      },
    ]);

    expect(diags).toHaveLength(2);
    expect(diags[0].from).toBe(6);
    expect(diags[0].to).toBe(7);
    expect(diags[0].severity).toBe("error");
    expect(diags[0].message).toContain("[typescript]");
    expect(diags[0].message).toContain("(TS2322)");
    expect(diags[1].severity).toBe("warning");
    expect(diags[1].from).toBeLessThanOrEqual(state.doc.length);
  });

  it("updates lspDiagnosticsField via setLspDiagnosticsEffect and merges with syntax diagnostics", () => {
    let state = EditorState.create({
      doc: "let a = 1;",
      extensions: [lspDiagnosticsField],
    });
    const payload = [
      {
        path: "/repo/a.ts",
        startLine: 0,
        startCol: 4,
        endLine: 0,
        endCol: 5,
        severity: "info" as const,
        message: "Prefer const",
      },
    ];
    state = state.update({
      effects: setLspDiagnosticsEffect.of(payload),
    }).state;

    expect(state.field(lspDiagnosticsField)).toHaveLength(1);

    const merged = mergeDiagnostics(
      [{ from: 0, to: 3, severity: "error", message: "Syntax issue" }],
      toCodeMirrorDiagnostics(state, state.field(lspDiagnosticsField)),
    );
    expect(merged).toHaveLength(2);
  });
});
