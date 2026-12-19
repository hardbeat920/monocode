import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

export const PANE_HIBERNATE_IDLE_MS = 60_000;

export type EditorSnapshot = {
  scrollTop: number;
  anchor: number;
  head: number;
};

export type HibernationCandidate = {
  id: string;
  active: boolean;
  eligible: boolean;
};

export interface HibernationTracker {
  reconcile: (candidates: readonly HibernationCandidate[]) => void;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ReadonlySet<string>;
  dispose: () => void;
}

/**
 * Tracks idle hidden pane tabs and transitions eligible tabs into hibernation
 * after `idleMs`. Active or ineligible (e.g. dirty) tabs wake immediately.
 */
export function createHibernationTracker(
  idleMs = PANE_HIBERNATE_IDLE_MS,
): HibernationTracker {
  const hibernated = new Set<string>();
  let snapshot: ReadonlySet<string> = new Set();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  let disposed = false;

  const emit = () => {
    snapshot = new Set(hibernated);
    for (const listener of listeners) listener();
  };

  const cancelTimer = (id: string) => {
    const timer = timers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(id);
    }
  };

  const reconcile = (candidates: readonly HibernationCandidate[]) => {
    if (disposed) return;
    const seen = new Set<string>();
    let changed = false;

    for (const { id, active, eligible } of candidates) {
      seen.add(id);
      if (active || !eligible) {
        cancelTimer(id);
        if (hibernated.delete(id)) changed = true;
        continue;
      }
      if (hibernated.has(id) || timers.has(id)) continue;
      if (idleMs <= 0) {
        hibernated.add(id);
        changed = true;
        continue;
      }
      const timer = setTimeout(() => {
        timers.delete(id);
        if (disposed) return;
        if (!hibernated.has(id)) {
          hibernated.add(id);
          emit();
        }
      }, idleMs);
      timers.set(id, timer);
    }

    for (const id of [...timers.keys()]) {
      if (!seen.has(id)) cancelTimer(id);
    }
    for (const id of [...hibernated]) {
      if (!seen.has(id)) {
        hibernated.delete(id);
        changed = true;
      }
    }

    if (changed) emit();
  };

  const dispose = () => {
    disposed = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    hibernated.clear();
    listeners.clear();
  };

  return {
    reconcile,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      return snapshot;
    },
    dispose,
  };
}

/** React hook returning the set of currently hibernated tab ids inside a pane. */
export function useHibernatedIds(
  candidates: readonly HibernationCandidate[],
  idleMs = PANE_HIBERNATE_IDLE_MS,
): ReadonlySet<string> {
  const trackerRef = useRef<{ idleMs: number; tracker: HibernationTracker } | null>(
    null,
  );
  if (!trackerRef.current || trackerRef.current.idleMs !== idleMs) {
    trackerRef.current?.tracker.dispose();
    trackerRef.current = {
      idleMs,
      tracker: createHibernationTracker(idleMs),
    };
  }
  const tracker = trackerRef.current.tracker;

  const subscribe = useMemo(
    () => tracker.subscribe,
    [tracker],
  );
  const getSnapshot = useMemo(
    () => tracker.getSnapshot,
    [tracker],
  );
  const hibernated = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    tracker.reconcile(candidates);
  }, [tracker, candidates]);

  useEffect(() => () => tracker.dispose(), [tracker]);

  return hibernated;
}
