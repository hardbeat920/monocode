import { useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  CheckCircle,
  Loader,
  Terminal,
  X,
} from "../../../shared/ui/icons";
import { LAYER } from "../../../shared/lib/layers";
import { prettyCwd } from "../../../shared/lib/paths";
import {
  cancelWorktreeSetupHook,
  dismissHookRun,
  getWorktreeHookState,
  subscribeWorktreeHookState,
} from "../model/worktreeHooks";

export function WorktreeHookStatusBanner({
  topOffset = 12,
}: {
  topOffset?: number;
}) {
  const { runs } = useSyncExternalStore(
    subscribeWorktreeHookState,
    getWorktreeHookState,
  );
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  if (runs.length === 0) return null;

  return createPortal(
    <div
      aria-live="polite"
      style={{ zIndex: LAYER.toast, top: topOffset }}
      className="pointer-events-none fixed right-3 flex w-[min(380px,calc(100vw-24px))] flex-col gap-2"
    >
      {runs.map((run) => {
        const expanded = expandedRunId === run.runId;
        const lastLine = run.logs[run.logs.length - 1];
        return (
          <div
            key={run.runId}
            className="pointer-events-auto flex flex-col gap-2 rounded-xl border border-content/10 bg-background-base/95 p-3 text-[12px] shadow-xl backdrop-blur-md"
          >
            <div className="flex items-start gap-2">
              {run.status === "running" ? (
                <Loader className="mt-0.5 size-4 shrink-0 animate-spin text-content/70" />
              ) : run.status === "done" ? (
                <CheckCircle className="mt-0.5 size-4 shrink-0 text-emerald-500" />
              ) : (
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-500" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-content">
                    {run.status === "running"
                      ? "Setting up worktree…"
                      : run.status === "done"
                        ? "Worktree setup complete"
                        : run.status === "cancelled"
                          ? "Worktree setup cancelled"
                          : "Worktree setup failed"}
                  </span>
                  {run.status === "running" ? (
                    <button
                      type="button"
                      onClick={() => void cancelWorktreeSetupHook(run.runId)}
                      className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-content/65 hover:bg-content/10 hover:text-content"
                    >
                      Cancel
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label="Dismiss worktree hook status"
                      onClick={() => dismissHookRun(run.runId)}
                      className="shrink-0 rounded p-0.5 text-content/50 hover:bg-content/10 hover:text-content"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
                <p className="truncate text-[11px] text-content/50">
                  {run.branch ?? prettyCwd(run.worktreePath)}
                </p>
                {run.error ? (
                  <p className="mt-1 text-[11px] text-red-400">{run.error}</p>
                ) : lastLine ? (
                  <p className="mt-1 truncate font-mono text-[11px] text-content/65">
                    {lastLine}
                  </p>
                ) : null}
              </div>
            </div>

            {run.logs.length > 0 ? (
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedRunId(expanded ? null : run.runId)
                  }
                  className="flex w-fit items-center gap-1 text-[11px] text-content/55 hover:text-content"
                >
                  <Terminal className="size-3" />
                  <span>{expanded ? "Hide logs" : `Show logs (${run.logs.length})`}</span>
                </button>
                {expanded ? (
                  <pre className="max-h-36 overflow-auto rounded-md border border-content/10 bg-content/5 p-2 font-mono text-[10px] leading-relaxed text-content/80">
                    {run.logs.join("\n")}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
