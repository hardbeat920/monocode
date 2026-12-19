import {
  normalizeDiagnosticPath,
  type LspDiagnostic,
} from "./lspDiagnosticsStore";

export const MAX_LSP_AUTO_FIX_RETRIES = 2;

export type LspAutoFixTriggerInput = {
  enabled: boolean;
  isLocalWorkspace: boolean;
  status: string;
  editedFiles: boolean;
  isHabit: boolean;
  isChildWorker: boolean;
  attempt: number;
};

export type LspAutoFixDecision =
  | { action: "done_clean" }
  | { action: "fix"; nextAttempt: number }
  | { action: "done_exhausted" };

export function shouldTriggerLspAutoFixTurn(
  input: LspAutoFixTriggerInput,
): boolean {
  if (!input.enabled) return false;
  if (!input.isLocalWorkspace) return false;
  if (input.isHabit || input.isChildWorker) return false;
  if (input.attempt > 0) return input.status === "completed";
  return input.status === "completed" && input.editedFiles;
}

export function nextLspAutoFixDecision(input: {
  errorCount: number;
  attempt: number;
  maxRetries?: number;
}): LspAutoFixDecision {
  const maxRetries = input.maxRetries ?? MAX_LSP_AUTO_FIX_RETRIES;
  if (input.errorCount <= 0) {
    return { action: "done_clean" };
  }
  if (input.attempt >= maxRetries) {
    return { action: "done_exhausted" };
  }
  return { action: "fix", nextAttempt: input.attempt + 1 };
}

function toRelativeDisplayPath(workspaceRoot: string, rawPath: string): string {
  const wsNorm = normalizeDiagnosticPath(workspaceRoot);
  const fileNorm = normalizeDiagnosticPath(rawPath);
  const slashPath = rawPath.replace(/\\/g, "/");
  if (wsNorm && fileNorm.startsWith(`${wsNorm}/`)) {
    return slashPath.slice(wsNorm.length + 1);
  }
  return slashPath;
}

export function buildLspFixPrompt(
  workspaceRoot: string,
  diagnostics: readonly LspDiagnostic[],
  attempt: number,
  maxRetries = MAX_LSP_AUTO_FIX_RETRIES,
): string {
  const errors = diagnostics.filter((d) => d.severity === "error");
  const shown = errors.slice(0, 25);
  const lines = shown.map((err) => {
    const rel = toRelativeDisplayPath(workspaceRoot, err.path);
    const line = err.startLine + 1;
    const col = err.startCol + 1;
    const codeTag = err.code ? ` [${err.code}]` : "";
    return `- ${rel}:${line}:${col}${codeTag} ${err.message}`;
  });
  const extraCount = errors.length - shown.length;
  const extraNote =
    extraCount > 0 ? `\n...and ${extraCount} more error(s).` : "";

  return [
    `The workspace type-checker / language server reported ${errors.length} error(s) after your edits (auto-fix pass ${attempt}/${maxRetries}):`,
    "",
    ...lines,
    extraNote,
    "",
    "Fix these errors cleanly without breaking existing functionality, then verify your changes.",
  ]
    .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
    .join("\n");
}
