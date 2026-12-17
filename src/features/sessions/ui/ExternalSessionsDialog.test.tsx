// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, bindMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  bindMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

vi.mock("../../../integrations/harness", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../integrations/harness")>();
  return {
    ...actual,
    bindHarnessSession: bindMock,
    listAcpExternalSessions: vi.fn(async () => []),
    replayAcpExternalSession: vi.fn(async () => null),
  };
});

import { ExternalSessionsDialog } from "./ExternalSessionsDialog";

describe("ExternalSessionsDialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    invokeMock.mockReset();
    bindMock.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("renders discovered sessions, previews transcript, and imports + binds", async () => {
    const sample = {
      providerSessionId: "claude-ext-1",
      harness: "claude",
      cwd: "/repo/app",
      title: "Fix sidebar filter",
      preview: "Fix sidebar filter",
      model: "claude-sonnet-4-6",
      messageCount: 2,
      createdAt: 1_764_000_000_000,
      updatedAt: 1_764_000_060_000,
      cwdExists: true,
      sourceKind: "disk",
    };

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "external_sessions_list") return [sample];
      if (cmd === "external_session_read") {
        return {
          summary: sample,
          messages: [
            { id: "m1", role: "user", text: "Fix sidebar filter" },
            { id: "m2", role: "assistant", text: "Filter fixed cleanly." },
          ],
        };
      }
      if (cmd === "session_upsert") {
        return {
          id: "imp-1",
          cwd: "/repo/app",
          harness: "claude",
          model: "claude:claude-sonnet-4-6",
          runtimeMode: "supervised",
          title: "Fix sidebar filter",
          providerSessionId: "claude-ext-1",
          createdAt: 1,
          updatedAt: 2,
          additions: 0,
          deletions: 0,
        };
      }
      return null;
    });

    const onImported = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        createElement(ExternalSessionsDialog, {
          projectCwd: "/repo/app",
          existingSessions: [],
          onClose,
          onOpenExistingSession: vi.fn(),
          onSessionImported: onImported,
        }),
      );
    });

    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain("Fix sidebar filter");
    expect(dialog.textContent).toContain("Filter fixed cleanly.");

    const importBtn = [...dialog.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Import & Resume"),
    )!;
    expect(importBtn).toBeTruthy();

    await act(async () => {
      importBtn.click();
    });

    expect(onImported).toHaveBeenCalledOnce();
    expect(bindMock).toHaveBeenCalledWith(
      "claude",
      expect.any(String),
      "claude-ext-1",
      "/repo/app",
    );
    expect(onClose).toHaveBeenCalledOnce();
  });
});
