import {
  checkInlineRequestLimit,
  estimateRelayEnvelopeOverhead,
  formatRelayServerError,
  isRelayFrameSizeError,
  utf8ByteLength,
} from "./attachmentLimits";

export const RELAY_HKDF_INFO = "monocode-relay-e2ee-v1";
export const RELAY_ENVELOPE_VERSION = 1;

export type RelayConfig = {
  url: string;
  room: string;
  secret: string;
};

export type RelayEnvelope = {
  v: number;
  roomId: string;
  senderId: string;
  seq: number;
  nonceBase64: string;
  ciphertextBase64: string;
};

export type RelayWireMessage =
  | { type: "register"; roomId: string; role: "client" | "host"; deviceId: string }
  | { type: "registered"; roomId: string; role: string; peerCount: number }
  | { type: "peerJoined"; roomId: string; role: string; deviceId: string }
  | { type: "peerLeft"; roomId: string; role: string; deviceId: string }
  | { type: "envelope"; envelope: RelayEnvelope }
  | { type: "ping" }
  | { type: "pong" }
  | { type: "error"; message: string };

export interface RelayCryptoBackend {
  deriveKey(pairingSecretBase64: string, roomId: string): Promise<string>;
  encrypt(
    keyBase64: string,
    roomId: string,
    senderId: string,
    seq: number,
    plaintext: string,
  ): Promise<RelayEnvelope>;
  decrypt(keyBase64: string, envelope: RelayEnvelope): Promise<string>;
  createEcdhKeypair(): Promise<{ handleId: number | string; publicKeyBase64: string }>;
  agreeEcdh(
    handleId: number | string,
    peerPublicKeyBase64: string,
    roomId: string,
  ): Promise<string>;
}

const MAX_REPLAY_SENDERS = 256;

export class RelayReplayGuard {
  private readonly lastSeq = new Map<string, number>();

  check(senderId: string, seq: number): void {
    if (!Number.isInteger(seq) || seq < 1) {
      throw new Error(`Invalid relay envelope seq: ${seq}`);
    }
    const prev = this.lastSeq.get(senderId);
    if (prev !== undefined && seq <= prev) {
      throw new Error(`Replayed or out-of-order relay envelope seq ${seq} <= ${prev} for ${senderId}`);
    }
  }

  record(senderId: string, seq: number): void {
    if (!this.lastSeq.has(senderId) && this.lastSeq.size >= MAX_REPLAY_SENDERS) {
      const oldest = this.lastSeq.keys().next().value;
      if (oldest !== undefined) {
        this.lastSeq.delete(oldest);
      }
    }
    this.lastSeq.set(senderId, seq);
  }

  checkAndRecord(senderId: string, seq: number): void {
    this.check(senderId, seq);
    this.record(senderId, seq);
  }

  reset(): void {
    this.lastSeq.clear();
  }
}

export type RelayConnectionState = "idle" | "connecting" | "connected" | "error";

type PendingRpc = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type WatchEntry = {
  id: number;
  conversationId: string;
  closed: boolean;
  lastPayload: string | null;
  queue: unknown[];
  notify: (() => void) | null;
  pollTimer: ReturnType<typeof setTimeout> | null;
};

export function createCommandId(): string {
  if (typeof globalThis !== "undefined" && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `cmd-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export class RelaySession {
  private ws: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private baseKey: string | null = null;
  private activeKey: string | null = null;
  private ratchetDone = false;
  private seq = 1;
  private sendQueue: Promise<void> = Promise.resolve();
  private readonly replayGuard = new RelayReplayGuard();
  private readonly pending = new Map<string, PendingRpc>();
  /** In-flight requests already written to the relay socket (`id -> estimated frameBytes`). */
  private readonly sentInFlight = new Map<string, number>();
  private readonly watches = new Map<number, WatchEntry>();
  private nextWatchId = 1;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private peerCount = 0;
  private state: RelayConnectionState = "idle";
  private readonly stateListeners = new Set<(state: RelayConnectionState, peerCount: number) => void>();

  constructor(
    private readonly config: RelayConfig,
    private readonly deviceId: string,
    private readonly crypto: RelayCryptoBackend,
  ) {}

  get currentState(): { state: RelayConnectionState; peerCount: number } {
    return { state: this.state, peerCount: this.peerCount };
  }

  subscribeState(listener: (state: RelayConnectionState, peerCount: number) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state, this.peerCount);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private emitState(next: RelayConnectionState, peerCount = this.peerCount): void {
    this.state = next;
    this.peerCount = peerCount;
    for (const listener of this.stateListeners) {
      listener(this.state, this.peerCount);
    }
  }

  async ensureConnected(): Promise<void> {
    if (this.closed) {
      throw new Error("Relay session closed");
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.activeKey) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = this.openConnection().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async openConnection(): Promise<void> {
    this.emitState("connecting", 0);
    if (!this.baseKey) {
      this.baseKey = await this.crypto.deriveKey(this.config.secret, this.config.room);
    }
    // Always fall back to the pairing-derived base key on reconnect before re-ratcheting.
    this.activeKey = this.baseKey;

    const ws = new WebSocket(this.config.url);
    this.ws = ws;
    this.replayGuard.reset();
    this.ratchetDone = false;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          // Ignore close error on timeout.
        }
        this.emitState("error", 0);
        reject(new Error("Relay connection timed out"));
      }, 15_000);

      ws.onopen = () => {
        const registerFrame: RelayWireMessage = {
          type: "register",
          roomId: this.config.room,
          role: "client",
          deviceId: this.deviceId,
        };
        ws.send(JSON.stringify(registerFrame));
      };

      ws.onmessage = (event) => {
        const raw = typeof event.data === "string" ? event.data : "";
        if (!raw) return;
        let msg: RelayWireMessage;
        try {
          msg = JSON.parse(raw) as RelayWireMessage;
        } catch {
          return;
        }
        if (msg.type === "registered") {
          this.emitState("connected", msg.peerCount ?? 0);
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            resolve();
          }
          return;
        }
        if (msg.type === "peerJoined") {
          this.emitState("connected", this.peerCount + 1);
          return;
        }
        if (msg.type === "peerLeft") {
          this.emitState("connected", Math.max(0, this.peerCount - 1));
          return;
        }
        if (msg.type === "error") {
          const rawMessage = msg.message || "Relay error";
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            this.emitState("error", 0);
            reject(new Error(formatRelayServerError(rawMessage)));
          } else {
            this.handlePostRegisterError(rawMessage);
          }
          return;
        }
        if (msg.type === "envelope") {
          void this.handleEnvelope(msg.envelope);
        }
      };

      ws.onerror = () => {
        this.emitState("error", 0);
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error("Relay WebSocket connection failed"));
        }
      };

      ws.onclose = () => {
        this.ws = null;
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (!this.closed) {
          this.emitState("idle", 0);
        }
        for (const [id, item] of this.pending) {
          clearTimeout(item.timer);
          item.reject(new Error("Relay connection closed"));
          this.pending.delete(id);
        }
        this.sentInFlight.clear();
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error("Relay WebSocket closed before registration"));
        }
      };
    });

    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: "ping" }));
        } catch {
          // Ignore keepalive failure.
        }
      }
    }, 25_000);

    // Upgrade to ephemeral ECDH P-256 forward secrecy if supported and not yet ratcheted.
    if (!this.ratchetDone) {
      this.ratchetDone = true;
      void this.performEcdhRatchet().catch(() => {
        // Fallback smoothly to HKDF pairing-derived key if peer doesn't negotiate ECDH.
      });
    }
  }

  private async performEcdhRatchet(): Promise<void> {
    const keypair = await this.crypto.createEcdhKeypair();
    const res = await this.sendRaw<{ publicKeyBase64?: string }>(
      "companion.ecdhHello",
      { publicKeyBase64: keypair.publicKeyBase64 },
      createCommandId(),
      8_000,
    );
    if (res && typeof res.publicKeyBase64 === "string" && res.publicKeyBase64.length > 0) {
      this.activeKey = await this.crypto.agreeEcdh(
        keypair.handleId,
        res.publicKeyBase64,
        this.config.room,
      );
    }
  }

  /**
   * Relay `type: "error"` frames carry no request id. Attribute a frame-size error
   * to the largest in-flight request already written to the socket (falling back to
   * all pending requests), and fail all pending requests immediately for other errors
   * so callers never wait out the 20s RPC timeout.
   */
  private handlePostRegisterError(rawMessage: string): void {
    const error = new Error(formatRelayServerError(rawMessage));
    if (isRelayFrameSizeError(rawMessage) && this.sentInFlight.size > 0) {
      let targetId: string | undefined;
      let maxBytes = -1;
      for (const [id, frameBytes] of this.sentInFlight) {
        if (this.pending.has(id) && frameBytes >= maxBytes) {
          maxBytes = frameBytes;
          targetId = id;
        }
      }
      if (targetId !== undefined) {
        this.rejectPending(targetId, error);
        return;
      }
    }
    for (const id of [...this.pending.keys()]) {
      this.rejectPending(id, error);
    }
  }

  private rejectPending(id: string, error: Error): void {
    this.sentInFlight.delete(id);
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  private async handleEnvelope(envelope: RelayEnvelope): Promise<void> {
    if (envelope.roomId !== this.config.room) return;
    try {
      this.replayGuard.check(envelope.senderId, envelope.seq);
    } catch {
      return;
    }

    let plaintext: string | null = null;
    if (this.activeKey) {
      try {
        plaintext = await this.crypto.decrypt(this.activeKey, envelope);
      } catch {
        plaintext = null;
      }
    }
    if (plaintext === null && this.baseKey && this.baseKey !== this.activeKey) {
      try {
        plaintext = await this.crypto.decrypt(this.baseKey, envelope);
      } catch {
        plaintext = null;
      }
    }
    if (plaintext === null) return;
    this.replayGuard.record(envelope.senderId, envelope.seq);

    let payload: {
      id?: string;
      result?: unknown;
      error?: { message?: string; code?: number };
      method?: string;
      params?: Record<string, unknown>;
    };
    try {
      payload = JSON.parse(plaintext) as typeof payload;
    } catch {
      return;
    }

    if (payload.id !== undefined && payload.id !== null) {
      const id = String(payload.id);
      this.sentInFlight.delete(id);
      const pending = this.pending.get(id);
      if (pending) {
        this.pending.delete(id);
        clearTimeout(pending.timer);
        if (payload.error) {
          pending.reject(new Error(payload.error.message || "RPC error"));
        } else {
          pending.resolve(payload.result);
        }
      }
      return;
    }

    // Notification from daemon event stream: wake relevant watches immediately.
    if (payload.method) {
      const convId =
        typeof payload.params?.conversationId === "string"
          ? payload.params.conversationId
          : undefined;
      for (const watch of this.watches.values()) {
        if (!watch.closed && (!convId || convId === watch.conversationId)) {
          void this.refreshWatch(watch);
        }
      }
    }
  }

  private async sendRaw<T>(
    method: string,
    params: unknown,
    id: string,
    timeoutMs = 20_000,
  ): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.activeKey) {
      throw new Error("Relay socket is not connected");
    }
    const normalizedParams = params ?? {};
    const envelopeOverheadBytes = estimateRelayEnvelopeOverhead(this.config.room, this.deviceId);
    const attachmentMeta = summarizeAttachmentParams(normalizedParams);
    const limitCheck = checkInlineRequestLimit({
      transport: "relay",
      method,
      id,
      params: normalizedParams,
      attachmentRawBytes: attachmentMeta.rawBytes,
      attachmentCount: attachmentMeta.count,
      attachmentBase64Bytes: attachmentMeta.base64Bytes,
      envelopeOverheadBytes,
    });
    if (!limitCheck.ok) {
      throw new Error(limitCheck.message);
    }

    const reqJson = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: normalizedParams,
    });

    const responsePromise = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.sentInFlight.delete(id);
        this.pending.delete(id);
        reject(new Error(`Relay request ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
    });

    const sendTask = async () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.activeKey) {
        this.rejectPending(id, new Error("Relay socket is not connected"));
        return;
      }
      const key = this.activeKey;
      const seq = this.seq;
      try {
        const envelope = await this.crypto.encrypt(
          key,
          this.config.room,
          this.deviceId,
          seq,
          reqJson,
        );
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          throw new Error("Relay socket is not connected");
        }
        const wire: RelayWireMessage = { type: "envelope", envelope };
        const serializedWire = JSON.stringify(wire);
        if (utf8ByteLength(serializedWire) > limitCheck.maxFrameBytes) {
          throw new Error(formatRelayServerError("Relay frame exceeds size limit"));
        }
        this.seq = seq + 1;
        this.sentInFlight.set(id, utf8ByteLength(serializedWire));
        this.ws.send(serializedWire);
      } catch (err) {
        this.rejectPending(id, err instanceof Error ? err : new Error(String(err)));
      }
    };
    this.sendQueue = this.sendQueue.then(sendTask, sendTask);
    return responsePromise;
  }

  async request<T>(method: string, params?: unknown, id?: string): Promise<T> {
    await this.ensureConnected();
    return this.sendRaw<T>(method, params ?? {}, id ?? createCommandId());
  }

  private async refreshWatch(watch: WatchEntry): Promise<void> {
    if (watch.closed) return;
    try {
      const snap = await this.request("conversation.read", {
        conversationId: watch.conversationId,
      });
      if (watch.closed) return;
      const serialized = JSON.stringify(snap);
      if (serialized !== watch.lastPayload) {
        watch.lastPayload = serialized;
        watch.queue.push(snap);
        watch.notify?.();
        watch.notify = null;
      }
    } catch {
      // Next scheduled poll will retry cleanly.
    }
  }

  async openWatch(
    method: string,
    params: { conversationId?: string; [key: string]: unknown },
  ): Promise<number> {
    await this.ensureConnected();
    if (method !== "conversation.watch" || !params.conversationId) {
      throw new Error(`Unsupported relay watch method: ${method}`);
    }
    const id = this.nextWatchId++;
    const watch: WatchEntry = {
      id,
      conversationId: params.conversationId,
      closed: false,
      lastPayload: null,
      queue: [],
      notify: null,
      pollTimer: null,
    };
    this.watches.set(id, watch);

    const schedulePoll = () => {
      if (watch.closed) return;
      watch.pollTimer = setTimeout(async () => {
        await this.refreshWatch(watch);
        schedulePoll();
      }, 2200);
    };

    void this.refreshWatch(watch).finally(schedulePoll);
    return id;
  }

  async nextUpdates<T>(watchId: number, timeoutMs: number): Promise<T[]> {
    const watch = this.watches.get(watchId);
    if (!watch || watch.closed) return [];
    if (watch.queue.length > 0) {
      return watch.queue.splice(0, watch.queue.length) as T[];
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (watch.notify === wake) watch.notify = null;
        resolve();
      }, Math.max(100, timeoutMs));
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      watch.notify = wake;
    });
    if (watch.closed) return [];
    return watch.queue.splice(0, watch.queue.length) as T[];
  }

  async closeWatch(watchId: number): Promise<void> {
    const watch = this.watches.get(watchId);
    if (!watch) return;
    watch.closed = true;
    if (watch.pollTimer) {
      clearTimeout(watch.pollTimer);
      watch.pollTimer = null;
    }
    watch.notify?.();
    watch.notify = null;
    this.watches.delete(watchId);
  }

  close(): void {
    this.closed = true;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const id of [...this.watches.keys()]) {
      void this.closeWatch(id);
    }
    for (const [id, item] of this.pending) {
      clearTimeout(item.timer);
      item.reject(new Error("Relay session closed"));
      this.pending.delete(id);
    }
    this.sentInFlight.clear();
    try {
      this.ws?.close();
    } catch {
      // Ignore close failure.
    }
    this.ws = null;
    this.emitState("idle", 0);
  }
}

function summarizeAttachmentParams(params: unknown): {
  rawBytes: number;
  base64Bytes: number;
  count: number;
} {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return { rawBytes: 0, base64Bytes: 0, count: 0 };
  }
  const attachments = (params as { attachments?: unknown }).attachments;
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return { rawBytes: 0, base64Bytes: 0, count: 0 };
  }
  let rawBytes = 0;
  let base64Bytes = 0;
  let count = 0;
  for (const item of attachments) {
    if (!item || typeof item !== "object") continue;
    const data = (item as { data?: unknown }).data;
    if (typeof data !== "string") continue;
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    rawBytes += Math.max(0, Math.floor((data.length * 3) / 4) - padding);
    base64Bytes += data.length;
    count += 1;
  }
  return { rawBytes, base64Bytes, count };
}
