import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { appendAuditEvent } from "../../settings/model/audit";

function packFileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? "skill-pack.zip";
}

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

export async function importSkillPack(
  path: string,
  cwd: string,
  scope: SkillPackScope,
  replace: string[],
): Promise<SkillPackImportResult> {
  const result = await invoke<SkillPackImportResult>("skill_pack_import", {
    path,
    cwd,
    scope,
    replace,
  });
  void appendAuditEvent({
    actor: "user",
    event: "plugin.installed",
    payload: {
      pack: packFileName(path),
      scope,
      imported: result.imported?.length ?? 0,
      skipped: result.skipped?.length ?? 0,
      replaced: result.replaced?.length ?? 0,
    },
  });
  return result;
}

export async function exportSkillPack(
  paths: string[],
  out: string,
  name: string | undefined,
  cwd: string,
): Promise<SkillPackExportResult> {
  const result = await invoke<SkillPackExportResult>("skill_pack_export", {
    paths,
    out,
    name,
    cwd,
  });
  void appendAuditEvent({
    actor: "user",
    event: "plugin.exported",
    payload: {
      pack: packFileName(out),
      skills: result.skills ?? 0,
      excluded: result.excluded?.length ?? 0,
    },
  });
  return result;
}
