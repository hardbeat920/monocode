// @vitest-environment happy-dom
import { act, createElement, StrictMode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatSessionTitle } from "../../features/sessions/model/session";
import { formatReminderTime } from "../../features/sessions/model/sessionReminders";
import { Sidebar } from "./Sidebar";
import { saveProjectRailOrder } from "../../features/projects/model/recents";
import {
  loadSessionFolders,
  saveSessionFolders,
} from "../../features/sessions/model/sessionFolders";
import { useProjectDiffStats } from "../../features/source-control/hooks/useProjectDiffStats";
import { copyText } from "../../platform/tauri/clipboard";
import {
  createPulseAgent,
  savePulseAgentSessionId,
} from "../../features/pulses/model/mono";
import { daemonPulsesStore } from "../../features/orchestration/model/daemonPulses";

// Keep native services out of these menu/input interaction tests.
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: vi.fn(() => null),
}));
vi.mock("../../features/source-control/hooks/useGitFileStatuses", () => ({
  useGitFileStatuses: () => ({ files: new Map(), dirs: new Map() }),
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("../../features/files/ui/FileTree", () => ({
  FileTree: ({ cwd, rootLabel }: { cwd: string; rootLabel?: string }) =>
    createElement("div", { "data-explorer-cwd": cwd }, rootLabel),
}));
vi.mock("../../platform/tauri/clipboard", () => ({
  copyText: vi.fn().mockResolvedValue(undefined),
}));

let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof Sidebar>;

function render() {
  root.render(createElement(Sidebar, props));
}

function card(): HTMLElement {
  return container.querySelector('[data-session-card="session-1"]')!;
}

function renameInput(): HTMLInputElement {
  return container.querySelector("input:not([placeholder])")!;
}

function projectSearchInput(): HTMLInputElement | null {
  return document.querySelector('input[placeholder="Search projects..."]');
}

function pressKey(target: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  act(() => target.dispatchEvent(event));
  return event;
}

function typeTitle(input: HTMLInputElement, title: string) {
  // Use the native setter so React sees a user change, not its own value write.
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  act(() => {
    setter.call(input, title);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function startRename() {
  act(() => {
    card().dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
  });
  const rename = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
  ).find((item) => item.textContent?.startsWith("Rename"))!;
  expect(rename.disabled).toBe(false);
  act(() => rename.click());
  return renameInput();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(copyText).mockReset().mockResolvedValue(undefined);
  vi.mocked(useProjectDiffStats).mockReturnValue(null);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  props = {
    cwd: "/workspace/project",
    open: true,
    sessions: [
      {
        id: "session-1",
        cwd: "/workspace/project",
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        title: formatSessionTitle("codex", "Original conversation"),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
    busySessionIds: new Set(["session-1"]),
    approvalSessionIds: new Set(),
    activeSessionId: "session-1",
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn((id: string, title: string) => {
      props = {
        ...props,
        sessions: props.sessions.map((session) =>
          session.id === id
            ? { ...session, title: formatSessionTitle(session.harness, title) }
            : session,
        ),
      };
      render();
    }),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  daemonPulsesStore.resetForTests();
});

describe("project swipe navigation", () => {
  it("starts a short swipe transition immediately while the destination is loading", () => {
    const animate = vi
      .spyOn(HTMLElement.prototype, "animate")
      .mockImplementation(
        () =>
          ({
            cancel: vi.fn(),
            finished: new Promise(() => {}),
          }) as unknown as Animation,
      );
    const paths = ["/workspace/project", "/workspace/other"];
    saveProjectRailOrder(paths);
    props = {
      ...props,
      inset: true,
      recents: paths.map((path) => ({ path, openedAt: 1 })),
      onSelectProject: vi.fn((cwd: string) => {
        props = { ...props, cwd, pending: true, sessions: [] };
        render();
      }),
    };
    act(render);
    animate.mockClear();
    act(() => {
      container.querySelector("aside")!.dispatchEvent(
        new WheelEvent("wheel", {
          deltaX: 30,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(props.onSelectProject).toHaveBeenCalledExactlyOnceWith(paths[1]);
    expect(animate).toHaveBeenCalled();
    expect(
      animate.mock.calls.some(
        ([, options]) =>
          typeof options === "object" && options?.duration === 180,
      ),
    ).toBe(true);
  });

  it.each([true, false])(
    "enables swiping only in the inset sidebar (inset=%s)",
    (inset) => {
      const paths = ["/workspace/project", "/workspace/other", "/workspace/last"];
      saveProjectRailOrder(paths);
      props = {
        ...props,
        inset,
        recents: paths.map((path) => ({ path, openedAt: 1 })),
        onSelectProject: vi.fn((cwd: string) => {
          props = { ...props, cwd };
          render();
        }),
      };
      // Pin the gesture clock: two quick ticks must stay inside one window even
      // when a full run renders slowly under parallel test load.
      vi.spyOn(performance, "now").mockReturnValue(1_000);
      act(render);
      const swipe = () => act(() => {
        container.querySelector("aside")!.dispatchEvent(new WheelEvent("wheel", {
          deltaX: 80,
          bubbles: true,
          cancelable: true,
        }));
      });
      swipe();
      swipe();
      if (inset) {
        expect(props.onSelectProject).toHaveBeenCalledExactlyOnceWith(paths[1]);
      } else {
        expect(props.onSelectProject).not.toHaveBeenCalled();
      }
    },
  );
});

describe("inset session previews", () => {
  function hover(target = card()) {
    act(() =>
      target.dispatchEvent(
        new PointerEvent("pointerover", {
          bubbles: true,
          pointerType: "mouse",
        }),
      ),
    );
  }

  function preview() {
    return document.querySelector<HTMLElement>("[data-session-preview]");
  }

  beforeEach(() => {
    props.inset = true;
  });

  it("shows the full session details immediately without a native title tooltip", () => {
    props.sessions[0] = {
      ...props.sessions[0],
      title: "Review hover previews",
      harness: "claude",
      model: "claude:sonnet-4.6",
      repo: "monocode",
      branch: "feature/session-preview",
      worktreeCwd: "/workspace/worktrees/session-preview",
      additions: 42,
      deletions: 7,
    };
    act(() => render());
    expect(preview()).toBeNull();
    hover();

    expect(card().hasAttribute("title")).toBe(false);
    expect(preview()?.dataset.popoverSide).toBe("right");
    expect(preview()?.textContent).toContain("Review hover previews");
    expect(preview()?.textContent).toContain("Sonnet 4.6");
    expect(preview()?.textContent).toContain("Working...");
    expect(preview()?.textContent).toContain(
      "/workspace/worktrees/session-preview",
    );
    expect(preview()?.textContent).toContain("feature/session-preview");
    expect(preview()?.querySelector("dl")?.textContent).not.toMatch(
      /Model|Mode|Repository|Updated/,
    );
    expect(preview()?.textContent).toContain("+42");
    expect(preview()?.textContent).toContain("−7");
    expect(
      card()
        .querySelector("[data-session-select]")
        ?.getAttribute("aria-describedby"),
    ).toBe(preview()?.id);
  });

  it("stays open while the pointer crosses into the preview", () => {
    vi.useFakeTimers();
    act(() => render());
    hover();
    const surface = preview()!;
    act(() =>
      card().dispatchEvent(
        new PointerEvent("pointerout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      ),
    );
    hover(surface);
    act(() => vi.advanceTimersByTime(200));
    expect(preview()).toBe(surface);

    act(() =>
      surface.dispatchEvent(
        new PointerEvent("pointerout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      ),
    );
    act(() => vi.advanceTimersByTime(200));
    expect(preview()).toBeNull();
  });

  it("replaces the preview when another session is hovered", () => {
    props.sessions.push({
      ...props.sessions[0],
      id: "session-2",
      title: "Second conversation",
    });
    act(() => render());
    hover();
    hover(
      container.querySelector<HTMLElement>('[data-session-card="session-2"]')!,
    );
    expect(document.querySelectorAll("[data-session-preview]")).toHaveLength(1);
    expect(preview()?.dataset.sessionPreview).toBe("session-2");
  });

  it.each(["escape", "scroll", "contextmenu"])("dismisses on %s", (action) => {
    act(() => render());
    hover();
    expect(preview()).not.toBeNull();
    act(() => {
      if (action === "escape") {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      } else if (action === "scroll") {
        card().parentElement!.dispatchEvent(new Event("scroll"));
      } else {
        card().dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
      }
    });
    expect(preview()).toBeNull();
  });

  it("does not open for touch pointers", () => {
    act(() => render());
    act(() =>
      card().dispatchEvent(
        new PointerEvent("pointerover", {
          bubbles: true,
          pointerType: "touch",
        }),
      ),
    );
    expect(preview()).toBeNull();
  });

  it("stays open when transcript prefetching scrolls another pane", () => {
    act(() => render());
    hover();
    const transcript = document.createElement("div");
    container.append(transcript);
    act(() => transcript.dispatchEvent(new Event("scroll")));
    expect(preview()).not.toBeNull();
  });
});

it("leaves the resident agent and its description out of the session list", () => {
  savePulseAgentSessionId(createPulseAgent(["/workspace/project"]).id, "resident");
  props.sessions = [
    ...props.sessions,
    {
      ...props.sessions[0],
      id: "resident",
      title: "Resident agent description",
    },
  ];
  act(() => render());
  expect(card()).not.toBeNull();
  expect(container.querySelector('[data-session-card="resident"]')).toBeNull();
  expect(container.querySelector("[data-mono]")).toBeNull();
  expect(container.textContent).not.toContain("Resident agent description");
});

it("omits hidden Mono launches from history, open sessions and folders", () => {
  const hidden = {
    ...props.sessions[0],
    id: "hidden-launch",
    title: "Mono background work",
    sidebarHidden: true,
  };
  props.sessions = [...props.sessions, hidden];
  props.openSessions = [hidden];
  saveSessionFolders("/workspace/project", [
    { id: "folder", name: "Work", sessionIds: [hidden.id], collapsed: false },
  ]);
  act(() => render());
  expect(card()).not.toBeNull();
  expect(container.querySelector('[data-session-card="hidden-launch"]')).toBeNull();
  expect(container.textContent).not.toContain(hidden.title);
  props.sessions = props.sessions.filter((session) => session.id !== hidden.id);
  act(() => render());
  expect(container.querySelector('[data-session-card="hidden-launch"]')).toBeNull();
});

describe("project rail visibility", () => {
  it("keeps the mounted rail and its scroll state when collapsed", async () => {
    props = {
      ...props,
      recents: [{ path: "/workspace/project", openedAt: Date.now() }],
      projectRailOpen: true,
      compactProjectRail: false,
      onSelectProject: vi.fn(),
      onOpenProject: vi.fn(),
    };
    await act(async () => render());
    const rail = container.querySelector<HTMLElement>('nav[aria-label="Projects"]');
    expect(rail).not.toBeNull();
    rail!.scrollTop = 37;

    props = { ...props, projectRailOpen: false };
    await act(async () => render());
    expect(rail?.classList.contains("hidden")).toBe(true);

    props = { ...props, projectRailOpen: true };
    await act(async () => render());
    expect(container.querySelector('nav[aria-label="Projects"]')).toBe(rail);
    expect(rail?.scrollTop).toBe(37);
  });
});

describe("worktree explorer visibility", () => {
  it("does not mount the file tree while browsing chat tabs", () => {
    props = { ...props, gitCwd: "/worktrees/first" };
    act(() => render());
    props = { ...props, gitCwd: "/worktrees/second" };
    act(() => render());
    expect(container.querySelector("[data-explorer-cwd]")).toBeNull();
  });

  it("retains the hidden tree and catches up when Files opens", () => {
    props = {
      ...props,
      tab: "files",
      gitCwd: "/worktrees/first",
      explorerRootLabel: "first-branch",
    };
    act(() => render());
    const first = container.querySelector<HTMLElement>("[data-explorer-cwd]")!;
    first.scrollTop = 73;
    props = {
      ...props,
      tab: "sessions",
      gitCwd: "/worktrees/second",
      explorerRootLabel: "second-branch",
    };
    act(() => render());
    expect(container.querySelector("[data-explorer-cwd]")).toBe(first);
    expect(first.scrollTop).toBe(73);
    expect(first.dataset.explorerCwd).toBe("/worktrees/first");

    props = { ...props, tab: "files" };
    act(() => render());
    const second = container.querySelector<HTMLElement>("[data-explorer-cwd]")!;
    expect(second.dataset.explorerCwd).toBe("/worktrees/second");
    expect(second.textContent).toBe("second-branch");
    expect(second).not.toBe(first);
  });

  it("updates the visible explorer on a worktree switch", () => {
    props = { ...props, tab: "files", gitCwd: "/worktrees/first" };
    act(() => render());
    props = { ...props, gitCwd: "/worktrees/second" };
    act(() => render());
    expect(
      container.querySelector<HTMLElement>("[data-explorer-cwd]")!.dataset
        .explorerCwd,
    ).toBe("/worktrees/second");
  });
});

describe.each([false, true])("Mono rail selection (compact: %s)", (compact) => {
  it.each([
    ["Inbox", "inboxActive", "onOpenInbox"],
    ["Notes", "notesActive", "onOpenNotes"],
    ["Automations", "automationsActive", "onOpenAutomations"],
    ["Search", "searchActive", "onSearch"],
  ] as const)("selects only %s while it covers a Mono", async (label, active, open) => {
    const pulseAgent = createPulseAgent();
    props = {
      ...props,
      projectRailOpen: !compact,
      compactProjectRail: compact,
      onSelectProject: vi.fn(),
      onOpenProject: vi.fn(),
      pulseAgentViewActive: true,
      pulseAgents: {
        activeId: pulseAgent.id,
        states: new Map(),
        onOpen: vi.fn(),
        onCreate: vi.fn(),
        onDelete: vi.fn(),
      },
      [open]: () => {
        props = { ...props, [active]: true };
        render();
      },
    };
    await act(async () => render());
    const pulseAgentSelected = () => compact
      ? container.querySelector('[aria-label^="Switch project"]')!
          .getAttribute("aria-label")!.includes("current pulse")
      : !!container.querySelector('[data-pulse-rail] [aria-current="true"]');
    expect(pulseAgentSelected()).toBe(true);

    await act(async () =>
      container.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!.click(),
    );
    expect(container.querySelector(`button[aria-label^="${label}"]`)!.classList)
      .toContain("bg-selection");
    expect(pulseAgentSelected()).toBe(false);
    expect(container.querySelector('[data-pulse-rail] [data-selected="true"]')).toBeNull();
    expect(props.pulseAgents?.activeId).toBe(pulseAgent.id);

    // Back reveals the same conversation and restores its rail selection.
    props = { ...props, [active]: false };
    await act(async () => render());
    expect(pulseAgentSelected()).toBe(true);
  });
});

it.each([
  "inboxActive",
  "notesActive",
  "automationsActive",
  "searchActive",
] as const)("does not show the covered inset session selected while %s", async (active) => {
  const selected = () =>
    container
      .querySelector('[data-session-select="session-1"]')
      ?.getAttribute("aria-current");
  // The inset sidebar keeps the session list beside these views.
  props = { ...props, inset: true };
  await act(async () => render());
  expect(selected()).toBe("true");

  props = { ...props, [active]: true };
  await act(async () => render());
  expect(selected() ?? undefined).toBeUndefined();
  expect(container.querySelector('[data-session-select="session-1"]')).not.toBeNull();

  props = { ...props, [active]: false };
  await act(async () => render());
  expect(selected()).toBe("true");
});

describe("sidebar session multiselection", () => {
  it.each(["ctrlKey", "metaKey"] as const)(
    "resets the %s anchor after acting on another session's context menu",
    (modifier) => {
      props.sessions = [1, 2, 3, 4].map((n) => ({
        ...props.sessions[0],
        id: `session-${n}`,
        updatedAt: 100 - n,
      }));
      props.onPinSession = vi.fn();
      act(() => render());
      act(() =>
        container
          .querySelector('[data-session-card="session-3"]')!
          .dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              [modifier]: true,
            }),
          ),
      );
      act(() =>
        container
          .querySelector('[data-session-card="session-2"]')!
          .dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
            }),
          ),
      );
      const pin = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((item) => item.textContent === "Pin")!;
      act(() => pin.click());
      expect(props.onPinSession).toHaveBeenCalledWith("session-2", true);
      expect(
        container.querySelectorAll('[data-session-selected="true"]'),
      ).toHaveLength(0);

      act(() =>
        container
          .querySelector('[data-session-card="session-4"]')!
          .dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              shiftKey: true,
            }),
          ),
      );
      expect(
        Array.from(
          container.querySelectorAll('[data-session-selected="true"]'),
          (el) => el.getAttribute("data-session-card"),
        ),
      ).toEqual(["session-1", "session-2", "session-3", "session-4"]);
      expect(props.onSelectSession).not.toHaveBeenCalled();
    },
  );

  it("starts a range at the active session when pagination hides the anchor", () => {
    props.sessions = Array.from({ length: 80 }, (_, index) => ({
      ...props.sessions[0],
      id: `session-${index + 1}`,
      updatedAt: 100 - index,
    }));
    props.activeSessionId = "session-80";
    act(() => render());
    act(() =>
      container
        .querySelector<HTMLElement>('[data-session-card="session-40"]')!
        .click(),
    );

    // Switching panes does not discard the last plain-click anchor.
    props.activeSessionId = "session-1";
    act(() => render());
    const search = container.querySelector<HTMLInputElement>(
      'input[placeholder="Search conversations..."]',
    )!;
    // All sessions still match, but the list returns to its first page.
    typeTitle(search, "Original conversation");
    expect(
      container.querySelector('[data-session-card="session-40"]'),
    ).toBeNull();
    expect(container.querySelectorAll("[data-session-card]")).toHaveLength(32);

    act(() =>
      container.querySelector('[data-session-card="session-3"]')!.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          shiftKey: true,
        }),
      ),
    );
    expect(
      Array.from(
        container.querySelectorAll('[data-session-selected="true"]'),
        (el) => el.getAttribute("data-session-card"),
      ),
    ).toEqual(["session-1", "session-2", "session-3"]);
    expect(props.onSelectSession).toHaveBeenCalledTimes(1);
    expect(props.onSelectSession).toHaveBeenCalledWith("session-40");
  });

  it.each(["ctrlKey", "metaKey"] as const)(
    "starts the next range at the active session after %s clears the last selection",
    (modifier) => {
      props.sessions = [1, 2, 3, 4].map((n) => ({
        ...props.sessions[0],
        id: `session-${n}`,
        updatedAt: 100 - n,
      }));
      act(() => render());
      const thirdCard = container.querySelector<HTMLElement>(
        '[data-session-card="session-3"]',
      )!;
      for (let click = 0; click < 2; click++) {
        act(() =>
          thirdCard.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              [modifier]: true,
            }),
          ),
        );
        expect(
          container.querySelectorAll('[data-session-selected="true"]'),
        ).toHaveLength(click === 0 ? 1 : 0);
      }
      act(() =>
        container
          .querySelector('[data-session-card="session-4"]')!
          .dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              shiftKey: true,
            }),
          ),
      );
      expect(
        Array.from(
          container.querySelectorAll('[data-session-selected="true"]'),
          (el) => el.getAttribute("data-session-card"),
        ),
      ).toEqual(["session-1", "session-2", "session-3", "session-4"]);
      expect(props.onSelectSession).not.toHaveBeenCalled();
    },
  );

  it("clears the previous session focus when Ctrl-clicking another session", () => {
    props.sessions = [1, 2].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    props.onDeleteSession = vi.fn();
    act(() => render());
    const firstTitle = card().querySelector<HTMLElement>(
      "[data-session-select]",
    )!;
    const secondTitle = container.querySelector<HTMLElement>(
      '[data-session-select="session-2"]',
    )!;
    act(() => firstTitle.focus());
    act(() => {
      secondTitle.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          ctrlKey: true,
        }),
      );
      secondTitle.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          ctrlKey: true,
        }),
      );
    });
    expect(card().getAttribute("data-session-selected")).toBeNull();
    expect(
      secondTitle
        .closest("[data-session-card]")!
        .getAttribute("data-session-selected"),
    ).toBe("true");
    expect(props.onSelectSession).not.toHaveBeenCalled();
    pressKey(document.activeElement as HTMLElement, "Delete");
    expect(props.onDeleteSession).not.toHaveBeenCalled();
    pressKey(document.activeElement as HTMLElement, "F2");
    expect(renameInput()).toBeNull();
    expect(document.activeElement).not.toBe(firstTitle);
    expect(document.activeElement).not.toBe(secondTitle);
  });

  it("keeps Shift-click selection free of title focus while preserving keyboard focus", () => {
    act(() => render());
    const title = card().querySelector<HTMLElement>("[data-session-select]")!;
    act(() => title.focus());
    expect(document.activeElement).toBe(title);
    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      shiftKey: true,
      button: 0,
    });
    act(() => title.dispatchEvent(mouseDown));
    expect(mouseDown.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(title);
    act(() =>
      title.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          shiftKey: true,
        }),
      ),
    );
    expect(card().getAttribute("data-session-selected")).toBe("true");
    expect(props.onSelectSession).not.toHaveBeenCalled();
    act(() => title.focus());
    expect(document.activeElement).toBe(title);
    pressKey(title, "Enter");
    expect(props.onSelectSession).toHaveBeenCalledWith("session-1");
  });

  it("selects the visible range from a plain click with Shift-click", () => {
    props.sessions = [1, 2, 3, 4].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    act(() => render());
    act(() => card().click());
    act(() =>
      container
        .querySelector('[data-session-card="session-3"]')!
        .dispatchEvent(
          new MouseEvent("click", { bubbles: true, shiftKey: true }),
        ),
    );
    expect(
      Array.from(
        container.querySelectorAll('[data-session-selected="true"]'),
        (el) => el.getAttribute("data-session-card"),
      ),
    ).toEqual(["session-1", "session-2", "session-3"]);
    expect(props.onSelectSession).toHaveBeenCalledTimes(1);
  });

  it("creates a folder containing the Ctrl-clicked sessions without opening them", () => {
    props.sessions = [1, 2, 3].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    act(() => render());
    for (const id of ["session-1", "session-3"]) {
      act(() =>
        container
          .querySelector(`[data-session-card="${id}"]`)!
          .dispatchEvent(
            new MouseEvent("click", { bubbles: true, ctrlKey: true }),
          ),
      );
    }
    expect(props.onSelectSession).not.toHaveBeenCalled();
    expect(
      container.querySelectorAll('[data-session-selected="true"]'),
    ).toHaveLength(2);
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const newFolder = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "New folder")!;
    act(() => newFolder.click());
    expect(loadSessionFolders(props.cwd)[0].sessionIds).toEqual([
      "session-1",
      "session-3",
    ]);
  });
});

describe("sidebar session IDs", () => {
  function openCopyIdMenu(sessionId: string) {
    act(() => {
      container
        .querySelector(`[data-session-card="${sessionId}"]`)!
        .dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
    });
    const trigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Copy session ID")!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    act(() => trigger.click());
    return document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Copy session ID"]',
    )!;
  }

  it("copies either ID from the right-clicked session", async () => {
    props.sessions = [
      { ...props.sessions[0], providerSessionId: "harness-session-1" },
      {
        ...props.sessions[0],
        id: "session-2",
        providerSessionId: "harness-session-2",
        updatedAt: props.sessions[0].updatedAt - 1,
      },
    ];
    act(() => render());
    const harnessMenu = openCopyIdMenu("session-2");
    const copyHarnessId = Array.from(
      harnessMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Harness session ID")!;
    expect(copyHarnessId.disabled).toBe(false);
    await act(async () => copyHarnessId.click());
    expect(copyText).toHaveBeenNthCalledWith(1, "harness-session-2");

    const pulsecodeMenu = openCopyIdMenu("session-2");
    const copyPulseCodeId = Array.from(
      pulsecodeMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "PulseCode session ID")!;
    expect(copyPulseCodeId.disabled).toBe(false);
    await act(async () => copyPulseCodeId.click());
    expect(copyText).toHaveBeenNthCalledWith(2, "session-2");
  });

  it("keeps the MonoCode ID available before the harness supplies an ID", async () => {
    act(() => render());
    const copyMenu = openCopyIdMenu("session-1");
    const copyHarnessId = Array.from(
      copyMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Harness session ID")!;
    const copyPulseCodeId = Array.from(
      copyMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "PulseCode session ID")!;
    expect(copyHarnessId.disabled).toBe(true);
    expect(copyPulseCodeId.disabled).toBe(false);
    await act(async () => copyPulseCodeId.click());
    expect(copyText).toHaveBeenCalledExactlyOnceWith("session-1");
  });
});

describe("sidebar session rename", () => {
  it.each(["idle", "working", "needs approval"])(
    "renames from the menu and restores navigation (status=%s)",
    (status) => {
      if (status === "idle") props.busySessionIds = new Set();
      if (status === "needs approval") {
        props.approvalSessionIds = new Set(["session-1"]);
      }
      act(() => render());
      const input = startRename();

      expect(input.disabled).toBe(false);
      expect(document.activeElement === input).toBe(true);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);
      typeTitle(input, "  Renamed conversation  ");
      expect(pressKey(input, "Enter").defaultPrevented).toBe(true);

      expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith(
        "session-1",
        "Renamed conversation",
      );
      expect(renameInput()).toBeNull();
      expect(card().textContent).toContain("Renamed conversation");
      act(() => card().click());
      expect(props.onSelectSession).toHaveBeenCalledWith("session-1");
    },
  );

  it("allows F2 to rename a working conversation", () => {
    act(() => render());
    pressKey(card().querySelector("[data-session-select]")!, "F2");
    const input = renameInput();
    expect(input.disabled).toBe(false);
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "Keyboard rename");
    pressKey(input, "Enter");
    expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith(
      "session-1",
      "Keyboard rename",
    );
  });

  it("prefetches after a deliberate hover and immediately on press", () => {
    vi.useFakeTimers();
    props.onPrefetchSession = vi.fn();
    act(() => render());

    act(() => {
      card().dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(119);
    });
    expect(props.onPrefetchSession).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(props.onPrefetchSession).toHaveBeenCalledExactlyOnceWith(
      "session-1",
    );

    act(() => {
      card().dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      card().dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
      vi.advanceTimersByTime(120);
    });
    expect(props.onPrefetchSession).toHaveBeenCalledTimes(1);

    act(() => {
      card().dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
    });
    expect(props.onPrefetchSession).toHaveBeenCalledTimes(2);
  });

  it("cancels with Escape while the agent is working", () => {
    act(() => render());
    const input = startRename();
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "Discard this name");
    expect(pressKey(input, "Escape").defaultPrevented).toBe(true);
    expect(props.onRenameSession).not.toHaveBeenCalled();
    expect(renameInput()).toBeNull();
    expect(card().textContent).toContain("Original conversation");
  });

  it("commits once on blur while the agent is working", () => {
    act(() => render());
    const input = startRename();
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "  Saved on blur  ");
    act(() => input.blur());
    expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith(
      "session-1",
      "Saved on blur",
    );
    expect(renameInput()).toBeNull();
  });

  it("cancels an empty name without trapping the conversation in the editor", () => {
    act(() => render());
    const input = startRename();
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "   ");
    pressKey(input, "Enter");
    expect(props.onRenameSession).not.toHaveBeenCalled();
    expect(renameInput()).toBeNull();
    expect(card().textContent).toContain("Original conversation");
  });

  it("keeps an in-progress rename editable when a turn starts", () => {
    props.busySessionIds = new Set();
    act(() => render());
    const input = startRename();
    typeTitle(input, "My draft title");

    props = { ...props, busySessionIds: new Set(["session-1"]) };
    act(() => render());
    expect(renameInput()).toBe(input);
    expect(input.disabled).toBe(false);
    expect(document.activeElement === input).toBe(true);
    expect(input.value).toBe("My draft title");
    pressKey(input, "Enter");
    expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith(
      "session-1",
      "My draft title",
    );
  });
});

describe("sidebar project picker", () => {
  it("focuses the project search input when opened", async () => {
    // Hold animation frames so the deferred focus retry runs on demand.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    props.onSelectProject = vi.fn();
    await act(async () => render());

    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label^="Switch project"]',
    )!;
    act(() => trigger.click());

    const input = projectSearchInput();
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    // Focus lost before the next frame is restored by the retry.
    act(() => input!.blur());
    expect(document.activeElement).not.toBe(input);
    expect(frames).toHaveLength(1);
    act(() => frames.forEach((frame) => frame(0)));
    expect(document.activeElement).toBe(input);
  });
});

describe("sidebar reorder affordances", () => {
  it("keeps the default cursor on reorderable tabs and folders", () => {
    props.sessions = [
      props.sessions[0],
      {
        ...props.sessions[0],
        id: "session-2",
        title: formatSessionTitle("codex", "Second conversation"),
      },
    ];
    localStorage.setItem(
      "pulsecode.sessionFolders",
      JSON.stringify({
        "/workspace/project": [
          {
            id: "folder-1",
            name: "Folder one",
            sessionIds: ["session-1"],
            collapsed: false,
          },
          {
            id: "folder-2",
            name: "Folder two",
            sessionIds: ["session-2"],
            collapsed: false,
          },
        ],
      }),
    );

    act(() => render());

    const tabs = container.querySelectorAll<HTMLElement>('[role="tab"]');
    expect(tabs).toHaveLength(3);
    for (const tab of tabs) {
      expect(tab.className).not.toContain("cursor-grab");
      expect(tab.parentElement?.className).not.toContain("cursor-grab");
    }
    for (const name of ["Folder one", "Folder two"]) {
      expect(
        container.querySelector<HTMLButtonElement>(`button[title="${name}"]`)!
          .className,
      ).not.toContain("cursor-grab");
    }
  });
});

describe("sidebar new session rows", () => {
  it("grows in only for a session that arrives after the list has rendered", () => {
    const animate = vi
      .spyOn(HTMLElement.prototype, "animate")
      .mockImplementation(() => ({ cancel: vi.fn() }) as unknown as Animation);
    const animated = (property: string) =>
      animate.mock.calls.flatMap(([keyframes], index) =>
        property in (keyframes as Keyframe[])[0]
          ? [animate.mock.contexts[index] as HTMLElement]
          : [],
      );
    // Dev builds replay mount effects; the row must still animate, once.
    const render = () =>
      root.render(createElement(StrictMode, null, createElement(Sidebar, props)));
    act(() => render());
    expect(animate).not.toHaveBeenCalled();

    props = {
      ...props,
      sessions: [
        {
          ...props.sessions[0],
          id: "session-2",
          createdAt: Date.now(),
          updatedAt: props.sessions[0].updatedAt + 1,
        },
        ...props.sessions,
      ],
    };
    act(() => render());
    // The new card fades in where it lands; the row below slides down.
    expect(animated("opacity")).toHaveLength(1);
    expect(
      animated("opacity")[0].closest("li")?.querySelector(
        '[data-session-card="session-2"]',
      ),
    ).not.toBeNull();
    expect(animated("transform")).toHaveLength(1);
    expect(
      animated("transform")[0].querySelector('[data-session-card="session-1"]'),
    ).not.toBeNull();
    const calls = animate.mock.calls.length;

    props = {
      ...props,
      sessions: [
        { ...props.sessions[0], id: "session-old", createdAt: 1 },
        ...props.sessions,
      ],
    };
    act(() => render());
    expect(animate).toHaveBeenCalledTimes(calls);

    // Reordering existing rows must not replay their entrance.
    props = { ...props, sessions: [...props.sessions].reverse() };
    act(() => render());
    expect(animate).toHaveBeenCalledTimes(calls);
  });
});

describe("sidebar pinned sessions", () => {
  it("renders them as a collapsible folder-style group without a divider", () => {
    props.sessions = [
      { ...props.sessions[0], pinned: true },
      {
        ...props.sessions[0],
        id: "session-2",
        title: formatSessionTitle("codex", "Unpinned conversation"),
        updatedAt: props.sessions[0].updatedAt - 1,
      },
    ];
    act(() => render());

    const group = container.querySelector<HTMLElement>(
      "[data-pinned-sessions]",
    )!;
    const toggle = group.querySelector<HTMLButtonElement>(
      'button[title="Pinned"]',
    )!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      group.querySelector('[data-session-card="session-1"]'),
    ).not.toBeNull();
    expect(container.querySelector("li[aria-hidden]")).toBeNull();

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(group.querySelector('[data-session-card="session-1"]')).toBeNull();
    expect(
      JSON.parse(
        localStorage.getItem("pulsecode.pinnedSessionsCollapsed") ?? "{}",
      ),
    ).toEqual({ "/workspace/project": true });
  });
});

describe("sidebar orchestration card", () => {
  it.each([false, true])(
    "keeps agents inside a distinct lead card (pinned=%s)",
    (pinned) => {
      props.onArchiveSession = vi.fn();
      props.linkedSessionUpdateIds = new Set(["session-1"]);
      const lead = {
        ...props.sessions[0],
        model: "codex:gpt-5.6-sol",
        pinned,
        linkedWorkItem: {
          kind: "pr" as const,
          repo: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        },
        orchestration: {
          status: "active" as const,
          live: true,
          tasks: [
            {
              sessionId: "worker-a",
              title: "Build settings",
              harness: "codex" as const,
              model: "codex:worker-a",
              status: "running" as const,
            },
            {
              sessionId: "worker-b",
              title: "Review changes",
              harness: "claude" as const,
              model: "claude:worker-b",
              status: "running" as const,
              needsInput: true,
            },
            {
              sessionId: "worker-c",
              title: "Check types",
              harness: "codex" as const,
              model: "codex:worker-c",
              status: "completed" as const,
            },
          ],
        },
      };
      props.sessions = [
        lead,
        { ...props.sessions[0], id: "unrelated" },
        {
          ...props.sessions[0],
          id: "worker-a",
          orchestrationLeadId: lead.id,
        },
      ];
      act(() => render());
      expect(container.querySelectorAll("[data-session-card]")).toHaveLength(2);
      expect(card().dataset.orchestrationCard).toBe("true");
      // The lead card carries the sidebar's ordinary active treatment.
      expect(card().className).toContain("bg-selection");
      // The lead names its own model, like every agent row beneath it.
      expect(card().textContent).toContain("GPT-5.6-Sol");
      expect(card().textContent).not.toContain("Orchestrator");
      const orchestrationIcon = card().querySelector<HTMLButtonElement>(
        "[data-orchestration-icon]",
      );
      expect(orchestrationIcon).not.toBeNull();
      expect(orchestrationIcon?.tagName).toBe("BUTTON");
      expect(orchestrationIcon?.classList.contains("opacity-0")).toBe(false);
      expect(
        orchestrationIcon?.querySelector("svg")?.classList.contains("size-3"),
      ).toBe(true);
      expect(orchestrationIcon?.hasAttribute("title")).toBe(false);
      expect(
        card().querySelector("[data-session-select] [data-orchestration-icon]"),
      ).toBeNull();
      expect(card().textContent).toContain("3 agents");
      expect(card().textContent).toContain("1/3 done");
      expect(card().textContent).toContain("Build settings");
      expect(card().textContent).toContain("Needs input");
      expect(
        card().querySelector('[aria-label="Linked work item updated"]'),
      ).not.toBeNull();
      const archive = card().querySelector<HTMLButtonElement>(
        '[aria-label^="Archive "]',
      )!;
      const pullRequest = card().querySelector('[aria-label="Open PR #42"]');
      expect(card().querySelectorAll('[aria-label^="Archive "]')).toHaveLength(
        1,
      );
      expect(card().lastElementChild?.contains(orchestrationIcon)).toBe(true);
      expect(card().lastElementChild?.contains(pullRequest)).toBe(true);
      expect(archive.nextElementSibling).toBe(pullRequest);
      expect(orchestrationIcon?.parentElement?.lastElementChild).toBe(
        orchestrationIcon,
      );
      act(() => archive.click());
      expect(props.onArchiveSession).toHaveBeenCalledExactlyOnceWith(
        lead.id,
        true,
      );
      expect(props.onSelectSession).not.toHaveBeenCalled();
      // A collapsed row stays one line; the model rides along in the tooltip.
      expect(
        card()
          .querySelector('[data-orchestration-agent="worker-a"] button')
          ?.getAttribute("title"),
      ).toContain("codex:worker-a");
      expect(
        card().querySelectorAll("[data-orchestration-agent]"),
      ).toHaveLength(3);
      const normal = container.querySelector<HTMLElement>(
        '[data-session-card="unrelated"]',
      )!;
      expect(normal.hasAttribute("data-orchestration-card")).toBe(false);
      expect(normal.querySelector("[data-orchestration-agent]")).toBeNull();
      // Working the agents list is not a request to open the lead's tab: the
      // row expands in place and the card stays where it is.
      const agentRow = card().querySelector<HTMLButtonElement>(
        '[data-orchestration-agent="worker-a"] button',
      )!;
      expect(card().hasAttribute("role")).toBe(false);
      for (const action of card().querySelectorAll('button, [role="button"]')) {
        expect(
          action.parentElement?.closest('button, [role="button"]'),
        ).toBeNull();
      }
      const selection = card().querySelector<HTMLElement>(
        "[data-session-select]",
      )!;
      act(() => selection.focus());
      expect(document.activeElement).toBe(selection);
      expect(pressKey(selection, "Enter").defaultPrevented).toBe(true);
      expect(props.onSelectSession).toHaveBeenCalledWith(lead.id);
      vi.mocked(props.onSelectSession).mockClear();
      expect(pressKey(agentRow, "Enter").defaultPrevented).toBe(false);
      expect(props.onSelectSession).not.toHaveBeenCalled();
      const wasOpen = agentRow.getAttribute("aria-expanded");
      act(() => agentRow.click());
      expect(props.onSelectSession).not.toHaveBeenCalled();
      expect(
        card()
          .querySelector('[data-orchestration-agent="worker-a"] button')
          ?.getAttribute("aria-expanded"),
      ).not.toBe(wasOpen);
      // A blocked agent stays expanded while it needs the lead's attention.
      expect(
        card()
          .querySelector('[data-orchestration-agent="worker-b"] button')
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
      props.approvalSessionIds = new Set([lead.id]);
      act(() => render());
      expect(card().className).toContain("border-dashed");
      expect(card().textContent).toContain("Needs input");
    },
  );

  it("matches an ordinary card at rest and expands when opened or working", () => {
    props.sessions = [
      {
        ...props.sessions[0],
        orchestration: {
          status: "active",
          tasks: [
            {
              sessionId: "worker",
              title: "Review changes",
              harness: "codex",
              model: "codex:test",
              status: "completed",
            },
          ],
        },
      },
    ];
    props.activeSessionId = "another-session";
    props.busySessionIds = new Set();
    act(() => render());

    expect(card().classList.contains("py-2")).toBe(true);
    expect(card().classList.contains("py-2.5")).toBe(false);
    expect(card().classList.contains("bg-content/5")).toBe(false);
    expect(card().querySelector("[data-orchestration-icon]")).not.toBeNull();
    expect(card().querySelector("[data-orchestration-agent]")).toBeNull();

    props.activeSessionId = "session-1";
    act(() => render());
    expect(card().classList.contains("pt-2")).toBe(true);
    expect(card().classList.contains("pb-2.5")).toBe(true);
    expect(card().classList.contains("py-2.5")).toBe(false);
    expect(
      card().querySelector('[data-orchestration-agent="worker"]'),
    ).not.toBeNull();

    props.activeSessionId = "another-session";
    props.busySessionIds = new Set(["session-1"]);
    act(() => render());
    expect(card().classList.contains("pt-2")).toBe(true);
    expect(card().classList.contains("pb-2.5")).toBe(true);
    expect(
      card().querySelector('[data-orchestration-agent="worker"]'),
    ).not.toBeNull();
  });

  it("opens the custom subagent tooltip immediately on hover", () => {
    props.busySessionIds = new Set();
    props.sessions[0].orchestration = {
      status: "active",
      live: true,
      tasks: [
        {
          sessionId: "worker-a",
          title: "Review changes",
          harness: "codex",
          model: "codex:test",
          status: "running",
        },
        {
          sessionId: "worker-b",
          title: "Check types",
          harness: "claude",
          model: "claude:test",
          status: "completed",
        },
      ],
    };
    act(() => render());
    const trigger = card().querySelector<HTMLButtonElement>(
      "[data-orchestration-icon]",
    )!;

    act(() =>
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
    );

    const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tooltip).not.toBeNull();
    expect(tooltip.classList.contains("popover-open")).toBe(true);
    expect(tooltip.textContent).toContain("1/2 done");
    expect(tooltip.textContent).toContain("Review changes");
    expect(tooltip.textContent).toContain("Working");
    expect(tooltip.textContent).toContain("Check types");
    expect(tooltip.textContent).toContain("Done");

    act(() =>
      trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })),
    );
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("renders saved worker details without claiming the workers are running", () => {
    props.busySessionIds = new Set();
    props.sessions[0].orchestration = {
      status: "active",
      tasks: [
        {
          sessionId: "worker",
          title: "Saved task",
          harness: "codex",
          model: "codex:test",
          status: "running",
        },
      ],
    };
    act(() => render());
    expect(card().textContent).toContain("Saved task");
    expect(card().textContent).toContain("Saved");
    expect(card().textContent).not.toContain("Working");
    expect(card().querySelector(".motion-safe\\:animate-pulse")).toBeNull();
  });
});

describe("sidebar automation card", () => {
  it("shows a bolt on sessions started by an automation", () => {
    props.busySessionIds = new Set();
    props.sessions[0].automationId = "automation-1";
    act(() => render());
    const icon = card().querySelector("[data-automation-icon]");
    expect(icon).not.toBeNull();
    expect(icon?.tagName).toBe("SPAN");
    expect(icon?.getAttribute("aria-label")).toBe("Started by an automation");
    expect(card().querySelector("[data-orchestration-icon]")).toBeNull();
    expect(
      card().querySelector("[data-session-select] [data-automation-icon]"),
    ).toBeNull();
  });
});

describe("sidebar linked work item updates", () => {
  it("opens a linked item beside the session that owns it", () => {
    props.busySessionIds = new Set();
    props.onOpenInboxItem = vi.fn();
    const linkedWorkItem = {
      kind: "pr" as const,
      repo: "acme/app",
      number: 42,
      url: "https://github.com/acme/app/pull/42",
    };
    props.sessions = [{ ...props.sessions[0], linkedWorkItem }];
    act(() => render());

    const pullRequest = card().querySelector<HTMLButtonElement>(
      '[aria-label="Open PR #42"]',
    )!;
    expect(pullRequest.title).toContain("beside this session");
    act(() => pullRequest.click());
    expect(props.onOpenInboxItem).toHaveBeenCalledExactlyOnceWith(
      linkedWorkItem,
      "session-1",
    );
    expect(props.onSelectSession).not.toHaveBeenCalled();
  });

  it("uses the footer for the linked issue or PR instead of a second harness icon", () => {
    props.busySessionIds = new Set();
    props.onArchiveSession = vi.fn();
    props.sessions = [
      {
        ...props.sessions[0],
        branch: "feature/session-card",
        repo: "acme/app",
        linkedWorkItem: {
          kind: "pr",
          repo: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        },
      },
    ];
    act(() => render());

    const rows = card().children;
    const archive = card().querySelector('[aria-label^="Archive "]');
    const pullRequest = card().querySelector('[aria-label="Open PR #42"]');
    expect(card().querySelectorAll('img[alt=""]')).toHaveLength(1);
    expect(rows.item(rows.length - 1)?.contains(pullRequest)).toBe(true);
    expect(archive?.parentElement).toBe(pullRequest?.parentElement);
    expect(archive?.nextElementSibling).toBe(pullRequest);
  });

  it("renders an unread dot without changing session order", () => {
    props.busySessionIds = new Set();
    props.activeSessionId = undefined;
    props.sessions = [
      {
        ...props.sessions[0],
        id: "session-2",
        title: formatSessionTitle("codex", "Newer conversation"),
        updatedAt: 200,
      },
      {
        ...props.sessions[0],
        id: "session-1",
        title: formatSessionTitle("codex", "Updated PR conversation"),
        updatedAt: 100,
        linkedWorkItem: {
          kind: "pr",
          repo: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        },
      },
    ];
    props.linkedSessionUpdateIds = new Set(["session-1"]);
    act(() => render());

    expect(
      Array.from(
        container.querySelectorAll<HTMLElement>("[data-session-card]"),
      ).map((row) => row.dataset.sessionCard),
    ).toEqual(["session-2", "session-1"]);
    expect(
      card().querySelector('[aria-label="Linked work item updated"]'),
    ).not.toBeNull();
  });
});

describe("sidebar session GitHub links", () => {
  function openLinkDialog() {
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const link = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Link GitHub issue or PR…")!;
    expect(link).toBeDefined();
    act(() => link.click());
    return document.querySelector<HTMLInputElement>(
      'input[aria-label="GitHub issue or pull request URL"]',
    )!;
  }

  it("manually links a session from its context menu", () => {
    props.onSetSessionLinkedWorkItem = vi.fn();
    act(() => render());
    const input = openLinkDialog();
    typeTitle(
      input,
      "https://github.com/acme/widgets/issues/27?notification=1",
    );
    const submit = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Link",
    )!;
    act(() => submit.click());

    expect(props.onSetSessionLinkedWorkItem).toHaveBeenCalledWith("session-1", {
      kind: "issue",
      repo: "acme/widgets",
      number: 27,
      url: "https://github.com/acme/widgets/issues/27",
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps the dialog open when the URL is not a GitHub work item", () => {
    props.onSetSessionLinkedWorkItem = vi.fn();
    act(() => render());
    const input = openLinkDialog();
    typeTitle(input, "https://example.com/issues/27");
    const submit = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Link",
    )!;
    act(() => submit.click());

    expect(props.onSetSessionLinkedWorkItem).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "valid GitHub issue or pull request URL",
    );
  });

  it("edits or removes an existing link", () => {
    props.sessions[0] = {
      ...props.sessions[0],
      linkedWorkItem: {
        kind: "pr",
        repo: "acme/widgets",
        number: 42,
        url: "https://github.com/acme/widgets/pull/42",
      },
    };
    props.onSetSessionLinkedWorkItem = vi.fn();
    act(() => render());
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const edit = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Edit GitHub issue or PR link…")!;
    act(() => edit.click());

    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="GitHub issue or pull request URL"]',
      )?.value,
    ).toBe("https://github.com/acme/widgets/pull/42");
    const remove = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Remove link",
    )!;
    act(() => remove.click());
    expect(props.onSetSessionLinkedWorkItem).toHaveBeenCalledWith(
      "session-1",
      undefined,
    );
  });
});

describe("sidebar session reminders", () => {
  function openReminderMenu() {
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const trigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Remind me")!;
    act(() =>
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
    );
    return document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Remind me"]',
    )!;
  }

  it("schedules the selected session from the hover submenu", () => {
    props.onSetReminders = vi.fn();
    act(() => render());
    const submenu = openReminderMenu();
    const preset = Array.from(
      submenu.querySelectorAll<HTMLButtonElement>("button"),
    ).find((item) => item.textContent?.startsWith("In 3 hours"))!;
    const before = Date.now();
    act(() => preset.click());
    const [ids, dueAt] = vi.mocked(props.onSetReminders).mock.calls[0];
    expect(ids).toEqual(["session-1"]);
    expect(dueAt).toBeGreaterThanOrEqual(before + 3 * 60 * 60 * 1000);
    expect(dueAt).toBeLessThanOrEqual(Date.now() + 3 * 60 * 60 * 1000);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("groups reminders first without a card clock and offers cancellation first", () => {
    props.onSetReminders = vi.fn();
    props.onCancelReminders = vi.fn();
    props.reminders = [
      {
        sessionId: "session-1",
        dueAt: Date.now() + 3600_000,
        firedAt: null,
        title: "Original conversation",
        harness: "codex",
        cwd: props.cwd,
      },
    ];
    props.sessions = [
      { ...props.sessions[0], pinned: true },
      { ...props.sessions[0], id: "session-2", pinned: true },
    ];
    act(() => render());
    const group = container.querySelector<HTMLElement>(
      "[data-reminder-sessions]",
    )!;
    expect(group.parentElement!.firstElementChild).toBe(group);
    expect(group.querySelector('[data-session-card="session-1"]')).toBe(card());
    expect(
      container.querySelectorAll('[data-session-card="session-1"]'),
    ).toHaveLength(1);
    expect(group.hasAttribute("data-session-folder")).toBe(false);
    expect(
      group.querySelector('button[title="Reminders"]')!.className,
    ).not.toContain("cursor-grab");
    expect(card().querySelector('[aria-label^="Reminder:"]')).toBeNull();
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const cancel = document.querySelector<HTMLButtonElement>(
      '[aria-label="Session actions"] [role="menuitem"]',
    )!;
    expect(cancel.textContent).toBe(
      `Cancel reminder${formatReminderTime(props.reminders[0].dueAt)}`,
    );
    act(() => cancel.click());
    expect(props.onCancelReminders).toHaveBeenCalledExactlyOnceWith([
      "session-1",
    ]);
    expect(props.onSetReminders).not.toHaveBeenCalled();
    props.reminders = [];
    act(() => render());
    expect(container.querySelector("[data-reminder-sessions]")).toBeNull();
    expect(
      container.querySelector(
        '[data-pinned-sessions] [data-session-card="session-1"]',
      ),
    ).toBe(card());
  });
});

describe("collapsed rail Inbox actions", () => {
  it("restores the hidden rail layout when compact mode is disabled", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onNew = vi.fn();
    props.onSearch = vi.fn();
    props.onOpenInbox = vi.fn();
    props.onOpenNotes = vi.fn();
    props.onOpenAutomations = vi.fn();
    props.onOpenSettings = vi.fn();
    props.onToggleProjectRail = vi.fn();
    await act(async () => render());

    const sidebar = container.querySelector("aside")!;
    expect(container.querySelector("[data-compact-project-rail]")).toBeNull();
    expect(
      sidebar.querySelector('button[aria-label^="Toggle Projects"]'),
    ).not.toBeNull();
    expect(
      sidebar.querySelector('button[aria-label^="Search"]'),
    ).not.toBeNull();
    expect(
      sidebar.querySelector('button[aria-label^="Settings"]'),
    ).not.toBeNull();
  });

  it("yields its local header to the full-width title bar", async () => {
    props.projectRailOpen = false;
    props.titleBarAbove = true;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onGoBack = vi.fn();
    await act(async () => render());

    const rail = container.querySelector<HTMLElement>(
      "[data-compact-project-rail]",
    )!;
    expect(
      rail.querySelector("[data-compact-rail-divider]")?.className,
    ).toContain("top-0");
    expect(
      rail.querySelector("[data-compact-rail-divider]")?.className,
    ).not.toContain("top-10");
    expect(container.textContent).not.toContain("Development");
    expect(container.querySelector('button[aria-label^="Back"]')).toBeNull();
  });

  it("keeps project shortcuts in a compact vertical rail", async () => {
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onNew = vi.fn();
    props.onSearch = vi.fn();
    props.onOpenInbox = vi.fn();
    props.onOpenNotes = vi.fn();
    props.onOpenAutomations = vi.fn();
    props.onOpenSettings = vi.fn();
    props.onToggleProjectRail = vi.fn();
    await act(async () => render());

    const rail = container.querySelector<HTMLElement>(
      "[data-compact-project-rail]",
    )!;
    expect(rail).not.toBeNull();
    expect(rail.className).toContain("w-12");
    expect(rail.className).not.toContain("border-r");
    expect(
      rail.querySelector("[data-compact-rail-divider]")?.className,
    ).toContain("top-10");
    expect(
      rail.querySelectorAll('[class*="border-b"], [class*="border-t"]'),
    ).toHaveLength(1);
    expect(rail.firstElementChild?.className).toContain("border-b");
    expect(
      rail.querySelector("[data-compact-rail-actions]")?.className,
    ).toContain("gap-1.5");
    expect(
      Array.from(rail.querySelectorAll("button"), (button) =>
        button.getAttribute("aria-label")?.replace(/ \(.+\)$/, ""),
      ),
    ).toEqual([
      "Expand projects",
      "Switch project, current project project",
      "Sessions",
      "Explorer",
      "Changes",
      "Search",
      "Inbox",
      "Notes",
      "Automations",
      "Settings",
    ]);
    const workspaceTabs = rail.querySelector<HTMLElement>(
      '[role="tablist"][aria-label="Workspace"]',
    )!;
    expect(workspaceTabs).not.toBeNull();
    expect(
      Array.from(workspaceTabs.querySelectorAll('[role="tab"]'), (button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual(["Sessions", "Explorer", "Changes"]);
    const sessionsTab = workspaceTabs.querySelector<HTMLButtonElement>(
      '[aria-label="Sessions"]',
    )!;
    expect(sessionsTab.getAttribute("aria-selected")).toBe("true");
    expect(sessionsTab.querySelector("span")).toBeNull();
    expect(
      container.querySelectorAll('[role="tablist"][aria-label="Workspace"]'),
    ).toHaveLength(1);
    act(() =>
      workspaceTabs
        .querySelector<HTMLButtonElement>('[aria-label="Explorer"]')!
        .click(),
    );
    expect(props.onTabChange).toHaveBeenCalledWith("files");
    expect(
      container.querySelector('button[aria-label="Inbox"]')?.closest("nav"),
    ).toBe(rail);
    const projectPicker = rail.querySelector<HTMLButtonElement>(
      'button[aria-label^="Switch project"]',
    )!;
    expect(projectPicker.className).toContain("size-8");
    expect(
      Array.from(rail.querySelectorAll("button")).every((button) =>
        button.className.includes("size-8"),
      ),
    ).toBe(true);
    expect(
      Array.from(rail.querySelectorAll("button")).every(
        (button) => !button.className.includes("transition"),
      ),
    ).toBe(true);
    expect(projectPicker.querySelector("svg, img")).not.toBeNull();
    expect(projectPicker.querySelector("span")).toBeNull();
    expect(
      container.querySelectorAll('button[aria-label^="Switch project"]'),
    ).toHaveLength(1);

    act(() => projectPicker.click());
    expect(projectSearchInput()).not.toBeNull();

    act(() =>
      rail
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Expand projects"]',
        )!
        .click(),
    );
    expect(props.onToggleProjectRail).toHaveBeenCalledOnce();
  });

  it("slides the collapsed sidebar open until dismissed from the compact tabs", async () => {
    // happy-dom animations never finish, so drive them by hand.
    const animations: { keyframes: Keyframe[]; animation: Animation }[] = [];
    vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(
      (keyframes) => {
        const animation = {
          cancel: vi.fn(),
          onfinish: null,
        } as unknown as Animation;
        animations.push({ keyframes: keyframes as Keyframe[], animation });
        return animation;
      },
    );
    const finish = () =>
      act(() => {
        const { animation } = animations.at(-1)!;
        animation.onfinish?.call(animation, new Event("finish") as never);
      });
    props.open = false;
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onTabChange = vi.fn((tab) => {
      props = { ...props, tab };
      render();
    });
    await act(async () => render());

    const drawer = () =>
      container.querySelector<HTMLElement>("[data-sidebar-drawer]");
    const compactTab = (label: string) =>
      container.querySelector<HTMLButtonElement>(
        `[data-compact-project-rail] [role="tab"][aria-label="${label}"]`,
      )!;
    // A dismissed drawer slides shut before it unmounts.
    const expectDrawerDismissed = () => {
      expect(drawer()?.dataset.sidebarDrawer).toBe("closing");
      expect(drawer()?.inert).toBe(true);
      expect(animations.at(-1)!.keyframes.at(-1)).toEqual({ width: "0px" });
      finish();
      expect(drawer()).toBeNull();
    };
    expect(drawer()).toBeNull();
    expect(compactTab("Sessions").getAttribute("aria-selected")).toBe("false");

    act(() => compactTab("Explorer").click());
    expect(props.onTabChange).toHaveBeenLastCalledWith("files");
    expect(drawer()?.dataset.sidebarDrawer).toBe("open");
    // It pushes the workspace like the pinned sidebar, growing from nothing.
    expect(drawer()?.className).not.toContain("absolute");
    expect(drawer()?.querySelector("aside")?.className).toContain("body-glass");
    expect(animations).toHaveLength(1);
    expect(animations[0].keyframes[0]).toEqual({ width: "0px" });
    expect(compactTab("Explorer").getAttribute("aria-selected")).toBe("true");

    act(() => compactTab("Sessions").click());
    expect(drawer()?.contains(card())).toBe(true);
    // Switching tabs keeps the drawer open without replaying the slide.
    expect(animations).toHaveLength(1);

    act(() => compactTab("Sessions").click());
    expectDrawerDismissed();

    // Reopening mid-slide reverses the running animation.
    act(() => compactTab("Sessions").click());
    act(() => compactTab("Sessions").click());
    const closing = animations.at(-1)!.animation;
    act(() => compactTab("Sessions").click());
    expect(closing.cancel).toHaveBeenCalled();
    expect(drawer()?.dataset.sidebarDrawer).toBe("open");

    pressKey(document.body, "Escape");
    expectDrawerDismissed();

    act(() => compactTab("Sessions").click());
    act(() => {
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      );
    });
    expectDrawerDismissed();

    act(() => compactTab("Sessions").click());
    act(() => card().click());
    expect(props.onSelectSession).toHaveBeenCalledWith("session-1");
    expectDrawerDismissed();

    // Pinning the sidebar open replaces the drawer at once.
    act(() => compactTab("Sessions").click());
    props.open = true;
    act(() => render());
    expect(drawer()).toBeNull();
  });

  it.each([
    ["compact rail", true],
    ["sidebar header", false],
  ])(
    "deletes a project from the %s picker while the rail is hidden",
    async (_, compact) => {
      props.projectRailOpen = false;
      props.compactProjectRail = compact;
      props.recents = [{ path: "/workspace/other", openedAt: 1 }];
      props.onSelectProject = vi.fn();
      props.onOpenProject = vi.fn();
      props.onRemoveProject = vi.fn();
      await act(async () => render());

      act(() =>
        container
          .querySelector<HTMLButtonElement>('button[aria-label^="Switch project"]')!
          .click(),
      );
      const row = document.querySelector<HTMLButtonElement>(
        'button[title="/workspace/other"]',
      )!;
      await act(async () => {
        row.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
      });
      expect(projectSearchInput()).not.toBeNull();
      const remove = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((item) => item.textContent?.startsWith("Delete"))!;
      act(() => {
        remove.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        remove.click();
      });
      expect(projectSearchInput()).not.toBeNull();
      const dialog = document.querySelector('[aria-label="Delete other"]')!;
      const confirm = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>("button"),
      ).find((button) => button.textContent === "Delete")!;
      act(() => confirm.click());
      expect(props.onRemoveProject).toHaveBeenCalledWith("/workspace/other", {
        purgeData: true,
      });
      expect(document.activeElement).toBe(projectSearchInput());
    },
  );

  it("opens the active picker project's menu from the keyboard", async () => {
    props.projectRailOpen = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onRemoveProject = vi.fn();
    await act(async () => render());

    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label^="Switch project"]')!
        .click(),
    );
    pressKey(projectSearchInput()!, "ArrowDown");
    await act(async () => {
      projectSearchInput()!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ContextMenu",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Group name"]')
        ?.value,
    ).toBe("other");
  });

  it("opens a Tab-focused picker row's menu rather than the highlighted one", async () => {
    props.projectRailOpen = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    await act(async () => render());

    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label^="Switch project"]')!
        .click(),
    );
    const row = document.querySelector<HTMLButtonElement>(
      'button[title="/workspace/other"]',
    )!;
    row.focus();
    await act(async () => {
      row.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Group name"]')
        ?.value,
    ).toBe("other");
  });

  it("shows a rename from the picker menu in the open picker", async () => {
    props.projectRailOpen = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    await act(async () => render());

    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label^="Switch project"]')!
        .click(),
    );
    const row = () =>
      document.querySelector<HTMLButtonElement>('button[title="/workspace/other"]')!;
    await act(async () => {
      row().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
    const name = document.querySelector<HTMLInputElement>(
      'input[aria-label="Group name"]',
    )!;
    typeTitle(name, "Client site");
    pressKey(name, "Enter");

    expect(document.querySelector('input[aria-label="Group name"]')).toBeNull();
    expect(row().textContent).toContain("Client site");
  });

  it("marks the compact Changes shortcut when the working tree has changes", async () => {
    vi.mocked(useProjectDiffStats).mockReturnValue({
      files: 1,
      additions: 3,
      deletions: 0,
    });
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    await act(async () => render());

    const changes = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Changes +3"]',
    )!;
    expect(changes).not.toBeNull();
    expect(changes.querySelector("span.bg-accent")).not.toBeNull();
  });

  it("uses an active compact shortcut to return to the workspace", async () => {
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onOpenInbox = vi.fn();
    props.onGoBack = vi.fn();
    props.inboxActive = true;
    await act(async () => render());

    const inbox = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Inbox"]',
    )!;
    expect(inbox.getAttribute("aria-pressed")).toBe("true");
    act(() => inbox.click());
    expect(props.onGoBack).toHaveBeenCalledOnce();
    expect(props.onOpenInbox).not.toHaveBeenCalled();

    props.inboxActive = false;
    act(() => render());
    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Inbox"]')!
        .click(),
    );
    expect(props.onOpenInbox).toHaveBeenCalledOnce();
  });

  it.each(["mouse", "ContextMenu", "Shift+F10"])(
    "opens the shared Inbox menu via %s",
    async (input) => {
      props.projectRailOpen = false;
      props.onSelectProject = vi.fn();
      props.onOpenProject = vi.fn();
      props.onOpenInbox = vi.fn();
      props.onOpenNotificationSettings = vi.fn();
      props.recents = [{ path: "/workspace/other", openedAt: 1 }];
      await act(async () => render());
      const inbox = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Inbox"]',
      )!;
      expect(inbox).not.toBeNull();
      await act(async () => {
        inbox.dispatchEvent(
          input === "mouse"
            ? new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: 150,
                clientY: 60,
              })
            : new KeyboardEvent("keydown", {
                bubbles: true,
                cancelable: true,
                key: input === "Shift+F10" ? "F10" : input,
                shiftKey: input === "Shift+F10",
              }),
        );
      });
      const menu = document.querySelector(
        '[role="menu"][aria-label="Inbox actions"]',
      );
      expect(menu).not.toBeNull();
      expect(menu!.textContent).toContain("Mark all as read");
      expect(menu!.textContent).toContain("Mute all projects");
      expect(menu!.textContent).toContain("Resume muted projects");
      expect(menu!.textContent).toContain("2 projects");
      const settings = [...menu!.querySelectorAll("button")].find((button) =>
        button.textContent?.startsWith("Notification settings"),
      )!;
      act(() => settings.click());
      expect(
        props.onOpenNotificationSettings,
      ).toHaveBeenCalledExactlyOnceWith();
      expect(props.onOpenInbox).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(inbox);
      expect(
        document.querySelector('[role="menu"][aria-label="Inbox actions"]'),
      ).toBeNull();
    },
  );
});

describe("sidebar working agents", () => {
  it("shows the original working widget when the project rail is collapsed", () => {
    props.projectRailOpen = false;
    props.onSelectAgent = vi.fn();
    props.liveAgents = [
      {
        id: "agent-a",
        cwd: "/workspace/alpha",
        title: "Build settings",
        harness: "codex",
        activity: "Editing Settings.tsx",
        startedAt: Date.now() - 10_000,
        needsApproval: false,
        done: false,
      },
      {
        id: "agent-b",
        cwd: "/workspace/beta",
        title: "Review tests",
        harness: "claude",
        activity: "Running tests",
        startedAt: Date.now() - 5_000,
        needsApproval: false,
        done: false,
      },
    ];
    act(() => render());

    const preview = container.querySelector<HTMLElement>(
      '[data-live-agents-preview="full"]',
    )!;
    expect(preview.querySelectorAll("[data-live-agent-card]")).toHaveLength(2);
    expect(
      preview.querySelector('[data-live-agent-card="agent-a"]')!.textContent,
    ).toContain("alpha");
    expect(
      preview.querySelector('[data-live-agent-card="agent-b"]')!.textContent,
    ).toContain("beta");
    expect(preview.querySelector(".mascot-active")).not.toBeNull();

    act(() =>
      preview
        .querySelector<HTMLButtonElement>('[data-live-agent-card="agent-b"]')!
        .click(),
    );
    expect(props.onSelectAgent).toHaveBeenCalledExactlyOnceWith("agent-b");

    props.projectRailOpen = true;
    act(() => render());
    expect(container.querySelector("[data-live-agents-preview]")).toBeNull();
  });
});

it("labels preserved sessions as having no branch selected", () => {
  props.sessions = [
    {
      ...props.sessions[0],
      branch: "old-feature",
      repo: "project",
      worktreeRemoved: true,
    },
  ];
  act(render);
  expect(card().textContent).toContain("No branch selected");
  expect(card().textContent).not.toContain("old-feature");
  props.sessions = [
    { ...props.sessions[0], branch: "main", worktreeRemoved: undefined },
  ];
  act(render);
  expect(card().textContent).not.toContain("No branch selected");
  expect(card().textContent).toContain("project/main");
});

it("renders daemon child pulses on sessions without legacy orchestration", async () => {
  const listeners = new Map<string, Set<(params: unknown) => void>>();
  await daemonPulsesStore.attach({
    call: vi.fn(async <T>(method: string) => {
      if (method === "pulses.list") {
        return [
          {
            id: "pulse-sidebar-1",
            parentPulseId: "session-1",
            rootSessionId: "session-1",
            role: "backend",
            title: "API Subpulse",
            harness: "claude",
            model: "claude-sonnet-4-6",
            cwd: "/workspace/project",
            worktreeCwd: null,
            status: "blocked",
            blockedReason: {
              kind: "approval",
              request_id: "req-sidebar-1",
              tool: "bash",
            },
            leasedPort: 4100,
            pid: null,
            providerSessionId: null,
            turnsUsed: 2,
            maxTurns: 24,
            tokensUsed: 1200,
            maxTokens: 500000,
            timeoutSecs: 900,
            isolateCredentials: true,
            resultText: null,
            errorText: null,
            createdAtMs: 1000,
            updatedAtMs: 2000,
          },
        ] as unknown as T;
      }
      if (method === "pulses.inbox") {
        return [
          {
            id: "msg-sidebar-1",
            threadId: "session-1",
            fromPulseId: "session-1",
            toPulseId: "pulse-sidebar-1",
            kind: "ask",
            payload: { question: "Run migrations?" },
            createdAtMs: 2500,
          },
        ] as unknown as T;
      }
      return {} as T;
    }),
    onNotification<T>(method: string, handler: (params: T) => void) {
      const set = listeners.get(method) ?? new Set();
      set.add(handler as (params: unknown) => void);
      listeners.set(method, set);
      return () => set.delete(handler as (params: unknown) => void);
    },
    close: vi.fn(),
  });

  await act(async () => render());
  const pulseRow = card().querySelector<HTMLElement>(
    '[data-daemon-pulse="pulse-sidebar-1"]',
  );
  expect(pulseRow).not.toBeNull();
  expect(pulseRow!.textContent).toContain("API Subpulse");
  expect(pulseRow!.textContent).toContain(":4100");
  expect(pulseRow!.textContent).toContain("1 msg");
  expect(pulseRow!.textContent).toContain("Allow");
  expect(pulseRow!.textContent).toContain("Deny");
});
