import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  clearInlineEditPreviewEffect,
  computeInlineDiffLines,
  inlineEditPreviewField,
  setInlineEditPreviewEffect,
} from "./editorInlineAi";

describe("computeInlineDiffLines", () => {
  it("computes context, removed, and added lines", () => {
    const diff = computeInlineDiffLines(
      "const a = 1;\nconst b = 2;\nreturn a + b;",
      "const a = 1;\nconst b = 3;\nconst c = 4;\nreturn a + b + c;",
    );

    expect(diff).toEqual([
      { kind: "context", text: "const a = 1;" },
      { kind: "remove", text: "const b = 2;" },
      { kind: "remove", text: "return a + b;" },
      { kind: "add", text: "const b = 3;" },
      { kind: "add", text: "const c = 4;" },
      { kind: "add", text: "return a + b + c;" },
    ]);
  });

  it("handles empty original text as pure additions", () => {
    expect(computeInlineDiffLines("", "line1\nline2")).toEqual([
      { kind: "add", text: "line1" },
      { kind: "add", text: "line2" },
    ]);
  });
});

describe("inlineEditPreviewField", () => {
  it("sets preview, clears on doc change, and clears via effect", () => {
    let state = EditorState.create({
      doc: "let x = 1;",
      extensions: [inlineEditPreviewField],
    });

    state = state.update({
      effects: setInlineEditPreviewEffect.of({
        from: 0,
        to: 10,
        originalText: "let x = 1;",
        proposedText: "const x = 1;",
      }),
    }).state;
    expect(state.field(inlineEditPreviewField)?.proposedText).toBe(
      "const x = 1;",
    );

    // Clearing via effect
    const cleared = state.update({
      effects: clearInlineEditPreviewEffect.of(),
    }).state;
    expect(cleared.field(inlineEditPreviewField)).toBeNull();

    // Editing doc directly invalidates stale preview
    const edited = state.update({
      changes: { from: 10, insert: "\n" },
    }).state;
    expect(edited.field(inlineEditPreviewField)).toBeNull();
  });
});
