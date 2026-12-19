// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoicePill } from "./VoicePill";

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

describe("VoicePill", () => {
  it("toggles listening on keyboard Enter and cancels on Escape", () => {
    const onStart = vi.fn();
    const onStop = vi.fn();

    const el = mount(
      createElement(VoicePill, {
        reactive: "simulated",
        onStart,
        onStop,
      }),
    );

    const btn = el.querySelector("button.voice-pill") as HTMLButtonElement | null;
    expect(btn).not.toBeNull();
    expect(btn?.getAttribute("data-state")).toBe("idle");
    expect(btn?.getAttribute("aria-pressed")).toBe("false");

    act(() => {
      btn!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(onStart).toHaveBeenCalledWith({ source: "simulated" });
    expect(btn?.getAttribute("data-state")).toBe("listening");
    expect(btn?.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      btn!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    expect(onStop).toHaveBeenCalledWith(expect.objectContaining({ reason: "escape" }));
    expect(btn?.getAttribute("data-state")).toBe("idle");
    expect(btn?.getAttribute("aria-pressed")).toBe("false");
  });

  it("does not start when disabled", () => {
    const onStart = vi.fn();
    const el = mount(
      createElement(VoicePill, {
        disabled: true,
        reactive: "simulated",
        onStart,
      }),
    );

    const btn = el.querySelector("button.voice-pill") as HTMLButtonElement | null;
    expect(btn?.disabled).toBe(true);

    act(() => {
      btn!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(onStart).not.toHaveBeenCalled();
  });
});
