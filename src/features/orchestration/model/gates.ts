import type { OrchestrationRun, OrchestrationTask } from "./orchestrationState";

export const DECISION_GATE_KINDS = [
  "before_write",
  "before_shell",
  "before_merge",
] as const;

export type DecisionGateKind = (typeof DECISION_GATE_KINDS)[number];
export type DecisionGateStatus = "pending" | "allowed" | "denied";
export type DecisionGateDecision = "allow" | "deny";

export type DecisionGate = {
  id: string;
  kind: DecisionGateKind;
  taskId: string;
  taskTitle: string;
  /** Human-readable pending action shown in the gate panel. */
  action: string;
  /** Stable identity of the action being gated, used to avoid re-prompting. */
  actionId?: string;
  status: DecisionGateStatus;
  createdAt: number;
  resolvedAt?: number;
  checkpointId?: string;
};

export type CheckpointRecord = {
  id: string;
  taskId: string;
  /** Git HEAD of the task's worktree when the checkpoint was captured. */
  worktreeHead: string;
  /** Persisted session revision (for example updatedAt or a content hash). */
  sessionRevision: string | number;
  /** True only when every recorded change is safely restorable. */
  clean: boolean;
  createdAt: number;
  restoredAt?: number;
};

export type GateCheckpointState = {
  worktreeHead: string;
  sessionRevision: string | number;
  clean: boolean;
};

export function isDecisionGateKind(value: unknown): value is DecisionGateKind {
  return (
    typeof value === "string" &&
    (DECISION_GATE_KINDS as readonly string[]).includes(value)
  );
}

/** Validate a task's configured gates; invalid values fail loudly. */
export function parseDecisionGateKinds(value: unknown): DecisionGateKind[] {
  if (value == null) return [];
  if (!Array.isArray(value))
    throw new Error("Invalid gates: provide an array of gate kinds");
  const seen = new Set<DecisionGateKind>();
  for (const item of value) {
    if (!isDecisionGateKind(item))
      throw new Error(
        `Unknown gate "${String(item)}". Use ${DECISION_GATE_KINDS.join(", ")}.`,
      );
    seen.add(item);
  }
  return [...seen];
}

export function pendingDecisionGate(
  run: Pick<OrchestrationRun, "gates"> | undefined,
): DecisionGate | undefined {
  return run?.gates?.find((gate) => gate.status === "pending");
}

export function gateSatisfied(
  run: Pick<OrchestrationRun, "gates"> | undefined,
  taskId: string,
  kind: DecisionGateKind,
  actionId: string,
): boolean {
  return !!run?.gates?.some(
    (gate) =>
      gate.taskId === taskId &&
      gate.kind === kind &&
      gate.actionId === actionId &&
      gate.status === "allowed",
  );
}

export function gateLabel(kind: DecisionGateKind): string {
  switch (kind) {
    case "before_write":
      return "Before write";
    case "before_shell":
      return "Before shell";
    case "before_merge":
      return "Before merge";
  }
}

export function checkpointRecord(
  task: OrchestrationTask,
  state: GateCheckpointState,
  id: string,
  now = Date.now(),
): CheckpointRecord {
  return {
    id,
    taskId: task.id,
    worktreeHead: state.worktreeHead,
    sessionRevision: state.sessionRevision,
    clean: state.clean,
    createdAt: now,
  };
}

export function requestDecisionGate(
  run: OrchestrationRun,
  input: {
    kind: DecisionGateKind;
    task: OrchestrationTask;
    action: string;
    actionId?: string;
    checkpoint?: GateCheckpointState;
    id?: string;
    now?: number;
  },
): {
  run: OrchestrationRun;
  gate: DecisionGate;
  checkpoint?: CheckpointRecord;
} {
  if (pendingDecisionGate(run))
    throw new Error("This run is already waiting at a decision gate");
  const now = input.now ?? Date.now();
  const id = input.id ?? `gate-${crypto.randomUUID()}`;
  const checkpoint = input.checkpoint
    ? checkpointRecord(
        input.task,
        input.checkpoint,
        `checkpoint-${crypto.randomUUID()}`,
        now,
      )
    : undefined;
  const gate: DecisionGate = {
    id,
    kind: input.kind,
    taskId: input.task.id,
    taskTitle: input.task.title,
    action: input.action,
    ...(input.actionId ? { actionId: input.actionId } : {}),
    status: "pending",
    createdAt: now,
    ...(checkpoint ? { checkpointId: checkpoint.id } : {}),
  };
  return {
    run: {
      ...run,
      status: "paused",
      lastPauseReason: `Waiting at ${gateLabel(input.kind)} gate: ${input.action}`,
      gates: [...(run.gates ?? []), gate],
      checkpoints: checkpoint
        ? [...(run.checkpoints ?? []), checkpoint]
        : run.checkpoints,
    },
    gate,
    ...(checkpoint ? { checkpoint } : {}),
  };
}

export function respondToDecisionGate(
  run: OrchestrationRun,
  gateId: string,
  decision: DecisionGateDecision,
  now = Date.now(),
): {
  run: OrchestrationRun;
  gate: DecisionGate;
  released: boolean;
  cancelledTaskId?: string;
} {
  const gate = run.gates?.find((entry) => entry.id === gateId);
  if (!gate) throw new Error("Decision gate not found");
  if (gate.status !== "pending")
    throw new Error(`Decision gate is already ${gate.status}`);
  if (decision !== "allow" && decision !== "deny")
    throw new Error('decision must be "allow" or "deny"');
  const resolved: DecisionGate = {
    ...gate,
    status: decision === "allow" ? "allowed" : "denied",
    resolvedAt: now,
  };
  const gates = (run.gates ?? []).map((entry) =>
    entry.id === gateId ? resolved : entry,
  );
  const cancelled = decision === "deny";
  const tasks = cancelled
    ? run.tasks.map((task) =>
        task.id === gate.taskId
          ? {
              ...task,
              status: "cancelled" as const,
              accepted: false,
              delivered: true,
              error: "Cancelled by a decision gate",
            }
          : task,
      )
    : run.tasks;
  const stillPending = gates.some((entry) => entry.status === "pending");
  const { lastPauseReason: _pauseReason, ...rest } = run;
  return {
    run: {
      ...rest,
      status: stillPending ? "paused" : "active",
      tasks,
      gates,
    },
    gate: resolved,
    released: !cancelled,
    ...(cancelled ? { cancelledTaskId: gate.taskId } : {}),
  };
}

export function canRestoreCheckpoint(
  checkpoint: CheckpointRecord | undefined,
): boolean {
  return !!checkpoint && checkpoint.clean && !checkpoint.restoredAt;
}

/** Mark a clean checkpoint restored; unsafe or stale checkpoints are refused. */
export function restoreCheckpointMetadata(
  run: OrchestrationRun,
  checkpointId: string,
  now = Date.now(),
): { run: OrchestrationRun; checkpoint: CheckpointRecord } {
  const checkpoint = run.checkpoints?.find(
    (entry) => entry.id === checkpointId,
  );
  if (!checkpoint) throw new Error("Checkpoint not found");
  if (!checkpoint.clean)
    throw new Error(
      "This checkpoint is not clean, so it cannot be restored safely.",
    );
  if (checkpoint.restoredAt)
    throw new Error("This checkpoint was already restored.");
  const restored: CheckpointRecord = { ...checkpoint, restoredAt: now };
  return {
    run: {
      ...run,
      checkpoints: (run.checkpoints ?? []).map((entry) =>
        entry.id === checkpointId ? restored : entry,
      ),
    },
    checkpoint: restored,
  };
}
