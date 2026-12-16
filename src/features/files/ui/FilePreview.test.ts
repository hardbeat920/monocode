// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { languageForPath } from "../editor/editorLanguage";
import { FilePreview } from "./FilePreview";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function coloredSpan(text: string): HTMLElement | undefined {
  return Array.from(container.querySelectorAll<HTMLElement>("span")).find(
    (el) => el.textContent === text && el.style.color !== "",
  );
}

describe("FilePreview syntax highlighting", () => {
  it.each([
    [
      "scratch/offer-workdays.mjs",
      "import { createClient } from '@supabase/supabase-js';",
      "'@supabase/supabase-js'",
      "var(--syntax-string)",
    ],
    [
      "main.py",
      'def load(retries=3): return "ok"',
      "return",
      "var(--syntax-keyword)",
    ],
    [
      "src/main.rs",
      "pub fn answer() -> i32 { 42 }",
      "42",
      "var(--syntax-number)",
    ],
    [
      "styles.css",
      ".card { padding: 12px; }",
      "padding",
      "var(--syntax-property)",
    ],
    [
      "index.html",
      '<button type="submit">Save</button>',
      "button",
      "var(--syntax-tag)",
    ],
    [
      "query.sql",
      "SELECT id FROM sessions WHERE active = true;",
      "SELECT",
      "var(--syntax-keyword)",
    ],
  ])(
    "renders language-accurate tokens for %s",
    async (path, code, tokenText, expectedColor) => {
      await languageForPath(path);
      act(() =>
        root.render(
          createElement(FilePreview, {
            preview: {
              kind: "write",
              path,
              contentOnly: true,
              lines: [{ number: 1, kind: "context", text: code }],
            },
            status: "accepted",
            variant: "popover",
          }),
        ),
      );
      expect(coloredSpan(tokenText)?.style.color).toBe(expectedColor);
    },
  );

  it("renders async language highlighting on first open and plain fallback for unknown types", async () => {
    act(() =>
      root.render(
        createElement(FilePreview, {
          preview: {
            kind: "write",
            path: "notes.unknown_preview_ext",
            contentOnly: true,
            lines: [
              { number: 1, kind: "context", text: "import nothing special" },
            ],
          },
          status: "accepted",
        }),
      ),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.textContent).toContain("import nothing special");
    expect(coloredSpan("import")).toBeUndefined();
  });
});
