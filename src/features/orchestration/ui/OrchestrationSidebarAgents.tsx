import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { findModel } from "../../sessions/model/models";
import {
  canRestoreCheckpoint,
  gateLabel,
  orchestrator,
  pendingDecisionGate,
} from "../model/orchestration";
import {
  daemonPulseStatusLabel,
  daemonPulsesForParent,
  daemonPulsesStore,
  isDaemonPulseBlocked,
} from "../model/daemonPulses";
import {
  orchestrationTaskLabel,
  type OrchestrationSummary,
} from "../model/orchestrationSummary";
import { HARNESS_TITLE } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  OrchestrationActions,
  OrchestrationWorkers,
} from "./OrchestrationActions";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
} from "../../../shared/ui/icons";
import { TerminalSpinner } from "../../sessions/ui/TerminalSpinner";

export function OrchestrationSidebarAgents({
  leadId,
  summary,
  variant = "card",
}: {
  leadId: string;
  summary: OrchestrationSummary;
  /**
   * `tree` hangs the agents off a rail under the lead's row, on the curve the
   * transcript's tool steps use, instead of listing them inside its card.
   */
  variant?: "card" | "tree";
}) {
  const tree = variant === "tree";
  const actions = useContext(OrchestrationActions);
  const workers = useContext(OrchestrationWorkers);
  const runs = useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.snapshot,
    orchestrator.snapshot,
  );
  const daemonPulses = useSyncExternalStore(
    daemonPulsesStore.subscribe,
    daemonPulsesStore.snapshot,
    daemonPulsesStore.snapshot,
  );
  const daemonChildren = daemonPulsesForParent(daemonPulses.nodes, leadId);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [daemonDraftByPulse, setDaemonDraftByPulse] = useState<
    Record<string, string>
  >({});
  // Rows expand independently, so several agents can be watched side by side.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Revealing a worker from its toast opens that row without closing others.
  const revealed = workers.selectedId;
  useEffect(() => {
    if (revealed)
      setExpanded((current) =>
        current.has(revealed) ? current : new Set(current).add(revealed),
      );
  }, [revealed]);
  const toggle = (sessionId: string, isOpen: boolean) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (isOpen) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
    if (isOpen && revealed === sessionId) workers.inspect(null);
  };
  // A saved run has no live entry, so the card stays read-only after a reload.
  const run = runs.find((entry) => entry.leadId === leadId);
  const gate = pendingDecisionGate(run);
  const gateCheckpoint = gate?.checkpointId
    ? run?.checkpoints?.find(
        (checkpoint) => checkpoint.id === gate.checkpointId,
      )
    : undefined;
  const stopping = !!run?.tasks.some(
    (task) => task.status === "running" || task.status === "cancelling",
  );
  const resumeBlocker =
    run?.status === "paused" && !gate
      ? orchestrator.resumeBlocker(leadId)
      : undefined;
  const leadBusy =
    run?.status === "paused" && !gate && orchestrator.resumeLeadBusy(leadId);
  const perform = async (operation: () => Promise<void>) => {
    setPending(true);
    setError(undefined);
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(false);
    }
  };
  const done = summary.tasks.filter(
    (task) => task.status === "completed",
  ).length;
  const action =
    "rounded px-1.5 py-0.5 text-[11px] text-content/55 hover:bg-content/10 hover:text-content disabled:opacity-35";
  // Sits inside an already-lit row, so it needs its own surface to read as a
  // button rather than as another line of text.
  const solidAction =
    "rounded bg-content/15 px-1.5 py-0.5 text-[11px] text-content/75 hover:bg-content/25 hover:text-content disabled:opacity-35";
  return (
    // The rail drops from under the lead's mark: the row's 8px inset plus
    // half its 16px icon, less the step's own 6px rail offset.
    <div className={tree ? "relative ml-2.5 pb-1 pt-1" : "relative mt-1.5"}>
      {tree ? null : (
        <div className="mb-0.5 px-0.5 flex items-center justify-between text-[11px] text-content/45">
          <span>
            {summary.tasks.length}{" "}
            {summary.tasks.length === 1 ? "agent" : "agents"}
          </span>
          <span className="tabular-nums">
            {done}/{summary.tasks.length} done
          </span>
        </div>
      )}
      {/*
        Offset by the rows' own padding so a chevron lands on the card's
        content edge, under the harness icon of the header above.

        No height cap and no scroller: the card grows with whatever the user
        expanded, and the sidebar it sits in does the only scrolling. Nesting
        a second scroll region here made rows clip mid-line.
      */}
      <div
        aria-label="Orchestrated agents"
        className={`flex touch-pan-y flex-col${tree ? "" : " -mx-2 gap-px"}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {summary.tasks.map((task) => {
          // Something waiting on an answer opens itself; it cannot be missed.
          const open = expanded.has(task.sessionId) || !!task.needsInput;
          const live = run?.tasks.find(
            (entry) => entry.sessionId === task.sessionId,
          );
          const label = orchestrationTaskLabel(task, summary);
          const working =
            summary.live && task.status === "running" && !task.needsInput;
          // A saved provider model may not be in this window's catalog yet.
          // Keep its identity instead of substituting the harness default.
          const model = findModel(task.model)?.name ?? task.model;
          return (
            <div
              key={task.sessionId}
              data-orchestration-agent={task.sessionId}
              // Expanding lights the whole row, header and detail together.
              // On the rail, each agent is a step branching off it.
              className={
                tree
                  ? "zen-phase-step orchestration-tree-step"
                  : `rounded-md ${open ? "bg-selection" : ""}`
              }
            >
              <button
                type="button"
                title={`${task.title} · ${HARNESS_TITLE[task.harness]} · ${model} · ${label}`}
                aria-label={`Agent details: ${task.title}`}
                aria-expanded={open}
                onClick={() => toggle(task.sessionId, open)}
                // Named, because the whole session card is already a `group`.
                className={
                  tree
                    ? `group/agent flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-left ${
                        open ? "bg-selection" : "hover:bg-content/10"
                      }`
                    : `group/agent flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-left ${
                        open ? "" : "hover:bg-content/10"
                      }`
                }
              >
                {/* One slot: the chevron stands in for the harness mark
                    whenever this row is open or under the pointer. On the
                    rail the mark stays: the curve already shows the nesting. */}
                <span className="grid size-3.5 shrink-0 place-items-center text-content/45">
                  {tree ? (
                    <HarnessIcon
                      harness={task.harness}
                      className="size-3.5 opacity-75"
                    />
                  ) : open ? (
                    <ChevronDown className="size-3" strokeWidth={1.75} />
                  ) : (
                    <>
                      <HarnessIcon
                        harness={task.harness}
                        className="size-3.5 opacity-75 group-focus-visible/agent:hidden group-hover/agent:hidden"
                      />
                      <ChevronRight
                        className="hidden size-3 group-focus-visible/agent:block group-hover/agent:block"
                        strokeWidth={1.75}
                      />
                    </>
                  )}
                </span>
                <span
                  className={`min-w-0 flex-1 truncate leading-snug ${
                    tree
                      ? `text-[13px] ${open ? "text-content" : "text-content/55 group-hover/agent:text-content/80"}`
                      : "text-[12px] text-content/80"
                  }`}
                >
                  {task.title}
                </span>
                <span
                  className={`flex shrink-0 items-center gap-1 text-[11px] ${
                    task.needsInput ||
                    task.status === "failed" ||
                    task.status === "blocked" ||
                    task.status === "interrupted"
                      ? "text-amber-400"
                      : working
                        ? "text-accent"
                        : task.status === "completed"
                          ? "text-emerald-400"
                          : "text-content/45"
                  }`}
                >
                  {task.needsInput ||
                  task.status === "failed" ||
                  task.status === "blocked" ||
                  task.status === "interrupted" ? (
                    <CircleAlert className="size-3" strokeWidth={1.75} />
                  ) : working ? (
                    <TerminalSpinner className="inline-block w-3 select-none text-center text-[11px] leading-none text-accent" />
                  ) : task.status === "completed" ? (
                    <Check className="size-3" strokeWidth={2.25} />
                  ) : null}
                  {/* On the rail the spinner says it on its own. */}
                  {tree && working ? null : <span>{label}</span>}
                </span>
              </button>
              {/* Indented to the title's column: the icon slot and its gap. */}
              {open && (
                <div
                  className={`space-y-2 pb-3 pr-2 ${tree ? "pl-1.5 pt-1.5" : "pl-6.5"}`}
                >
                  <p
                    className="flex min-w-0 items-center gap-1.5 text-[11px] text-content/45"
                    title={`${model} · ${HARNESS_TITLE[task.harness]}`}
                  >
                    <HarnessIcon
                      harness={task.harness}
                      className="size-3.5 shrink-0"
                    />
                    <span className="min-w-0 truncate">{model}</span>
                  </p>
                  {live?.error && (
                    <p className="text-[11px] text-red-400">{live.error}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-1">
                    {workers.openDetails && (
                      <button
                        type="button"
                        title="Open this agent beside the orchestrator"
                        className={solidAction}
                        onClick={() =>
                          workers.openDetails?.({
                            sessionId: task.sessionId,
                            leadId,
                            title: task.title,
                            harness: task.harness,
                          })
                        }
                      >
                        See details
                      </button>
                    )}
                    {live && ["queued", "running"].includes(live.status) && (
                      <button
                        type="button"
                        className={solidAction}
                        disabled={pending}
                        onClick={() =>
                          void perform(() =>
                            orchestrator.cancelTask(leadId, live.id),
                          )
                        }
                      >
                        Cancel task
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {daemonChildren.map((pulse) => {
          const blocked = isDaemonPulseBlocked(pulse);
          const unreadCount = daemonPulses.unreadByPulse[pulse.id]?.length ?? 0;
          const label = daemonPulseStatusLabel(pulse);
          return (
            <div
              key={`daemon:${pulse.id}`}
              data-daemon-pulse={pulse.id}
              className="mt-1 rounded-md border border-content/8 bg-content/3 px-2 py-1.5 text-[11px]"
            >
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate font-medium text-content/85">
                  {pulse.title}
                </span>
                {pulse.leasedPort ? (
                  <span
                    className="rounded bg-content/10 px-1 py-0.5 font-mono text-[10px] text-content/60"
                    title={`Leased localhost port ${pulse.leasedPort}`}
                  >
                    :{pulse.leasedPort}
                  </span>
                ) : null}
                {unreadCount > 0 ? (
                  <span className="rounded bg-accent/20 px-1 py-0.5 text-[10px] font-medium text-accent">
                    {unreadCount} msg
                  </span>
                ) : null}
                <span
                  className={`shrink-0 ${
                    blocked || pulse.status === "failed"
                      ? "text-amber-400"
                      : pulse.status === "working"
                        ? "text-accent"
                        : pulse.status === "completed"
                          ? "text-emerald-400"
                          : "text-content/45"
                  }`}
                >
                  {label}
                </span>
              </div>
              {pulse.blockedReason?.kind === "approval" ? (
                <div className="mt-1.5 flex items-center justify-end gap-1">
                  <button
                    type="button"
                    className={solidAction}
                    disabled={pending}
                    onClick={() =>
                      void perform(async () => {
                        await daemonPulsesStore.respondApproval(
                          pulse.id,
                          pulse.blockedReason?.kind === "approval"
                            ? pulse.blockedReason.request_id
                            : undefined,
                          "allow",
                        );
                      })
                    }
                  >
                    Allow
                  </button>
                  <button
                    type="button"
                    className={action}
                    disabled={pending}
                    onClick={() =>
                      void perform(async () => {
                        await daemonPulsesStore.respondApproval(
                          pulse.id,
                          pulse.blockedReason?.kind === "approval"
                            ? pulse.blockedReason.request_id
                            : undefined,
                          "deny",
                        );
                      })
                    }
                  >
                    Deny
                  </button>
                </div>
              ) : pulse.blockedReason?.kind === "question" ? (
                <div className="mt-1.5 space-y-1">
                  <p className="text-[11px] leading-snug text-content/75">
                    {pulse.blockedReason.prompt}
                  </p>
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={daemonDraftByPulse[pulse.id] ?? ""}
                      onChange={(e) => {
                        const value = e.currentTarget.value;
                        setDaemonDraftByPulse((prev) => ({
                          ...prev,
                          [pulse.id]: value,
                        }));
                      }}
                      placeholder="Reply to question…"
                      disabled={pending}
                      className="h-6 min-w-0 flex-1 rounded border border-stroke bg-background px-1.5 text-[11px] text-content outline-none focus:border-accent"
                    />
                    <button
                      type="button"
                      className={solidAction}
                      disabled={
                        pending || !(daemonDraftByPulse[pulse.id] ?? "").trim()
                      }
                      onClick={() => {
                        const reply = (daemonDraftByPulse[pulse.id] ?? "").trim();
                        if (!reply) return;
                        const reqId =
                          pulse.blockedReason?.kind === "question"
                            ? pulse.blockedReason.request_id
                            : undefined;
                        void perform(async () => {
                          await daemonPulsesStore.answer(pulse.id, reqId, [
                            [reply],
                          ]);
                          setDaemonDraftByPulse((prev) => ({
                            ...prev,
                            [pulse.id]: "",
                          }));
                        });
                      }}
                    >
                      Answer
                    </button>
                    <button
                      type="button"
                      className={action}
                      disabled={pending}
                      onClick={() =>
                        void perform(async () => {
                          await daemonPulsesStore.stop(pulse.id);
                        })
                      }
                    >
                      Stop
                    </button>
                  </div>
                </div>
              ) : pulse.blockedReason?.kind === "loop_detected" ||
                pulse.blockedReason?.kind === "budget_exceeded" ? (
                <div className="mt-1.5 flex items-center gap-1">
                  <input
                    type="text"
                    value={daemonDraftByPulse[pulse.id] ?? ""}
                    onChange={(e) => {
                      const value = e.currentTarget.value;
                      setDaemonDraftByPulse((prev) => ({
                        ...prev,
                        [pulse.id]: value,
                      }));
                    }}
                    placeholder="Send guidance to resume…"
                    disabled={pending}
                    className="h-6 min-w-0 flex-1 rounded border border-stroke bg-background px-1.5 text-[11px] text-content outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    className={solidAction}
                    disabled={
                      pending || !(daemonDraftByPulse[pulse.id] ?? "").trim()
                    }
                    onClick={() => {
                      const guidance = (daemonDraftByPulse[pulse.id] ?? "").trim();
                      if (!guidance) return;
                      void perform(async () => {
                        await daemonPulsesStore.steer(pulse.id, guidance);
                        setDaemonDraftByPulse((prev) => ({
                          ...prev,
                          [pulse.id]: "",
                        }));
                      });
                    }}
                  >
                    Steer
                  </button>
                  <button
                    type="button"
                    className={action}
                    disabled={pending}
                    onClick={() =>
                      void perform(async () => {
                        await daemonPulsesStore.stop(pulse.id);
                      })
                    }
                  >
                    Stop
                  </button>
                </div>
              ) : pulse.status === "working" || pulse.status === "blocked" ? (
                <div className="mt-1 flex justify-end">
                  <button
                    type="button"
                    className={action}
                    disabled={pending}
                    onClick={() =>
                      void perform(async () => {
                        await daemonPulsesStore.stop(pulse.id);
                      })
                    }
                  >
                    Stop
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {(error || run?.error) && (
        <p role="alert" className="py-1 text-[11px] text-red-400">
          {error ?? run?.error}
        </p>
      )}
      {/* Stopping a run belongs to the composer, which stops the lead and its
          agents together. Resume has no other home, so it stays. */}
      {run?.status === "paused" && gate ? (
        <div
          role="region"
          aria-label="Decision gate"
          className="mt-1.5 space-y-1.5 border-t border-stroke pt-1.5"
        >
          <p className="px-0.5 text-[11px] font-medium text-amber-400">
            Decision gate · {gateLabel(gate.kind)}
          </p>
          <p className="px-0.5 text-[11px] leading-snug text-content/70">
            <span className="text-content/90">{gate.taskTitle}</span>:{" "}
            {gate.action}
          </p>
          {gateCheckpoint ? (
            <p className="px-0.5 font-mono text-[10px] text-content/45">
              Checkpoint{" "}
              {gateCheckpoint.worktreeHead
                ? gateCheckpoint.worktreeHead.slice(0, 8)
                : "no worktree"}{" "}
              · rev {String(gateCheckpoint.sessionRevision)} ·{" "}
              {gateCheckpoint.clean ? "clean" : "not clean"}
            </p>
          ) : null}
          <div className="-mr-1.5 flex flex-wrap items-center justify-end gap-1">
            {gateCheckpoint ? (
              <button
                type="button"
                className={action}
                disabled={pending || !canRestoreCheckpoint(gateCheckpoint)}
                title={
                  canRestoreCheckpoint(gateCheckpoint)
                    ? "Restore the worker to this clean checkpoint and cancel this task"
                    : "Only a clean, unrestored checkpoint can be restored"
                }
                onClick={() =>
                  void perform(async () => {
                    await orchestrator.restoreCheckpoint(
                      leadId,
                      gateCheckpoint.id,
                    );
                  })
                }
              >
                Restore checkpoint
              </button>
            ) : null}
            <button
              type="button"
              className={solidAction}
              disabled={pending}
              onClick={() =>
                void perform(async () => {
                  await orchestrator.respondGate(leadId, gate.id, "allow");
                })
              }
            >
              Allow
            </button>
            <button
              type="button"
              className={action}
              disabled={pending}
              onClick={() =>
                void perform(async () => {
                  await orchestrator.respondGate(leadId, gate.id, "deny");
                })
              }
            >
              Deny
            </button>
          </div>
        </div>
      ) : null}
      {/* Stopping a run belongs to the composer, which stops the lead and its
          agents together. Resume has no other home, so it stays. */}
      {run?.status === "paused" && !gate && (
        <div className="mt-1.5 space-y-1.5 border-t border-stroke pt-1.5">
          <p className="px-0.5 text-[11px] leading-relaxed text-content/45">
            {stopping
              ? "Stopping interrupted work before this run can resume."
              : leadBusy
                ? "Waiting for the lead's interrupted turn to finish before this run can resume."
                : "Resume continues interrupted workers from their retained checkouts and starts queued work. Policy-blocked tasks stay stopped for review."}
          </p>
          {resumeBlocker && (
            <p className="px-0.5 text-[11px] leading-relaxed text-amber-400">
              {resumeBlocker.title || "Another conversation"} is still running
              in this project.
            </p>
          )}
          <div className="-mr-1.5 flex items-center justify-end gap-1">
            {resumeBlocker && actions && (
              <button
                type="button"
                className={action}
                disabled={pending}
                onClick={() => actions.open(resumeBlocker.id)}
              >
                Open blocker
              </button>
            )}
            <button
              type="button"
              className={action}
              disabled={pending || stopping || leadBusy || !!resumeBlocker}
              title={
                stopping
                  ? "Wait for interrupted agents to stop"
                  : leadBusy
                    ? "Wait for the lead's interrupted turn to finish"
                    : resumeBlocker
                      ? `Stop ${resumeBlocker.title || "the other conversation"} before resuming`
                      : "Continue interrupted and queued work"
              }
              onClick={() =>
                void perform(() =>
                  orchestrator.start(
                    leadId,
                    run.allowedHarnesses,
                    run.maxWorkers,
                  ),
                )
              }
            >
              Resume
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
