import { readTextFile, writeTextFile } from "../../../platform/tauri/fs";
import { joinPath } from "../../../shared/lib/paths";

export type RuleTargetId = "agents" | "claude" | "cursor" | "copilot";

export type RuleTargetSpec = {
  id: RuleTargetId;
  label: string;
  relativePath: string;
  cliHint: string;
  canonical?: boolean;
};

export type RuleSyncStatus = "canonical" | "in-sync" | "out-of-sync" | "missing";

export type ProjectRuleFile = RuleTargetSpec & {
  path: string;
  exists: boolean;
  content: string;
  status: RuleSyncStatus;
};

export const RULE_TARGETS: readonly RuleTargetSpec[] = [
  {
    id: "agents",
    label: "AGENTS.md",
    relativePath: "AGENTS.md",
    cliHint: "Canonical · Codex, OpenCode, PulseCode",
    canonical: true,
  },
  {
    id: "claude",
    label: "CLAUDE.md",
    relativePath: "CLAUDE.md",
    cliHint: "Claude Code",
  },
  {
    id: "cursor",
    label: ".cursorrules",
    relativePath: ".cursorrules",
    cliHint: "Cursor",
  },
  {
    id: "copilot",
    label: ".github/copilot-instructions.md",
    relativePath: ".github/copilot-instructions.md",
    cliHint: "GitHub Copilot",
  },
];

function normalizeRuleText(value: string): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n/g, "\n").trim();
}

export function computeRuleSyncStatus(
  spec: RuleTargetSpec,
  canonicalContent: string,
  exists: boolean,
  content: string,
): RuleSyncStatus {
  if (spec.canonical) return "canonical";
  if (!exists) return "missing";
  const canonicalNorm = normalizeRuleText(canonicalContent);
  const targetNorm = normalizeRuleText(content);
  if (!canonicalNorm) return "in-sync";
  return canonicalNorm === targetNorm ? "in-sync" : "out-of-sync";
}

export async function loadProjectRuleFiles(
  cwd: string,
): Promise<ProjectRuleFile[]> {
  if (!cwd.trim()) return [];
  const rawResults = await Promise.all(
    RULE_TARGETS.map(async (spec) => {
      const path = joinPath(cwd, spec.relativePath);
      try {
        const content = await readTextFile(path);
        if (typeof content !== "string") {
          return { spec, path, exists: false, content: "" };
        }
        return { spec, path, exists: true, content };
      } catch {
        return { spec, path, exists: false, content: "" };
      }
    }),
  );

  const canonical =
    rawResults.find((item) => item.spec.canonical)?.content ?? "";

  return rawResults.map((item) => ({
    ...item.spec,
    path: item.path,
    exists: item.exists,
    content: item.content,
    status: computeRuleSyncStatus(
      item.spec,
      canonical,
      item.exists,
      item.content,
    ),
  }));
}

export async function saveProjectRuleFile(
  cwd: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const path = joinPath(cwd, relativePath);
  await writeTextFile(path, content);
}

export async function syncCanonicalRules(
  cwd: string,
  canonicalContent: string,
  targetIds: readonly RuleTargetId[],
): Promise<RuleTargetId[]> {
  const agentsSpec = RULE_TARGETS.find((t) => t.canonical);
  if (agentsSpec) {
    await saveProjectRuleFile(cwd, agentsSpec.relativePath, canonicalContent);
  }
  const synced: RuleTargetId[] = [];
  for (const spec of RULE_TARGETS) {
    if (spec.canonical) continue;
    if (!targetIds.includes(spec.id)) continue;
    await saveProjectRuleFile(cwd, spec.relativePath, canonicalContent);
    synced.push(spec.id);
  }
  return synced;
}
