import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  clearGhostSuggestionEffect,
  ghostSuggestionField,
  setGhostSuggestionEffect,
} from "./editorGhostText";

function createState(doc: string, anchor = doc.length) {
  return EditorState.create({
    doc,
    selection: { anchor },
    extensions: [ghostSuggestionField],
  });
}

describe("ghostSuggestionField", () => {
  it("stores and clears ghost suggestions via effects", () => {
    let state = createState("const x = ");
    state = state.update({
      effects: setGhostSuggestionEffect.of({ pos: 10, text: "42;" }),
    }).state;

    expect(state.field(ghostSuggestionField)).toEqual({
      pos: 10,
      text: "42;",
    });

    state = state.update({
      effects: clearGhostSuggestionEffect.of(),
    }).state;
    expect(state.field(ghostSuggestionField)).toBeNull();
  });

  it("advances suggestion smoothly when user types matching prefix", () => {
    let state = createState("return ");
    state = state.update({
      effects: setGhostSuggestionEffect.of({ pos: 7, text: "value + 1;" }),
    }).state;

    state = state.update({
      changes: { from: 7, insert: "val" },
      selection: { anchor: 10 },
    }).state;

    expect(state.field(ghostSuggestionField)).toEqual({
      pos: 10,
      text: "ue + 1;",
    });

    // Typing the exact remainder clears the suggestion naturally
    state = state.update({
      changes: { from: 10, insert: "ue + 1;" },
      selection: { anchor: 17 },
    }).state;
    expect(state.field(ghostSuggestionField)).toBeNull();
  });

  it("clears suggestion on mismatched typing or cursor move", () => {
    let state = createState("const a = ");
    state = state.update({
      effects: setGhostSuggestionEffect.of({ pos: 10, text: "100;" }),
    }).state;

    // Mismatched character clears suggestion
    const mismatched = state.update({
      changes: { from: 10, insert: "2" },
      selection: { anchor: 11 },
    }).state;
    expect(mismatched.field(ghostSuggestionField)).toBeNull();

    // Moving cursor away clears suggestion
    const moved = state.update({
      selection: { anchor: 3 },
    }).state;
    expect(moved.field(ghostSuggestionField)).toBeNull();
  });
});
