// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MenuBar } from "./MenuBar";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../model/updater", () => ({
  runUpdateFlow: vi.fn().mockResolvedValue({ phase: "current" }),
}));

const noop = () => {};

function renderMenuBar() {
  return createElement(MenuBar, {
    onNew: noop,
    onToggleSidebar: noop,
    onToggleSessionSidebar: noop,
  });
}

let container: HTMLDivElement;
let root: Root;

function menuBar() {
  return [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "File",
  )!;
}

function menuOpen() {
  return document.body.querySelector('[role="menu"]') != null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("MenuBar dismissal", () => {
  it("hides an Alt-revealed bar on Escape and on a click outside", async () => {
    await act(async () => root.render(renderMenuBar()));
    expect(menuBar()).toBeUndefined();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt" }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
    });
    expect(menuBar()).toBeDefined();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(menuBar()).toBeUndefined();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt" }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
    });
    await act(async () => {
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      );
    });
    expect(menuBar()).toBeUndefined();
  });

  it("keeps a menu closed when its trigger click follows the dismissing pointerdown", async () => {
    await act(async () => root.render(renderMenuBar()));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt" }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
    });

    await act(async () => menuBar().click());
    expect(menuOpen()).toBe(true);

    await act(async () => {
      menuBar().dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      );
      menuBar().click();
    });
    expect(menuOpen()).toBe(false);
  });

  it("dismisses an open dropdown on Escape and on a click outside it", async () => {
    await act(async () => root.render(renderMenuBar()));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt" }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
    });

    await act(async () => menuBar().click());
    expect(menuOpen()).toBe(true);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(menuOpen()).toBe(false);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt" }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
    });
    await act(async () => menuBar().click());
    expect(menuOpen()).toBe(true);

    await act(async () => {
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      );
    });
    expect(menuOpen()).toBe(false);
  });
});
