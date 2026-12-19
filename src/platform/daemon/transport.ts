import { DaemonRpcClient } from "./client";
import { CompanionRelayClient } from "./relayClient";

export interface DaemonRpcTransport {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  onNotification<T = unknown>(
    method: string,
    handler: (params: T) => void,
  ): () => void;
  close(): void;
}

let activeClient: DaemonRpcTransport | null = null;

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function setActiveDaemonClient(client: DaemonRpcTransport | null): void {
  activeClient = client;
}

export function getActiveDaemonClient(): DaemonRpcTransport | null {
  if (activeClient) return activeClient;
  return bootstrapDaemonTransportFromLocation();
}

export function isDaemonTransportActive(): boolean {
  return getActiveDaemonClient() !== null;
}

export function configureDirectDaemonTransport(
  wsUrl: string,
  token: string,
  createWebSocket?: (url: string) => WebSocket,
): DaemonRpcClient {
  const client = new DaemonRpcClient(wsUrl, token, createWebSocket);
  activeClient = client;
  return client;
}

export function configureRelayDaemonTransport(
  pairingUri: string,
  deviceId?: string,
  createWebSocket?: (url: string) => WebSocket,
): CompanionRelayClient {
  const client = CompanionRelayClient.fromPairingUri(
    pairingUri,
    deviceId,
    createWebSocket,
  );
  activeClient = client;
  return client;
}

export function bootstrapDaemonTransportFromLocation(): DaemonRpcTransport | null {
  if (typeof window === "undefined") {
    return null;
  }
  const hashRaw = window.location?.hash?.startsWith("#")
    ? window.location.hash.slice(1)
    : "";
  const hashParams = new URLSearchParams(hashRaw);
  const queryParams = new URLSearchParams(window.location?.search ?? "");

  // Prefer hash fragments (#relay= / #p= / #daemon=) over query params so secrets
  // are never sent in HTTP Referer or server access logs, then scrub the hash.
  const hashSecretRelay = hashParams.get("p") || hashParams.get("relay");
  if (hashSecretRelay) {
    if (typeof window.history?.replaceState === "function") {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    }
    return configureRelayDaemonTransport(hashSecretRelay);
  }
  const hashWs = hashParams.get("daemon");
  const hashToken = hashParams.get("token");
  if (hashWs && hashToken) {
    if (typeof window.history?.replaceState === "function") {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    }
    return configureDirectDaemonTransport(hashWs, hashToken);
  }

  const relayUri = queryParams.get("relay");
  if (relayUri) {
    return configureRelayDaemonTransport(relayUri);
  }
  const wsUrl = queryParams.get("daemon");
  const token = queryParams.get("token");
  if (wsUrl && token) {
    return configureDirectDaemonTransport(wsUrl, token);
  }
  return null;
}

export function requireDaemonClient(): DaemonRpcTransport {
  const client = getActiveDaemonClient();
  if (!client) {
    throw new Error(
      "Daemon transport is not configured. Connect to PulseCode daemon or an E2EE relay first.",
    );
  }
  return client;
}
