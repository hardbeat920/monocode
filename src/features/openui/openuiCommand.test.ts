import { describe, expect, it } from "vitest";
import type { Block } from "../sessions/model/session";
import {
  consumeUiCommand,
  isUiUserTurn,
  openUiPromptContext,
  uiUserPrompt,
} from "./openuiCommand";

describe("openuiCommand", () => {
  it("consumes a leading /ui prefix cleanly", () => {
    expect(consumeUiCommand("/ui show test dashboard")).toEqual({
      text: "show test dashboard",
      matched: true,
    });
    expect(consumeUiCommand("  /UI   compare bundles")).toEqual({
      text: "compare bundles",
      matched: true,
    });
    expect(consumeUiCommand("edit /ui component")).toEqual({
      text: "edit /ui component",
      matched: false,
    });
  });

  it("identifies persisted /ui turns and strips legacy prefix safely", () => {
    const block: Block = {
      id: "u1",
      role: "user",
      text: "/ui build release checklist",
      openUi: true,
    };
    expect(isUiUserTurn(block)).toBe(true);
    expect(uiUserPrompt(block)).toBe("build release checklist");
  });

  it("builds a concise prompt contract naming the fence and key components", () => {
    const ctx = openUiPromptContext();
    expect(ctx).toContain("<pulsecode_openui>");
    expect(ctx).toContain("```openui");
    expect(ctx).toContain("BarChart");
    expect(ctx).toContain("Table");
    expect(ctx).toContain("</pulsecode_openui>");
  });
});
