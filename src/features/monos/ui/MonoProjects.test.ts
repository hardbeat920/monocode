// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMono, findMono } from "../model/mono";
import { MonoProjects } from "./MonoProjects";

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

it("offers Add all projects in the picker and assigns every remaining project at once", () => {
  localStorage.setItem(
    "monocode.recentProjects",
    JSON.stringify([
      { path: "/code/app", openedAt: 1 },
      { path: "/code/api", openedAt: 2 },
      { path: "/code/web", openedAt: 3 },
    ]),
  );
  const mono = createMono(["/code/app"]);

  act(() =>
    root.render(
      createElement(MonoProjects, {
        monoId: mono.id,
        projects: [{ path: "/code/app", name: "app" }],
      }),
    ),
  );

  const addButton = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Add project"),
  )!;
  act(() => addButton.click());

  const addAll = [...document.body.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Add all projects"),
  )!;
  expect(addAll).toBeTruthy();
  expect(addAll.textContent).toContain("2");

  act(() => addAll.click());

  expect(findMono(mono.id)?.projects).toEqual([
    "/code/app",
    "/code/web",
    "/code/api",
  ]);
});
