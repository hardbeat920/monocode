import { useRef, useState } from "react";
import { AlertCircle, Check, RefreshCw, Sparkles } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import {
  normalizeDiagnosticPath,
  runWorkspaceLspCheck,
  summarizeDiagnostics,
  useLspAutoFixStatus,
  useWorkspaceChecking,
  useWorkspaceDiagnostics,
  type LspDiagnostic,
} from "../model/lspDiagnosticsStore";
import { USAGE_CHIP_CLASSES } from "../../../app/shell/UsageProviderChip";

function relativePath(workspaceRoot: string, rawPath: string): string {
  const wsNorm = normalizeDiagnosticPath(workspaceRoot);
  const fileNorm = normalizeDiagnosticPath(rawPath);
  const slash = rawPath.replace(/\\/g, "/");
  if (wsNorm && fileNorm.startsWith(`${wsNorm}/`)) {
    return slash.slice(wsNorm.length + 1);
  }
  return slash;
}

function severityDotClass(severity: LspDiagnostic["severity"]): string {
  switch (severity) {
    case "error":
      return "bg-red-400";
    case "warning":
      return "bg-amber-400";
    case "info":
      return "bg-sky-400";
    case "hint":
      return "bg-content/40";
  }
}

export function ProblemsChip({
  workspaceRoot,
  sessionId,
  variant = "footer",
  onOpenFile,
  onAskAgentToFix,
}: {
  workspaceRoot: string;
  sessionId?: string;
  variant?: "footer" | "inset";
  onOpenFile?: (
    path: string,
    navigation?: { line: number; column?: number },
  ) => void;
  onAskAgentToFix?: (diagnostics: LspDiagnostic[]) => void;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const diagnostics = useWorkspaceDiagnostics(workspaceRoot);
  const checking = useWorkspaceChecking(workspaceRoot);
  const autoFixStatus = useLspAutoFixStatus(sessionId);
  const summary = summarizeDiagnostics(diagnostics);

  const hasErrors = summary.errors > 0;
  const hasWarnings = summary.warnings > 0;

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`${USAGE_CHIP_CLASSES[variant]} gap-1.5 ${
          hasErrors
            ? "text-red-400"
            : hasWarnings
              ? "text-amber-400"
              : "text-content/60"
        }`}
        title="Workspace LSP & compiler problems"
        aria-label={`Problems: ${summary.errors} errors, ${summary.warnings} warnings`}
        aria-expanded={open}
      >
        {checking || autoFixStatus ? (
          <RefreshCw className="size-3 animate-spin" aria-hidden />
        ) : hasErrors || hasWarnings ? (
          <AlertCircle className="size-3" aria-hidden />
        ) : (
          <Check className="size-3 text-emerald-400" aria-hidden />
        )}
        <span className="font-mono text-[10.5px] tabular-nums">
          {autoFixStatus
            ? autoFixStatus.phase === "fixing"
              ? `LSP Fixing ${autoFixStatus.attempt}/${autoFixStatus.maxRetries}`
              : "LSP Checking…"
            : `${summary.errors}E · ${summary.warnings}W`}
        </span>
      </button>

      {open ? (
        <Popover
          anchor={anchorRef}
          side="top"
          align="start"
          gap={7}
          onDismiss={() => setOpen(false)}
          className="w-[26rem] max-w-[calc(100vw-2rem)] overflow-hidden p-0"
          aria-label="Workspace problems"
        >
          <div className="flex items-center justify-between gap-2 border-b border-stroke px-3 py-2">
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-content">
                Problems
              </div>
              <div className="text-[11px] text-content/50">
                {summary.errors} error{summary.errors === 1 ? "" : "s"},{" "}
                {summary.warnings} warning{summary.warnings === 1 ? "" : "s"}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={checking}
                onClick={() => void runWorkspaceLspCheck(workspaceRoot)}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-stroke px-2 text-[11px] text-content/80 hover:bg-content/8 disabled:opacity-50"
              >
                <RefreshCw
                  className={`size-3 ${checking ? "animate-spin" : ""}`}
                  aria-hidden
                />
                <span>Re-check</span>
              </button>
              {onAskAgentToFix ? (
                <button
                  type="button"
                  disabled={summary.errors === 0}
                  onClick={() => {
                    onAskAgentToFix(
                      diagnostics.filter((d) => d.severity === "error"),
                    );
                    setOpen(false);
                  }}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-accent/15 px-2 text-[11px] font-medium text-accent hover:bg-accent/25 disabled:opacity-40"
                >
                  <Sparkles className="size-3" aria-hidden />
                  <span>Ask Agent to Fix</span>
                </button>
              ) : null}
            </div>
          </div>

          <div className="max-h-72 overflow-y-auto py-1">
            {diagnostics.length === 0 ? (
              <div className="px-3 py-6 text-center text-[12px] text-content/45">
                No problems detected in this workspace.
              </div>
            ) : (
              diagnostics.slice(0, 100).map((item, idx) => (
                <button
                  key={`${item.path}:${item.startLine}:${item.startCol}:${item.code ?? ""}:${idx}`}
                  type="button"
                  onClick={() => {
                    onOpenFile?.(item.path, {
                      line: item.startLine + 1,
                      column: item.startCol + 1,
                    });
                    setOpen(false);
                  }}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-content/8"
                >
                  <span
                    className={`mt-1.5 size-1.5 shrink-0 rounded-full ${severityDotClass(item.severity)}`}
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[11.5px] text-content/90">
                      {item.message}
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-[10.5px] text-content/45">
                      <span className="truncate">
                        {relativePath(workspaceRoot, item.path)}:
                        {item.startLine + 1}:{item.startCol + 1}
                      </span>
                      {item.code ? (
                        <span className="shrink-0 text-content/35">
                          [{item.code}]
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </Popover>
      ) : null}
    </>
  );
}
