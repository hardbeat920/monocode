import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";
import type { RelayConfig } from "./relayCore";
import {
  closeRelayWatch,
  getOrCreateRelaySession,
  isRelayWatchHandle,
  nextRelayUpdates,
  openRelayWatch,
  setActiveTransport,
} from "./relayRouter";

type NativeLink = {
  execute(input: string): Promise<string>;
  hideScrollEdgeEffects?(testID: string): Promise<boolean>;
  nativeTranscriptVersion?: number;
  typingPostureVersion?: number;
};
const module = requireOptionalNativeModule<NativeLink>("MonocodeLink");
// Older development builds and Android retain the existing transcript.
export const hasNativeTranscript =
  Platform.OS === "ios" && module?.nativeTranscriptVersion === 1;

export const hasTypingPosture =
  Platform.OS === "ios" && module?.typingPostureVersion === 1;

export type Identity = { certificate: string; privateKey: string };
export type Address = { host: string; port: number };
export type Desktop = {
  name: string;
  fingerprint: string;
  addresses: Address[];
  deviceId: string;
  relay?: RelayConfig;
};
export type Pairing = { desktop: Desktop; identity: Identity };

export async function nativeCall<T>(input: object): Promise<T> {
  if (!module)
    throw new Error("Rebuild the mobile app to enable desktop connections.");
  const response = JSON.parse(await module.execute(JSON.stringify(input)));
  if (!response.ok)
    throw new Error(response.error ?? "Desktop connection failed");
  return response.result as T;
}

function hasLanRoute(pairing: Pairing): boolean {
  return (
    Boolean(module) &&
    pairing.desktop.addresses.length > 0 &&
    Boolean(pairing.desktop.fingerprint) &&
    !pairing.desktop.fingerprint.startsWith("relay:") &&
    Boolean(pairing.identity?.certificate) &&
    Boolean(pairing.identity?.privateKey)
  );
}

export function canUseLan(pairing: Pairing): boolean {
  return hasLanRoute(pairing);
}

function hasRelayRoute(pairing: Pairing): pairing is Pairing & { desktop: Desktop & { relay: RelayConfig } } {
  return Boolean(
    pairing.desktop.relay?.url && pairing.desktop.relay?.room && pairing.desktop.relay?.secret,
  );
}

export async function request<T>(
  pairing: Pairing,
  method: string,
  params: object = {},
  id = makeCommandId(),
): Promise<T> {
  if (hasLanRoute(pairing)) {
    try {
      const result = await nativeCall<T>({
        operation: "exchange",
        identity: pairing.identity,
        pin: pairing.desktop.fingerprint,
        addresses: pairing.desktop.addresses,
        request: { version: 1, id, method, params },
      });
      setActiveTransport("quic");
      return result;
    } catch (quicErr) {
      if (!hasRelayRoute(pairing)) throw quicErr;
    }
  }
  if (hasRelayRoute(pairing)) {
    const session = getOrCreateRelaySession(
      pairing.desktop.relay,
      pairing.desktop.deviceId || "mobile-companion",
    );
    setActiveTransport("relay");
    return session.request<T>(method, params, id);
  }
  throw new Error("No reachable LAN or E2EE Relay route for this desktop.");
}
/**
 * Opens a watch: the desktop keeps the request's stream open and writes each
 * change to it. Pull them with `nextUpdates`; `closeWatch` stops it.
 */
export async function openWatch(
  pairing: Pairing,
  method: string,
  params: { conversationId?: string; [key: string]: unknown },
): Promise<number> {
  if (hasLanRoute(pairing)) {
    try {
      const { watchId } = await nativeCall<{ watchId: number }>({
        operation: "watch",
        identity: pairing.identity,
        pin: pairing.desktop.fingerprint,
        addresses: pairing.desktop.addresses,
        request: { version: 1, id: makeCommandId(), method, params },
      });
      setActiveTransport("quic");
      return watchId;
    } catch (quicErr) {
      if (!hasRelayRoute(pairing)) throw quicErr;
    }
  }
  if (hasRelayRoute(pairing)) {
    return openRelayWatch(
      pairing.desktop.relay,
      pairing.desktop.deviceId || "mobile-companion",
      method,
      params,
    );
  }
  throw new Error("No reachable LAN or E2EE Relay route for live watch.");
}
/** The updates that arrived, waiting up to `timeoutMs` for the first; throws once the watch ended. */
export async function nextUpdates<T>(
  watchId: number,
  timeoutMs: number,
): Promise<T[]> {
  if (isRelayWatchHandle(watchId)) {
    return nextRelayUpdates<T>(watchId, timeoutMs);
  }
  const { updates } = await nativeCall<{ updates: T[] }>({
    operation: "next",
    watchId,
    timeoutMs,
  });
  return updates;
}
export function closeWatch(watchId: number) {
  if (isRelayWatchHandle(watchId)) {
    return closeRelayWatch(watchId).catch(() => {});
  }
  return nativeCall({ operation: "unwatch", watchId }).catch(() => {});
}
export function makeCommandId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
export { parseInvitation } from "./invitation";

/**
 * Turns off iOS's scroll edge effects on the scroll view tagged `testID`, so
 * only the screen's own gradual blur shows under its header (see
 * ScrollEdgeEffects). Call once the scroll view is laid out.
 */
export function hideScrollEdgeEffects(testID: string) {
  void module?.hideScrollEdgeEffects?.(testID);
}
