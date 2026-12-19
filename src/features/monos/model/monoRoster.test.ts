// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  addMonoProject,
  addMonoProjects,
  createMono,
  findMono,
  listMonos,
  loadMonoOthersCollapsed,
  monoLook,
  monoProjectsPhrase,
  monoWorksOn,
  partitionMonos,
  removeMono,
  removeMonoProject,
  reorderMonos,
  saveMonoOthersCollapsed,
  setMonoPinned,
} from "./mono";
import { monoBackgroundKey, monoChatBackground } from "./monoBackground";
import { saveProjectChatBackgroundSettings } from "../../projects/model/projectChatBackground";

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("gives each new Mono a mascot and color the others are not using", () => {
  const first = createMono();
  const second = createMono();
  expect(second.mascot).not.toBe(first.mascot);
  expect(second.color).not.toBe(first.color);
  expect(monoLook(first).name).toMatch(/^Mono[A-Z]/);
  expect(first.projects).toEqual([]);
});

it("adds each project once and takes one away by its path", () => {
  const { id } = createMono(["/code/app"]);
  addMonoProject(id, "/code/site");
  addMonoProject(id, "/code/app/");
  expect(findMono(id)?.projects).toEqual(["/code/app", "/code/site"]);
  expect(monoWorksOn(findMono(id)!, "/code/site/")).toBe(true);
  removeMonoProject(id, "/code/app/");
  expect(findMono(id)?.projects).toEqual(["/code/site"]);
});

it("adds multiple projects at once without duplicates", () => {
  const { id } = createMono(["/code/app"]);
  addMonoProjects(id, ["/code/app/", "/code/api", "/code/web", "/code/api/"]);
  expect(findMono(id)?.projects).toEqual(["/code/app", "/code/api", "/code/web"]);
});

it("keeps the rail's order and forgets a removed Mono", () => {
  const a = createMono();
  const b = createMono();
  const c = createMono();
  reorderMonos([c.id, a.id, b.id]);
  expect(listMonos().map((mono) => mono.id)).toEqual([c.id, a.id, b.id]);
  removeMono(a.id);
  expect(listMonos().map((mono) => mono.id)).toEqual([c.id, b.id]);
});

it("loads legacy Monos unpinned with Others open by default", () => {
  localStorage.setItem(
    "monocode:mono-roster",
    JSON.stringify([
      {
        id: "legacy-1",
        name: "Legacy",
        mascot: "robot",
        color: "#60a5fa",
        projects: ["/code/app"],
        createdAt: 1000,
      },
    ]),
  );
  const [mono] = listMonos();
  expect(mono?.id).toBe("legacy-1");
  expect(mono?.pinned).toBeFalsy();
  expect(mono?.projects).toEqual(["/code/app"]);
  expect(loadMonoOthersCollapsed()).toBe(false);
});

it("keeps pinned Monos on top across pinning, reordering, and reload without changing project access", () => {
  const a = createMono(["/code/a"]);
  const b = createMono(["/code/b"]);
  const c = createMono(["/code/a", "/code/b"]);

  setMonoPinned(c.id, true);
  setMonoPinned(a.id, true);
  expect(listMonos().map((mono) => mono.id)).toEqual([c.id, a.id, b.id]);
  expect(partitionMonos(listMonos()).pinned.map((mono) => mono.id)).toEqual([
    c.id,
    a.id,
  ]);
  expect(partitionMonos(listMonos()).others.map((mono) => mono.id)).toEqual([
    b.id,
  ]);

  // Reordering even with an unpinned ID first still keeps pinned Monos on top.
  reorderMonos([b.id, a.id, c.id]);
  expect(listMonos().map((mono) => mono.id)).toEqual([a.id, c.id, b.id]);

  // Unpinning moves the Mono to the top of Others and preserves projects.
  setMonoPinned(a.id, false);
  expect(listMonos().map((mono) => mono.id)).toEqual([c.id, a.id, b.id]);
  expect(findMono(a.id)?.pinned).toBeFalsy();
  expect(findMono(c.id)?.pinned).toBe(true);
  expect(findMono(a.id)?.projects).toEqual(["/code/a"]);
  expect(findMono(b.id)?.projects).toEqual(["/code/b"]);
  expect(findMono(c.id)?.projects).toEqual(["/code/a", "/code/b"]);

  saveMonoOthersCollapsed(true);
  expect(loadMonoOthersCollapsed()).toBe(true);
  saveMonoOthersCollapsed(false);
  expect(loadMonoOthersCollapsed()).toBe(false);
});

it("names its projects the way a sentence would", () => {
  const project = (name: string) => ({ path: `/code/${name}`, name });
  expect(monoProjectsPhrase([])).toBe("");
  expect(monoProjectsPhrase([project("app")])).toBe("app");
  expect(
    monoProjectsPhrase([project("app"), project("site"), project("api")]),
  ).toBe("app, site and api");
});

it("forgets its background along with the Mono", () => {
  const mono = createMono();
  saveProjectChatBackgroundSettings(monoBackgroundKey(mono.id), {
    path: "/bg/mono.png",
    emptyOpacity: 0.24,
    sessionOpacity: 0.24,
    scope: "all",
    effect: "gradient-blur",
  });
  expect(monoChatBackground(mono.id)?.path).toBe("/bg/mono.png");
  removeMono(mono.id);
  expect(monoChatBackground(mono.id)).toBeNull();
});
