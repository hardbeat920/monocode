// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QuickPermissions } from "./QuickPermissions";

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

function renderPermissions(
  harness: "claude" = "claude",
  value: "supervised" | "full-access" = "supervised",
) {
  act(() =>
    root.render(
      createElement(QuickPermissions, {
        value,
        onChange,
        onClose,
        harness,
      }),
    ),
  );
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

it("shows all four modes when the policy allows full access", () => {
  setPolicy("claude", "full");
  renderPermissions();
  const options =
    container.querySelectorAll<HTMLButtonElement>('[role="option"]');
  expect(options).toHaveLength(4);
  expect(options[0].getAttribute("aria-selected")).toBe("true");
  act(() => options[3].click());
  expect(onChange).toHaveBeenCalledWith("full-access");
  expect(onClose).toHaveBeenCalledOnce();
});

it("hides modes above the provider policy ceiling", () => {
  renderPermissions();
  const options =
    container.querySelectorAll<HTMLButtonElement>('[role="option"]');
  expect(options).toHaveLength(2);
  expect(options[0].textContent).toContain("Supervised");
  expect(options[1].textContent).toContain("Auto-accept edits");
  expect(container.textContent).toContain("permission policy");
  expect(container.textContent).not.toContain("Full access");
});

it("shows the capped effective mode as selected for a legacy value", () => {
  renderPermissions("claude", "full-access");
  const options =
    container.querySelectorAll<HTMLButtonElement>('[role="option"]');
  expect(options).toHaveLength(2);
  expect(options[1].getAttribute("aria-selected")).toBe("true");
});

it("selects permissions with arrow keys and Enter", () => {
  renderPermissions();
  const menu = container.querySelector('[role="listbox"]')!;
  expect(document.activeElement).toBe(menu);
  act(() =>
    menu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    ),
  );
  act(() =>
    menu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    ),
  );
  expect(onChange).toHaveBeenCalledWith("auto-accept-edits");
  expect(onClose).toHaveBeenCalledOnce();
});

it("dismisses on Escape without changing permissions", () => {
  renderPermissions();
  act(() =>
    container
      .querySelector('[role="listbox"]')!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
  );
  expect(onChange).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});
