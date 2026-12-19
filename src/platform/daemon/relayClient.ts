/**
 * Browser & Node Web Crypto E2EE companion client for the zero-knowledge relay.
 * Wire-compatible with `crates/monocode-daemon/src/relay_e2ee.rs`
 * (HKDF-SHA256 with info `monocode-relay-e2ee-v1` + AES-256-GCM with AAD `1:{roomId}:{senderId}:{seq}`).
 */

const RELAY_HKDF_INFO = new TextEncoder().encode("monocode-relay-e2ee-v1");
const RELAY_ENVELOPE_VERSION = 1;

const MAX_REPLAY_SENDERS = 256;

export class RelayReplayGuard {
  private lastSeq = new Map<string, number>();

  check(senderId: string, seq: number): void {
    if (!Number.isInteger(seq) || seq <= 0) {
      throw new Error(`Invalid relay envelope seq: ${seq}`);
    }
    const prev = this.lastSeq.get(senderId) ?? 0;
    if (seq <= prev) {
      throw new Error(
        `Replayed or out-of-order relay seq ${seq} <= ${prev} for ${senderId}`,
      );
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

export interface EncryptedEnvelope {
  v: number;
  roomId: string;
  senderId: string;
  seq: number;
  nonceBase64: string;
  ciphertextBase64: string;
}

export interface RelayWireMessage {
  type:
    | "register"
    | "registered"
    | "peerJoined"
    | "peerLeft"
    | "envelope"
    | "ping"
    | "pong"
    | "error";
  roomId?: string;
  role?: "host" | "client";
  deviceId?: string;
  peerCount?: number;
  envelope?: EncryptedEnvelope;
  message?: string;
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto SubtleCrypto is unavailable in this environment");
  }
  return subtle;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function parseRelayPairingUri(uri: string): {
  relayUrl: string;
  roomId: string;
  pairingSecretBase64: string;
} {
  const parsed = new URL(uri);
  if (parsed.protocol !== "pulsecode:") {
    throw new Error(`Unsupported pairing URI protocol: ${parsed.protocol}`);
  }
  const relayUrl = parsed.searchParams.get("url");
  const roomId = parsed.searchParams.get("room");
  const pairingSecretBase64 = parsed.searchParams.get("secret");
  if (!relayUrl || !roomId || !pairingSecretBase64) {
    throw new Error("Pairing URI is missing url, room, or secret");
  }
  return { relayUrl, roomId, pairingSecretBase64 };
}

export async function deriveRelaySessionKey(
  pairingSecretBase64: string,
  roomId: string,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const secretBytes = base64ToBytes(pairingSecretBase64);
  if (secretBytes.byteLength < 16) {
    throw new Error("Pairing secret must be at least 16 bytes");
  }
  const baseKey = await subtle.importKey(
    "raw",
    toArrayBuffer(secretBytes),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(new TextEncoder().encode(roomId)),
      info: toArrayBuffer(RELAY_HKDF_INFO),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function buildEnvelopeAad(
  v: number,
  roomId: string,
  senderId: string,
  seq: number,
): Uint8Array {
  return new TextEncoder().encode(`${v}:${roomId}:${senderId}:${seq}`);
}

export async function encryptRelayEnvelope(
  key: CryptoKey,
  roomId: string,
  senderId: string,
  seq: number,
  plaintext: string | Uint8Array,
): Promise<EncryptedEnvelope> {
  const subtle = getSubtle();
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const data =
    typeof plaintext === "string"
      ? new TextEncoder().encode(plaintext)
      : plaintext;
  const aad = buildEnvelopeAad(RELAY_ENVELOPE_VERSION, roomId, senderId, seq);

  const sealed = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(nonce),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    key,
    toArrayBuffer(data),
  );

  return {
    v: RELAY_ENVELOPE_VERSION,
    roomId,
    senderId,
    seq,
    nonceBase64: bytesToBase64(nonce),
    ciphertextBase64: bytesToBase64(new Uint8Array(sealed)),
  };
}

export async function decryptRelayEnvelope(
  key: CryptoKey,
  envelope: EncryptedEnvelope,
): Promise<string> {
  if (envelope.v !== RELAY_ENVELOPE_VERSION) {
    throw new Error(`Unsupported envelope version: ${envelope.v}`);
  }
  const subtle = getSubtle();
  const nonce = base64ToBytes(envelope.nonceBase64);
  const ciphertext = base64ToBytes(envelope.ciphertextBase64);
  const aad = buildEnvelopeAad(
    envelope.v,
    envelope.roomId,
    envelope.senderId,
    envelope.seq,
  );

  const plaintext = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(nonce),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    key,
    toArrayBuffer(ciphertext),
  );
  return new TextDecoder().decode(plaintext);
}

export class CompanionRelayClient {
  private ws: WebSocket | null = null;
  private keyPromise: Promise<CryptoKey>;
  private ratchetPromise: Promise<void> | null = null;
  private replayGuard = new RelayReplayGuard();
  private connectPromise: Promise<void> | null = null;
  private nextId = 1;
  private seq = 1;
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();
  private notificationListeners = new Map<
    string,
    Set<(params: unknown) => void>
  >();

  constructor(
    private readonly relayUrl: string,
    private readonly roomId: string,
    pairingSecretBase64: string,
    private readonly deviceId = `companion-${Math.random().toString(36).slice(2, 10)}`,
    private readonly createWebSocket: (url: string) => WebSocket = (url) =>
      new WebSocket(url),
  ) {
    this.keyPromise = deriveRelaySessionKey(pairingSecretBase64, roomId);
  }

  static fromPairingUri(
    uri: string,
    deviceId?: string,
    createWebSocket?: (url: string) => WebSocket,
  ): CompanionRelayClient {
    const { relayUrl, roomId, pairingSecretBase64 } = parseRelayPairingUri(uri);
    return new CompanionRelayClient(
      relayUrl,
      roomId,
      pairingSecretBase64,
      deviceId,
      createWebSocket,
    );
  }

  connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = new Promise<void>((resolve, reject) => {
      const socket = this.createWebSocket(this.relayUrl);
      this.ws = socket;

      const cleanupPending = (reason: string) => {
        for (const [, waiter] of this.pending) {
          waiter.reject(new Error(reason));
        }
        this.pending.clear();
      };

      socket.onopen = () => {
        socket.send(
          JSON.stringify({
            type: "register",
            roomId: this.roomId,
            role: "client",
            deviceId: this.deviceId,
          } satisfies RelayWireMessage),
        );
        this.connectPromise = null;
        resolve();
      };

      socket.onerror = () => {
        this.connectPromise = null;
        reject(new Error("Failed to connect to E2EE relay WebSocket"));
      };

      socket.onclose = () => {
        this.connectPromise = null;
        if (this.ws === socket) {
          this.ws = null;
        }
        cleanupPending("Companion relay WebSocket closed");
      };

      socket.onmessage = async (event) => {
        try {
          const wire = JSON.parse(String(event.data)) as RelayWireMessage;
          if (wire.type !== "envelope" || !wire.envelope) return;
          if (wire.envelope.roomId !== this.roomId) return;
          this.replayGuard.check(
            wire.envelope.senderId,
            wire.envelope.seq,
          );
          const key = await this.keyPromise;
          const plain = await decryptRelayEnvelope(key, wire.envelope);
          this.replayGuard.record(
            wire.envelope.senderId,
            wire.envelope.seq,
          );
          const rpc = JSON.parse(plain) as {
            id?: number;
            method?: string;
            params?: unknown;
            result?: unknown;
            error?: { message: string };
          };
          if (rpc.id === undefined && typeof rpc.method === "string") {
            const listeners = this.notificationListeners.get(rpc.method);
            if (listeners) {
              for (const listener of listeners) {
                listener(rpc.params);
              }
            }
            return;
          }
          if (rpc.id === undefined) return;
          const waiter = this.pending.get(rpc.id);
          if (!waiter) return;
          this.pending.delete(rpc.id);
          if (rpc.error) {
            waiter.reject(new Error(rpc.error.message));
          } else {
            waiter.resolve(rpc.result);
          }
        } catch {
          // Ignore malformed or undecryptable frames
        }
      };
    });

    return this.connectPromise;
  }

  async rotateSessionKeyEcdh(): Promise<void> {
    if (this.ratchetPromise) return this.ratchetPromise;
    const subtle = getSubtle();
    this.ratchetPromise = (async () => {
      const pair = await subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveBits"],
      );
      const rawPub = new Uint8Array(
        await subtle.exportKey("raw", pair.publicKey),
      );
      const reply = await this.call<{ publicKeyBase64: string }>(
        "companion.ecdhHello",
        { publicKeyBase64: bytesToBase64(rawPub) },
      );
      const peerRaw = base64ToBytes(reply.publicKeyBase64);
      const peerPub = await subtle.importKey(
        "raw",
        toArrayBuffer(peerRaw),
        { name: "ECDH", namedCurve: "P-256" },
        false,
        [],
      );
      const sharedBits = new Uint8Array(
        await subtle.deriveBits(
          { name: "ECDH", public: peerPub },
          pair.privateKey,
          256,
        ),
      );
      this.keyPromise = deriveRelaySessionKey(
        bytesToBase64(sharedBits),
        this.roomId,
      );
    })();
    try {
      await this.ratchetPromise;
    } finally {
      this.ratchetPromise = null;
    }
  }

  onNotification<T = unknown>(
    method: string,
    handler: (params: T) => void,
  ): () => void {
    let set = this.notificationListeners.get(method);
    if (!set) {
      set = new Set();
      this.notificationListeners.set(method, set);
    }
    const wrapped = handler as (params: unknown) => void;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
      if (set && set.size === 0) {
        this.notificationListeners.delete(method);
      }
    };
  }

  async call<T = unknown>(method: string, params?: unknown): Promise<T> {
    await this.connect();
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error("Companion relay WebSocket is not connected");
    }
    const key = await this.keyPromise;
    const id = this.nextId++;
    const seq = this.seq++;
    const rpcPayload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: params ?? null,
    });
    const envelope = await encryptRelayEnvelope(
      key,
      this.roomId,
      this.deviceId,
      seq,
      rpcPayload,
    );

    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
      });
      socket.send(
        JSON.stringify({
          type: "envelope",
          envelope,
        } satisfies RelayWireMessage),
      );
    });
  }

  close(): void {
    this.connectPromise = null;
    this.replayGuard.reset();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
