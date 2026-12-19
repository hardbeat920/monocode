import { Platform } from "react-native";
import { parseInvitation, type RelayInvitationEndpoint } from "./invitation";
import type { RelayConfig } from "./relayCore";
import {
  closeRelayWatch,
  getOrCreateRelaySession,
  isRelayWatchHandle,
  nextRelayUpdates,
  openRelayWatch,
  setActiveTransport,
} from "./relayRouter";

export const hasNativeTranscript = false;
export const hasTypingPosture = false;

export type Identity = { certificate: string; privateKey: string };
export type Address = { host: string; port: number };
export type Desktop = {
  name: string;
  fingerprint: string;
  addresses: Address[];
  deviceId: string;
  relay?: RelayConfig | RelayInvitationEndpoint;
};
export type Pairing = { desktop: Desktop; identity: Identity };

export async function nativeCall<T>(input: { operation?: string }): Promise<T> {
  if (input.operation === "identity") {
    const idHex =
      typeof globalThis !== "undefined" && globalThis.crypto?.randomUUID
        ? globalThis.crypto.randomUUID().replace(/-/g, "")
        : `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
    return {
      certificate: `web-${idHex}`,
      privateKey: `web-${idHex}`,
    } as T;
  }
  throw new Error(
    `Operation "${input.operation ?? "unknown"}" requires E2EE Relay in browser mode (${Platform.OS}).`,
  );
}

export function canUseLan(_pairing: Pairing): boolean {
  return false;
}

function requireRelay(pairing: Pairing): RelayConfig {
  const relay = pairing.desktop.relay;
  if (!relay || !relay.url || !relay.room || !relay.secret) {
    throw new Error(
      "This pairing has no Relay configuration. Enable E2EE Relay on desktop to connect from a browser.",
    );
  }
  return relay;
}

export async function request<T>(
  pairing: Pairing,
  method: string,
  params: object = {},
  id = makeCommandId(),
): Promise<T> {
  const relay = requireRelay(pairing);
  const session = getOrCreateRelaySession(relay, pairing.desktop.deviceId || "web-companion");
  setActiveTransport("relay");
  return session.request<T>(method, params, id);
}

export async function openWatch(
  pairing: Pairing,
  method: string,
  params: { conversationId?: string; [key: string]: unknown },
): Promise<number> {
  const relay = requireRelay(pairing);
  return openRelayWatch(relay, pairing.desktop.deviceId || "web-companion", method, params);
}

export async function nextUpdates<T>(watchId: number, timeoutMs: number): Promise<T[]> {
  if (isRelayWatchHandle(watchId)) {
    return nextRelayUpdates<T>(watchId, timeoutMs);
  }
  return [];
}

export function closeWatch(watchId: number) {
  if (isRelayWatchHandle(watchId)) {
    return closeRelayWatch(watchId).catch(() => {});
  }
  return Promise.resolve();
}

export function makeCommandId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export { parseInvitation };

export function hideScrollEdgeEffects(_testID: string) {
  // Web relies on CSS scrollbars and safe area styling.
}
