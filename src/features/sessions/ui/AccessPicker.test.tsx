// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../shared/ui/Popover", () => ({
  Popover: ({ children }: { children?: ReactNode }) => children,
}));

import { AccessPicker } from "./AccessPicker";

const MODES = ["supervised", "auto-accept-edits", "full-access"] as const;

let container: HTMLDivElement;
let root: Root;
const onChange = vi.fn();
const onClose = vi.fn();

function mockLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
      clear: () => data.clear(),
      key: (index: number) => [...data.keys()][index] ?? null,
      get length() {
        return data.size;
      },
    },
    configurable: true,
  });
}

function setPolicy(harness: string, profile: "safe" | "standard" | "full") {
  localStorage.setItem(
    "pulsecode.agentPolicy.profiles",
    JSON.stringify({ [harness]: profile }),
  );
}

function renderPicker(value: "supervised" | "full-access" = "supervised") {
  act(() =>
    root.render(
      createElement(AccessPicker, {
        value,
        onChange,
        onClose,
        modes: MODES,
        harness: "omp",
      }),
    ),
  );
}

function openPicker() {
  const trigger = container.querySelector<HTMLButtonElement>(
    "[data-access-picker-trigger]",
  )!;
  act(() => trigger.click());
  return trigger;
}

beforeEach(() => {
  mockLocalStorage();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("hides modes above the provider policy ceiling", () => {
  renderPicker();
  openPicker();
  const options =
    container.querySelectorAll<HTMLButtonElement>('[role="option"]');
  expect(options).toHaveLength(2);
  expect(options[0].textContent).toContain("Supervised");
  expect(options[1].textContent).toContain("Auto-accept edits");
  expect(container.textContent).not.toContain("Full access");
  expect(container.textContent).toContain("permission policy");
});

it("shows all modes and applies full access when the policy allows it", () => {
  setPolicy("omp", "full");
  renderPicker();
  openPicker();
  const options =
    container.querySelectorAll<HTMLButtonElement>('[role="option"]');
  expect(options).toHaveLength(3);
  expect(options[2].textContent).toContain("Full access");
  act(() => options[2].click());
  expect(onChange).toHaveBeenCalledWith("full-access");
  expect(onClose).toHaveBeenCalledOnce();
});

it("shows the capped effective mode for a legacy full-access session", () => {
  renderPicker("full-access");
  const trigger = container.querySelector<HTMLButtonElement>(
    "[data-access-picker-trigger]",
  )!;
  expect(trigger.textContent).toContain("Auto-accept edits");
  expect(trigger.querySelector("[data-policy-capped]")).toBeTruthy();
  openPicker();
  const options =
    container.querySelectorAll<HTMLButtonElement>('[role="option"]');
  expect(options).toHaveLength(2);
  expect(options[1].getAttribute("aria-selected")).toBe("true");
});
