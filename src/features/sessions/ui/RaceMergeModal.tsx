import { useEffect, useMemo, useState } from "react";
import {
  gitRaceCandidateFileDiff,
  gitRacePreviewMerge,
  type GitFileDiff,
  type RaceApplyMode,
  type RaceMergeInput,
  type RaceMergeOverride,
  type RaceMergePreview,
} from "../../../platform/tauri/fs";
import {
  AlertCircle,
  CheckCircle,
  ChevronDown,
  ChevronRight,
  FileDiff,
  GitMerge,
  LoaderCircle,
  Play,
  Sparkles,
} from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { lineDiff } from "../../source-control/model/lineDiff";
import {
  raceCandidateLabel,
  type RaceEntry,
  type RaceGroup,
} from "../model/abRace";
import { HarnessIcon } from "./HarnessIcon";

export type RaceMergeSubmitParams = {
  winnerSessionId: string;
  overrides: RaceMergeOverride[];
  mode: RaceApplyMode;
  commitMessage?: string;
  pruneLosers: boolean;
  pruneWinner: boolean;
  forceDirty: boolean;
};

type Props = {
  group: RaceGroup;
  initialWinnerSessionId?: string;
  onClose: () => void;
  onApplyMerge: (params: RaceMergeSubmitParams) => Promise<void>;
  onPickWithoutMerge: (
    winnerSessionId: string,
    options: { forceDirty: boolean },
  ) => Promise<void> | void;
  onRunCheck?: (sessionId: string, command: string) => Promise<void>;
  previewMergeFn?: (input: RaceMergeInput) => Promise<RaceMergePreview>;
  loadFileDiffFn?: (
    worktreeCwd: string,
    baseSha: string,
    relative: string,
  ) => Promise<GitFileDiff>;
};

type DiffPreviewLine = {
  kind: "context" | "add" | "del";
  text: string;
};

function buildUnifiedPreviewLines(original: string, current: string): DiffPreviewLine[] {
  const changes = lineDiff(original, current);
  if (changes.length === 0) {
    return original
      .split("\n")
      .slice(0, 80)
      .map((text) => ({ kind: "context", text }));
  }

  const lines: DiffPreviewLine[] = [];
  let cursor = 0;
  for (const change of changes) {
    if (change.fromA > cursor) {
      const ctx = original.slice(cursor, change.fromA).split("\n");
      for (const line of ctx.slice(-3)) {
        if (line) lines.push({ kind: "context", text: line });
      }
    }
    const removed = original.slice(change.fromA, change.toA);
    if (removed) {
      for (const line of removed.replace(/\n$/, "").split("\n")) {
        lines.push({ kind: "del", text: line });
      }
    }
    const added = current.slice(change.fromB, change.toB);
    if (added) {
      for (const line of added.replace(/\n$/, "").split("\n")) {
        lines.push({ kind: "add", text: line });
      }
    }
    cursor = change.toA;
    if (lines.length >= 200) break;
  }
  return lines;
}

export function RaceMergeModal({
  group,
  initialWinnerSessionId,
  onClose,
  onApplyMerge,
  onPickWithoutMerge,
  onRunCheck,
  previewMergeFn = gitRacePreviewMerge,
  loadFileDiffFn = gitRaceCandidateFileDiff,
}: Props) {
  const defaultWinner = useMemo(() => {
    const requested = group.entries.find(
      (e) => e.sessionId === initialWinnerSessionId,
    );
    if (requested) return requested.sessionId;
    const firstDone = group.entries.find((e) => e.status === "done");
    return firstDone?.sessionId ?? group.entries[0]?.sessionId ?? "";
  }, [group.entries, initialWinnerSessionId]);

  const [selectedSessionId, setSelectedSessionId] = useState(defaultWinner);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileDiff, setFileDiff] = useState<GitFileDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  const [overrideByPath, setOverrideByPath] = useState<
    Record<string, RaceMergeOverride>
  >({});
  const [overridesExpanded, setOverridesExpanded] = useState(false);

  const [verifyCommand, setVerifyCommand] = useState(group.verifyCommand ?? "");
  const [mode, setMode] = useState<RaceApplyMode>("working_tree");
  const [commitMessage, setCommitMessage] = useState(
    group.prompt
      ? `Apply race winner: ${group.prompt.slice(0, 60)}`
      : "Apply winning race implementation",
  );
  const [pruneLosers, setPruneLosers] = useState(true);
  const [pruneWinner, setPruneWinner] = useState(false);
  const [forceDirty, setForceDirty] = useState(false);

  const [preview, setPreview] = useState<RaceMergePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedEntry: RaceEntry | undefined = useMemo(
    () => group.entries.find((e) => e.sessionId === selectedSessionId),
    [group.entries, selectedSessionId],
  );

  const overrides = useMemo(
    () => Object.values(overrideByPath),
    [overrideByPath],
  );

  useEffect(() => {
    const firstFile = selectedEntry?.changedFiles?.[0]?.relative ?? null;
    setSelectedFile((prev) =>
      prev && selectedEntry?.changedFiles?.some((f) => f.relative === prev)
        ? prev
        : firstFile,
    );
  }, [selectedEntry]);

  useEffect(() => {
    if (!selectedEntry?.worktreeCwd || !selectedFile) {
      setFileDiff(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    void loadFileDiffFn(
      selectedEntry.worktreeCwd,
      group.baseSha ?? "",
      selectedFile,
    )
      .then((diff) => {
        if (!cancelled) setFileDiff(diff);
      })
      .catch(() => {
        if (!cancelled) setFileDiff(null);
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedEntry?.worktreeCwd, selectedFile, group.baseSha, loadFileDiffFn]);

  useEffect(() => {
    if (!selectedEntry?.worktreeCwd || selectedEntry.worktreeCwd === group.baseCwd) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    void previewMergeFn({
      raceId: group.raceId,
      baseCwd: group.baseCwd,
      baseSha: group.baseSha ?? "",
      winnerWorktreeCwd: selectedEntry.worktreeCwd,
      winnerLabel: raceCandidateLabel(selectedEntry),
      overrides,
      mode,
      commitMessage: mode === "commit" ? commitMessage : undefined,
    })
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((error) => {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(
            error instanceof Error ? error.message : String(error),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    group.raceId,
    group.baseCwd,
    group.baseSha,
    selectedEntry,
    overrides,
    mode,
    commitMessage,
    previewMergeFn,
  ]);

  const otherCandidates = useMemo(
    () =>
      group.entries.filter(
        (e) =>
          e.sessionId !== selectedSessionId &&
          (e.changedFiles?.length ?? 0) > 0 &&
          e.worktreeCwd !== group.baseCwd,
      ),
    [group.entries, group.baseCwd, selectedSessionId],
  );

  const toggleOverride = (entry: RaceEntry, relative: string) => {
    setOverrideByPath((prev) => {
      const existing = prev[relative];
      if (existing && existing.worktreeCwd === entry.worktreeCwd) {
        const next = { ...prev };
        delete next[relative];
        return next;
      }
      return {
        ...prev,
        [relative]: {
          relative,
          worktreeCwd: entry.worktreeCwd,
          label: raceCandidateLabel(entry),
        },
      };
    });
  };

  const handleSelectCandidate = (sessionId: string) => {
    setSelectedSessionId(sessionId);
    setOverrideByPath({});
  };

  const hasConflicts = (preview?.conflictedFiles.length ?? 0) > 0;
  const diffLines = useMemo(
    () =>
      fileDiff && !fileDiff.binary && !fileDiff.tooLarge
        ? buildUnifiedPreviewLines(fileDiff.original, fileDiff.current)
        : [],
    [fileDiff],
  );

  const handleApply = async () => {
    if (!selectedEntry || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onApplyMerge({
        winnerSessionId: selectedEntry.sessionId,
        overrides,
        mode: hasConflicts ? "working_tree" : mode,
        commitMessage: mode === "commit" ? commitMessage : undefined,
        pruneLosers,
        pruneWinner: !hasConflicts && pruneWinner,
        forceDirty,
      });
      onClose();
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleLegacyPick = async () => {
    if (!selectedEntry || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onPickWithoutMerge(selectedEntry.sessionId, { forceDirty });
      onClose();
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="Compare & Merge Race Winner"
      description="Preview changes, resolve conflicts with AI if needed, and apply to your workspace."
      size="lg"
      fitViewport
      solidSurface
      onClose={onClose}
    >
      <div
        data-race-merge-modal={group.raceId}
        className="flex flex-col gap-3 px-4 pt-2 pb-4 text-xs text-content"
      >
        {/* Candidate selector strip */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {group.entries.map((entry) => {
            const isSelected = entry.sessionId === selectedSessionId;
            const stats = entry.diffStats;
            const verify = entry.verifyResult;
            return (
              <button
                key={entry.sessionId}
                type="button"
                data-race-modal-candidate={entry.sessionId}
                onClick={() => handleSelectCandidate(entry.sessionId)}
                className={`flex flex-col gap-1 rounded-xl border p-2.5 text-left transition-colors ${
                  isSelected
                    ? "border-accent bg-accent/10"
                    : "border-stroke bg-content/[0.03] hover:bg-content/[0.06]"
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <HarnessIcon harness={entry.harness} className="size-3.5 shrink-0" />
                    <span className="truncate font-medium">
                      {raceCandidateLabel(entry)}
                    </span>
                  </div>
                  {isSelected ? (
                    <span className="rounded bg-accent/20 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                      Selected
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-content/65">
                  <span className="tabular-nums">
                    {stats
                      ? `${stats.files}f · +${stats.additions}/-${stats.deletions}`
                      : entry.status}
                  </span>
                  {verify?.status === "running" ? (
                    <span className="flex items-center gap-1 text-accent">
                      <LoaderCircle className="size-3 animate-spin" />
                      Checking
                    </span>
                  ) : verify?.status === "passed" ? (
                    <span className="flex items-center gap-1 text-emerald-400">
                      <CheckCircle className="size-3" />
                      Pass
                    </span>
                  ) : verify?.status === "failed" ? (
                    <span className="flex items-center gap-1 text-red-400">
                      <AlertCircle className="size-3" />
                      Fail ({verify.exitCode ?? 1})
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>

        {/* Optional verify check bar */}
        {onRunCheck && selectedEntry ? (
          <div className="flex flex-col gap-1.5 rounded-xl border border-stroke bg-content/[0.02] p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-medium text-content/75">
                Verify check:
              </span>
              <input
                type="text"
                value={verifyCommand}
                onChange={(e) => setVerifyCommand(e.target.value)}
                placeholder="e.g. npm test or cargo check --workspace"
                className="min-w-[200px] flex-1 rounded-lg border border-stroke bg-background-base px-2.5 py-1 font-mono text-[11px] text-content focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                disabled={
                  !verifyCommand.trim() ||
                  selectedEntry.verifyResult?.status === "running"
                }
                onClick={() =>
                  void onRunCheck(selectedEntry.sessionId, verifyCommand.trim())
                }
                className="flex items-center gap-1 rounded-lg border border-stroke bg-content/[0.06] px-2.5 py-1 text-[11px] font-medium hover:bg-content/10 disabled:opacity-45"
              >
                <Play className="size-3" />
                <span>Run Check</span>
              </button>
            </div>
            {selectedEntry.verifyResult?.output ? (
              <pre className="max-h-24 overflow-auto rounded-lg border border-stroke bg-background-base p-2 font-mono text-[10px] text-content/75">
                {selectedEntry.verifyResult.output}
              </pre>
            ) : null}
          </div>
        ) : null}

        {/* Changed files + unified diff preview */}
        <div className="grid min-h-[210px] max-h-[260px] grid-cols-1 overflow-hidden rounded-xl border border-stroke sm:grid-cols-[240px_1fr]">
          <div className="flex flex-col overflow-y-auto border-b border-stroke bg-content/[0.02] sm:border-r sm:border-b-0">
            <div className="border-b border-stroke px-2.5 py-1.5 text-[10px] font-medium uppercase tracking-wider text-content/50">
              Changed Files ({selectedEntry?.changedFiles?.length ?? 0})
            </div>
            {selectedEntry?.changedFiles && selectedEntry.changedFiles.length > 0 ? (
              selectedEntry.changedFiles.map((file) => {
                const active = selectedFile === file.relative;
                return (
                  <button
                    key={file.relative}
                    type="button"
                    onClick={() => setSelectedFile(file.relative)}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] ${
                      active
                        ? "bg-accent/15 text-content font-medium"
                        : "text-content/75 hover:bg-content/[0.05]"
                    }`}
                  >
                    <span className="truncate">{file.relative}</span>
                    <span className="shrink-0 tabular-nums text-[10px] text-content/55">
                      {file.binary
                        ? "bin"
                        : `+${file.additions}/-${file.deletions}`}
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="p-3 text-[11px] text-content/50">
                No file changes detected in this candidate yet.
              </div>
            )}
          </div>

          <div className="flex flex-col overflow-hidden bg-background-base">
            <div className="flex items-center gap-1.5 border-b border-stroke px-2.5 py-1.5 text-[11px] text-content/65">
              <FileDiff className="size-3.5 shrink-0" />
              <span className="truncate font-mono">
                {selectedFile ?? "Select a file to inspect diff"}
              </span>
            </div>
            <div className="flex-1 overflow-auto p-2 font-mono text-[11px] leading-relaxed">
              {diffLoading ? (
                <div className="flex items-center gap-1.5 text-content/50">
                  <LoaderCircle className="size-3.5 animate-spin" />
                  Loading diff...
                </div>
              ) : !fileDiff ? (
                <div className="text-content/45">No preview selected.</div>
              ) : fileDiff.binary ? (
                <div className="text-content/55">Binary file modified.</div>
              ) : fileDiff.tooLarge ? (
                <div className="text-content/55">File too large to preview.</div>
              ) : (
                diffLines.map((line, index) => (
                  <div
                    key={index}
                    className={`whitespace-pre-wrap px-1 ${
                      line.kind === "add"
                        ? "bg-emerald-500/12 text-emerald-300"
                        : line.kind === "del"
                          ? "bg-red-500/12 text-red-300"
                          : "text-content/70"
                    }`}
                  >
                    {line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "}
                    {line.text}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Multi-candidate cherry-pick overrides */}
        {otherCandidates.length > 0 ? (
          <div className="rounded-xl border border-stroke bg-content/[0.02]">
            <button
              type="button"
              onClick={() => setOverridesExpanded((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-2 text-left text-[11px] font-medium text-content/80 hover:bg-content/[0.03]"
            >
              <span className="flex items-center gap-1.5">
                {overridesExpanded ? (
                  <ChevronDown className="size-3.5" />
                ) : (
                  <ChevronRight className="size-3.5" />
                )}
                <span>
                  Combine files from other candidates
                  {overrides.length > 0 ? ` (${overrides.length} selected)` : ""}
                </span>
              </span>
            </button>
            {overridesExpanded ? (
              <div className="flex max-h-32 flex-col gap-2 overflow-y-auto border-t border-stroke px-3 py-2">
                {otherCandidates.map((cand) => (
                  <div key={cand.sessionId} className="flex flex-col gap-1">
                    <div className="text-[10px] font-medium text-content/60">
                      {raceCandidateLabel(cand)}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {cand.changedFiles?.map((file) => {
                        const checked =
                          overrideByPath[file.relative]?.worktreeCwd ===
                          cand.worktreeCwd;
                        return (
                          <label
                            key={`${cand.sessionId}:${file.relative}`}
                            className={`flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[10px] ${
                              checked
                                ? "border-accent bg-accent/15 text-content"
                                : "border-stroke bg-content/[0.03] text-content/70"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleOverride(cand, file.relative)}
                            />
                            <span>{file.relative}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Dry-run preflight banner */}
        {previewLoading ? (
          <div className="flex items-center gap-2 rounded-xl border border-stroke bg-content/[0.03] px-3 py-2 text-[11px] text-content/70">
            <LoaderCircle className="size-3.5 animate-spin text-accent" />
            <span>Running 3-way preflight merge check…</span>
          </div>
        ) : previewError ? (
          <div className="flex items-center gap-2 rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
            <AlertCircle className="size-3.5 shrink-0" />
            <span>{previewError}</span>
          </div>
        ) : preview ? (
          hasConflicts ? (
            <div
              data-race-preview-conflicts
              className="flex flex-col gap-1 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"
            >
              <div className="flex items-center gap-1.5 font-medium">
                <Sparkles className="size-3.5 shrink-0" />
                <span>
                  {preview.cleanFiles.length} clean file(s),{" "}
                  {preview.conflictedFiles.length} conflict(s) — AI Merge
                  Assistant will launch to resolve conflicts cleanly.
                </span>
              </div>
              <div className="flex flex-wrap gap-1 pt-0.5">
                {preview.conflictedFiles.map((c) => (
                  <span
                    key={c.relative}
                    className="rounded border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px]"
                  >
                    {c.relative} ({c.kind})
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div
              data-race-preview-clean
              className="flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-300"
            >
              <CheckCircle className="size-3.5 shrink-0" />
              <span>
                Clean merge ready: {preview.cleanFiles.length} file(s) will
                apply cleanly without conflicts (1-click Undo snapshot saved).
              </span>
            </div>
          )
        ) : null}

        {/* Apply target + cleanup controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stroke bg-content/[0.02] px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-content/70">
              Apply to:
            </span>
            {(
              [
                { id: "working_tree", label: "Working Tree" },
                { id: "stage", label: "Stage Changes" },
                { id: "commit", label: "Commit" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={hasConflicts && opt.id !== "working_tree"}
                onClick={() => setMode(opt.id)}
                className={`rounded-lg border px-2 py-0.5 text-[11px] ${
                  mode === opt.id
                    ? "border-accent bg-accent/15 text-accent font-medium"
                    : "border-stroke text-content/65 hover:bg-content/[0.05]"
                } disabled:opacity-40`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-content/75">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={pruneLosers}
                onChange={(e) => setPruneLosers(e.target.checked)}
              />
              <span>Prune losers</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={forceDirty}
                onChange={(e) => setForceDirty(e.target.checked)}
              />
              <span>Force dirty</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={!hasConflicts && pruneWinner}
                disabled={hasConflicts}
                onChange={(e) => setPruneWinner(e.target.checked)}
              />
              <span>Remove winner worktree</span>
            </label>
          </div>
        </div>

        {mode === "commit" && !hasConflicts ? (
          <input
            type="text"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder="Commit message…"
            className="rounded-xl border border-stroke bg-background-base px-3 py-1.5 text-[11px] text-content focus:border-accent focus:outline-none"
          />
        ) : null}

        {submitError ? (
          <div className="rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-[11px] text-red-300">
            {submitError}
          </div>
        ) : null}

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            disabled={submitting || !selectedEntry}
            onClick={() => void handleLegacyPick()}
            className="rounded-lg px-2.5 py-1.5 text-[11px] text-content/65 hover:bg-content/10 hover:text-content disabled:opacity-45"
          >
            Pick winner without merging
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-stroke px-3 py-1.5 text-[11px] text-content/75 hover:bg-content/10 disabled:opacity-45"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={
                submitting ||
                !selectedEntry ||
                !selectedEntry.worktreeCwd ||
                selectedEntry.worktreeCwd === group.baseCwd
              }
              onClick={() => void handleApply()}
              className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-45"
            >
              {submitting ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : hasConflicts ? (
                <Sparkles className="size-3.5" />
              ) : (
                <GitMerge className="size-3.5" />
              )}
              <span>
                {submitting
                  ? "Merging…"
                  : hasConflicts
                    ? "Apply & Resolve Conflicts with AI"
                    : "Apply Winner"}
              </span>
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
