import type {
  RaceApplyMode,
  RaceCandidateFile,
  RaceCandidateSummary,
  RaceMergeConflict,
  RaceMergeOverride,
} from "../../../platform/tauri/fs";
import {
  HARNESSES,
  HARNESS_TITLE,
  type Block,
  type HarnessId,
} from "./session";

export type RaceCandidateStatus = "preparing" | "running" | "done" | "error";

export type RaceCandidateTarget = {
  harness: HarnessId;
  model: string;
  modelSettings?: Record<string, string>;
};

export type RaceDiffStats = {
  files: number;
  additions: number;
  deletions: number;
};

export type RaceVerifyResult = {
  status: "idle" | "running" | "passed" | "failed";
  exitCode?: number;
  durationMs?: number;
  output?: string;
};

export type RaceMergeState = {
  winnerSessionId: string;
  mode: RaceApplyMode;
  appliedFiles: string[];
  conflictedFiles: string[];
  rollbackRef?: string;
  resolverSessionId?: string;
  rolledBack?: boolean;
};

export type RaceEntry = {
  sessionId: string;
  harness: HarnessId;
  model: string;
  worktreeCwd: string;
  branch: string;
  status: RaceCandidateStatus;
  errorMessage?: string;
  diffStats?: RaceDiffStats;
  changedFiles?: RaceCandidateFile[];
  verifyResult?: RaceVerifyResult;
};

export type RaceGroup = {
  raceId: string;
  tabId: string;
  baseCwd: string;
  baseSha?: string;
  prompt: string;
  createdAt: number;
  winnerSessionId?: string;
  verifyCommand?: string;
  mergeState?: RaceMergeState;
  entries: RaceEntry[];
};

export type RacePruneOutcome = {
  sessionId: string;
  worktreeCwd: string;
  outcome: "removed" | "skipped_dirty" | "error";
  error?: string;
};

export function raceBranchName(
  raceId: string,
  harness: HarnessId,
  index: number,
): string {
  const shortId = raceId
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 8)
    .toLowerCase();
  return `race/${shortId || "run"}-${index + 1}-${harness}`;
}

export function raceCandidateLabel(entry: Pick<RaceEntry, "harness" | "model">): string {
  const provider = HARNESS_TITLE[entry.harness] ?? entry.harness;
  return entry.model ? `${provider} · ${entry.model}` : provider;
}

export function deriveRaceEntryStatus(
  session: { busy?: boolean; blocks?: readonly Block[] } | undefined,
  currentStatus: RaceCandidateStatus,
): RaceCandidateStatus {
  if (currentStatus === "preparing") return "preparing";
  if (currentStatus === "error") return "error";
  if (!session) return currentStatus;
  if (session.busy) return "running";
  const blocks = session.blocks ?? [];
  const last = blocks[blocks.length - 1];
  if (last?.role === "system" && /\b(?:error|failed)\b/i.test(last.text)) {
    return "error";
  }
  if (blocks.length > 0 || currentStatus === "running") return "done";
  return currentStatus;
}

export function planWinnerSelection(
  group: RaceGroup,
  winnerSessionId: string,
): { winner: RaceEntry; losers: RaceEntry[] } | null {
  const winner = group.entries.find((e) => e.sessionId === winnerSessionId);
  if (!winner) return null;
  const losers = group.entries.filter((e) => e.sessionId !== winnerSessionId);
  return { winner, losers };
}

export async function pruneRaceLosers(params: {
  baseCwd: string;
  winnerSessionId: string;
  entries: readonly RaceEntry[];
  dirtyByWorktree?: Readonly<Record<string, boolean>>;
  forceDirty?: boolean;
  removeWorktreeFn: (
    cwd: string,
    path: string,
    force: boolean,
    keepSessions: boolean,
  ) => Promise<unknown>;
}): Promise<RacePruneOutcome[]> {
  const {
    baseCwd,
    winnerSessionId,
    entries,
    dirtyByWorktree = {},
    forceDirty = false,
    removeWorktreeFn,
  } = params;

  const outcomes: RacePruneOutcome[] = [];
  for (const entry of entries) {
    if (entry.sessionId === winnerSessionId) continue;
    if (!entry.worktreeCwd || entry.worktreeCwd === baseCwd) continue;

    const isDirty = Boolean(dirtyByWorktree[entry.worktreeCwd]);
    if (isDirty && !forceDirty) {
      outcomes.push({
        sessionId: entry.sessionId,
        worktreeCwd: entry.worktreeCwd,
        outcome: "skipped_dirty",
      });
      continue;
    }

    try {
      await removeWorktreeFn(baseCwd, entry.worktreeCwd, forceDirty, false);
      outcomes.push({
        sessionId: entry.sessionId,
        worktreeCwd: entry.worktreeCwd,
        outcome: "removed",
      });
    } catch (error) {
      outcomes.push({
        sessionId: entry.sessionId,
        worktreeCwd: entry.worktreeCwd,
        outcome: "error",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return outcomes;
}

export function availableRaceHarnesses(options: {
  installed: (id: HarnessId) => boolean;
  visible: (id: HarnessId) => boolean;
  probed: boolean;
}): HarnessId[] {
  return HARNESSES.filter((id) => {
    if (!options.visible(id)) return false;
    if (!options.probed) return true;
    return options.installed(id);
  });
}

export function raceSummaryToDiffStats(summary: RaceCandidateSummary): RaceDiffStats {
  return {
    files: summary.files.length,
    additions: summary.totalAdditions,
    deletions: summary.totalDeletions,
  };
}

/** Suggest a default verification command without auto-running anything. */
export function suggestRaceVerifyCommand(hints: {
  storedCommand?: string;
  packageScripts?: Record<string, string>;
  hasCargoToml?: boolean;
}): string {
  if (hints.storedCommand?.trim()) return hints.storedCommand.trim();
  const scripts = hints.packageScripts ?? {};
  if (scripts.typecheck) return "npm run typecheck";
  if (scripts.test) return "npm test";
  if (hints.hasCargoToml) return "cargo check --workspace";
  return "";
}

/** Build the conflict-resolution prompt submitted to an AI Merge session. */
export function buildRaceConflictPrompt(params: {
  racePrompt: string;
  winnerLabel: string;
  winnerBranch: string;
  overrides?: readonly RaceMergeOverride[];
  appliedFiles: readonly string[];
  conflicts: readonly RaceMergeConflict[];
  verifyCommand?: string;
}): string {
  const lines: string[] = [
    "Merge conflict resolution needed after picking a winning A/B race implementation.",
    "",
    `Original task prompt: ${params.racePrompt || "(attachment prompt)"}`,
    `Winning candidate: ${params.winnerLabel} (${params.winnerBranch})`,
  ];

  if (params.overrides && params.overrides.length > 0) {
    lines.push(
      "Additional candidate file overrides:",
      ...params.overrides.map((o) => `- ${o.relative} (from ${o.label})`),
    );
  }

  if (params.appliedFiles.length > 0) {
    lines.push(
      `Already applied cleanly (${params.appliedFiles.length}): ${params.appliedFiles.join(", ")}`,
    );
  }

  lines.push("", `Conflicted files to resolve (${params.conflicts.length}):`);
  for (const conflict of params.conflicts) {
    lines.push(
      `- ${conflict.relative} [${conflict.kind}, ${conflict.conflictCount} conflict(s), candidate: ${conflict.sourceLabel}]`,
    );
    if (conflict.kind !== "content") {
      if (conflict.oursPreview) {
        lines.push("  Current workspace version:", "```", conflict.oursPreview, "```");
      }
      if (conflict.theirsPreview) {
        lines.push("  Candidate version:", "```", conflict.theirsPreview, "```");
      }
    }
  }

  lines.push(
    "",
    "Instructions:",
    "1. Inspect the conflicted files in the current workspace (text conflicts already contain standard <<<<<<< / ||||||| / ======= / >>>>>>> diff3 markers).",
    "2. Preserve intentional behavior from both Current Workspace and the Winning Candidate, remove all conflict markers, and keep types/imports consistent.",
  );
  if (params.verifyCommand?.trim()) {
    lines.push(`3. Run \`${params.verifyCommand.trim()}\` to verify your resolved merge compiles and passes.`);
    lines.push("4. Report what you resolved and the verification result.");
  } else {
    lines.push("3. Run relevant typecheck/tests if available and summarize the resolution.");
  }
  return lines.join("\n");
}
