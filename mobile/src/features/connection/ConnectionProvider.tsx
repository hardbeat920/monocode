import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState, Platform } from "react-native";
import { showAlert } from "@/ui/alert";
import Constants from "expo-constants";
import * as Linking from "expo-linking";
import { SecureStorage } from "@/platform/secureStorage";
import { Storage } from "@/platform/storage";
import type {
  Project,
  Mono,
  SessionSummary,
  Message,
  QuestionPrompt,
  UsageLimitState,
  Turn,
} from "@/features/workspace/types";
import {
  nativeCall,
  parseInvitation,
  request,
  type Pairing,
  type Desktop,
  type Identity,
} from "./nativeLink";
import type { RelayConnectionState } from "./relayCore";
import { publishWhisperBridge } from "@/features/sessions/whisperState";
import {
  closeAllRelaySessions,
  subscribeTransport,
  type ActiveTransport,
} from "./relayRouter";
import { isPairingUrl } from "./invitation";
import { catalogAgents, type AgentCatalog } from "./catalog";
import { normalizeSelection, type MobileSelection } from "./selection";

export type PulseSummary = {
  pulseId?: string;
  id?: string;
  name?: string;
  role?: string;
  harness?: string;
  status?: string;
  cwd?: string;
  workspacePath?: string;
  branch?: string;
  unread?: number;
  question?: string;
};

export type Catalog = {
  projects: Project[];
  monos: Mono[];
  sessions: SessionSummary[];
  headless?: boolean;
  addresses?: Desktop["addresses"];
  /** The desktop answers Mono profiles, editing, reset, delete and create;
   *  the older desktop app sends no such flag. */
  monoTools?: boolean;
  /** The desktop sends this phone push notifications once it registers;
   *  the older desktop app doesn't, and the phone posts its own. */
  push?: boolean;
  /** The desktop reads and saves a Mono's soul and memory for the phone. */
  monoFiles?: boolean;
  /** Desktop has a Whisper endpoint configured (API key or localhost). */
  voiceWhisperConfigured?: boolean;
  /** Desktop prefers Whisper over OS dictation engines. */
  voiceWhisperPreferred?: boolean;
  /** Desktop supports chunked attachment uploads (`attachments.*`). */
  attachmentsChunked?: boolean;
  /** Optional list of companion capability flags advertised by desktop. */
  capabilities?: string[];
};
const EMPTY: Catalog = { projects: [], monos: [], sessions: [] };
const PAIRING = "monocode.mobile.pairing";
const IDENTITY = "monocode.mobile.identity";
const key = (fingerprint: string, kind: string) =>
  `monocode.mobile.${fingerprint}.${kind}`;
type Connection = {
  restoring: boolean;
  pairing: Pairing | null;
  catalog: Catalog;
  selection: MobileSelection | null;
  connected: boolean;
  working: boolean;
  error: string | null;
  transport: ActiveTransport;
  relayState: RelayConnectionState;
  relayPeers: number;
  pair: (text: string) => Promise<void>;
  refresh: () => Promise<void>;
  select: (selection: MobileSelection) => Promise<void>;
  disconnect: () => Promise<void>;
  command: <T>(method: string, params?: object, id?: string) => Promise<T>;
};
const Context = createContext<Connection | null>(null);
export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [restoring, setRestoring] = useState(true);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [catalog, setCatalog] = useState<Catalog>(EMPTY);
  const [selection, setSelection] = useState<MobileSelection | null>(null);
  const [connected, setConnected] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transportInfo, setTransportInfo] = useState<{
    transport: ActiveTransport;
    relayState: RelayConnectionState;
    relayPeers: number;
  }>({ transport: "none", relayState: "idle", relayPeers: 0 });
  const active = useRef<Pairing | null>(null);
  const refreshing = useRef(false);
  const lastCatalog = useRef<string | null>(null);
  const pairingNow = useRef(false);
  const generation = useRef(0);
  const initialDeepLinkHandled = useRef(false);
  useEffect(() => subscribeTransport(setTransportInfo), []);
  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        const [desktop, identity] = await Promise.all([
          Storage.getItem(PAIRING),
          SecureStorage.getItemAsync(IDENTITY),
        ]);
        if (disposed || !desktop || !identity) return;
        const value: Pairing = {
          desktop: JSON.parse(desktop),
          identity: JSON.parse(identity),
        };
        const [chosen, saved] = await Promise.all([
          Storage.getItem(key(value.desktop.fingerprint, "selection")),
          Storage.getItem(key(value.desktop.fingerprint, "catalog")),
        ]);
        if (disposed) return;
        active.current = value;
        setPairing(value);
        setSelection(chosen ? normalizeSelection(JSON.parse(chosen)) : null);
        if (saved) setCatalog(JSON.parse(saved));
      } catch {
        if (!disposed)
          setError("Could not restore the desktop connection. Connect again.");
      } finally {
        if (!disposed) setRestoring(false);
      }
    })();
    return () => {
      disposed = true;
    };
  }, []);
  const refresh = useCallback(async () => {
    const value = active.current;
    if (!value || refreshing.current) return;
    const version = generation.current;
    refreshing.current = true;
    try {
      const next = await request<
        AgentCatalog<Mono> & Omit<Catalog, "monos">
      >(value, "workspace.list");
      if (active.current !== value || version !== generation.current) return;
      if (
        !Array.isArray(next.projects) ||
        !Array.isArray(next.pulses ?? next.monos) ||
        !Array.isArray(next.sessions)
      )
        throw new Error("Desktop sent an invalid workspace");
      const { pulses: _pulses, ...rest } = next;
      const catalog: Catalog = { ...rest, monos: catalogAgents(next) };
      if (next.addresses?.length) {
        value.desktop.addresses = next.addresses;
        await Storage.setItem(PAIRING, JSON.stringify(value.desktop));
      }
      // The poll repeats every few seconds; only a changed workspace is saved
      // and re-rendered.
      const { addresses: _, ...workspace } = catalog;
      const serialized = JSON.stringify(workspace);
      if (serialized !== lastCatalog.current) {
        await Storage.setItem(key(value.desktop.fingerprint, "catalog"), serialized);
        if (active.current !== value) return;
        lastCatalog.current = serialized;
        setCatalog((previous) => withUnchanged(previous, catalog));
      }
      setConnected(true);
      setError(null);
    } catch (reason) {
      if (active.current === value) {
        setConnected(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      refreshing.current = false;
    }
  }, []);
  useEffect(() => {
    if (!pairing) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (AppState.currentState === "active") await refresh();
      if (!disposed) timer = setTimeout(() => void poll(), 5000);
    };
    void poll();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [pairing, refresh]);
  const pair = useCallback(async (text: string) => {
    if (pairingNow.current) return;
    pairingNow.current = true;
    setWorking(true);
    setError(null);
    try {
      const invitation = parseInvitation(text);
      const existing = await SecureStorage.getItemAsync(IDENTITY);
      const identity = existing
        ? (JSON.parse(existing) as Identity)
        : await nativeCall<Identity>({ operation: "identity" });
      await SecureStorage.setItemAsync(IDENTITY, JSON.stringify(identity));

      let desktop: Desktop | null = null;
      const canTryLan =
        Platform.OS !== "web" &&
        Boolean(invitation.identity) &&
        Boolean(invitation.fingerprint) &&
        Boolean(invitation.addresses?.length);

      if (canTryLan && invitation.identity && invitation.fingerprint && invitation.addresses) {
        try {
          const fingerprint = await nativeCall<string>({
            operation: "fingerprint",
            identity: invitation.identity,
          });
          const proof = await nativeCall<string>({
            operation: "proof",
            identity,
            invitation: fingerprint,
          });
          const enrolled = await nativeCall<Desktop>({
            operation: "exchange",
            identity: invitation.identity,
            pin: invitation.fingerprint,
            addresses: invitation.addresses,
            request: {
              version: 1,
              id: "enroll",
              method: "device.enroll",
              params: {
                certificate: identity.certificate,
                proof,
                name: deviceName(),
              },
            },
          });
          desktop = {
            ...enrolled,
            relay: invitation.relay,
          };
        } catch (lanErr) {
          if (!invitation.relay) throw lanErr;
        }
      }

      if (!desktop) {
        if (!invitation.relay) {
          throw new Error("Desktop LAN connection failed and no E2EE Relay was configured.");
        }
        let relayDeviceId: string;
        if (Platform.OS !== "web") {
          const ownFingerprint = await nativeCall<string>({
            operation: "fingerprint",
            identity,
          }).catch(() => "");
          relayDeviceId = ownFingerprint
            ? `relay-${ownFingerprint.slice(0, 12)}`
            : `companion-${invitation.relay.room.slice(0, 12)}`;
        } else {
          const storageKey = "monocode.mobile.webClientId";
          let clientId = await Storage.getItem(storageKey);
          if (!clientId) {
            clientId =
              typeof globalThis.crypto?.randomUUID === "function"
                ? globalThis.crypto.randomUUID()
                : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
            await Storage.setItem(storageKey, clientId);
          }
          relayDeviceId = `web-${clientId}`;
        }
        desktop = {
          name: invitation.name || "PulseCode Desktop",
          fingerprint: invitation.fingerprint || `relay:${invitation.relay.room}`,
          addresses: invitation.addresses ?? [],
          deviceId: relayDeviceId,
          relay: invitation.relay,
        };
      }

      const value = { desktop, identity };
      const previous = active.current;
      if (previous && previous.desktop.fingerprint !== desktop.fingerprint) {
        closeAllRelaySessions();
        void request(previous, "device.leave").catch(() => {});
      }
      await Storage.setItem(PAIRING, JSON.stringify(desktop));
      const chosen = await Storage.getItem(
        key(desktop.fingerprint, "selection"),
      );
      generation.current++;
      refreshing.current = false;
      active.current = value;
      setPairing(value);
      setCatalog(EMPTY);
      lastCatalog.current = null;
      setSelection(chosen ? normalizeSelection(JSON.parse(chosen)) : null);
      await refresh();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      if (active.current) {
        showAlert("Pairing failed", message);
      }
    } finally {
      pairingNow.current = false;
      setWorking(false);
    }
  }, [refresh]);
  const select = useCallback(async (value: MobileSelection) => {
    const pairing = active.current;
    if (!pairing) return;
    await Storage.setItem(
      key(pairing.desktop.fingerprint, "selection"),
      JSON.stringify(value),
    );
    if (active.current === pairing) setSelection(value);
  }, []);
  const disconnect = useCallback(async () => {
    const value = active.current;
    generation.current++;
    active.current = null;
    setPairing(null);
    setConnected(false);
    setCatalog(EMPTY);
    lastCatalog.current = null;
    setSelection(null);
    setError(null);
    closeAllRelaySessions();
    await Storage.removeItem(PAIRING);
    if (value) {
      void request(value, "device.leave").catch(() => {});
      await Storage.removeItem(key(value.desktop.fingerprint, "catalog"));
    }
    // Keep this installation's identity, so a new invitation can recover cleanly.
  }, []);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const rawHash = window.location.hash;
    if (!rawHash || rawHash.length < 2) return;
    const hashParams = new URLSearchParams(rawHash.slice(1));
    const encoded = hashParams.get("p") ?? hashParams.get("relay");
    if (!encoded) return;
    // Immediately strip pairing secret from URL fragment before async work.
    try {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    } catch {
      window.location.hash = "";
    }
    let decoded = encoded;
    try {
      decoded = decodeURIComponent(encoded);
    } catch {
      decoded = encoded;
    }
    let active = true;
    queueMicrotask(() => {
      if (active) void pair(decoded);
    });
    return () => {
      active = false;
    };
  }, [pair]);
  useEffect(() => {
    if (Platform.OS === "web" || restoring) return;
    let disposed = false;
    const handleUrl = (url: string | null) => {
      if (disposed || !url || !isPairingUrl(url)) return;
      void pair(url);
    };
    if (!initialDeepLinkHandled.current) {
      initialDeepLinkHandled.current = true;
      void Linking.getInitialURL().then(handleUrl);
    }
    const subscription = Linking.addEventListener("url", ({ url }) => {
      handleUrl(url);
    });
    return () => {
      disposed = true;
      subscription.remove();
    };
  }, [pair, restoring]);
  const command = useCallback(
    async <T,>(
      method: string,
      params: object = {},
      id?: string,
    ): Promise<T> => {
      const value = active.current;
      if (!value) throw new Error("Connect your desktop first");
      return request<T>(value, method, params, id);
    },
    [],
  );
  // Every screen reads this; a new object each render would re-render them all.
  const value = useMemo(
    () => ({
      restoring,
      pairing,
      catalog,
      selection,
      connected,
      working,
      error,
      transport: transportInfo.transport,
      relayState: transportInfo.relayState,
      relayPeers: transportInfo.relayPeers,
      pair,
      refresh,
      select,
      disconnect,
      command,
    }),
    [
      restoring,
      pairing,
      catalog,
      selection,
      connected,
      working,
      error,
      transportInfo,
      pair,
      refresh,
      select,
      disconnect,
      command,
    ],
  );
  useEffect(() => {
    publishWhisperBridge({
      configured: Boolean(catalog.voiceWhisperConfigured),
      preferred: Boolean(catalog.voiceWhisperPreferred),
      command: connected ? command : null,
    });
  }, [catalog.voiceWhisperConfigured, catalog.voiceWhisperPreferred, connected, command]);
  return <Context value={value}>{children}</Context>;
}
/**
 * The new catalog, keeping the projects, monos and sessions that did not
 * change as they were, so rows memoized on them skip re-rendering.
 */
function withUnchanged(previous: Catalog, next: Catalog): Catalog {
  return {
    ...next,
    projects: sameItems(previous.projects, next.projects),
    monos: sameItems(previous.monos, next.monos),
    sessions: sameItems(previous.sessions, next.sessions),
  };
}
function sameItems<T extends { id: string }>(previous: T[], next: T[]): T[] {
  const known = new Map(previous.map((item) => [item.id, item]));
  const merged = next.map((item) => {
    const before = known.get(item.id);
    return before && JSON.stringify(before) === JSON.stringify(item) ? before : item;
  });
  return merged.length === previous.length && merged.every((item, i) => item === previous[i])
    ? previous
    : merged;
}
export function useOptionalConnection() {
  return use(Context);
}

export function useConnection() {
  const value = use(Context);
  if (!value) throw new Error("ConnectionProvider is missing");
  return value;
}
export type Conversation = {
  id: string;
  messages: Message[];
  /** Missing from desktops that predate turn-shaped transcripts. */
  turns?: Turn[];
  busy: boolean;
  /** What the agent waits on the user to answer; absent from an older desktop. */
  question?: QuestionPrompt | null;
  usageLimit?: UsageLimitState | null;
};

/** What the desktop lists this phone as, e.g. "Nick's iPhone". */
function deviceName() {
  return (
    Constants.deviceName?.trim() || (Platform.OS === "ios" ? "iPhone" : "Phone")
  );
}

/** Whether the desktop can show and change a Mono's profile, reset or delete
 *  it, and make new ones; where it can't, the phone leaves them out. */
export function useMonoTools() {
  return useConnection().catalog.monoTools === true;
}

/** Whether the desktop lets the phone edit a Mono's soul and memory. */
export function useMonoFiles() {
  return useConnection().catalog.monoFiles === true;
}
