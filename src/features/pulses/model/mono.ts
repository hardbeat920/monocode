import { projectKey, projectName } from "../../../shared/lib/paths";
import { readMigratedStorage } from "../../../shared/lib/storageMigration";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupLabels,
  loadTabGroupMascots,
  resolveTabGroupColor,
  resolveTabGroupLabel,
  resolveTabGroupMascot,
  TAB_GROUP_COLORS,
} from "../../workspace/model/tabGroups";
import {
  firstPendingQuestion,
  hasPendingApproval,
  type Block,
  type Session,
} from "../../sessions/model/session";
import {
  PROJECT_MASCOTS,
  projectMascot,
} from "../../projects/model/projectMascots";
import { removePulseAgentBackground } from "./monoBackground";

/** The project palette's colors, plus indigo for a Mono's ninth preset. */
export const PULSE_AGENT_COLORS = [
  ...TAB_GROUP_COLORS.slice(1),
  "hsl(245 75% 65%)",
] as const;

/**
 * A Mono is a long-lived agent of its own: a name, a mascot and a color, one
 * conversation, and the projects it works on. It is not tied to any one of
 * them; it lives on the rail beside the projects and can be given more.
 */
export type PulseAgent = {
  id: string;
  /** Its conversation; absent until it is first opened. */
  sessionId?: string;
  /** Replaces the mascot's own name. */
  name?: string;
  mascot: string;
  color: string;
  /** Project folders it works on, in the order they were added. */
  projects: string[];
  /** New sessions stay out of the project sidebar unless turned on. */
  showStartedSessionsInSidebar?: boolean;
  /** Files the sessions it starts into a sidebar folder named after it. */
  useSidebarFolders?: boolean;
  /** Superseded by SOUL.md; only read once, to seed it. */
  instructions?: string;
  /**
   * From when each project had its own Mono: the project whose agent folder
   * it inherits. The folder moves under its id the first time it is read.
   */
  legacyProject?: string;
};

const ROSTER_KEY = "pulsecode:pulse-roster";
const LEGACY_ROSTER_KEY = "monocode:mono-roster";
const PULSE_AGENTS_CHANGED = "pulsecode:pulses-changed";
export const HANDED_KEY = "pulsecode:pulse-handed";
const LEGACY_HANDED_KEY = "monocode:mono-handed";

/** Storage from when each project had one Mono, keyed by project. */
const LEGACY_AGENTS_KEY = "monocode:monos";
const LEGACY_PROFILES_KEY = "monocode:mono-profiles";
/** And from before Monos had their name. */
const LEGACY_KEYS: [string, string][] = [
  ["monocode:project-agents", LEGACY_AGENTS_KEY],
  ["monocode:project-agent-profiles", LEGACY_PROFILES_KEY],
  ["monocode:project-agent-handed", HANDED_KEY],
];

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

let migrated = false;

/**
 * Turns each project's Mono into one of its own that works on that project,
 * keeping its conversation, name and look. One never claimed is dropped.
 */
export function migrateLegacyPulseAgentStorage(): void {
  if (migrated) return;
  migrated = true;
  try {
    for (const [legacy, key] of LEGACY_KEYS) {
      const value = localStorage.getItem(legacy);
      if (value == null) continue;
      if (localStorage.getItem(key) == null) localStorage.setItem(key, value);
      localStorage.removeItem?.(legacy);
    }
    readMigratedStorage(ROSTER_KEY, LEGACY_ROSTER_KEY);
    readMigratedStorage(HANDED_KEY, LEGACY_HANDED_KEY);
    if (localStorage.getItem(ROSTER_KEY) != null) return;
    const agents = record(readJson(LEGACY_AGENTS_KEY));
    const profiles = record(readJson(LEGACY_PROFILES_KEY));
    const mascots = loadTabGroupMascots();
    const colors = loadTabGroupColors();
    const customColors = loadTabGroupCustomColors();
    const roster: PulseAgent[] = [];
    for (const project of new Set([
      ...Object.keys(agents),
      ...Object.keys(profiles),
    ])) {
      const sessionId = agents[project];
      const profile = record(profiles[project]);
      if (typeof sessionId !== "string" && profile.claim !== "claimed")
        continue;
      const seed = projectName(project);
      roster.push({
        id: newPulseAgentId(),
        ...(typeof sessionId === "string" ? { sessionId } : {}),
        ...(typeof profile.name === "string" && profile.name.trim()
          ? { name: profile.name }
          : {}),
        mascot: projectMascot(seed, resolveTabGroupMascot(project, mascots))
          .name,
        color: resolveTabGroupColor(project, colors, customColors, seed),
        projects: [project],
        ...(typeof profile.instructions === "string" &&
        profile.instructions.trim()
          ? { instructions: profile.instructions }
          : {}),
        legacyProject: project,
      });
    }
    localStorage.setItem(ROSTER_KEY, JSON.stringify(roster));
    localStorage.removeItem?.(LEGACY_AGENTS_KEY);
    localStorage.removeItem?.(LEGACY_PROFILES_KEY);
  } catch {
    // Storage unavailable: there is nothing to move either.
  }
}

function newPulseAgentId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function parsePulseAgent(value: unknown): PulseAgent | undefined {
  const entry = record(value);
  if (typeof entry.id !== "string" || !/^[A-Za-z0-9-]+$/.test(entry.id))
    return undefined;
  const text = (key: string) =>
    typeof entry[key] === "string" ? (entry[key] as string) : undefined;
  const sessionId = text("sessionId");
  const name = text("name");
  const instructions = text("instructions");
  const legacyProject = text("legacyProject");
  return {
    id: entry.id,
    ...(sessionId ? { sessionId } : {}),
    ...(name ? { name } : {}),
    mascot: text("mascot") ?? PROJECT_MASCOTS[0].name,
    color: text("color") ?? TAB_GROUP_COLORS[1],
    projects: Array.isArray(entry.projects)
      ? entry.projects.filter(
          (path): path is string => typeof path === "string" && !!path,
        )
      : [],
    ...(typeof entry.showStartedSessionsInSidebar === "boolean"
      ? { showStartedSessionsInSidebar: entry.showStartedSessionsInSidebar }
      : {}),
    ...(entry.useSidebarFolders === true ? { useSidebarFolders: true } : {}),
    ...(instructions ? { instructions } : {}),
    ...(legacyProject ? { legacyProject } : {}),
  };
}

/** Every Mono, in the order the rail shows them. */
export function listPulseAgents(): PulseAgent[] {
  migrateLegacyPulseAgentStorage();
  const parsed = readJson(ROSTER_KEY);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry) => parsePulseAgent(entry) ?? []);
}

function saveRoster(roster: readonly PulseAgent[]): void {
  try {
    localStorage.setItem(ROSTER_KEY, JSON.stringify(roster));
  } catch {
    return;
  }
  window.dispatchEvent(new CustomEvent(PULSE_AGENTS_CHANGED));
}

export function findPulseAgent(id: string): PulseAgent | undefined {
  return listPulseAgents().find((pulseAgent) => pulseAgent.id === id);
}

/** The Mono whose conversation this is. */
export function pulseAgentForSession(sessionId: string): PulseAgent | undefined {
  return listPulseAgents().find((pulseAgent) => pulseAgent.sessionId === sessionId);
}

export function isPulseAgentSession(sessionId: string): boolean {
  return !!pulseAgentForSession(sessionId);
}

/**
 * The mascot and color the next Mono gets: ones the others are not using yet,
 * where any are left.
 */
export function nextPulseAgentLook(
  roster: readonly Pick<PulseAgent, "mascot" | "color">[] = listPulseAgents(),
): { mascot: string; color: string } {
  const mascots = new Set(roster.map((pulseAgent) => pulseAgent.mascot));
  const colors = new Set(roster.map((pulseAgent) => pulseAgent.color));
  const palette = PULSE_AGENT_COLORS;
  return {
    mascot: (
      PROJECT_MASCOTS.find((mascot) => !mascots.has(mascot.name)) ??
      PROJECT_MASCOTS[roster.length % PROJECT_MASCOTS.length]
    ).name,
    color:
      palette.find((color) => !colors.has(color)) ??
      palette[roster.length % palette.length],
  };
}

/** A new Mono with the next look, starting with the projects given, if any. */
export function createPulseAgent(projects: readonly string[] = []): PulseAgent {
  const roster = listPulseAgents();
  const pulseAgent: PulseAgent = {
    id: newPulseAgentId(),
    ...nextPulseAgentLook(roster),
    projects: uniqueProjects(projects),
  };
  saveRoster([...roster, pulseAgent]);
  return pulseAgent;
}

const OPEN_PULSE_AGENT_KEY = "pulsecode:open-pulse-agent";
const LEGACY_OPEN_PULSE_AGENT_KEY = "monocode:open-mono";

/** The Mono whose conversation was open, so the next launch reopens it. */
export function loadOpenPulseAgent(): string | undefined {
  try {
    return (
      readMigratedStorage(OPEN_PULSE_AGENT_KEY, LEGACY_OPEN_PULSE_AGENT_KEY) ??
      undefined
    );
  } catch {
    return undefined;
  }
}

export function saveOpenPulseAgent(pulseAgentId: string | undefined): void {
  try {
    if (pulseAgentId) localStorage.setItem(OPEN_PULSE_AGENT_KEY, pulseAgentId);
    else {
      localStorage.removeItem(OPEN_PULSE_AGENT_KEY);
      // The boot migration copies this legacy pointer forward; clear it too so a
      // deliberate close is not undone on the next launch.
      localStorage.removeItem(LEGACY_OPEN_PULSE_AGENT_KEY);
    }
  } catch {
    // The next launch opens the workspace instead; harmless.
  }
}

function uniqueProjects(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  return paths.filter((path) => {
    const key = projectKey(path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function updatePulseAgent(
  id: string,
  change: (pulseAgent: PulseAgent) => PulseAgent,
): PulseAgent | undefined {
  const roster = listPulseAgents();
  const index = roster.findIndex((pulseAgent) => pulseAgent.id === id);
  if (index < 0) return undefined;
  const next = change(roster[index]);
  if (!next.name?.trim()) delete next.name;
  if (!next.instructions?.trim()) delete next.instructions;
  next.projects = uniqueProjects(next.projects);
  roster[index] = next;
  saveRoster(roster);
  return next;
}

/** Forgets the Mono and its background. Its folder of files stays on disk. */
export function removePulseAgent(id: string): void {
  removePulseAgentBackground(id);
  saveRoster(listPulseAgents().filter((pulseAgent) => pulseAgent.id !== id));
}

/**
 * Puts the given Monos in this order. Given only some, as a project's list
 * is, they swap among their own places and the rest stay where they are.
 */
export function reorderPulseAgents(ids: readonly string[]): void {
  const roster = listPulseAgents();
  const byId = new Map(roster.map((pulseAgent) => [pulseAgent.id, pulseAgent]));
  const ordered = ids.flatMap((id) => byId.get(id) ?? []);
  const moved = new Set(ordered.map((pulseAgent) => pulseAgent.id));
  let next = 0;
  saveRoster(
    roster.map((pulseAgent) => (moved.has(pulseAgent.id) ? ordered[next++]! : pulseAgent)),
  );
}

export function savePulseAgentSessionId(pulseAgentId: string, sessionId: string): void {
  updatePulseAgent(pulseAgentId, (pulseAgent) => ({ ...pulseAgent, sessionId }));
}

export function savePulseAgentName(pulseAgentId: string, name: string): void {
  updatePulseAgent(pulseAgentId, (pulseAgent) => ({ ...pulseAgent, name }));
}

export function savePulseAgentMascot(pulseAgentId: string, mascot: string): void {
  updatePulseAgent(pulseAgentId, (pulseAgent) => ({ ...pulseAgent, mascot }));
}

export function addPulseAgentProject(pulseAgentId: string, path: string): void {
  updatePulseAgent(pulseAgentId, (pulseAgent) => ({
    ...pulseAgent,
    projects: [...pulseAgent.projects, path],
  }));
}

export function removePulseAgentProject(pulseAgentId: string, path: string): void {
  const key = projectKey(path);
  updatePulseAgent(pulseAgentId, (pulseAgent) => ({
    ...pulseAgent,
    projects: pulseAgent.projects.filter((project) => projectKey(project) !== key),
  }));
}

/** Whether the Mono has been given this project. */
export function pulseAgentWorksOn(pulseAgent: Pick<PulseAgent, "projects">, path: string) {
  const key = projectKey(path);
  return pulseAgent.projects.some((project) => projectKey(project) === key);
}

export function subscribePulseAgents(onChange: () => void): () => void {
  window.addEventListener(PULSE_AGENTS_CHANGED, onChange);
  return () => window.removeEventListener(PULSE_AGENTS_CHANGED, onChange);
}

/**
 * Snapshot for `useSyncExternalStore`; stable while storage is unchanged.
 * Project labels are part of it, since a Mono's look names its projects.
 */
export function pulseAgentsSnapshot(): string {
  migrateLegacyPulseAgentStorage();
  try {
    return `${localStorage.getItem(ROSTER_KEY) ?? ""}|${JSON.stringify(
      loadTabGroupLabels(),
    )}`;
  } catch {
    return "";
  }
}

/** Mascots whose Pulse default name is shorter than the legacy mascot's. */
const PULSE_AGENT_NAME: Record<string, string> = { mushroom: "Shroom" };

/** The name a Pulse goes by until the user names it: "PulseCrab", "PulseShroom". */
export function defaultPulseAgentName(mascot: string): string {
  return `Pulse${PULSE_AGENT_NAME[mascot] ?? mascot.charAt(0).toUpperCase() + mascot.slice(1)}`;
}

/** One project a Mono works on, as the rail labels it. */
export type PulseAgentProject = { path: string; name: string };

export type PulseAgentLook = {
  /** The user's name for it, or its default: "MonoInvader", "MonoGhost". */
  name: string;
  mascot: string;
  color: string;
  projects: PulseAgentProject[];
};

/** How a Mono looks, and the projects it works on by their rail labels. */
export function pulseAgentLook(pulseAgent: PulseAgent): PulseAgentLook {
  const labels = loadTabGroupLabels();
  return {
    name: pulseAgent.name?.trim() || defaultPulseAgentName(pulseAgent.mascot),
    mascot: pulseAgent.mascot,
    color: pulseAgent.color,
    projects: pulseAgent.projects.map((path) => ({
      path,
      name: resolveTabGroupLabel(projectKey(path), labels, projectName(path)),
    })),
  };
}

/** Its projects as a phrase: "app", "app and site", "app, site and api". */
export function pulseAgentProjectsPhrase(projects: readonly PulseAgentProject[]): string {
  const names = projects.map((project) => project.name);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Plain one-line take on a step's title, for the Mono's status. */
function plainLine(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>)\s*/gm, "")
    .replace(/[`*_]/g, "")
    .replace(/^\s*[-\d.]+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** What the agent is doing right now, as the Monos roster shows it. */
export type PulseAgentStatus = "working" | "needs-you" | "idle";

export type PulseAgentState = {
  status: PulseAgentStatus;
  /** Short present-tense note while working or waiting. */
  activity?: string;
};

export const PULSE_AGENT_STATUS_LABEL: Record<PulseAgentStatus, string> = {
  working: "Working",
  "needs-you": "Needs you",
  idle: "Idle",
};

/** The agent's state, with the step it is on or the call it is waiting for. */
export function pulseAgentState(
  session: Pick<
    Session,
    "blocks" | "busy" | "pendingQuestions" | "worktreeRemoved" | "usageLimit"
  >,
): PulseAgentState {
  const { blocks } = session;
  const question = firstPendingQuestion(session);
  if (!session.worktreeRemoved && question) {
    return {
      status: "needs-you",
      activity: question.title?.trim() || question.questions[0]?.prompt.trim(),
    };
  }
  if (!session.worktreeRemoved && hasPendingApproval(blocks)) {
    const approval = latest(
      blocks,
      (block) => !!block.approval && !block.approval.decided,
    );
    return {
      status: "needs-you",
      activity: approval?.tool?.title
        ? `Approve ${plainLine(approval.tool.title)}`
        : "Waiting for approval",
    };
  }
  if (!session.worktreeRemoved && session.usageLimit) {
    return { status: "needs-you", activity: "Usage limit reached" };
  }
  if (!session.busy) return { status: "idle" };
  const last = blocks[blocks.length - 1];
  if (last?.role === "assistant" && !last.tool && last.streaming) {
    return { status: "working", activity: "Writing a reply" };
  }
  // Only a step from the current turn says what it is doing now.
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.role === "user") break;
    if (block.tool?.title) {
      return { status: "working", activity: plainLine(block.tool.title) };
    }
  }
  return { status: "working", activity: "Thinking" };
}

function latest(
  blocks: readonly Block[],
  match: (block: Block) => boolean,
): Block | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (match(blocks[i])) return blocks[i];
  }
  return undefined;
}
