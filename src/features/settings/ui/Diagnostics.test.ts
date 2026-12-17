// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { save } from "@tauri-apps/plugin-dialog";

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));

const mocks = vi.hoisted(() => ({
  getDiagnosticsSummary: vi.fn(),
  exportDiagnostics: vi.fn(),
  formatDiagnosticsSummary: vi.fn(() => "PulseCode diagnostics summary\nApp version: 0.2.5"),
}));

vi.mock("../model/diagnostics", () => ({
  getDiagnosticsSummary: mocks.getDiagnosticsSummary,
  exportDiagnostics: mocks.exportDiagnostics,
  formatDiagnosticsSummary: mocks.formatDiagnosticsSummary,
}));

import { Diagnostics } from "./Diagnostics";

const summary = {
  appVersion: "0.2.5",
  generatedAt: 1_700_000_000_000,
  os: "Windows NT 10.0",
  arch: "x86_64",
  cpuCount: 16,
  gpu: "Test GPU",
  webview: "WebView2",
  sessionCount: 4,
  projectCount: 2,
  logLineCount: 12,
  crashMarkerCount: 1,
};

let container: HTMLDivElement;
let root: Root;
let writeText: (text: string) => Promise<void>;

async function flush() {
  for (let tick = 0; tick < 4; tick += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.mocked(save).mockReset();
  vi.mocked(save).mockResolvedValue(null);
  mocks.getDiagnosticsSummary.mockReset().mockResolvedValue(summary);
  mocks.exportDiagnostics.mockReset().mockResolvedValue({
    path: "D:/diag.zip",
    bytes: 2048,
    summary,
  });
  mocks.formatDiagnosticsSummary.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("Diagnostics settings", () => {
  it("shows local diagnostics summary and copies it", async () => {
    await act(async () => root.render(createElement(Diagnostics)));
    await flush();
    expect(mocks.getDiagnosticsSummary).toHaveBeenCalled();
    expect(container.textContent).toContain("0.2.5");
    expect(container.textContent).toContain("Test GPU");
    expect(container.textContent).toContain("4 / 2");
    expect(container.textContent).toContain("12 / 1");

    const copy = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Copy summary",
    )!;
    await act(async () => copy.click());
    await flush();
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("App version: 0.2.5"),
    );
    expect(container.textContent).toContain("Summary copied to clipboard");
  });

  it("exports a ZIP bundle to the selected path", async () => {
    vi.mocked(save).mockResolvedValue("D:/diag.zip");
    await act(async () => root.render(createElement(Diagnostics)));
    await flush();
    const exportButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Export diagnostics",
    )!;
    await act(async () => exportButton.click());
    await flush();
    expect(save).toHaveBeenCalledWith({
      defaultPath: "pulsecode-diagnostics-0.2.5.zip",
      filters: [{ name: "ZIP", extensions: ["zip"] }],
    });
    expect(mocks.exportDiagnostics).toHaveBeenCalledWith("D:/diag.zip");
    expect(container.textContent).toContain("Exported diagnostics bundle");
    expect(container.textContent).toContain("D:/diag.zip");
  });
});
