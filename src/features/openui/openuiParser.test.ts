import { describe, expect, it } from "vitest";
import { isOpenUiElement, parseOpenUi } from "./openuiParser";

describe("parseOpenUi", () => {
  it("parses root assignments, symbol references, arrays, and nested calls", () => {
    const source = `
      // Dashboard summary
      root = Card("Release Readiness", [metrics, table])
      metrics = Grid([m1, m2], 2)
      m1 = Metric("Tests", "142/142", "+12", "up")
      m2 = Metric("Coverage", "94%", "-1%", "neutral")
      table = Table(["Suite", "Status"], [["Core", "Pass"], ["UI", "Pass"]])
    `;
    const result = parseOpenUi(source);
    expect(result.errors).toEqual([]);
    expect(result.root?.type).toBe("Card");
    expect(result.root?.args[0]).toBe("Release Readiness");
    const children = result.root?.args[1];
    expect(Array.isArray(children)).toBe(true);
    if (Array.isArray(children)) {
      expect(isOpenUiElement(children[0]) && children[0].type).toBe("Grid");
      expect(isOpenUiElement(children[1]) && children[1].type).toBe("Table");
    }
  });

  it("supports named arguments, multiline expressions, and JSON fallback", () => {
    const dsl = `
      root = Stack([
        Badge(label: "Beta", tone: "info"),
        Progress(label: "Upload", value: 75, max: 100)
      ], direction: "row", gap: 3)
    `;
    const parsedDsl = parseOpenUi(dsl);
    expect(parsedDsl.errors).toEqual([]);
    expect(parsedDsl.root?.type).toBe("Stack");
    expect(parsedDsl.root?.namedArgs.direction).toBe("row");

    const json = JSON.stringify({
      type: "Callout",
      title: "Heads up",
      content: "Everything is green.",
      tone: "success",
    });
    const parsedJson = parseOpenUi(json);
    expect(parsedJson.errors).toEqual([]);
    expect(parsedJson.root?.type).toBe("Callout");
    expect(parsedJson.root?.namedArgs.title).toBe("Heads up");
  });

  it("ignores incomplete trailing lines while streaming and prevents reference cycles", () => {
    const streaming = `
      root = Stack([m1, m2])
      m1 = Metric("Open PRs", "4")
      m2 = Metric("Pending Review",
    `;
    const partial = parseOpenUi(streaming, { incomplete: true });
    expect(partial.root?.type).toBe("Stack");
    const children = partial.root?.args[0];
    expect(Array.isArray(children) && children.length).toBe(1);

    const cyclic = `
      root = Card([root])
    `;
    const cyclicResult = parseOpenUi(cyclic);
    expect(cyclicResult.root?.type).toBe("Card");
  });

  it("returns empty root with error details for invalid syntax", () => {
    const invalid = `not valid openui == (`;
    const result = parseOpenUi(invalid);
    expect(result.root).toBeNull();
    expect(result.errors.length).toBeGreaterThan(0);
  });
});
