import { useState } from "react";
import { createRoot } from "react-dom/client";
import { FilePane } from "../../src/features/files/ui/FilePane";
import type { EditorPane } from "../../src/features/workspace/model/layout";
import "../../src/styles/index.css";

const SAMPLE_FILE = Array.from(
  { length: 400 },
  (_, index) =>
    `export function handler_${index}(input: string): string {\n  return input.trim() + "-${index}";\n}`,
).join("\n\n");

Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback: () => 0,
    invoke: async (command: string, args?: Record<string, unknown>) => {
      if (command === "plugin:event|listen") return 0;
      if (command === "plugin:event|unlisten") return;
      if (command === "read_text_file") {
        return `// ${String(args?.path ?? "file.ts")}\n${SAMPLE_FILE}`;
      }
      if (command === "watch_file" || command === "unwatch_file") return;
      if (command === "git_diff_files") return { files: [] };
      if (command === "pty_spawn") return;
      if (command === "pty_attach_or_spawn") {
        return { attached: true, replayBase64: "" };
      }
      if (command === "pty_resize" || command === "pty_kill") return;
      if (command === "pty_status") return { foreground: null };
      if (command === "set_window_glass_enabled") return false;
      throw new Error(`Unexpected fixture command: ${command}`);
    },
  },
});

function initialPane(): EditorPane {
  const files: EditorPane["files"] = [];
  for (let i = 0; i < 7; i += 1) {
    files.push({
      id: `file-${i}`,
      path: `/repo/src/module-${i}.ts`,
      cwd: "/repo",
      pinned: true,
    });
  }
  for (let i = 0; i < 3; i += 1) {
    files.push({
      id: `term-${i}`,
      path: "/repo",
      cwd: "/repo",
      pinned: true,
      terminal: { title: `shell ${i + 1}`, number: i + 1 },
    });
  }
  return {
    id: "pane-bench",
    files,
    activeFileId: "file-0",
  };
}

const noop = () => {};

function Fixture() {
  const [pane, setPane] = useState<EditorPane>(initialPane);
  return (
    <div className="flex h-screen w-screen flex-col bg-neutral-950 text-neutral-100">
      <FilePane
        pane={pane}
        focused
        visible
        dirtyFileIds={new Set()}
        fileErrorCounts={new Map()}
        sessions={[]}
        onFocus={noop}
        onSelectFile={(_paneId, fileId) =>
          setPane((prev) => ({ ...prev, activeFileId: fileId }))
        }
        onCloseFile={noop}
        onCloseOtherFiles={noop}
        onDirtyChange={noop}
        onErrorCountChange={noop}
        onReorderFiles={noop}
        onOpenFile={noop}
        onUpdatePlan={noop}
        onBuildPlan={noop}
      />
    </div>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<Fixture />);
