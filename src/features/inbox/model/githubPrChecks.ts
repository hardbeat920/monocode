import { invoke } from "@tauri-apps/api/core";
import { dispatchWebhook } from "../../webhooks/model/webhooks";

export type GithubPrCheckState =
  "pass" | "fail" | "pending" | "skipping" | "cancel" | "unknown";

export type GithubPrCheck = {
  name: string;
  workflow: string;
  state: GithubPrCheckState;
  url: string | null;
  startedAt: string | null;
  completedAt: string | null;
};

export type GithubPrChecks = {
  headOid: string;
  checks: GithubPrCheck[];
};

export type GithubCheckDetails = {
  steps: {
    name: string;
    state: GithubPrCheckState;
    startedAt: string | null;
    completedAt: string | null;
  }[];
  annotations: { path: string; line: number; message: string; level: string }[];
  notice: string | null;
};

export function githubActionsJobId(
  url: string | null,
  repo: string,
): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== "https://github.com") return null;
    const prefix = `/${repo}/`;
    if (!parsed.pathname.toLowerCase().startsWith(prefix.toLowerCase()))
      return null;
    const path = parsed.pathname.slice(prefix.length);
    return (
      /^(?:actions\/runs\/\d+\/job|runs\/\d+\/jobs)\/([1-9]\d*)\/?$/.exec(
        path,
      )?.[1] ?? null
    );
  } catch {
    return null;
  }
}

export function fetchGithubCheckDetails(
  cwd: string,
  repo: string,
  jobId: string,
): Promise<GithubCheckDetails> {
  return invoke("git_github_check_details", { cwd, repo, jobId });
}

export type FailedPrChecksSnapshot = {
  key: string;
  cwd: string;
  repo: string;
  number: number;
  headOid: string;
  failedChecks: string[];
  updatedAt: number;
};

const failedPrChecksStore = new Map<string, FailedPrChecksSnapshot>();
let failedPrChecksSnapshot: FailedPrChecksSnapshot[] = [];
const failedPrChecksListeners = new Set<() => void>();

function emitFailedPrChecks() {
  failedPrChecksSnapshot = [...failedPrChecksStore.values()].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
  for (const listener of failedPrChecksListeners) listener();
}

export function recordPrChecksSnapshot(
  cwd: string,
  repo: string,
  number: number,
  result: GithubPrChecks,
): void {
  const key = `${repo.toLowerCase()}#${number}`;
  const failedChecks = result.checks
    .filter((check) => check.state === "fail")
    .map((check) => check.name);
  const existing = failedPrChecksStore.get(key);
  if (failedChecks.length === 0) {
    if (existing) {
      failedPrChecksStore.delete(key);
      emitFailedPrChecks();
    }
    return;
  }
  const same =
    existing &&
    existing.headOid === result.headOid &&
    existing.cwd === cwd &&
    existing.failedChecks.length === failedChecks.length &&
    existing.failedChecks.every((name, idx) => name === failedChecks[idx]);
  if (same) return;
  failedPrChecksStore.set(key, {
    key,
    cwd,
    repo,
    number,
    headOid: result.headOid,
    failedChecks,
    updatedAt: Date.now(),
  });
  dispatchWebhook("ci.failed", {
    repo,
    number,
    headOid: result.headOid,
    failedChecks,
    cwd,
  });
  emitFailedPrChecks();
}

export function getFailedPrChecksSnapshots(): readonly FailedPrChecksSnapshot[] {
  return failedPrChecksSnapshot;
}

export function subscribeFailedPrChecks(onStoreChange: () => void): () => void {
  failedPrChecksListeners.add(onStoreChange);
  return () => failedPrChecksListeners.delete(onStoreChange);
}

/** Backend owns the GitHub run/conclusion → state mapping; this only transports it. */
export async function fetchGithubPrChecks(
  cwd: string,
  repo: string,
  number: number,
): Promise<GithubPrChecks> {
  const result = await invoke<GithubPrChecks>("git_github_pr_checks", {
    cwd,
    repo,
    number,
  });
  recordPrChecksSnapshot(cwd, repo, number, result);
  return result;
}

export const CHECK_STATES: readonly GithubPrCheckState[] = [
  "fail",
  "pending",
  "cancel",
  "unknown",
  "pass",
  "skipping",
];

const CHECK_STATE_LABELS: Record<GithubPrCheckState, string> = {
  pass: "passed",
  fail: "failed",
  pending: "in progress",
  cancel: "cancelled",
  unknown: "unknown",
  skipping: "skipped",
};

export function checkStateLabel(state: GithubPrCheckState): string {
  const label = CHECK_STATE_LABELS[state];
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Group checks by outcome; the sort is stable so each group keeps its arrival order. */
export function sortChecks(checks: readonly GithubPrCheck[]): GithubPrCheck[] {
  return [...checks].sort(
    (a, b) => CHECK_STATES.indexOf(a.state) - CHECK_STATES.indexOf(b.state),
  );
}

export function countChecks(
  checks: readonly Pick<GithubPrCheck, "state">[],
): Record<GithubPrCheckState, number> {
  const counts: Record<GithubPrCheckState, number> = {
    pass: 0,
    fail: 0,
    pending: 0,
    skipping: 0,
    cancel: 0,
    unknown: 0,
  };
  for (const check of checks) counts[check.state] += 1;
  return counts;
}

/** One clause per non-zero state, so color never carries the counts alone. */
export function describeCheckCounts(
  counts: Record<GithubPrCheckState, number>,
): string | null {
  const parts = CHECK_STATES.filter((state) => counts[state] > 0).map(
    (state) => `${counts[state]} ${CHECK_STATE_LABELS[state]}`,
  );
  return parts.length > 0 ? parts.join(", ") : null;
}

export type GithubPrChecksOverall =
  | { kind: "loading"; description: string }
  | { kind: "error"; description: string }
  | { kind: "fail"; failed: number; description: string }
  | { kind: "pending"; description: string }
  | { kind: "neutral"; description: string }
  | { kind: "pass"; description: string };

/**
 * Overall indicator priority: load error, then fail, pending, cancel/unknown,
 * and success only when a pass exists beside passing/skipping checks. An empty
 * or skipping-only list stays neutral, and initial loading never reads as
 * "no checks".
 */
export function summarizePrChecks(input: {
  loading: boolean;
  error: string | null;
  checks: readonly GithubPrCheck[] | null;
}): GithubPrChecksOverall {
  if (input.loading) {
    return { kind: "loading", description: "Loading checks" };
  }
  if (input.error) {
    const counts = input.checks ? countChecks(input.checks) : null;
    const saved = counts ? describeCheckCounts(counts) : null;
    return {
      kind: "error",
      description: saved
        ? `Checks failed to load, showing saved results that may be out of date: ${saved}`
        : "Checks failed to load",
    };
  }
  const checks = input.checks ?? [];
  const counts = countChecks(checks);
  if (counts.fail > 0) {
    return {
      kind: "fail",
      failed: counts.fail,
      description: describeCheckCounts(counts) ?? "No checks reported",
    };
  }
  if (counts.pending > 0) {
    return {
      kind: "pending",
      description: describeCheckCounts(counts) ?? "No checks reported",
    };
  }
  if (counts.cancel > 0 || counts.unknown > 0) {
    return {
      kind: "neutral",
      description: describeCheckCounts(counts) ?? "No checks reported",
    };
  }
  if (counts.pass > 0) {
    return {
      kind: "pass",
      description: describeCheckCounts(counts) ?? "No checks reported",
    };
  }
  // Empty or skipping-only: neutral, but the skipped count still gets said.
  return {
    kind: "neutral",
    description: describeCheckCounts(counts) ?? "No checks reported",
  };
}

/** Duration only exists when both stamps parse and complete at or after start. */
export function checkDuration(
  startedAt: string | null,
  completedAt: string | null,
): string | null {
  if (!startedAt || !completedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return null;
  }
  const totalSeconds = Math.round((end - start) / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function isHttpUrl(url: string | null): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
