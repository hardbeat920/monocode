// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createMono,
  saveMonoName,
  saveMonoOthersCollapsed,
  type MonoState,
} from "../../features/monos/model/mono";
import { offscreenMonosLabel } from "./MonoEdgeIndicator";
import { ProjectRail } from "./ProjectRail";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
  convertFileSrc: (path: string) => path,
}));
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: vi.fn(() => null),
}));

// happy-dom lays nothing out. Each Mono row, and the Others row, is this tall
// and stacked in document order from the top of the scroller's content.
const ROW = 32;
const EDGE = 100;
let viewport = 200;
let resized: (() => void)[] = [];

let container: HTMLDivElement;
let root: Root;

const scroller = () =>
  container.querySelector("[data-mono-rail]")!.parentElement as HTMLElement;
const indicator = () => container.querySelector("[data-mono-edge]");
const pill = () => indicator()?.querySelector("button");

beforeEach(() => {
  viewport = 200;
  resized = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: () => void) {}
      observe() {
        resized.push(this.callback);
      }
      unobserve() {}
      disconnect() {
        resized = resized.filter((callback) => callback !== this.callback);
      }
    },
  );
  localStorage.clear();
  saveMonoOthersCollapsed(false);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    () => viewport,
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const rows = [
        ...container.querySelectorAll(
          "[data-mono-row], [data-mono-others-toggle]",
        ),
      ];
      const ix = rows.indexOf(this);
      return ix < 0
        ? new DOMRect(0, EDGE, 200, viewport)
        : new DOMRect(0, EDGE + ix * ROW - scroller().scrollTop, 200, ROW);
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(states: [string, MonoState][]) {
  await act(async () =>
    root.render(
      createElement(ProjectRail, {
        cwd: "/work/app",
        recents: [],
        onSelectProject: vi.fn(),
        onOpenProject: vi.fn(),
        monos: {
          states: new Map(states),
          onOpen: vi.fn(),
          onCreate: vi.fn(),
          onDelete: vi.fn(),
        },
      }),
    ),
  );
}

function scrollTo(top: number) {
  act(() => {
    scroller().scrollTop = top;
    scroller().dispatchEvent(new Event("scroll"));
  });
}

it("names one Mono and counts several", () => {
  expect(offscreenMonosLabel({ working: 1, needsYou: 0 }, "Robot")).toBe(
    "Robot working",
  );
  expect(offscreenMonosLabel({ working: 0, needsYou: 1 }, "Robot")).toBe(
    "Robot needs you",
  );
  expect(offscreenMonosLabel({ working: 2, needsYou: 0 })).toBe("2 working");
  expect(offscreenMonosLabel({ working: 0, needsYou: 2 })).toBe("2 need you");
  expect(offscreenMonosLabel({ working: 2, needsYou: 1 })).toBe(
    "2 working · 1 needs you",
  );
});

it("shows only while a busy Mono is wholly above the rail", async () => {
  const mono = createMono();
  saveMonoName(mono.id, "PortWarden");
  createMono();
  await render([[mono.id, { status: "working", activity: "Running tests" }]]);
  expect(indicator()).toBeNull();

  // The Others row comes first, so this Mono's row ends at two rows down.
  scrollTo(2 * ROW - 1);
  expect(indicator()).toBeNull();
  scrollTo(2 * ROW);
  expect(pill()?.textContent).toBe("PortWarden working");
  expect(
    indicator()!.querySelector<HTMLElement>("[data-mono-edge-working]"),
  ).not.toBeNull();
  expect(indicator()!.querySelector("[data-mono-edge-needs-you]")).toBeNull();

  scrollTo(0);
  expect(indicator()).toBeNull();

  // It also goes once the Mono is idle, with no scrolling.
  scrollTo(2 * ROW);
  expect(indicator()).not.toBeNull();
  await render([[mono.id, { status: "idle" }]]);
  expect(indicator()).toBeNull();
});

it("counts waiting Monos, and those in a collapsed Others", async () => {
  const a = createMono();
  const b = createMono();
  const states: [string, MonoState][] = [
    [a.id, { status: "working" }],
    [b.id, { status: "needs-you" }],
  ];
  await render(states);

  // Expanded, only the first of the two rows is above the edge.
  scrollTo(2 * ROW);
  expect(pill()?.textContent).toContain("working");
  expect(indicator()!.querySelector("[data-mono-edge-needs-you]")).toBeNull();

  // Collapsing moves both onto the Others row, without a scroll event.
  act(() => saveMonoOthersCollapsed(true));
  expect(container.querySelectorAll("[data-mono-row]")).toHaveLength(0);
  expect(pill()?.textContent).toBe("1 working · 1 needs you");
  expect(
    indicator()!.querySelector("[data-mono-edge-needs-you]"),
  ).not.toBeNull();
});

it("follows the rail's size, and ignores a rail that is hidden", async () => {
  const mono = createMono();
  await render([[mono.id, { status: "working" }]]);
  scrollTo(2 * ROW);
  expect(indicator()).not.toBeNull();

  viewport = 0;
  act(() => resized.forEach((callback) => callback()));
  expect(indicator()).toBeNull();

  viewport = 200;
  act(() => resized.forEach((callback) => callback()));
  expect(indicator()).not.toBeNull();
});

it("scrolls up as far as keeps the nearest busy Mono in view", async () => {
  const monos = Array.from({ length: 12 }, () => createMono());
  const scrolled = vi.fn();
  vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(scrolled);
  scrolled.mockClear();

  // Everything above fits in the rail, so it goes to the very top.
  await render([[monos[0].id, { status: "working" }]]);
  scrollTo(20 * ROW);
  act(() => pill()!.click());
  expect(scrolled).toHaveBeenLastCalledWith(
    expect.objectContaining({ top: 0 }),
  );

  // The last Mono would be below the rail from there.
  await render([
    [monos[0].id, { status: "working" }],
    [monos[11].id, { status: "working" }],
  ]);
  expect(pill()?.textContent).toBe("2 working");
  act(() => pill()!.click());
  expect(scrolled).toHaveBeenLastCalledWith(
    expect.objectContaining({ top: 13 * ROW - viewport }),
  );
});

it("passes the wheel on to the rail from over the pill", async () => {
  const mono = createMono();
  const scrollBy = vi
    .spyOn(HTMLElement.prototype, "scrollBy")
    .mockImplementation(() => {});
  await render([[mono.id, { status: "working" }]]);
  scrollTo(2 * ROW);
  act(() => {
    pill()!.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -40, bubbles: true }),
    );
  });
  expect(scrollBy).toHaveBeenCalledWith({ top: -40 });
});
