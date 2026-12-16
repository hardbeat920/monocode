import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SessionReviewScreen } from "@/features/sessions/SessionReviewScreen";
import type { ChangedFile } from "@/features/workspace/types";

const app = vi.hoisted(() => ({
  changes: {
    result: null as { branch: string; files: ChangedFile[] } | null,
    error: null as string | null,
    reload: vi.fn(),
  },
  workspace: {
    sessions: [{ id: "session-1", title: "Review my branch" }],
    sendMessage: vi.fn(async (_id: string, _text: string) => {}),
  },
  alert: vi.fn(),
}));

vi.mock("@/features/connection/useProjectChanges", () => ({
  useProjectChanges: () => app.changes,
}));
vi.mock("@/features/workspace/WorkspaceProvider", () => ({
  useWorkspace: () => app.workspace,
}));
vi.mock("@/features/sessions/SessionScreen", () => ({
  useSessionLayout: () => ({ pageTop: 0, bareBottom: 0 }),
}));
vi.mock("@/ui/alert", () => ({ showAlert: app.alert }));
vi.mock("@/features/changes/diffTheme", () => ({
  MONO: "monospace",
  STATUS_LETTER: { modified: "M", added: "A", deleted: "D", untracked: "U" },
  useDiffTheme: () => ({
    status: {
      modified: "#fbbf24",
      added: "#6ee7b7",
      deleted: "#fda4af",
      untracked: "#38bdf8",
    },
    add: { row: "green-row", gutter: "green-gutter", fg: "green" },
    del: { row: "red-row", gutter: "red-gutter", fg: "red" },
  }),
}));
vi.mock("@/ui/theme", () => {
  const colors = new Proxy({}, { get: () => "#000" });
  return {
    useColors: () => colors,
    themedStyles: (build: (palette: object) => object) => () => build(colors),
  };
});
vi.mock("react-native", () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  ActivityIndicator: () => <span data-spinner />,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  View: ({ children, style }: { children?: ReactNode; style?: object }) => (
    <div style={style}>{children}</div>
  ),
  Text: ({
    children,
    style,
    numberOfLines,
    ellipsizeMode,
  }: {
    children?: ReactNode;
    style?: object;
    numberOfLines?: number;
    ellipsizeMode?: string;
  }) => (
    <span
      style={style}
      data-lines={numberOfLines}
      data-ellipsis={ellipsizeMode}
    >
      {children}
    </span>
  ),
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    accessibilityState,
    style,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    accessibilityState?: { selected?: boolean };
    style?: object;
  }) => (
    <button
      type="button"
      onClick={onPress}
      disabled={disabled}
      aria-label={accessibilityLabel}
      aria-selected={accessibilityState?.selected}
      style={style}
    >
      {children}
    </button>
  ),
  TextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
    placeholder,
  }: {
    value: string;
    onChangeText: (value: string) => void;
    accessibilityLabel?: string;
    placeholder?: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      placeholder={placeholder}
      value={value}
      onInput={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));

const files: ChangedFile[] = [
  {
    relative: "src/a.ts",
    status: "modified",
    additions: 1,
    deletions: 0,
    staged: true,
    unstaged: false,
    lines: [
      {
        kind: "hunk",
        text: "@@ -1,0 +1,1 @@",
        oldNumber: null,
        newNumber: null,
      },
      {
        kind: "add",
        text: "const a = 1;",
        oldNumber: null,
        newNumber: 1,
      },
    ],
  },
  {
    relative: "src/b.ts",
    status: "modified",
    additions: 1,
    deletions: 1,
    staged: false,
    unstaged: true,
    lines: [
      {
        kind: "del",
        text: "const b = 1;",
        oldNumber: 1,
        newNumber: null,
      },
      {
        kind: "add",
        text: "const b = 2;",
        oldNumber: null,
        newNumber: 1,
      },
    ],
  },
];

let container: HTMLDivElement;
let root: Root;

const render = (props: { sessionId?: string | null } = {}) =>
  act(() =>
    root.render(
      <SessionReviewScreen
        projectId="project-1"
        sessionId={
          props.sessionId === undefined
            ? "session-1"
            : (props.sessionId ?? undefined)
        }
        worktreePath="/repo/worktree"
        harness="codex"
      />,
    ),
  );

const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === label ||
      item.textContent?.trim() === label,
  )!;

const fileButton = (path: string) =>
  [...container.querySelectorAll("button")].find((item) =>
    item.getAttribute("aria-label")?.startsWith(`${path},`),
  )!;

const click = (element: HTMLElement) =>
  act(async () => {
    element.click();
  });

const typeComment = (text: string) => {
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Review comment"]',
  )!;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  app.changes.result = { branch: "feature/review", files };
  app.changes.error = null;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SessionReviewScreen", () => {
  it("renders the branch, file list, session title, and selected file diff", () => {
    render();
    const text = container.textContent ?? "";
    expect(text).toContain("feature/review");
    expect(text).toContain("Review my branch");
    expect(text).toContain("2 changed files");
    expect(fileButton("src/a.ts")).toBeDefined();
    expect(fileButton("src/b.ts")).toBeDefined();
    expect(text).toContain("@@ -1,0 +1,1 @@");
    expect(text).toContain("const a = 1;");
    expect(text).not.toContain("const b = 2;");
  });

  it("updates the inline unified diff when another file is selected", async () => {
    render();
    await click(fileButton("src/b.ts"));
    const text = container.textContent ?? "";
    expect(text).toContain("const b = 1;");
    expect(text).toContain("const b = 2;");
    expect(text).not.toContain("const a = 1;");
    expect(fileButton("src/b.ts").getAttribute("aria-selected")).toBe("true");
  });

  it("adds comments on files and sends them to the session", async () => {
    render();
    typeComment("Rename this helper");
    await click(button("Add comment"));
    expect(container.textContent).toContain("Rename this helper");

    await click(fileButton("src/b.ts"));
    typeComment("Simplify the branch");
    await click(button("Add comment"));
    expect(container.textContent).toContain("Simplify the branch");

    await click(button("Send to session"));
    expect(app.workspace.sendMessage).toHaveBeenCalledWith(
      "session-1",
      "Review comments:\n- src/a.ts: Rename this helper\n- src/b.ts: Simplify the branch",
    );
    expect(app.alert).not.toHaveBeenCalled();
    expect(container.textContent).toContain("No comments yet.");
  });

  it("keeps comments local and explains why when there is no session", async () => {
    render({ sessionId: null });
    typeComment("Local note");
    await click(button("Add comment"));
    expect(container.textContent).toContain("Local note");
    expect(container.textContent).toContain("Comments stay local");
    expect(
      [...container.querySelectorAll("button")].find(
        (item) => item.getAttribute("aria-label") === "Send to session",
      ),
    ).toBeUndefined();
    expect(app.workspace.sendMessage).not.toHaveBeenCalled();
  });

  it("shows loading, error with retry, and empty states", async () => {
    app.changes.result = null;
    app.changes.error = null;
    render();
    expect(container.textContent).toContain("Reading changes…");
    expect(container.querySelector("[data-spinner]")).not.toBeNull();

    app.changes.error = "Desktop is offline";
    render();
    expect(container.textContent).toContain("Desktop is offline");
    await click(button("Retry"));
    expect(app.changes.reload).toHaveBeenCalledOnce();

    app.changes.result = { branch: "main", files: [] };
    app.changes.error = null;
    render();
    expect(container.textContent).toContain("No changes to review");
  });
});
