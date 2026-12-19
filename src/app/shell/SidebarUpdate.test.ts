import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { UpdaterPhase, UpdaterSnapshot } from "../model/updater";
import {
  SidebarUpdate,
  SidebarUpdateFooter,
  isSidebarUpdateActionable,
} from "./SidebarUpdate";

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(),
  getBundleType: vi.fn().mockResolvedValue("appimage"),
  BundleType: { Nsis: "nsis", Msi: "msi", Deb: "deb", Rpm: "rpm", AppImage: "appimage", App: "app" },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn(),
  message: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn() }));

describe("isSidebarUpdateActionable", () => {
  it("claims sidebar space for available, downloading, and ready phases", () => {
    const phases: UpdaterPhase[] = [
      "idle",
      "checking",
      "current",
      "available",
      "downloading",
      "ready",
      "error",
    ];
    const actionable = phases.filter((phase) =>
      isSidebarUpdateActionable({ phase, currentVersion: "0.1.37" }),
    );
    expect(actionable).toEqual(["available", "downloading", "ready"]);
  });
});

describe("SidebarUpdate", () => {
  it("offers the update dialog action for an available version", () => {
    const onOpenDialog = vi.fn();
    let capturedClick: (() => void) | undefined;
    function Capture() {
      const tree = SidebarUpdate({
        snapshot: {
          phase: "available",
          currentVersion: "0.1.37",
          availableVersion: "0.1.38",
        },
        onOpenDialog,
      }) as ReactElement<{ onClick: () => void }>;
      capturedClick = tree.props.onClick;
      return tree;
    }
    const markup = renderToStaticMarkup(createElement(Capture));

    expect(markup).toContain("Update to 0.1.38");
    expect(markup).toContain("v0.1.37");
    capturedClick?.();
    expect(onOpenDialog).toHaveBeenCalledOnce();
  });

  it("renders Restart to update when download is ready", () => {
    const markup = renderToStaticMarkup(
      createElement(SidebarUpdate, {
        snapshot: {
          phase: "ready",
          currentVersion: "0.1.37",
          availableVersion: "0.1.38",
        },
      }),
    );

    expect(markup).toContain("Restart to update 0.1.38");
    expect(markup).not.toContain('disabled=""');
  });

  it("reports download progress while remaining clickable to view details/QR", () => {
    const markup = renderToStaticMarkup(
      createElement(SidebarUpdate, {
        snapshot: {
          phase: "downloading",
          currentVersion: "0.1.37",
          availableVersion: "0.1.38",
          progress: 42,
        },
      }),
    );

    expect(markup).toContain("Downloading 42%");
    expect(markup).not.toContain('disabled=""');
  });
});

describe("SidebarUpdateFooter", () => {
  it("stays silent while idle", () => {
    expect(renderToStaticMarkup(createElement(SidebarUpdateFooter, {}))).toBe(
      "",
    );
  });

  it("still shows the post-install card without an update row", () => {
    const markup = renderToStaticMarkup(
      createElement(SidebarUpdateFooter, {
        update: { version: "0.1.37" },
        onOpenWhatsNew: vi.fn(),
        onDismissUpdate: vi.fn(),
      }),
    );

    expect(markup).toContain("Updated to 0.1.37");
    expect(markup).toContain("What&#x27;s new");
    expect(markup).not.toContain("Check for updates");
    expect(markup).not.toContain("Update to");
  });
});
