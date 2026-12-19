import { artifactCards, getArtifact } from "../../artifacts/artifacts";
import { loadPinnedProjects, loadRecents } from "../../projects/model/recents";
import { PROJECT_MASCOTS } from "../../projects/model/projectMascots";
import { getSession } from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import {
  PULSE_AGENT_COLORS,
  PULSE_AGENT_STATUS_LABEL,
  addPulseAgentProject,
  createPulseAgent,
  findPulseAgent,
  listPulseAgents,
  pulseAgentLook,
  pulseAgentState,
  removePulseAgentProject,
  updatePulseAgent,
} from "../../pulses/model/mono";
import {
  loadPulseAgentFiles,
  savePulseAgentFile,
  type PulseAgentFile,
} from "../../pulses/model/monoFiles";
import {
  habitRunningSince,
  habitScheduleLabel,
  habitsToday,
  loadHabits,
} from "../../pulses/model/monoHabits";
import { mobileProjectId } from "./mobileWorkspace";

function formatRelative(msDiff: number): string {
  const sec = Math.max(0, Math.floor(msDiff / 1000));
  if (sec < 60) return "now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function knownProjectPath(projectId: string): string | undefined {
  const paths = [
    ...loadRecents().map((p) => p.path),
    ...loadPinnedProjects(),
    ...listPulseAgents().flatMap((m) => m.projects),
  ];
  return paths.find((path) => mobileProjectId(path) === projectId);
}

function parsePulseAgentFile(value: unknown): PulseAgentFile {
  if (value === "soul" || value === "memory") return value;
  throw new Error("Unsupported Pulse file");
}

export async function handleMobilePulseAgentProfile(
  pulseAgentId: string,
  liveSessions: readonly Session[],
) {
  const pulseAgent = findPulseAgent(pulseAgentId);
  if (!pulseAgent) throw new Error("Pulse is no longer available");
  const now = Date.now();
  const session =
    liveSessions.find((s) => s.id === pulseAgent.sessionId) ??
    (pulseAgent.sessionId ? await getSession(pulseAgent.sessionId).catch(() => undefined) : undefined);
  const current = session ? pulseAgentState(session) : { status: "idle" as const };
  const statusText =
    current.activity && current.status !== "idle"
      ? current.activity
      : PULSE_AGENT_STATUS_LABEL[current.status];

  const habits = await loadHabits(pulseAgentId).catch(() => []);
  const todayStats = habitsToday(habits, now);
  const habitsRanToday = todayStats.filter((h) => h.state === "done").length;
  const habitsTotalToday = todayStats.length;
  const upcoming = habits
    .filter((h) => h.enabled || habitRunningSince(h.id) != null)
    .sort((a, b) => {
      const ra = habitRunningSince(a.id) != null ? 0 : 1;
      const rb = habitRunningSince(b.id) != null ? 0 : 1;
      return ra !== rb ? ra - rb : a.nextRunAt - b.nextRunAt;
    });

  const formatWhen = (habit: (typeof habits)[number]) => {
    const runningSince = habitRunningSince(habit.id);
    if (runningSince != null) {
      return `Running · ${formatRelative(now - runningSince)}`;
    }
    const diff = Math.max(0, habit.nextRunAt - now);
    const rel = formatRelative(diff);
    return rel === "now" ? "Soon" : `in ${rel}`;
  };

  const documents = (session ? artifactCards(session.blocks) : []).map((card) => ({
    id: card.id,
    title: card.title,
    kind: card.kind,
    summary: card.summary ?? "",
    updatedAt: session
      ? ([...session.blocks]
          .reverse()
          .find((b) => b.artifactCards?.some((c) => c.id === card.id))?.startedAt ?? 0)
      : 0,
  }));

  return {
    status: statusText,
    state: current.status,
    contributions: {
      total: 0,
      streak: 0,
      levels: new Array<number>(26 * 7).fill(0),
    },
    today: {
      merged: 0,
      additions: 0,
      deletions: 0,
      sessions: session ? 1 : 0,
      habitsRan: habitsRanToday,
      habitsTotal: habitsTotalToday,
    },
    upNext: upcoming.slice(0, 3).map((habit) => ({
      id: habit.id,
      name: habit.name,
      schedule: habitScheduleLabel(habit.schedule),
      when: formatWhen(habit),
      running: habitRunningSince(habit.id) != null,
    })),
    habits: habits.map((habit) => ({
      id: habit.id,
      name: habit.name,
      instructions: habit.instructions,
      schedule: habitScheduleLabel(habit.schedule),
      enabled: habit.enabled,
      when: formatWhen(habit),
      running: habitRunningSince(habit.id) != null,
      lastRunAt: habit.lastRunAt ?? null,
      lastOutcome: habit.lastOutcome ?? null,
      lastError: habit.lastError ?? null,
      runs: habit.runs ?? [],
    })),
    documents,
    colors: [...PULSE_AGENT_COLORS],
    mascots: PROJECT_MASCOTS.map((m) => m.name),
  };
}

export function handleMobilePulseAgentCreate() {
  const pulseAgent = createPulseAgent();
  // The phone sends and reads the legacy `monoId`; keep it alongside the
  // internal `pulseAgentId` for one release.
  return { monoId: pulseAgent.id, pulseAgentId: pulseAgent.id };
}

export function handleMobilePulseAgentUpdate(params: Record<string, unknown>) {
  const pulseAgentId = String(params.monoId ?? params.pulseAgentId ?? "");
  const pulseAgent = findPulseAgent(pulseAgentId);
  if (!pulseAgent) throw new Error("Pulse is no longer available");
  if (typeof params.addProject === "string" && params.addProject) {
    const path = knownProjectPath(params.addProject);
    if (!path) throw new Error("Project is no longer available");
    addPulseAgentProject(pulseAgentId, path);
  }
  if (typeof params.removeProject === "string" && params.removeProject) {
    const targetId = params.removeProject;
    for (const project of pulseAgent.projects) {
      if (mobileProjectId(project) === targetId) {
        removePulseAgentProject(pulseAgentId, project);
      }
    }
  }
  const hasName = typeof params.name === "string";
  const hasMascot = typeof params.mascot === "string";
  const hasColor = typeof params.color === "string";
  if (hasName || hasMascot || hasColor) {
    updatePulseAgent(pulseAgentId, (current) => ({
      ...current,
      ...(hasName ? { name: (params.name as string).trim().slice(0, 80) } : {}),
      ...(hasMascot ? { mascot: params.mascot as string } : {}),
      ...(hasColor ? { color: params.color as string } : {}),
    }));
  }
  const updated = findPulseAgent(pulseAgentId);
  return {
    monoId: pulseAgentId,
    pulseAgentId,
    ...(updated ? pulseAgentLook(updated) : {}),
  };
}

export async function handleMobilePulseAgentFile(params: Record<string, unknown>) {
  const pulseAgentId = String(params.monoId ?? params.pulseAgentId ?? "");
  if (!findPulseAgent(pulseAgentId)) throw new Error("Pulse is no longer available");
  const file = parsePulseAgentFile(params.file);
  const files = await loadPulseAgentFiles(pulseAgentId);
  return file === "soul"
    ? { text: files.soul, hash: files.soulHash }
    : { text: files.memory, hash: files.memoryHash };
}

export async function handleMobilePulseAgentSaveFile(params: Record<string, unknown>) {
  const pulseAgentId = String(params.monoId ?? params.pulseAgentId ?? "");
  if (!findPulseAgent(pulseAgentId)) throw new Error("Pulse is no longer available");
  const file = parsePulseAgentFile(params.file);
  const text = typeof params.text === "string" ? params.text : "";
  const expectedHash =
    typeof params.expectedHash === "string" ? params.expectedHash : undefined;
  const hash = await savePulseAgentFile(pulseAgentId, file, text, expectedHash);
  return { hash };
}

export async function handleMobilePulseAgentDocument(params: Record<string, unknown>) {
  const id = String(params.documentId ?? "");
  if (!id) throw new Error("Document is no longer available");
  const doc = await getArtifact(id);
  if (!doc) throw new Error("Document is no longer available");
  return {
    title: doc.title,
    kind: doc.kind,
    body: doc.body,
  };
}
