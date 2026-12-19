import { useSyncExternalStore } from "react";

export type WhisperBridgeState = {
  configured: boolean;
  preferred: boolean;
  command: (<T>(method: string, params?: object, id?: string) => Promise<T>) | null;
};

let current: WhisperBridgeState = {
  configured: false,
  preferred: false,
  command: null,
};

const listeners = new Set<() => void>();

export function publishWhisperBridge(next: WhisperBridgeState) {
  if (
    current.configured === next.configured &&
    current.preferred === next.preferred &&
    current.command === next.command
  ) {
    return;
  }
  current = next;
  for (const listener of listeners) listener();
}

export function useWhisperBridge(): WhisperBridgeState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => current,
  );
}
