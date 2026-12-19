// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  addPulseAgentProject,
  createPulseAgent,
  findPulseAgent,
  listPulseAgents,
  pulseAgentLook,
  pulseAgentProjectsPhrase,
  pulseAgentWorksOn,
  removePulseAgent,
  removePulseAgentProject,
  reorderPulseAgents,
} from "./mono";
import { pulseAgentBackgroundKey, pulseAgentChatBackground } from "./monoBackground";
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
  const first = createPulseAgent();
  const second = createPulseAgent();
  expect(second.mascot).not.toBe(first.mascot);
  expect(second.color).not.toBe(first.color);
  expect(pulseAgentLook(first).name).toMatch(/^Pulse[A-Z]/);
  expect(first.projects).toEqual([]);
});

it("adds each project once and takes one away by its path", () => {
  const { id } = createPulseAgent(["/code/app"]);
  addPulseAgentProject(id, "/code/site");
  addPulseAgentProject(id, "/code/app/");
  expect(findPulseAgent(id)?.projects).toEqual(["/code/app", "/code/site"]);
  expect(pulseAgentWorksOn(findPulseAgent(id)!, "/code/site/")).toBe(true);
  removePulseAgentProject(id, "/code/app/");
  expect(findPulseAgent(id)?.projects).toEqual(["/code/site"]);
});

it("keeps the rail's order and forgets a removed Mono", () => {
  const a = createPulseAgent();
  const b = createPulseAgent();
  const c = createPulseAgent();
  reorderPulseAgents([c.id, a.id, b.id]);
  expect(listPulseAgents().map((pulseAgent) => pulseAgent.id)).toEqual([c.id, a.id, b.id]);
  removePulseAgent(a.id);
  expect(listPulseAgents().map((pulseAgent) => pulseAgent.id)).toEqual([c.id, b.id]);
});

it("names its projects the way a sentence would", () => {
  const project = (name: string) => ({ path: `/code/${name}`, name });
  expect(pulseAgentProjectsPhrase([])).toBe("");
  expect(pulseAgentProjectsPhrase([project("app")])).toBe("app");
  expect(
    pulseAgentProjectsPhrase([project("app"), project("site"), project("api")]),
  ).toBe("app, site and api");
});

it("forgets its background along with the Mono", () => {
  const pulseAgent = createPulseAgent();
  saveProjectChatBackgroundSettings(pulseAgentBackgroundKey(pulseAgent.id), {
    path: "/bg/mono.png",
    emptyOpacity: 0.24,
    sessionOpacity: 0.24,
    scope: "all",
    effect: "gradient-blur",
  });
  expect(pulseAgentChatBackground(pulseAgent.id)?.path).toBe("/bg/mono.png");
  removePulseAgent(pulseAgent.id);
  expect(pulseAgentChatBackground(pulseAgent.id)).toBeNull();
});
