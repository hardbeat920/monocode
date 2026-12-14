// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { DEFAULT_AVAILABLE } = vi.hoisted(() => ({
  DEFAULT_AVAILABLE: (harness: string) => harness === "grok",
}));

vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => 0,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: vi.fn(DEFAULT_AVAILABLE),
  probeHarnessAvailability: () => Promise.resolve(),
  subscribeHarnessAvailability: () => () => undefined,
}));

vi.mock("../../../integrations/harness/core/registry", () => ({
  refreshHarnessCatalogs: () => Promise.resolve(),
}));

import { SecondOpinionButton } from "./SecondOpinionButton";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { resetHarnessModelOverlays, setHarnessModels } from "../model/models";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setHarnessModels("grok", [
    {
      id: "grok:review",
      harness: "grok",
      name: "Review Model",
      settings: [
        {
          id: "effort",
          label: "Reasoning",
          kind: "select",
          value: "high",
          options: [
            { value: "xhigh", label: "Extra High" },
            { value: "high", label: "High" },
            { value: "low", label: "Low" },
          ],
        },
      ],
    },
    {
      id: "grok:quick",
      harness: "grok",
      name: "Quick Model",
    },
  ]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  resetHarnessModelOverlays();
  vi.mocked(isHarnessAvailable).mockImplementation(DEFAULT_AVAILABLE);
  container.remove();
  vi.unstubAllGlobals();
});

function hover(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
}

function keyDown(target: EventTarget, key: string) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

function inputText(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("secondary model target picker", () => {
  it("opens effort beside a hovered model and selects both atomically", () => {
    const onPick = vi.fn();
    act(() =>
      root.render(
        createElement(SecondOpinionButton, {
          from: "cursor",
          onPick,
        }),
      ),
    );

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Second opinion"]')!
        .click(),
    );
    const provider = [...document.querySelectorAll('[role="menuitem"]')].find(
      (row) => row.textContent?.includes("Grok Build"),
    )!;
    hover(provider);

    const modelMenu = document.querySelector(
      '[role="menu"][aria-label="Grok Build models"]',
    )!;
    const model = [...modelMenu.querySelectorAll('[role="menuitem"]')].find(
      (row) => row.textContent?.includes("Review Model"),
    )!;
    hover(model);

    expect(onPick).not.toHaveBeenCalled();
    const effortMenu = document.querySelector(
      '[role="menu"][aria-label="Review Model effort"]',
    )!;
    expect(effortMenu).toBeTruthy();
    const extraHigh = [
      ...effortMenu.querySelectorAll<HTMLButtonElement>(
        '[role="menuitemradio"]',
      ),
    ].find((option) => option.textContent === "Extra High")!;
    act(() => extraHigh.click());

    expect(onPick).toHaveBeenCalledWith({
      harness: "grok",
      model: "grok:review",
      modelSettings: { effort: "xhigh" },
    });
  });

  it("filters models from the submenu search and picks with Enter", () => {
    const onPick = vi.fn();
    act(() =>
      root.render(
        createElement(SecondOpinionButton, {
          from: "cursor",
          onPick,
        }),
      ),
    );

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Second opinion"]')!
        .click(),
    );
    const provider = [...document.querySelectorAll('[role="menuitem"]')].find(
      (row) => row.textContent?.includes("Grok Build"),
    )!;
    hover(provider);

    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search models"]',
    )!;
    const modelMenu = document.querySelector(
      '[role="menu"][aria-label="Grok Build models"]',
    )!;
    inputText(search, "missing");
    expect(modelMenu.textContent).toContain("No matching models");

    inputText(search, "quick");
    expect(modelMenu.textContent).toContain("Quick Model");
    expect(modelMenu.textContent).not.toContain("Review Model");

    keyDown(search, "Enter");
    expect(onPick).toHaveBeenCalledWith({
      harness: "grok",
      model: "grok:quick",
      modelSettings: {},
    });
  });

  it("selects a model without effort directly", () => {
    const onPick = vi.fn();
    act(() =>
      root.render(
        createElement(SecondOpinionButton, {
          from: "cursor",
          onPick,
        }),
      ),
    );

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Second opinion"]')!
        .click(),
    );
    const provider = [...document.querySelectorAll('[role="menuitem"]')].find(
      (row) => row.textContent?.includes("Grok Build"),
    )!;
    hover(provider);
    const quick = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="menu"][aria-label="Grok Build models"] [role="menuitem"]',
      ),
    ].find((row) => row.textContent?.includes("Quick Model"))!;
    act(() => quick.click());

    expect(onPick).toHaveBeenCalledWith({
      harness: "grok",
      model: "grok:quick",
      modelSettings: {},
    });
  });

  it("hides the current model from a same-harness second opinion", () => {
    const onPick = vi.fn();
    act(() =>
      root.render(
        createElement(SecondOpinionButton, {
          from: "grok",
          fromModel: "grok:review",
          onPick,
          includeCurrent: true,
          excludeFromModel: true,
        }),
      ),
    );

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Second opinion"]')!
        .click(),
    );
    const provider = [...document.querySelectorAll('[role="menuitem"]')].find(
      (row) => row.textContent?.includes("Grok Build"),
    )!;
    hover(provider);

    const modelLabels = [
      ...document.querySelectorAll(
        '[role="menu"][aria-label="Grok Build models"] [role="menuitem"]',
      ),
    ].map((row) => row.textContent);
    expect(modelLabels.some((text) => text?.includes("Review Model"))).toBe(
      false,
    );
    expect(modelLabels.some((text) => text?.includes("Quick Model"))).toBe(
      true,
    );
  });

  it("disables the second-opinion button once the current model is the only one left", () => {
    setHarnessModels("grok", [
      { id: "grok:review", harness: "grok", name: "Review Model" },
    ]);
    const onPick = vi.fn();
    act(() =>
      root.render(
        createElement(SecondOpinionButton, {
          from: "grok",
          fromModel: "grok:review",
          onPick,
          includeCurrent: true,
          excludeFromModel: true,
        }),
      ),
    );

    const button = container.querySelector<HTMLButtonElement>(
      '[aria-label="No different model available for a second opinion"]',
    );
    expect(button).toBeTruthy();
    expect(button?.disabled).toBe(true);
  });

  it("keeps the button enabled for an installed provider whose catalog has not loaded yet", () => {
    // Codex has no built-in fallback list in MODELS, so modelsFor("codex")
    // is empty until its live catalog loads. If it is the only other
    // installed provider, the button must stay enabled so the menu can
    // open and refreshHarnessCatalogs can populate it - not get disabled
    // first because the (not yet loaded) list looks empty.
    vi.mocked(isHarnessAvailable).mockImplementation(
      (harness: string) => harness === "codex",
    );
    const onPick = vi.fn();
    act(() =>
      root.render(
        createElement(SecondOpinionButton, {
          from: "cursor",
          fromModel: "cursor:main",
          onPick,
          includeCurrent: true,
          excludeFromModel: true,
        }),
      ),
    );

    const button = container.querySelector<HTMLButtonElement>(
      '[aria-label="Second opinion"]',
    );
    expect(button).toBeTruthy();
    expect(button?.disabled).toBe(false);
  });
});
