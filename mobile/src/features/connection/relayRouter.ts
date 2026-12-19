import { createRelaySession } from "./relayTransport";
import type { RelayConfig, RelayConnectionState, RelaySession } from "./relayCore";

export type ActiveTransport = "none" | "quic" | "relay";

type TransportSnapshot = {
  transport: ActiveTransport;
  relayState: RelayConnectionState;
  relayPeers: number;
};

const sessions = new Map<string, RelaySession>();
const relayWatches = new Map<number, { session: RelaySession; remoteId: number }>();
let nextRelayWatchHandle = 1_000_000;

let snapshot: TransportSnapshot = {
  transport: "none",
  relayState: "idle",
  relayPeers: 0,
};

const listeners = new Set<(snap: TransportSnapshot) => void>();

function emitSnapshot(partial: Partial<TransportSnapshot>): void {
  snapshot = { ...snapshot, ...partial };
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export function getTransportSnapshot(): TransportSnapshot {
  return snapshot;
}

export function setActiveTransport(transport: ActiveTransport): void {
  if (snapshot.transport === transport) return;
  emitSnapshot({ transport });
}

export function subscribeTransport(listener: (snap: TransportSnapshot) => void): () => void {
  listeners.add(listener);
  listener(snapshot);
  return () => {
    listeners.delete(listener);
  };
}

function sessionKey(config: RelayConfig, deviceId: string): string {
  return `${config.url}|${config.room}|${deviceId}`;
}

export function getOrCreateRelaySession(config: RelayConfig, deviceId: string): RelaySession {
  const key = sessionKey(config, deviceId);
  const existing = sessions.get(key);
  if (existing) return existing;

  for (const [oldKey, oldSession] of sessions) {
    oldSession.close();
    sessions.delete(oldKey);
  }

  const session = createRelaySession(config, deviceId);
  session.subscribeState((relayState, relayPeers) => {
    emitSnapshot({ relayState, relayPeers });
  });
  sessions.set(key, session);
  return session;
}

export function closeAllRelaySessions(): void {
  for (const [id, entry] of relayWatches) {
    void entry.session.closeWatch(entry.remoteId);
    relayWatches.delete(id);
  }
  for (const [key, session] of sessions) {
    session.close();
    sessions.delete(key);
  }
  emitSnapshot({ transport: "none", relayState: "idle", relayPeers: 0 });
}

export function isRelayWatchHandle(watchId: number): boolean {
  return relayWatches.has(watchId);
}

export async function openRelayWatch(
  config: RelayConfig,
  deviceId: string,
  method: string,
  params: { conversationId?: string; [key: string]: unknown },
): Promise<number> {
  const session = getOrCreateRelaySession(config, deviceId);
  const remoteId = await session.openWatch(method, params);
  const handle = nextRelayWatchHandle++;
  relayWatches.set(handle, { session, remoteId });
  emitSnapshot({ transport: "relay" });
  return handle;
}

export async function nextRelayUpdates<T>(watchId: number, timeoutMs: number): Promise<T[]> {
  const entry = relayWatches.get(watchId);
  if (!entry) return [];
  return entry.session.nextUpdates<T>(entry.remoteId, timeoutMs);
}

export async function closeRelayWatch(watchId: number): Promise<void> {
  const entry = relayWatches.get(watchId);
  if (!entry) return;
  relayWatches.delete(watchId);
  await entry.session.closeWatch(entry.remoteId);
}
