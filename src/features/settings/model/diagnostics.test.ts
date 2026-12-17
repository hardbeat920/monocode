// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  exportDiagnostics,
  formatDiagnosticsSummary,
  getDiagnosticsSummary,
  logDiagnostics,
  type DiagnosticsSummary,
} from "./diagnostics";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function setTauriRuntime(present: boolean) {
  const win = window as unknown as { __TAURI_INTERNALS__?: unknown };
  if (present) win.__TAURI_INTERNALS__ = {};
  else delete win.__TAURI_INTERNALS__;
}

const summary: DiagnosticsSummary = {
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

describe("diagnostics client model", () => {
  afterEach(() => {
    vi.mocked(invoke).mockReset();
    setTauriRuntime(false);
  });

  it("requests a summary with frontend context", async () => {
    vi.mocked(invoke).mockResolvedValue(summary);
    const frontend = { platform: "Win32", gpu: "Test GPU" };
    await expect(getDiagnosticsSummary(frontend)).resolves.toEqual(summary);
    expect(invoke).toHaveBeenCalledWith("diagnostics_summary", { frontend });
  });

  it("exports a bundle through the dialog path", async () => {
    vi.mocked(invoke).mockResolvedValue({
      path: "D:/diag.zip",
      bytes: 2048,
      summary,
    });
    const result = await exportDiagnostics("D:/diag.zip", { platform: "Win32" });
    expect(invoke).toHaveBeenCalledWith("diagnostics_export", {
      out: "D:/diag.zip",
      frontend: { platform: "Win32" },
    });
    expect(result.path).toBe("D:/diag.zip");
  });

  it("logs only inside the desktop runtime", async () => {
    setTauriRuntime(false);
    logDiagnostics("error", "boom");
    expect(invoke).not.toHaveBeenCalled();

    setTauriRuntime(true);
    vi.mocked(invoke).mockResolvedValue(undefined);
    logDiagnostics("error", "boom");
    expect(invoke).toHaveBeenCalledWith("diagnostics_log", {
      level: "error",
      message: "boom",
    });
  });

  it("formats a copyable summary without implying upload", () => {
    const text = formatDiagnosticsSummary(summary);
    expect(text).toContain("App version: 0.2.5");
    expect(text).toContain("OS: Windows NT 10.0 (x86_64)");
    expect(text).toContain("GPU: Test GPU");
    expect(text).toContain("Sessions: 4");
    expect(text).toContain("No automatic upload");
  });
});
