// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import type * as TauriCore from "@tauri-apps/api/core";
import { Storage } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileEditor } from "./FileEditor";

const bridge = vi.hoisted(() => ({
  content: Array.from(
    { length: 40 },
    (_, i) => `export const line_${i} = ${i};`,
  ).join("\n"),
  readCalls: 0,
}));

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof TauriCore>()),
  invoke: async (command: string) => {
    if (command === "read_text_file") {
      bridge.readCalls += 1;
      return bridge.content;
    }
    if (command === "stat_files") return [];
    return undefined;
  },
}));

describe("FileEditor hibernation snapshot & restore", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    bridge.readCalls = 0;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("localStorage", new Storage());
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("unmounts CodeMirror during hibernation and restores cursor & scroll on wake", async () => {
    const props = {
      path: "/repo/sample.ts",
      cwd: "/repo",
      active: false,
      hibernated: false,
      onDirtyChange: () => {},
    };

    await act(async () => {
      root.render(createElement(FileEditor, props));
    });
    await act(async () =>
      vi.waitFor(() =>
        expect(container.querySelector(".cm-editor")).not.toBeNull(),
      ),
    );

    const viewBefore = EditorView.findFromDOM(
      container.querySelector(".cm-editor") as HTMLElement,
    )!;
    expect(viewBefore).not.toBeNull();
    await act(async () => {
      viewBefore.dispatch({
        selection: { anchor: 20, head: 26 },
      });
    });
    viewBefore.scrollDOM.scrollTop = 140;
    const readsBeforeHibernate = bridge.readCalls;
    expect(readsBeforeHibernate).toBeGreaterThanOrEqual(1);

    // Enter hibernation: CodeMirror DOM unmounts, snapshot preserved inside FileEditor.
    await act(async () => {
      root.render(
        createElement(FileEditor, {
          ...props,
          active: false,
          hibernated: true,
        }),
      );
    });
    expect(container.querySelector(".cm-editor")).toBeNull();
    const readsAtHibernateStart = bridge.readCalls;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(bridge.readCalls).toBe(readsAtHibernateStart);

    // Wake up: reloads from disk and restores previous cursor selection & scrollTop.
    await act(async () => {
      root.render(
        createElement(FileEditor, {
          ...props,
          active: false,
          hibernated: false,
        }),
      );
    });
    await act(async () =>
      vi.waitFor(() =>
        expect(container.querySelector(".cm-editor")).not.toBeNull(),
      ),
    );
    expect(bridge.readCalls).toBeGreaterThan(readsAtHibernateStart);

    const viewAfter = EditorView.findFromDOM(
      container.querySelector(".cm-editor") as HTMLElement,
    )!;
    expect(viewAfter.state.selection.main.anchor).toBe(20);
    expect(viewAfter.state.selection.main.head).toBe(26);
    await vi.waitFor(() => expect(viewAfter.scrollDOM.scrollTop).toBe(140));
  });
});
