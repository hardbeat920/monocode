// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPulseAgent } from "../../features/pulses/model/mono";
import { loadPulseAgentsEnabled } from "../../features/settings/model/settings";
import { PulseAgentRailSection } from "./MonoRailSection";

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

function render(props: Partial<Parameters<typeof PulseAgentRailSection>[0]> = {}) {
  const onCreate = vi.fn();
  act(() =>
    root.render(
      createElement(PulseAgentRailSection, {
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

const intro = () => document.body.querySelector('[aria-label="Meet Pulses"]');
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find(
    (entry) => entry.textContent === label,
  )!;

it("shows the intro card in place of the list while there is no pulse", () => {
  const onCreate = render();
  expect(intro()).not.toBeNull();
  expect(container.querySelector('[aria-label="New pulse"]')).toBeNull();

  act(() => button("Create pulse").click());
  expect(onCreate).toHaveBeenCalledOnce();
});

it("turns pulses off from the intro's switch", () => {
  render();
  act(() => container.querySelector<HTMLElement>('[role="switch"]')!.click());
  expect(loadPulseAgentsEnabled()).toBe(false);
});

it("lists pulses once there are some, with the plus in the header", () => {
  createPulseAgent();
  render();
  expect(intro()).toBeNull();
  expect(container.querySelectorAll('[aria-label="New pulse"]')).toHaveLength(1);
});

it("counts a mono's unread replies, except the one open", () => {
  const pulseAgent = createPulseAgent();
  const badge = () => container.querySelector("[data-pulse-unread]");
  render({ unseenCounts: new Map([[pulseAgent.id, 3]]) });
  expect(badge()?.textContent).toBe("3");
  expect(
    container.querySelector(`[aria-label*="3 new replies"]`),
  ).not.toBeNull();

  render({ unseenCounts: new Map([[pulseAgent.id, 120]]) });
  expect(badge()?.textContent).toBe("99+");

  render({ activeId: pulseAgent.id, unseenCounts: new Map([[pulseAgent.id, 3]]) });
  expect(badge()).toBeNull();
});
