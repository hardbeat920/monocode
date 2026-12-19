import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addMonoWorkItem,
  filterMonoWorkItems,
  monoWorkItemProjects,
  patchMonoWorkItem,
  reorderMonoWorkItems,
  resolveMonoWorkItem,
  selectMonoWorkItem,
  showMonoWorkItems,
  type MonoWorkItemsById,
} from "./monoWorkItems";

const github = vi.hoisted(() => ({
  githubRepo: vi.fn<(cwd: string) => Promise<string>>(),
  githubRepositories: vi.fn<(cwd: string) => Promise<string[]>>(),
}));
vi.mock("../../inbox/model/githubTasks", () => github);

const none: MonoWorkItemsById = new Map();
const numbers = (all: MonoWorkItemsById, monoId = "m") =>
  all.get(monoId)?.files.map((file) => file.pullRequest?.number) ?? [];
const open = (all: MonoWorkItemsById, number: number, repo = "acme/api") =>
  addMonoWorkItem(all, "m", "/api", { repo, number });

describe("a Mono's work item tabs", () => {
  it("focuses an open item instead of opening it twice", () => {
    let all = open(open(none, 6), 7);
    expect(all.get("m")!.activeFileId).toBe(all.get("m")!.files[1].id);
    all = open(all, 6, "ACME/API");
    expect(numbers(all)).toEqual([6, 7]);
    expect(all.get("m")!.activeFileId).toBe(all.get("m")!.files[0].id);
  });

  it("keeps the same number in two repositories apart", () => {
    const all = open(open(none, 6), 6, "acme/web");
    expect(all.get("m")!.files.map((file) => file.pullRequest?.repo)).toEqual([
      "acme/api",
      "acme/web",
    ]);
  });

  it("belongs to one Mono, and outlives its page", () => {
    let all = showMonoWorkItems(open(none, 6), "m", true);
    all = addMonoWorkItem(all, "other", "/web", { number: 9 });
    all = showMonoWorkItems(all, "m", false);
    expect(numbers(all)).toEqual([6]);
    expect(numbers(all, "other")).toEqual([9]);
    expect(all.get("m")!.shown).toBe(false);
    expect(showMonoWorkItems(all, "m", false)).toBe(all);
  });

  it("does not reopen a page left while its link was looked up", () => {
    let all = showMonoWorkItems(none, "m", true);
    all = showMonoWorkItems(all, "m", false);
    expect(open(all, 6).get("m")!.shown).toBe(false);
  });

  it("selects a neighbor on close, and leaves the page with the last tab", () => {
    let all = showMonoWorkItems(open(open(open(none, 6), 7), 8), "m", true);
    const [six, seven, eight] = all.get("m")!.files.map((file) => file.id);
    all = selectMonoWorkItem(all, "m", seven);
    all = filterMonoWorkItems(all, "m", (file) => file.id !== seven);
    expect(all.get("m")!.activeFileId).toBe(six);
    all = filterMonoWorkItems(all, "m", (file) => file.id === eight);
    expect(all.get("m")!.activeFileId).toBe(eight);
    all = filterMonoWorkItems(all, "m", () => false);
    expect(all.get("m")).toEqual({ files: [], activeFileId: "", shown: false });
  });

  it("reorders tabs and fills in what a viewer loads", () => {
    let all = open(open(none, 6), 7);
    const [six, seven] = all.get("m")!.files.map((file) => file.id);
    all = reorderMonoWorkItems(all, "m", [seven, six]);
    expect(numbers(all)).toEqual([7, 6]);
    expect(numbers(reorderMonoWorkItems(all, "m", [six]))).toEqual([7, 6]);
    all = patchMonoWorkItem(all, "m", six, { title: "Fix it" });
    expect(all.get("m")!.files[1].pullRequest?.title).toBe("Fix it");
    expect(patchMonoWorkItem(all, "m", six, { title: "Fix it" })).toBe(all);
  });
});

describe("where a Mono's links point", () => {
  beforeEach(() => {
    github.githubRepo.mockReset();
    github.githubRepositories.mockReset();
  });

  it("prefers its projects to its home folder and the open workspace", () => {
    const projects = ["/api", "/web"];
    expect(monoWorkItemProjects(projects, "/home", "/home", "/last")).toEqual(
      projects,
    );
    // A session it started, shown in its panel, means that session's folder.
    expect(monoWorkItemProjects(projects, "/home", "/web", "/last")).toEqual([
      "/web",
      "/api",
    ]);
    expect(monoWorkItemProjects([], "/home", "/home", "/last")).toEqual([
      "/last",
    ]);
    expect(monoWorkItemProjects([], "/home", undefined, "")).toEqual([]);
  });

  it("reads a bare number from the first project on GitHub", async () => {
    github.githubRepo.mockImplementation(async (cwd) => {
      if (cwd === "/local") throw new Error("no remote");
      return `acme${cwd}`;
    });
    expect(
      await resolveMonoWorkItem(["/local", "/api", "/web"], undefined),
    ).toEqual({ cwd: "/api", repo: "acme/api" });
    expect(await resolveMonoWorkItem(["/local"], " ")).toEqual({
      cwd: "/local",
    });
  });

  it("keeps a named repository and finds its checkout", async () => {
    github.githubRepositories.mockImplementation(async (cwd) => {
      if (cwd === "/local") throw new Error("no remote");
      return cwd === "/web" ? ["me/web", "acme/web"] : ["acme/api"];
    });
    const projects = ["/local", "/api", "/web"];
    expect(await resolveMonoWorkItem(projects, "Acme/Web")).toEqual({
      cwd: "/web",
      repo: "Acme/Web",
    });
    expect(await resolveMonoWorkItem(projects, "else/where")).toEqual({
      cwd: "/local",
      repo: "else/where",
    });
    expect(github.githubRepo).not.toHaveBeenCalled();
  });

  it("does not look anything up when there is nothing to choose", async () => {
    expect(await resolveMonoWorkItem(["/api"], "else/where")).toEqual({
      cwd: "/api",
      repo: "else/where",
    });
    expect(github.githubRepositories).not.toHaveBeenCalled();
  });
});
