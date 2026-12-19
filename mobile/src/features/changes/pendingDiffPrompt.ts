import { useEffect, useState } from "react";

const queued = new Map<string, string>();
const listeners = new Set<(targetKey: string) => void>();

export function diffPromptTargetKey(
  projectId: string,
  sessionId?: string,
): string {
  return sessionId ? `session:${sessionId}` : `project:${projectId}`;
}

export function queueDiffPrompt(targetKey: string, snippet: string) {
  const existing = queued.get(targetKey);
  queued.set(
    targetKey,
    existing ? `${existing.trimEnd()}\n\n${snippet}` : snippet,
  );
  for (const listener of listeners) listener(targetKey);
}

export function takeDiffPrompt(targetKey: string): string | null {
  const next = queued.get(targetKey) ?? null;
  if (next !== null) queued.delete(targetKey);
  return next;
}

export function useQueuedDiffPrompt(
  targetKey: string | undefined,
  onPrompt: (snippet: string) => void,
) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!targetKey) return;
    const listener = (changedKey: string) => {
      if (changedKey === targetKey) setTick((count) => count + 1);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [targetKey]);

  useEffect(() => {
    if (!targetKey) return;
    const next = takeDiffPrompt(targetKey);
    if (next) onPrompt(next);
  }, [targetKey, tick, onPrompt]);
}
