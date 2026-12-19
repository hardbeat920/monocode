import { useEffect, useSyncExternalStore } from "react";

import { useConnection } from "@/features/connection/ConnectionProvider";
import {
  useDefaultModel,
  useDefaultRuntimeMode,
} from "@/features/settings/defaultModel";
import type { Harness, Project } from "@/features/workspace/types";
import { useWorkspace } from "@/features/workspace/WorkspaceProvider";

import { showAlert } from "@/ui/alert";
import { DEFAULT_ACCESS } from "./access";
import type { ModelPick, RuntimeMode } from "./types";

/** What the model picker set for a session, or for a new one in a project. */
type Picked = {
  model: { pick: ModelPick; name: string } | null;
  access: RuntimeMode | null;
  accounts: Partial<Record<Harness, string>>;
};

const NOTHING: Picked = { model: null, access: null, accounts: {} };

const choiceScope = (
  desktop: string | undefined,
  projectId: string | undefined,
  sessionId?: string,
) => `${desktop}\n${projectId}\n${sessionId ?? ""}`;

// Held here rather than by the screen, so the picker, a route of its own over
// it, sets what the screen shows. Keyed by project and session.
const picks = new Map<string, Picked>();
const acknowledged = new Map<string, Picked>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const set = (scope: string, next: Partial<Picked>) => {
  picks.set(scope, { ...(picks.get(scope) ?? NOTHING), ...next });
  listeners.forEach((listener) => listener());
};

type ConfigureFn = (
  sessionId: string,
  patch: Partial<ModelPick> & { runtimeMode?: RuntimeMode },
) => Promise<void>;

type SessionSyncState = {
  scope: string;
  timer: ReturnType<typeof setTimeout> | null;
  pendingPatch: (Partial<ModelPick> & { runtimeMode?: RuntimeMode }) | null;
  configure: ConfigureFn | null;
  inFlight: Promise<boolean>;
  generation: number;
  lastError: Error | null;
};

const syncBySession = new Map<string, SessionSyncState>();

function getSyncState(sessionId: string, scope: string): SessionSyncState {
  const existing = syncBySession.get(sessionId);
  if (existing && existing.scope === scope) return existing;
  if (existing?.timer) clearTimeout(existing.timer);
  const state: SessionSyncState = {
    scope,
    timer: null,
    pendingPatch: null,
    configure: null,
    inFlight: Promise.resolve(true),
    generation: 0,
    lastError: null,
  };
  syncBySession.set(sessionId, state);
  return state;
}

const failed = (reason: unknown) =>
  showAlert(
    "Could not change the session",
    reason instanceof Error ? reason.message : String(reason),
  );

function dispatchPending(sessionId: string, state: SessionSyncState): Promise<boolean> {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  const patch = state.pendingPatch;
  const configure = state.configure;
  if (!patch || !configure) return state.inFlight;
  state.pendingPatch = null;
  const gen = state.generation;
  const run = state.inFlight.then(async () => {
    try {
      await configure(sessionId, patch);
      if (state.generation === gen) {
        const current = picks.get(state.scope);
        if (current) acknowledged.set(state.scope, current);
        state.lastError = null;
      }
      return true;
    } catch (reason) {
      // Ignore failures from superseded edits; only roll back the latest choice.
      if (state.generation === gen) {
        const prev = acknowledged.get(state.scope);
        if (prev) picks.set(state.scope, prev);
        else picks.delete(state.scope);
        listeners.forEach((listener) => listener());
        state.lastError =
          reason instanceof Error ? reason : new Error(String(reason));
        failed(reason);
        return false;
      }
      return true;
    }
  });
  state.inFlight = run;
  return run;
}

/**
 * Flush any debounced or in-flight model/access changes for `sessionId` before
 * sending a message. Returns `false` if the latest configuration failed.
 */
export async function flushSessionChoice(sessionId: string): Promise<boolean> {
  const state = syncBySession.get(sessionId);
  if (!state) return true;
  if (state.timer || state.pendingPatch) {
    return dispatchPending(sessionId, state);
  }
  return state.inFlight;
}

/**
 * What a session, or a new one in the project, runs with: the picker's
 * choice, else the session's own, or for a new one this phone's defaults and
 * then the desktop's. Picks for a session go to the desktop as they're made.
 */
export function useSessionChoice(
  project: Project | undefined,
  sessionId: string | undefined,
) {
  const { sessions, configureSession } = useWorkspace();
  const desktop = useConnection().pairing?.desktop.fingerprint;
  const defaultModel = useDefaultModel();
  const defaultAccess = useDefaultRuntimeMode();
  const session = sessionId
    ? sessions.find((entry) => entry.id === sessionId)
    : undefined;
  const scope = choiceScope(desktop, project?.id, sessionId);
  const picked = useSyncExternalStore(
    subscribe,
    () => picks.get(scope) ?? NOTHING,
  );

  // A new session starts on the phone's default model, if Providers set one.
  const chosen = picked.model ?? (sessionId ? null : defaultModel);
  const access =
    picked.access ??
    (sessionId
      ? session?.runtimeMode
      : (defaultAccess ?? project?.defaultRuntimeMode)) ??
    DEFAULT_ACCESS;

  const scheduleConfigure = (
    patch: Partial<ModelPick> & { runtimeMode?: RuntimeMode },
    debounceMs: number,
  ) => {
    if (!sessionId) return;
    const state = getSyncState(sessionId, scope);
    state.generation += 1;
    state.configure = configureSession;
    state.pendingPatch = { ...(state.pendingPatch ?? {}), ...patch };
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    if (debounceMs > 0) {
      state.timer = setTimeout(() => {
        state.timer = null;
        void dispatchPending(sessionId, state);
      }, debounceMs);
    } else {
      void dispatchPending(sessionId, state);
    }
  };

  const pickModel = (pick: ModelPick, name: string) => {
    set(scope, { model: { pick, name } });
    if (!sessionId) return;
    scheduleConfigure(pick, 400);
  };
  const pickAccess = (mode: RuntimeMode) => {
    set(scope, { access: mode });
    if (sessionId) scheduleConfigure({ runtimeMode: mode }, 0);
  };
  const pickAccount = (pick: ModelPick, name: string, accountId: string) => {
    // Account-owned provider threads stay with their original chat. For project
    // sessions prepare a new draft with the same model and permissions; for
    // Pulses (no project) update the active scope directly.
    const target = sessionId && project ? choiceScope(desktop, project.id) : scope;
    set(target, {
      model: {
        pick: {
          harness: pick.harness,
          model: pick.model,
          modelSettings: pick.modelSettings,
        },
        name,
      },
      ...(sessionId ? { access } : {}),
      accounts: {
        ...(picks.get(target)?.accounts ?? {}),
        [pick.harness]: accountId,
      },
    });
  };

  return {
    session,
    chosen,
    access,
    accounts: picked.accounts,
    /** A new session's mode: picked or the phone's default, else the desktop's at send time. */
    startAccess: picked.access ?? defaultAccess,
    pickModel,
    pickAccess,
    pickAccount,
  };
}

/**
 * Forgets the picks for a session, or a new one in the project, once its
 * screen goes, so it opens again with nothing picked.
 */
export function useForgetChoiceOnLeave(
  projectId: string,
  sessionId: string | undefined,
) {
  const desktop = useConnection().pairing?.desktop.fingerprint;
  const scope = choiceScope(desktop, projectId, sessionId);
  useEffect(
    () => () => {
      picks.delete(scope);
      acknowledged.delete(scope);
      if (sessionId) {
        const state = syncBySession.get(sessionId);
        if (state && state.scope === scope) {
          if (state.timer || state.pendingPatch) {
            void dispatchPending(sessionId, state);
          }
          syncBySession.delete(sessionId);
        }
      }
    },
    [scope, sessionId],
  );
}
