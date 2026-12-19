// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdaterSnapshot } from "../model/updater";

const mocks = vi.hoisted(() => ({
  snapshot: {
    phase: "ready",
    currentVersion: "0.1.3",
    availableVersion: "0.1.4",
    notes: "## Highlights\n- Background downloads",
    android: {
      version: "0.1.4",
      url: "https://github.com/Xenonesis/monocode/releases/download/v0.1.4/PulseCode-0.1.4-android.apk",
    },
  } as UpdaterSnapshot,
  hasInFlight: false,
  installPendingUpdate: vi.fn().mockResolvedValue({ phase: "current", currentVersion: "0.1.4" }),
  stagePendingUpdate: vi.fn().mockResolvedValue({ phase: "ready", currentVersion: "0.1.3" }),
  runUpdateFlow: vi.fn().mockResolvedValue({ phase: "current", currentVersion: "0.1.3" }),
}));

vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn(async () => "data:image/png;base64,android-qr") },
}));
vi.mock("../model/appLifecycle", () => ({
  hasLiveInFlightSessions: () => mocks.hasInFlight,
}));
vi.mock("../model/updater", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model/updater")>();
  return {
    ...actual,
    useUpdaterSnapshot: () => mocks.snapshot,
    installPendingUpdate: (...args: Parameters<typeof actual.installPendingUpdate>) =>
      mocks.installPendingUpdate(...args),
    stagePendingUpdate: (...args: Parameters<typeof actual.stagePendingUpdate>) =>
      mocks.stagePendingUpdate(...args),
    runUpdateFlow: (...args: Parameters<typeof actual.runUpdateFlow>) =>
      mocks.runUpdateFlow(...args),
  };
});

import { UpdateDialog } from "./UpdateDialog";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.hasInFlight = false;
  mocks.installPendingUpdate.mockClear();
  mocks.stagePendingUpdate.mockClear();
  mocks.runUpdateFlow.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => void (await Promise.resolve()));

describe("UpdateDialog", () => {
  it("renders ready state with release notes, Android APK QR, and Restart & Update action", async () => {
    mocks.snapshot = {
      phase: "ready",
      currentVersion: "0.1.3",
      availableVersion: "0.1.4",
      notes: "Background downloads ready",
      android: {
        version: "0.1.4",
        url: "https://github.com/Xenonesis/monocode/releases/download/v0.1.4/PulseCode-0.1.4-android.apk",
      },
    };
    await act(async () => root.render(createElement(UpdateDialog, { onClose: vi.fn() })));
    await settle();

    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Ready to install");
    expect(dialog.textContent).toContain("Android Companion v0.1.4");
    expect(dialog.querySelector("img")?.getAttribute("src")).toContain("android-qr");
    const QRCode = (await import("qrcode")).default;
    expect(QRCode.toDataURL).toHaveBeenCalledWith(
      "https://pulsecode-one.vercel.app/api/download?platform=android",
      expect.any(Object),
    );

    const restartBtn = [...dialog.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Restart & Update"),
    )!;
    await act(async () => restartBtn.click());
    expect(mocks.installPendingUpdate).toHaveBeenCalledOnce();
  });

  it("shows active session warning when AI turns are running and omits Android QR when absent", async () => {
    mocks.hasInFlight = true;
    mocks.snapshot = {
      phase: "ready",
      currentVersion: "0.1.3",
      availableVersion: "0.1.4",
    };
    await act(async () => root.render(createElement(UpdateDialog, { onClose: vi.fn() })));
    await settle();

    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("active AI session is running");
    expect(dialog.querySelector("img")).toBeNull();
  });

  it("renders downloading progress and available download button", async () => {
    mocks.snapshot = {
      phase: "downloading",
      currentVersion: "0.1.3",
      availableVersion: "0.1.4",
      progress: 64,
    };
    await act(async () => root.render(createElement(UpdateDialog, { onClose: vi.fn() })));
    await settle();
    expect(document.body.textContent).toContain("Downloading 64%");

    mocks.snapshot = {
      phase: "available",
      currentVersion: "0.1.3",
      availableVersion: "0.1.4",
    };
    await act(async () => root.render(createElement(UpdateDialog, { onClose: vi.fn() })));
    await settle();
    const btn = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Download Update"),
    )!;
    await act(async () => btn.click());
    expect(mocks.stagePendingUpdate).toHaveBeenCalledOnce();
  });

  it("retries the check, not the download, when a check failed with no update", async () => {
    mocks.snapshot = {
      phase: "error",
      currentVersion: "0.1.3",
      error: "network failed",
    };
    await act(async () => root.render(createElement(UpdateDialog, { onClose: vi.fn() })));
    await settle();

    const retry = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Retry Check"),
    )!;
    await act(async () => retry.click());

    expect(mocks.runUpdateFlow).toHaveBeenCalledWith(true);
    expect(mocks.stagePendingUpdate).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Retry Download");
  });

  it("shows Checking… instead of offering an action while a check runs", async () => {
    mocks.snapshot = {
      phase: "checking",
      currentVersion: "0.1.3",
      availableVersion: "0.1.4",
    };
    await act(async () => root.render(createElement(UpdateDialog, { onClose: vi.fn() })));
    await settle();

    const buttons = [...document.body.querySelectorAll("button")];
    const checking = buttons.find((b) => b.textContent?.includes("Checking…"));
    expect(checking?.disabled).toBe(true);
    expect(buttons.some((b) => b.textContent?.includes("Download Update"))).toBe(
      false,
    );
    expect(buttons.some((b) => b.textContent?.trim() === "Later")).toBe(false);
  });

  it("retries a failed install with its staged package", async () => {
    mocks.snapshot = {
      phase: "error",
      currentVersion: "0.1.3",
      availableVersion: "0.1.4",
      staged: true,
      error: "install failed",
    };
    await act(async () => root.render(createElement(UpdateDialog, { onClose: vi.fn() })));
    await settle();

    const retry = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Retry Install"),
    )!;
    await act(async () => retry.click());

    expect(mocks.installPendingUpdate).toHaveBeenCalledOnce();
    expect(mocks.stagePendingUpdate).not.toHaveBeenCalled();
  });
});
