import { useEffect, useSyncExternalStore } from "react";

let occlusionCount = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

export function beginNativeOverlayOcclusion(): () => void {
  occlusionCount += 1;
  if (occlusionCount === 1) notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    occlusionCount = Math.max(0, occlusionCount - 1);
    if (occlusionCount === 0) notify();
  };
}

export function isNativeOverlayOccluded(): boolean {
  return occlusionCount > 0;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useNativeOverlayOccluded(): boolean {
  return useSyncExternalStore(
    subscribe,
    isNativeOverlayOccluded,
    () => false,
  );
}

export function useReportNativeOverlayOcclusion(active = true): void {
  useEffect(() => {
    if (!active) return undefined;
    return beginNativeOverlayOcclusion();
  }, [active]);
}
