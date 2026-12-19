// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createMono,
  findMono,
  loadMonoOthersCollapsed,
  setMonoPinned,
} from "../../features/monos/model/mono";
import { loadMonosEnabled } from "../../features/settings/model/settings";
import {
  monoHeaderSecondaryLabel,
  monoHeaderToggleLabel,
  MonoRailSection,
  othersToggleLabel,
  summarizeCollapsedMonos,
} from "./MonoRailSection";

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(props: Partial<Parameters<typeof MonoRailSection>[0]> = {}) {
  const onCreate = vi.fn();
  act(() =>
    root.render(
      createElement(MonoRailSection, {
        states: new Map(),
        onOpen: () => {},
        onCreate,
        onDelete: () => {},
        ...props,
      }),
    ),
  );
  return onCreate;
}

const intro = () => document.body.querySelector('[aria-label="Meet Monos"]');
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find(
    (entry) => entry.textContent === label,
  )!;

it("shows the intro card in place of the list while there is no mono", () => {
  const onCreate = render();
  expect(intro()).not.toBeNull();
  expect(container.querySelector('[aria-label="New mono"]')).toBeNull();

  act(() => button("Create mono").click());
  expect(onCreate).toHaveBeenCalledOnce();
});

it("turns monos off from the intro's switch", () => {
  render();
  act(() => container.querySelector<HTMLElement>('[role="switch"]')!.click());
  expect(loadMonosEnabled()).toBe(false);
});

it("lists monos once there are some, with the plus in the header", () => {
  createMono();
  render();
  expect(intro()).toBeNull();
  expect(container.querySelectorAll('[aria-label="New mono"]')).toHaveLength(1);
});

it("counts a mono's unread replies, except the one open", () => {
  const mono = createMono();
  const badge = () => container.querySelector("[data-mono-unread]");
  render({ unseenCounts: new Map([[mono.id, 3]]) });
  expect(badge()?.textContent).toBe("3");
  expect(
    container.querySelector(`[aria-label*="3 new replies"]`),
  ).not.toBeNull();

  render({ unseenCounts: new Map([[mono.id, 120]]) });
  expect(badge()?.textContent).toBe("99+");

  render({ activeId: mono.id, unseenCounts: new Map([[mono.id, 3]]) });
  expect(badge()).toBeNull();
});

it("pins Monos to the top, collapses Others with live status indicators, and preserves project access", () => {
  const a = createMono(["/code/app"]);
  const b = createMono(["/code/app"]);
  const c = createMono(["/code/app"]);
  const other = createMono(["/code/other"]);

  render({
    project: "/code/app",
    states: new Map([
      [a.id, { status: "working", activity: "Running tests" }],
      [c.id, { status: "needs-you", activity: "Approve command" }],
    ]),
    unseenCounts: new Map([
      [a.id, 2],
      [c.id, 1],
    ]),
  });

  // Header toggle appears even with 0 pinned Monos, expanded by default, with total count.
  const toggle = container.querySelector("[data-mono-others-toggle]");
  expect(toggle).not.toBeNull();
  expect(toggle?.textContent).toContain("Monos");
  expect(toggle?.textContent).not.toContain("Others");
  expect(
    container.querySelector("[data-mono-rail-count]")?.textContent,
  ).toBe("3");
  expect(container.querySelector("[data-mono-rail-secondary]")).toBeNull();
  expect(
    [...container.querySelectorAll("[data-mono-row]")].map((el) =>
      el.getAttribute("data-mono-row"),
    ),
  ).toEqual([a.id, b.id, c.id]);

  // Pin an unassigned Mono: it must stay hidden in Focused mode for /code/app.
  act(() => setMonoPinned(other.id, true));
  expect(container.querySelector(`[data-mono-row="${other.id}"]`)).toBeNull();

  // Pin b via its rail pin button: b moves above a and c without altering projects,
  // and the header shows the pinned count while expanded.
  act(() =>
    container
      .querySelector<HTMLButtonElement>(`[data-mono-pin="${b.id}"]`)!
      .click(),
  );
  expect(
    [...container.querySelectorAll("[data-mono-row]")].map((el) =>
      el.getAttribute("data-mono-row"),
    ),
  ).toEqual([b.id, a.id, c.id]);
  expect(
    container.querySelector("[data-mono-rail-secondary]")?.textContent,
  ).toContain("1 pinned");
  expect(findMono(b.id)?.pinned).toBe(true);
  expect(findMono(b.id)?.projects).toEqual(["/code/app"]);

  // Collapse via header toggle: unpinned rows hide, pinned b stays visible,
  // secondary label switches to hidden count, and live indicators surface on the header.
  act(() =>
    container
      .querySelector<HTMLButtonElement>("[data-mono-others-toggle]")!
      .click(),
  );
  expect(loadMonoOthersCollapsed()).toBe(true);
  expect(
    [...container.querySelectorAll("[data-mono-row]")].map((el) =>
      el.getAttribute("data-mono-row"),
    ),
  ).toEqual([b.id]);
  expect(
    container.querySelector("[data-mono-rail-count]")?.textContent,
  ).toBe("3");
  expect(
    container.querySelector("[data-mono-rail-secondary]")?.textContent,
  ).toContain("2 hidden");
  expect(
    container
      .querySelector("[data-mono-others-working]")
      ?.getAttribute("data-mono-others-working"),
  ).toBe("1");
  expect(
    container
      .querySelector("[data-mono-others-needs-you]")
      ?.getAttribute("data-mono-others-needs-you"),
  ).toBe("1");
  expect(
    container
      .querySelector("[data-mono-others-unread]")
      ?.textContent,
  ).toBe("3");

  // Classic (global) mode shares the persisted collapsed state and shows both pinned Monos.
  render({
    states: new Map([
      [a.id, { status: "working", activity: "Running tests" }],
      [c.id, { status: "needs-you", activity: "Approve command" }],
    ]),
    unseenCounts: new Map([
      [a.id, 2],
      [c.id, 1],
    ]),
  });
  expect(
    [...container.querySelectorAll("[data-mono-row]")].map((el) =>
      el.getAttribute("data-mono-row"),
    ),
  ).toEqual([other.id, b.id]);
  expect(
    container.querySelector("[data-mono-rail-count]")?.textContent,
  ).toBe("4");
  expect(
    container.querySelector("[data-mono-rail-secondary]")?.textContent,
  ).toContain("2 hidden");
  expect(container.querySelector("[data-mono-others-working]")).not.toBeNull();
  expect(container.querySelector("[data-mono-others-needs-you]")).not.toBeNull();
  expect(container.querySelector("[data-mono-others-unread]")?.textContent).toBe(
    "3",
  );

  // Project access never changed.
  expect(findMono(a.id)?.projects).toEqual(["/code/app"]);
  expect(findMono(b.id)?.projects).toEqual(["/code/app"]);
  expect(findMono(c.id)?.projects).toEqual(["/code/app"]);
  expect(findMono(other.id)?.projects).toEqual(["/code/other"]);
});

it("summarizes collapsed Monos accurately for both header and icon rail labels", () => {
  const a = createMono();
  const b = createMono();
  const summary = summarizeCollapsedMonos(
    [a, b],
    a.id, // active Mono's unread count is excluded
    new Map([
      [a.id, { status: "working" }],
      [b.id, { status: "needs-you" }],
    ]),
    new Map([
      [a.id, 4],
      [b.id, 2],
    ]),
  );
  expect(summary.working).toBe(1);
  expect(summary.needsYou).toBe(1);
  expect(summary.unread).toBe(2);
  expect(summary.anyActive).toBe(true);
  expect(summary.workingColor).toBe(a.color);
  expect(othersToggleLabel(2, true, summary)).toBe(
    "Others, 2 monos, 1 working, 1 needs you, 2 new replies",
  );
  expect(othersToggleLabel(2, false, summary)).toBe("Others, 2 monos");

  expect(monoHeaderSecondaryLabel(3, 0, true)).toBeUndefined();
  expect(monoHeaderSecondaryLabel(0, 8, false)).toBeUndefined();
  expect(monoHeaderSecondaryLabel(0, 8, true)).toBe("8 hidden");
  expect(monoHeaderSecondaryLabel(3, 8, false)).toBe("3 pinned");
  expect(monoHeaderSecondaryLabel(3, 8, true)).toBe("8 hidden");

  expect(monoHeaderToggleLabel(3, 2, true, summary)).toBe(
    "Monos, 5 monos, 2 hidden, 1 working, 1 needs you, 2 new replies",
  );
  expect(monoHeaderToggleLabel(3, 2, false, summary)).toBe(
    "Monos, 5 monos, 3 pinned",
  );
  expect(monoHeaderToggleLabel(0, 2, false, summary)).toBe("Monos, 2 monos");
});
