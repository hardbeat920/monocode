// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectBackgroundDialog } from "./ProjectBackgroundDialog";
import {
  loadProjectChatBackgroundSettings,
  saveProjectChatBackgroundSettings,
} from "../model/projectChatBackground";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));

let root: Root;
let container: HTMLDivElement;

function mockLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockLocalStorage();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("Preview unavailable in test");
    }),
  );
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("project background dialog", () => {
  it("offers only the image when locked to a dimmed Haze", async () => {
    saveProjectChatBackgroundSettings("mono:a", {
      path: "/backgrounds/mono.png",
      emptyOpacity: 0.24,
      sessionOpacity: 0.24,
      scope: "all",
      effect: "gradient-blur",
    });

    await act(async () =>
      root.render(
        createElement(ProjectBackgroundDialog, {
          project: "mono:a",
          name: "MonoCrab",
          locked: true,
          onClose: vi.fn(),
        }),
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Change image");
    expect(dialog.textContent).toContain("Remove background image");
    expect(dialog.textContent).not.toContain("Background effect");
    expect(
      dialog.querySelector(
        'input[aria-label="Project background visibility in empty chats"]',
      ),
    ).toBeNull();
    expect(
      dialog.querySelector(
        'input[aria-label="Project background visibility in sessions"]',
      ),
    ).toBeNull();
    expect(
      dialog.querySelector('input[aria-label="Background zoom"]'),
    ).not.toBeNull();
    expect(dialog.querySelector('[role="radiogroup"]')).toBeNull();
    expect(dialog.querySelector(".gradient-blur-background")).not.toBeNull();
  });

  it("changes the effect only for the selected project", async () => {
    saveProjectChatBackgroundSettings("/work/alpha", {
      path: "/backgrounds/alpha.png",
      emptyOpacity: 0.2,
      sessionOpacity: 0.3,
      scope: "all",
      effect: "none",
    });
    saveProjectChatBackgroundSettings("/work/beta", {
      path: "/backgrounds/beta.png",
      emptyOpacity: 0.2,
      sessionOpacity: 0.3,
      scope: "all",
      effect: "ascii",
    });

    await act(async () =>
      root.render(
        createElement(ProjectBackgroundDialog, {
          project: "/work/alpha",
          name: "Alpha",
          onClose: vi.fn(),
        }),
      ),
    );
    const dialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-modal="true"]',
    )!;
    expect(dialog.className).toContain("max-h-[calc(100dvh-32px)]");
    expect(dialog.parentElement?.className).toContain("top-1/2");
    expect(dialog.parentElement?.className).toContain("-translate-y-1/2");

    const heading = Array.from(dialog.querySelectorAll("span")).find(
      (node) => node.textContent === "Background effect",
    )!;
    expect(heading.nextElementSibling?.textContent).toBe(
      "Shows the original artwork.",
    );
    expect(
      heading.parentElement?.nextElementSibling?.querySelector(
        '[aria-label="Project background effect: None"]',
      ),
    ).not.toBeNull();

    const trigger = document.querySelector<HTMLButtonElement>(
      '[aria-label="Project background effect: None"]',
    )!;
    expect(trigger.className).toContain("bg-transparent");
    expect(trigger.className).not.toContain("bg-background-base");
    await act(async () => trigger.click());
    const dither = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[role="listbox"][aria-label="Project background effect"] [role="option"]',
      ),
    ).find((option) => option.textContent?.includes("Dither"))!;
    await act(async () => dither.click());

    expect(trigger.getAttribute("aria-label")).toBe(
      "Project background effect: Dither",
    );
    expect(loadProjectChatBackgroundSettings("/work/alpha")?.effect).toBe(
      "dither",
    );
    expect(loadProjectChatBackgroundSettings("/work/beta")?.effect).toBe(
      "ascii",
    );
  });

  it("previews a project Haze background with its own image and visibility", async () => {
    saveProjectChatBackgroundSettings("/work/alpha", {
      path: "/backgrounds/alpha.png",
      emptyOpacity: 0.35,
      sessionOpacity: 0.55,
      scope: "empty",
      effect: "gradient-blur",
    });
    await act(async () =>
      root.render(
        createElement(ProjectBackgroundDialog, {
          project: "/work/alpha",
          name: "Alpha",
          onClose: vi.fn(),
        }),
      ),
    );

    const preview = document.querySelector<HTMLElement>(
      ".gradient-blur-background",
    )!;
    expect(preview.style.opacity).toBe("0.35");
    expect(preview.style.getPropertyValue("--chat-background-image")).toContain(
      "alpha.png",
    );
    expect(loadProjectChatBackgroundSettings("/work/alpha")?.effect).toBe(
      "gradient-blur",
    );
    expect(
      document.querySelector('[aria-label="Project background effect: Haze"]'),
    ).not.toBeNull();
  });

  it("zooms, switches preview mode, and resets framing per project", async () => {
    saveProjectChatBackgroundSettings("/work/alpha", {
      path: "/backgrounds/alpha.png",
      emptyOpacity: 0.25,
      sessionOpacity: 0.5,
      scope: "all",
      effect: "none",
    });
    await act(async () =>
      root.render(
        createElement(ProjectBackgroundDialog, {
          project: "/work/alpha",
          name: "Alpha",
          onClose: vi.fn(),
        }),
      ),
    );

    const zoomIn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Zoom in"]',
    )!;
    await act(async () => zoomIn.click());
    expect(loadProjectChatBackgroundSettings("/work/alpha")?.zoom).toBeCloseTo(
      1.1,
      2,
    );

    const sessionToggle = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === "Session")!;
    await act(async () => sessionToggle.click());
    expect(
      document
        .querySelector<HTMLElement>("[data-background-preview-stage]")
        ?.getAttribute("data-preview-mode"),
    ).toBe("session");

    const reset = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        "[data-background-framing-bar] button",
      ),
    ).find((button) => button.textContent === "Reset")!;
    await act(async () => reset.click());
    const saved = loadProjectChatBackgroundSettings("/work/alpha")!;
    expect(saved.zoom).toBe(1);
    expect(saved.positionX).toBe(0.5);
    expect(saved.positionY).toBe(0.5);
  });
});
