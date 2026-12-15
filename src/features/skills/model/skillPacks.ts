import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";

export type SkillPackScope = "user" | "project";

export type SkillPackSkill = {
  name: string;
  description: string;
  dir: string;
};

export type SkillPackIssue = {
  path: string;
  reason: string;
};

export type SkillPackPreview = {
  name: string;
  version: string;
  description: string;
  skills: SkillPackSkill[];
  invalid: SkillPackIssue[];
  userCollisions: string[];
  projectCollisions: string[];
};

export type SkillPackImportResult = {
  imported: string[];
  skipped: string[];
  replaced: string[];
};

export type SkillPackExportResult = {
  path: string;
  skills: number;
  excluded: string[];
};

export async function pickSkillPack(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "Skill pack", extensions: ["zip"] }],
  });
  return typeof picked === "string" ? picked : null;
}

export async function pickSkillPackDestination(
  defaultName: string,
): Promise<string | null> {
  const picked = await save({
    defaultPath: defaultName,
    filters: [{ name: "Skill pack", extensions: ["zip"] }],
  });
  return typeof picked === "string" ? picked : null;
}

export function previewSkillPack(
  path: string,
  cwd: string,
): Promise<SkillPackPreview> {
  return invoke<SkillPackPreview>("skill_pack_preview", { path, cwd });
}

export function importSkillPack(
  path: string,
  cwd: string,
  scope: SkillPackScope,
  replace: string[],
): Promise<SkillPackImportResult> {
  return invoke<SkillPackImportResult>("skill_pack_import", {
    path,
    cwd,
    scope,
    replace,
  });
}

export function exportSkillPack(
  paths: string[],
  out: string,
  name: string | undefined,
  cwd: string,
): Promise<SkillPackExportResult> {
  return invoke<SkillPackExportResult>("skill_pack_export", {
    paths,
    out,
    name,
    cwd,
  });
}
