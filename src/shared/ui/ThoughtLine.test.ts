// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ThoughtLine } from "./ThoughtLine";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(element: ReturnType<typeof createElement>) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(element);
  });
  return container;
}

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
  }
  root = null;
  container?.remove();
  container = null;
});

describe("ThoughtLine", () => {
  it("renders the PulseCode logo glyph by default in loader/settled variants", () => {
    const el = mount(
      createElement(ThoughtLine, {
        working: true,
        label: "Thinking…",
      }),
    );

    const logo = el.querySelector("svg.pulsecode-logo");
    expect(logo).not.toBeNull();
    expect(logo?.getAttribute("data-variant")).toBe("loader");
    expect(el.querySelector(".thought-line")?.hasAttribute("data-working")).toBe(true);

    act(() => {
      root!.render(
        createElement(ThoughtLine, {
          working: false,
          label: "Thinking…",
          doneLabel: "Thought for",
        }),
      );
    });

    expect(el.querySelector("svg.pulsecode-logo")?.getAttribute("data-variant")).toBe("settled");
    expect(el.querySelector(".thought-line")?.hasAttribute("data-working")).toBe(false);
  });

  it("toggles trace steps and collapsible children", () => {
    const el = mount(
      createElement(
        ThoughtLine,
        {
          working: false,
          defaultOpen: false,
          steps: ["Reading context", "Checking types"],
          label: "Thinking…",
          doneLabel: "Thought for",
        },
        createElement("div", { "data-testid": "reasoning-body" }, "Detailed reasoning"),
      ),
    );

    const button = el.querySelector("button.thought-line__head") as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    expect(el.querySelectorAll(".thought-line__step").length).toBe(2);
    expect(el.querySelector("[data-testid='reasoning-body']")?.textContent).toBe(
      "Detailed reasoning",
    );

    act(() => {
      button!.click();
    });

    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(el.querySelector(".thought-line__trace")?.hasAttribute("data-open")).toBe(true);
  });
});
