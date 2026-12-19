import { describe, expect, it, vi } from "vitest";
import {
  canRestoreCheckpoint,
  parseDecisionGateKinds,
  pendingDecisionGate,
  requestDecisionGate,
  respondToDecisionGate,
  restoreCheckpointMetadata,
  type DecisionGate,
} from "./gates";
import type { OrchestrationRun, OrchestrationTask } from "./orchestrationState";
import {
  Orchestrator,
  type ControlOutcome,
  type OrchestrationHost,
} from "./orchestration";
import { newSession } from "../../sessions/model/session";

const task = (
  overrides: Partial<OrchestrationTask> = {},
): OrchestrationTask => ({
  id: "task-1",
  sessionId: "worker-1",
  title: "Edit app",
  harness: "codex",
  model: "codex:test",
  prompt: "Change the file",
  files: ["src/App.tsx"],
  scopes: ["D:/repo/src/App.tsx"],
  dependsOn: [],
  status: "queued",
  accepted: false,
  result: "",
  delivered: true,
  workspacePolicy: "isolated-child",
  ...overrides,
});

const run = (overrides: Partial<OrchestrationRun> = {}): OrchestrationRun => ({
  version: 2,
  leadId: "lead",
  cwd: "D:/repo",
  status: "active",
  allowedHarnesses: ["codex"],
  maxWorkers: 2,
  cli: "pulsecode",
  tasks: [task()],
  continuations: 0,
  requests: {},
  ...overrides,
});

describe("decision gates", () => {
  it("blocks a before_write task and releases it on allow", () => {
    const before = run();
    const requested = requestDecisionGate(before, {
      kind: "before_write",
      task: before.tasks[0],
      action: "Worker will edit src/App.tsx",
      actionId: "dispatch:task-1:0",
      now: 100,
    });
    expect(requested.run.status).toBe("paused");
    expect(requested.run.tasks[0].status).toBe("queued");
    expect(pendingDecisionGate(requested.run)?.kind).toBe("before_write");

    const answered = respondToDecisionGate(
      requested.run,
      requested.gate.id,
      "allow",
      200,
    );
    expect(answered.released).toBe(true);
    expect(answered.run.status).toBe("active");
    expect(answered.gate.status).toBe("allowed");
    expect(answered.run.tasks[0].status).toBe("queued");
    expect(pendingDecisionGate(answered.run)).toBeUndefined();
  });

  it("deny cancels the gated task", () => {
    const requested = requestDecisionGate(run(), {
      kind: "before_write",
      task: run().tasks[0],
      action: "Worker will edit src/App.tsx",
      now: 100,
    });
    const answered = respondToDecisionGate(
      requested.run,
      requested.gate.id,
      "deny",
      200,
    );
    expect(answered.released).toBe(false);
    expect(answered.cancelledTaskId).toBe("task-1");
    expect(answered.run.status).toBe("active");
    expect(answered.run.tasks[0].status).toBe("cancelled");
    expect(answered.gate.status).toBe("denied");
  });

  it("rejects a second gate while one is pending and rejects answered gates", () => {
    const requested = requestDecisionGate(run(), {
      kind: "before_shell",
      task: run().tasks[0],
      action: "Worker will run shell commands",
      now: 100,
    });
    expect(() =>
      requestDecisionGate(requested.run, {
        kind: "before_shell",
        task: requested.run.tasks[0],
        action: "Again",
      }),
    ).toThrow(/already waiting/);
    const answered = respondToDecisionGate(
      requested.run,
      requested.gate.id,
      "allow",
      200,
    );
    expect(() =>
      respondToDecisionGate(answered.run, requested.gate.id, "deny", 300),
    ).toThrow(/already allowed/);
  });

  it("validates configured gate lists", () => {
    expect(parseDecisionGateKinds(undefined)).toEqual([]);
    expect(parseDecisionGateKinds(["before_write", "before_write"])).toEqual([
      "before_write",
    ]);
    expect(() => parseDecisionGateKinds(["before_destroy"])).toThrow(
      /Unknown gate/,
    );
    expect(() => parseDecisionGateKinds("before_merge")).toThrow(/array/);
  });
});

describe("run checkpoints", () => {
  it("records worktree HEAD and session revision at the gate", () => {
    const requested = requestDecisionGate(run(), {
      kind: "before_merge",
      task: run().tasks[0],
      action: "Merge Edit app",
      actionId: "merge:task-1:dispatch-1",
      checkpoint: {
        worktreeHead: "abc123",
        sessionRevision: 42,
        clean: true,
      },
      now: 500,
    });
    expect(requested.checkpoint).toMatchObject({
      taskId: "task-1",
      worktreeHead: "abc123",
      sessionRevision: 42,
      clean: true,
    });
    expect(requested.gate.checkpointId).toBe(requested.checkpoint!.id);
    expect(requested.run.checkpoints).toHaveLength(1);
  });

  it("refuses to restore an unclean checkpoint", () => {
    const requested = requestDecisionGate(run(), {
      kind: "before_merge",
      task: run().tasks[0],
      action: "Merge Edit app",
      checkpoint: {
        worktreeHead: "abc123",
        sessionRevision: 42,
        clean: false,
      },
    });
    const checkpoint = requested.checkpoint!;
    expect(canRestoreCheckpoint(checkpoint)).toBe(false);
    expect(() =>
      restoreCheckpointMetadata(requested.run, checkpoint.id),
    ).toThrow(/not clean/);
  });

  it("restores a clean checkpoint once", () => {
    const requested = requestDecisionGate(run(), {
      kind: "before_merge",
      task: run().tasks[0],
      action: "Merge Edit app",
      checkpoint: {
        worktreeHead: "abc123",
        sessionRevision: 42,
        clean: true,
      },
      now: 500,
    });
    const checkpoint = requested.checkpoint!;
    expect(canRestoreCheckpoint(checkpoint)).toBe(true);
    const restored = restoreCheckpointMetadata(
      requested.run,
      checkpoint.id,
      900,
    );
    expect(restored.checkpoint.restoredAt).toBe(900);
    expect(() =>
      restoreCheckpointMetadata(restored.run, checkpoint.id),
    ).toThrow(/already restored/);
  });
});

describe("gate record serialization shape", () => {
  it("keeps a stable id and status for the run view", () => {
    const gate: DecisionGate = {
      id: "gate-1",
      kind: "before_merge",
      taskId: "task-1",
      taskTitle: "Edit app",
      action: "Merge Edit app",
      status: "pending",
      createdAt: 1,
    };
    expect(pendingDecisionGate({ gates: [gate] })?.id).toBe("gate-1");
  });
});

describe("orchestrator gate enforcement", () => {
  const until = async (check: () => boolean) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Timed out waiting for orchestration gate");
  };
  const setup = () => {
    const saved = new Map<string, OrchestrationRun>();
    const store = {
      save: vi.fn(async (value: OrchestrationRun) => {
        saved.set(value.leadId, structuredClone(value));
      }),
      load: vi.fn(async (id: string) => saved.get(id) ?? null),
      enable: vi.fn(async () => "pulsecode"),
      disable: vi.fn(async () => {}),
      scopes: vi.fn(async (cwd: string, files: string[]) =>
        files.map((file) => `${cwd}/${file}`),
      ),
      resolvePath: vi.fn(async (path: string) => path),
    };
    const manager = new Orchestrator(store);
    const lead = {
      ...newSession("claude", "D:/repo"),
      id: "lead",
      busy: false,
    };
    const sessions = [lead];
    const completions = new Map<string, (outcome: ControlOutcome) => void>();
    const host: OrchestrationHost = {
      session: (id) => sessions.find((entry) => entry.id === id),
      sessions: () => sessions,
      choices: () => [
        { harness: "codex", models: [{ id: "codex:test", name: "Test" }] },
      ],
      createWorker: vi.fn(async (_run, task) => {
        sessions.push({
          ...newSession(task.harness, "D:/repo"),
          id: task.sessionId,
          busy: false,
        });
        return {
          workspace: {
            id: `checkout:/worktrees/${task.id}`,
            projectCwd: "D:/repo",
            checkoutCwd: `D:/worktrees/${task.id}`,
            kind: "worktree" as const,
            branch: `pc/orch-${task.id}`,
          },
        };
      }),
      integrateWorker: vi.fn(async () => ({ files: [], alreadyApplied: 0 })),
      cleanupWorker: vi.fn(async () => true),
      submit: vi.fn(
        (
          id: string,
          _text: string,
          done: (outcome: ControlOutcome) => void,
        ) => {
          const session = sessions.find((entry) => entry.id === id);
          if (session) session.busy = true;
          completions.set(id, done);
        },
      ),
      stop: vi.fn(async () => {}),
      steer: vi.fn(async () => {}),
      respondApproval: vi.fn(),
      answerQuestion: vi.fn(),
      checkpointState: vi.fn(async () => ({
        worktreeHead: "abc123",
        sessionRevision: 1,
        clean: true,
      })),
    };
    manager.bind(host);
    return { manager, host, completions };
  };

  it("pauses a before_write task before dispatch and dispatches after allow", async () => {
    const { manager, host } = setup();
    await manager.start("lead", ["codex"], 1);
    const delegated = (await manager.handle("lead", "r1", "delegate", {
      title: "Write task",
      prompt: "Change the file",
      harness: "codex",
      files: ["src/App.tsx"],
      gates: ["before_write"],
    })) as { taskId: string };
    await until(() => manager.run("lead")?.status === "paused");
    const gate = pendingDecisionGate(manager.run("lead"));
    expect(gate?.kind).toBe("before_write");
    expect(host.createWorker).not.toHaveBeenCalled();
    expect(
      manager.run("lead")?.tasks.find((entry) => entry.id === delegated.taskId)
        ?.status,
    ).toBe("queued");

    await manager.respondGate("lead", gate!.id, "allow");
    await until(() => host.createWorker.mock.calls.length > 0);
    expect(host.createWorker).toHaveBeenCalledTimes(1);
    expect(
      manager.run("lead")?.tasks.find((entry) => entry.id === delegated.taskId)
        ?.status,
    ).toBe("running");
  });

  it("cancels a gated task on deny without dispatching it", async () => {
    const { manager, host } = setup();
    await manager.start("lead", ["codex"], 1);
    const delegated = (await manager.handle("lead", "r1", "delegate", {
      title: "Write task",
      prompt: "Change the file",
      harness: "codex",
      files: ["src/App.tsx"],
      gates: ["before_write"],
    })) as { taskId: string };
    await until(() => manager.run("lead")?.status === "paused");
    const gate = pendingDecisionGate(manager.run("lead"));
    await manager.respondGate("lead", gate!.id, "deny");
    expect(host.createWorker).not.toHaveBeenCalled();
    expect(
      manager.run("lead")?.tasks.find((entry) => entry.id === delegated.taskId)
        ?.status,
    ).toBe("cancelled");
  });

  it("pauses before merge, records a checkpoint, and integrates after allow", async () => {
    const { manager, host, completions } = setup();
    await manager.start("lead", ["codex"], 1);
    const delegated = (await manager.handle("lead", "r1", "delegate", {
      title: "Merge task",
      prompt: "Change the file",
      harness: "codex",
      files: ["src/App.tsx"],
      gates: ["before_merge"],
    })) as { taskId: string };
    await until(() => host.createWorker.mock.calls.length === 1);
    const task = manager
      .run("lead")!
      .tasks.find((entry) => entry.id === delegated.taskId)!;
    const done = completions.get(task.sessionId);
    expect(done).toBeDefined();
    done!({ status: "completed", text: "changed src/App.tsx" });
    await until(
      () =>
        manager
          .run("lead")
          ?.tasks.find((entry) => entry.id === delegated.taskId)?.status ===
        "completed",
    );

    const result = (await manager.handle("lead", "r2", "review", {
      taskId: delegated.taskId,
    })) as { status: string; gateId: string };
    expect(result.status).toBe("awaiting_gate");
    const gate = pendingDecisionGate(manager.run("lead"));
    expect(gate?.kind).toBe("before_merge");
    expect(manager.run("lead")?.checkpoints?.[0]).toMatchObject({
      worktreeHead: "abc123",
      sessionRevision: 1,
      clean: true,
    });
    expect(host.integrateWorker).not.toHaveBeenCalled();

    await manager.respondGate("lead", gate!.id, "allow");
    await until(() => host.integrateWorker.mock.calls.length === 1);
    expect(host.integrateWorker).toHaveBeenCalledTimes(1);
  });
});
