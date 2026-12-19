import { useState } from "react";
import {
  Check,
  CheckCircle,
  GitCompare,
  GitMerge,
  LoaderCircle,
  Sparkles,
  Undo2,
  X,
} from "../../../shared/ui/icons";
import {
  raceCandidateLabel,
  type RaceCandidateStatus,
  type RaceEntry,
  type RaceGroup,
} from "../model/abRace";
import { HarnessIcon } from "./HarnessIcon";

type Props = {
  group: RaceGroup;
  focusedSessionId?: string;
  onFocusSession: (sessionId: string) => void;
  onPickWinner: (
    raceId: string,
    winnerSessionId: string,
    options: { forceDirty: boolean },
  ) => Promise<void> | void;
  onOpenMerge?: (raceId: string, candidateSessionId?: string) => void;
  onUndoMerge?: (raceId: string) => Promise<void> | void;
  onDismiss: (raceId: string) => void;
};

function statusBadge(status: RaceCandidateStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case "preparing":
      return {
        label: "Preparing",
        className: "bg-content/10 text-content/65 border-stroke",
      };
    case "running":
      return {
        label: "Running",
        className: "bg-accent/15 text-accent border-accent/30",
      };
    case "error":
      return {
        label: "Error",
        className: "bg-red-500/15 text-red-400 border-red-500/30",
      };
    case "done":
      return {
        label: "Done",
        className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
      };
  }
}

export function RaceCompareBar({
  group,
  focusedSessionId,
  onFocusSession,
  onPickWinner,
  onOpenMerge,
  onUndoMerge,
  onDismiss,
}: Props) {
  const [confirmingWinner, setConfirmingWinner] = useState<RaceEntry | null>(
    null,
  );
  const [forceDirty, setForceDirty] = useState(false);
  const [picking, setPicking] = useState(false);
  const [undoing, setUndoing] = useState(false);

  const handleConfirm = async () => {
    if (!confirmingWinner || picking) return;
    setPicking(true);
    try {
      await onPickWinner(group.raceId, confirmingWinner.sessionId, {
        forceDirty,
      });
      setConfirmingWinner(null);
    } finally {
      setPicking(false);
    }
  };

  const handleUndo = async () => {
    if (!onUndoMerge || undoing) return;
    setUndoing(true);
    try {
      await onUndoMerge(group.raceId);
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div
      data-race-compare-bar={group.raceId}
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-stroke bg-content/[0.03] px-3 py-1.5 text-[11px] text-content"
    >
      <div className="flex items-center gap-1.5 text-content/70">
        <GitCompare className="size-3.5 shrink-0 text-accent" strokeWidth={1.75} />
        <span className="font-medium text-content">A/B Race</span>
      </div>

      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {group.entries.map((entry) => {
          const badge = statusBadge(entry.status);
          const isFocused = focusedSessionId === entry.sessionId;
          const isWinner = group.winnerSessionId === entry.sessionId;
          const stats = entry.diffStats;

          return (
            <div
              key={entry.sessionId}
              data-race-entry={entry.sessionId}
              className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 transition-colors ${
                isFocused
                  ? "border-accent/50 bg-accent/10"
                  : "border-stroke bg-surface/60"
              }`}
            >
              <button
                type="button"
                onClick={() => onFocusSession(entry.sessionId)}
                className="flex items-center gap-1.5 text-left hover:underline"
              >
                <HarnessIcon harness={entry.harness} className="size-3.5" />
                <span className="max-w-[140px] truncate font-medium">
                  {raceCandidateLabel(entry)}
                </span>
              </button>

              <span
                className={`flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${badge.className}`}
              >
                {entry.status === "running" || entry.status === "preparing" ? (
                  <LoaderCircle className="size-2.5 animate-spin" />
                ) : null}
                <span>{badge.label}</span>
              </span>

              {stats ? (
                <span className="tabular-nums text-[10px] text-content/60">
                  {stats.files}f · +{stats.additions}/-{stats.deletions}
                </span>
              ) : null}

              {!group.winnerSessionId ? (
                <button
                  type="button"
                  onClick={() =>
                    onOpenMerge
                      ? onOpenMerge(group.raceId, entry.sessionId)
                      : setConfirmingWinner(entry)
                  }
                  className="ml-0.5 flex h-5 items-center gap-1 rounded bg-emerald-500/15 px-1.5 text-[10px] font-medium text-emerald-400 hover:bg-emerald-500/25"
                >
                  {onOpenMerge ? (
                    <GitMerge className="size-2.5" strokeWidth={2} />
                  ) : (
                    <Check className="size-2.5" strokeWidth={2} />
                  )}
                  <span>{onOpenMerge ? "Pick & Merge" : "Pick Winner"}</span>
                </button>
              ) : isWinner ? (
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                  Winner
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      {group.mergeState && !group.mergeState.rolledBack ? (
        <div
          data-race-merge-status={group.raceId}
          className="flex items-center gap-1.5"
        >
          {group.mergeState.resolverSessionId ? (
            <button
              type="button"
              onClick={() => onFocusSession(group.mergeState!.resolverSessionId!)}
              className="flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300 hover:bg-amber-500/25"
            >
              <Sparkles className="size-2.5" />
              <span>AI Merge ({group.mergeState.conflictedFiles.length} conflict)</span>
            </button>
          ) : (
            <span className="flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">
              <CheckCircle className="size-2.5" />
              <span>Merged ({group.mergeState.appliedFiles.length}f)</span>
            </span>
          )}
          {group.mergeState.rollbackRef && onUndoMerge ? (
            <button
              type="button"
              disabled={undoing}
              onClick={() => void handleUndo()}
              className="flex items-center gap-1 rounded border border-stroke bg-content/[0.06] px-2 py-0.5 text-[10px] text-content/80 hover:bg-content/10 disabled:opacity-50"
            >
              <Undo2 className="size-2.5" />
              <span>{undoing ? "Undoing…" : "Undo Merge"}</span>
            </button>
          ) : null}
        </div>
      ) : group.mergeState?.rolledBack ? (
        <span className="rounded border border-stroke px-2 py-0.5 text-[10px] text-content/60">
          Merge undone
        </span>
      ) : null}

      {onOpenMerge && !group.winnerSessionId ? (
        <button
          type="button"
          onClick={() => onOpenMerge(group.raceId)}
          className="rounded border border-stroke px-2 py-0.5 text-[10px] text-content/75 hover:bg-content/10 hover:text-content"
        >
          Compare…
        </button>
      ) : null}

      {confirmingWinner ? (
        <div
          data-race-confirm
          className="flex items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px]"
        >
          <span>
            Keep <strong>{raceCandidateLabel(confirmingWinner)}</strong> &amp;
            prune losing worktrees?
          </span>
          <label className="flex cursor-pointer items-center gap-1 text-[10px] text-content/75">
            <input
              type="checkbox"
              checked={forceDirty}
              onChange={(event) => setForceDirty(event.target.checked)}
            />
            <span>Force dirty</span>
          </label>
          <button
            type="button"
            disabled={picking}
            onClick={() => void handleConfirm()}
            className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {picking ? "Pruning…" : "Confirm"}
          </button>
          <button
            type="button"
            disabled={picking}
            onClick={() => setConfirmingWinner(null)}
            className="rounded px-1.5 py-0.5 text-[10px] text-content/60 hover:bg-content/10 hover:text-content"
          >
            Cancel
          </button>
        </div>
      ) : null}

      <button
        type="button"
        aria-label="Dismiss race bar"
        onClick={() => onDismiss(group.raceId)}
        className="grid size-6 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content"
      >
        <X className="size-3.5" strokeWidth={1.75} />
      </button>
    </div>
  );
}
