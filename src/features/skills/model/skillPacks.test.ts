import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  exportSkillPack,
  importSkillPack,
  pickSkillPack,
  pickSkillPackDestination,
  previewSkillPack,
} from "./skillPacks";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

describe("skill pack model", () => {
  it("returns null when the import picker is cancelled", async () => {
    vi.mocked(open).mockResolvedValueOnce(null);
    await expect(pickSkillPack()).resolves.toBeNull();
  });

  it("returns the chosen pack path", async () => {
    vi.mocked(open).mockResolvedValueOnce("D:/packs/team.zip");
    await expect(pickSkillPack()).resolves.toBe("D:/packs/team.zip");
    expect(vi.mocked(open)).toHaveBeenCalledWith(
      expect.objectContaining({ multiple: false, directory: false }),
    );
  });

  it("returns null when the export destination is cancelled", async () => {
    vi.mocked(save).mockResolvedValueOnce(null);
    await expect(
      pickSkillPackDestination("pulse-skills.zip"),
    ).resolves.toBeNull();
  });

  it("previews with both the pack path and cwd", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ name: "team" });
    await previewSkillPack("D:/packs/team.zip", "D:/repo");
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("skill_pack_preview", {
      path: "D:/packs/team.zip",
      cwd: "D:/repo",
    });
  });

  it("imports with scope and replace names", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ imported: [] });
    await importSkillPack("D:/packs/team.zip", "D:/repo", "project", [
      "review",
    ]);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("skill_pack_import", {
      path: "D:/packs/team.zip",
      cwd: "D:/repo",
      scope: "project",
      replace: ["review"],
    });
  });

  it("exports with selected paths and cwd", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ path: "D:/team.zip" });
    await exportSkillPack(
      ["D:/repo/.agents/skills/review/SKILL.md"],
      "D:/team.zip",
      "team",
      "D:/repo",
    );
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("skill_pack_export", {
      paths: ["D:/repo/.agents/skills/review/SKILL.md"],
      out: "D:/team.zip",
      name: "team",
      cwd: "D:/repo",
    });
  });
});
