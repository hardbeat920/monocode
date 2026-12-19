// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorPane } from "../../workspace/model/layout";
import { PANE_HIBERNATE_IDLE_MS } from "../model/paneHibernation";

const renderedEditors = new Map<string, boolean>();
const renderedTerminals = new Map<string, boolean>();

vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../platform/tauri/platform")
  >()),
}));

vi.mock("./FileEditor", () => ({
  FileEditor: ({
    path,
    hibernated = false,
  }: {
    path: string;
    hibernated?: boolean;
  }) => {
    renderedEditors.set(path, hibernated);
    return hibernated
      ? null
      : createElement("div", { "data-testid": `editor:${path}` });
  },
}));

vi.mock("../../terminal/ui/TerminalView", () => ({
  TerminalView: ({
    id,
    hibernated = false,
  }: {
    id: string;
    hibernated?: boolean;
  }) => {
    renderedTerminals.set(id, hibernated);
    return hibernated
      ? null
      : createElement("div", { "data-testid": `terminal:${id}` });
  },
}));

vi.mock("./BinaryFileView", () => ({
  BinaryFileView: () => null,
}));

vi.mock("../../source-control/ui/CommitDiff", () => ({
  CommitDiff: () => null,
}));

vi.mock("../../source-control/ui/SessionChangesDiff", () => ({
  SessionChangesDiff: () => null,
}));

vi.mock("../../source-control/ui/workingTreeDiffSurface", () => ({
  WorkingTreeDiffSurface: () => null,
}));

import { FilePane } from "./FilePane";

function makePane(activeFileId: string): EditorPane {
  return {
    id: "pane-1",
    activeFileId,
    files: [
      { id: "file-a", path: "/repo/a.ts", cwd: "/repo", pinned: true },
      { id: "file-b", path: "/repo/b.ts", cwd: "/repo", pinned: true },
      {
        id: "term-1",
        path: "/repo",
        cwd: "/repo",
        pinned: true,
        terminal: { title: "bash", number: 1 },
      },
    ],
  };
}

describe("FilePane hibernation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    renderedEditors.clear();
    renderedTerminals.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("hibernates clean inactive editors and terminals after 60s and leaves dirty editors awake", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    const dirty = new Set(["file-b"]);
    const baseProps = {
      pane: makePane("file-a"),
      focused: true,
      visible: true,
      dirtyFileIds: dirty,
      fileErrorCounts: new Map<string, number>(),
      sessions: [],
      onFocus: () => {},
      onSelectFile: () => {},
      onCloseFile: () => {},
      onCloseOtherFiles: () => {},
      onDirtyChange: () => {},
      onErrorCountChange: () => {},
      onReorderFiles: () => {},
      onOpenFile: () => {},
      onUpdatePlan: () => {},
      onBuildPlan: () => {},
    };

    try {
      await act(async () => {
        root.render(createElement(FilePane, baseProps));
      });

      expect(renderedEditors.get("/repo/a.ts")).toBe(false);
      expect(renderedEditors.get("/repo/b.ts")).toBe(false);
      expect(renderedTerminals.get("term-1")).toBe(false);

      await act(async () => {
        vi.advanceTimersByTime(PANE_HIBERNATE_IDLE_MS);
      });

      // Active file-a stays awake; dirty file-b stays awake; idle clean terminal hibernates.
      expect(renderedEditors.get("/repo/a.ts")).toBe(false);
      expect(renderedEditors.get("/repo/b.ts")).toBe(false);
      expect(renderedTerminals.get("term-1")).toBe(true);

      // Switching pane focus to terminal wakes it immediately and starts 60s idle for clean file-a.
      await act(async () => {
        root.render(
          createElement(FilePane, {
            ...baseProps,
            pane: makePane("term-1"),
          }),
        );
      });
      expect(renderedTerminals.get("term-1")).toBe(false);

      await act(async () => {
        vi.advanceTimersByTime(PANE_HIBERNATE_IDLE_MS);
      });
      expect(renderedEditors.get("/repo/a.ts")).toBe(true);
      expect(renderedEditors.get("/repo/b.ts")).toBe(false);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});
