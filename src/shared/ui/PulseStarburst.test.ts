// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PulseStarburst } from "./PulseStarburst";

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

describe("PulseStarburst", () => {
  it("normalizes its viewBox and spins via the starburst loader class when working", () => {
    act(() =>
      root.render(createElement(PulseStarburst, { status: "working" })),
    );
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("viewBox")).toBe("0 0 73 73");
    expect(svg?.classList.contains("pulsecode-starburst")).toBe(true);
    expect(svg?.classList.contains("pulsecode-starburst--loader")).toBe(true);
    expect(svg?.querySelector("g.pulsecode-spark-spin")).not.toBeNull();
  });

  it("uses settled gentle motion when idle unless still is set", () => {
    act(() => root.render(createElement(PulseStarburst, { status: "idle" })));
    const settled = container.querySelector("svg");
    expect(settled?.classList.contains("pulsecode-starburst--settled")).toBe(
      true,
    );
    expect(settled?.classList.contains("pulsecode-starburst--mark")).toBe(
      false,
    );
  });

  it("stops loader motion when still is set even if status is working", () => {
    act(() =>
      root.render(
        createElement(PulseStarburst, { status: "working", still: true }),
      ),
    );
    const svg = container.querySelector("svg");
    expect(svg?.classList.contains("pulsecode-starburst--mark")).toBe(true);
    expect(svg?.classList.contains("pulsecode-starburst--loader")).toBe(false);
  });
});
