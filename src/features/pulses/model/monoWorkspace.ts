import { newSession, type Session } from "../../sessions/model/session";
import {
  closeLeaf,
  leafIds,
  newTab,
  type WorkspaceTab,
} from "../../workspace/model/layout";
import { workspaceTabCwd } from "../../workspace/model/workspaceTabGroups";
import { sameProjectPath } from "../../projects/model/recents";
import {
  findPulseAgent,
  isPulseAgentSession,
  pulseAgentForSession,
  savePulseAgentSessionId,
} from "./mono";
import { forgetAgentContext } from "./monoFiles";
import { forgetPulseAgentRotation } from "./monoRotation";

const openingPulseAgents = new Map<string, Promise<Session | undefined>>();

/**
 * Load the Mono's conversation without opening or replacing a workspace tab.
 * A new one starts with Auto permissions in the home folder: no single
 * project is its own.
 */
export function ensurePulseAgentSession(
  pulseAgentId: string,
  host: {
    home(): Promise<string>;
    load(id: string): Promise<Session | null | undefined>;
    create(cwd: string): Session;
    add(session: Session): void;
  },
): Promise<Session | undefined> {
  const pending = openingPulseAgents.get(pulseAgentId);
  if (pending) return pending;
  const opening = loadPulseAgentSession(pulseAgentId, host).finally(() => {
    if (openingPulseAgents.get(pulseAgentId) === opening) openingPulseAgents.delete(pulseAgentId);
  });
  openingPulseAgents.set(pulseAgentId, opening);
  return opening;
}

async function loadPulseAgentSession(
  pulseAgentId: string,
  host: Parameters<typeof ensurePulseAgentSession>[1],
): Promise<Session | undefined> {
  const pulseAgent = findPulseAgent(pulseAgentId);
  if (!pulseAgent) return undefined;
  if (pulseAgent.sessionId) {
    const existing = await host.load(pulseAgent.sessionId);
    if (existing) return existing;
  }
  const home = await host.home();
  // Removed while the home folder was looked up.
  if (!findPulseAgent(pulseAgentId)) return undefined;
  const session: Session = { ...host.create(home), runtimeMode: "auto" };
  savePulseAgentSessionId(pulseAgentId, session.id);
  host.add(session);
  return session;
}

/** Reset only the Mono's chat, keeping its identity, habits and memory. */
export async function resetPulseAgentSession(
  current: Session,
  host: {
    stop(id: string): Promise<Session | undefined>;
    remove(session: Session): Promise<void>;
    replace(session: Session): void;
  },
): Promise<Session> {
  const pulseAgentId = pulseAgentForSession(current.id)?.id;
  const stopped = (await host.stop(current.id)) ?? current;
  const fresh = newSession(
    stopped.harness,
    stopped.cwd,
    stopped.model,
    stopped.runtimeMode,
    stopped.modelSettings,
  );
  // A failed deletion must leave the original conversation selected.
  await host.remove(stopped);
  forgetAgentContext(current.id);
  forgetPulseAgentRotation(current.id);
  if (pulseAgentId) savePulseAgentSessionId(pulseAgentId, fresh.id);
  host.replace(fresh);
  return fresh;
}

/** Migrate the earlier agent tabs into a separate view, keeping ordinary panes. */
export function detachPulseAgentTabs(
  tabs: WorkspaceTab[],
  sessions: Session[],
  activeTabId: string,
  fallbackCwd: string,
  createSession: (cwd: string) => Session,
) {
  let changed = false;
  const removedProjects = new Set<string>();
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const agentViewId =
    activeTab && isPulseAgentSession(activeTab.focusedId)
      ? activeTab.focusedId
      : undefined;
  const regularTabs: WorkspaceTab[] = [];
  for (const tab of tabs) {
    const agentIds = leafIds(tab.layout).filter(isPulseAgentSession);
    if (agentIds.length === 0) {
      regularTabs.push(tab);
      continue;
    }
    changed = true;
    const cwd = workspaceTabCwd(tab, sessions) ?? fallbackCwd;
    let remaining: WorkspaceTab | null = tab;
    for (const id of agentIds) {
      if (remaining) remaining = closeLeaf(remaining, id);
    }
    if (remaining) regularTabs.push(remaining);
    else removedProjects.add(cwd);
  }
  if (!changed) return undefined;

  const addedSessions: Session[] = [];
  for (const cwd of removedProjects) {
    if (
      regularTabs.some((tab) => {
        const project = workspaceTabCwd(tab, sessions);
        return project && sameProjectPath(project, cwd);
      })
    )
      continue;
    const session = createSession(cwd);
    addedSessions.push(session);
    regularTabs.push(newTab(session.id));
  }
  const activeCwd = activeTab
    ? (workspaceTabCwd(activeTab, sessions) ?? fallbackCwd)
    : fallbackCwd;
  const allSessions = [...sessions, ...addedSessions];
  const nextActive =
    regularTabs.find((tab) => tab.id === activeTabId) ??
    regularTabs.find((tab) => {
      const cwd = workspaceTabCwd(tab, allSessions);
      return cwd && sameProjectPath(cwd, activeCwd);
    }) ??
    regularTabs[0];
  return {
    tabs: regularTabs,
    addedSessions,
    activeTabId: nextActive.id,
    agentViewId,
  };
}
