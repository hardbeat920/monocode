// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EffortSlider } from "./EffortSlider";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const OPTIONS = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra High" },
  { value: "max", label: "Max" },
];

describe("EffortSlider", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("renders current level, Faster/Smarter ends, and supports dot click + keyboard", () => {
    const onChange = vi.fn();

    act(() => {
      root.render(
        createElement(EffortSlider, {
          title: "Reasoning",
          options: OPTIONS,
          value: "high",
          onChange,
        }),
      );
    });

    expect(host.textContent).toContain("Reasoning");
    expect(host.textContent).toContain("High");
    expect(host.textContent).toContain("Faster");
    expect(host.textContent).toContain("Smarter");

    const maxDot = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Max"]',
    )!;
    act(() => maxDot.click());
    expect(onChange).toHaveBeenCalledWith("max");

    const slider = host.querySelector<HTMLElement>('[role="slider"]')!;
    act(() => {
      slider.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    expect(onChange).toHaveBeenCalledWith("medium");
  });

  it("marks data-max when the top effort is selected", () => {
    act(() => {
      root.render(
        createElement(EffortSlider, {
          title: "Effort",
          options: OPTIONS,
          value: "max",
          onChange: () => {},
        }),
      );
    });

    expect(host.querySelector(".effort-slider")?.hasAttribute("data-max")).toBe(
      true,
    );
  });
});
