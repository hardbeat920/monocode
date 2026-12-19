// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MicPermissionModal } from "./MicPermissionModal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe("MicPermissionModal", () => {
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

  it("renders prompt mode and fires Allow / Not now callbacks", () => {
    const onAllow = vi.fn();
    const onDeny = vi.fn();

    act(() => {
      root.render(
        createElement(MicPermissionModal, {
          mode: "prompt",
          onAllow,
          onDeny,
        }),
      );
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Allow microphone access");
    expect(dialog?.textContent).toContain("Voice dictation in PulseCode");

    const buttons = Array.from(dialog?.querySelectorAll("button") ?? []);
    const allowBtn = buttons.find((b) =>
      b.textContent?.includes("Allow microphone"),
    );
    const denyBtn = buttons.find((b) => b.textContent?.includes("Not now"));
    expect(allowBtn).toBeTruthy();
    expect(denyBtn).toBeTruthy();

    act(() => {
      allowBtn?.click();
      denyBtn?.click();
    });
    expect(onAllow).toHaveBeenCalledTimes(1);
    expect(onDeny).toHaveBeenCalledTimes(1);
  });

  it("renders blocked mode when system permission is denied", () => {
    const onAllow = vi.fn();
    const onDeny = vi.fn();

    act(() => {
      root.render(
        createElement(MicPermissionModal, {
          mode: "blocked",
          onAllow,
          onDeny,
        }),
      );
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Microphone access blocked");
    expect(dialog?.textContent).toContain("Try again");
    expect(dialog?.textContent).toContain("Close");
  });
});
