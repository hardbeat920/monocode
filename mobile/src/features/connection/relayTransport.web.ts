import {
  RELAY_ENVELOPE_VERSION,
  RELAY_HKDF_INFO,
  RelaySession,
  type RelayConfig,
  type RelayCryptoBackend,
  type RelayEnvelope,
} from "./relayCore";

export type { RelayConfig, RelayConnectionState, RelayEnvelope } from "./relayCore";
export { RelayReplayGuard, RelaySession } from "./relayCore";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ecdhHandles = new Map<string, CryptoKeyPair>();
let nextHandleId = 1;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.trim();
  const bin = atob(clean);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function requireSubtleCrypto(): SubtleCrypto {
  if (typeof globalThis === "undefined" || !globalThis.crypto?.subtle) {
    throw new Error(
      "Web Crypto is unavailable on plain HTTP LAN URLs. Open the Web Companion over HTTPS or localhost.",
    );
  }
  return globalThis.crypto.subtle;
}

async function hkdfDeriveAesKeyBase64(secretBytes: Uint8Array<ArrayBuffer>, roomId: string): Promise<string> {
  if (secretBytes.byteLength < 16) {
    throw new Error("Pairing secret must be at least 16 bytes");
  }
  const subtle = requireSubtleCrypto();
  const keyMaterial = await subtle.importKey("raw", secretBytes, "HKDF", false, [
    "deriveBits",
  ]);
  const bits = await subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode(roomId),
      info: encoder.encode(RELAY_HKDF_INFO),
    },
    keyMaterial,
    256,
  );
  return encodeBase64(new Uint8Array(bits));
}

async function importAesKey(keyBase64: string): Promise<CryptoKey> {
  const raw = decodeBase64(keyBase64);
  if (raw.byteLength !== 32) {
    throw new Error("Session key must be 32 bytes");
  }
  return requireSubtleCrypto().importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export const webCryptoBackend: RelayCryptoBackend = {
  async deriveKey(pairingSecretBase64: string, roomId: string): Promise<string> {
    const secret = decodeBase64(pairingSecretBase64);
    return hkdfDeriveAesKeyBase64(secret, roomId);
  },

  async encrypt(
    keyBase64: string,
    roomId: string,
    senderId: string,
    seq: number,
    plaintext: string,
  ): Promise<RelayEnvelope> {
    const aesKey = await importAesKey(keyBase64);
    const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
    const aad = encoder.encode(`${RELAY_ENVELOPE_VERSION}:${roomId}:${senderId}:${seq}`);
    const sealed = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: aad,
      },
      aesKey,
      encoder.encode(plaintext),
    );
    return {
      v: RELAY_ENVELOPE_VERSION,
      roomId,
      senderId,
      seq,
      nonceBase64: encodeBase64(iv),
      ciphertextBase64: encodeBase64(new Uint8Array(sealed)),
    };
  },

  async decrypt(keyBase64: string, envelope: RelayEnvelope): Promise<string> {
    if (envelope.v !== RELAY_ENVELOPE_VERSION) {
      throw new Error(`Unsupported envelope version: ${envelope.v}`);
    }
    const aesKey = await importAesKey(keyBase64);
    const iv = decodeBase64(envelope.nonceBase64);
    const ciphertext = decodeBase64(envelope.ciphertextBase64);
    const aad = encoder.encode(
      `${envelope.v}:${envelope.roomId}:${envelope.senderId}:${envelope.seq}`,
    );
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: aad,
      },
      aesKey,
      ciphertext,
    );
    return decoder.decode(plain);
  },

  async createEcdhKeypair(): Promise<{ handleId: string; publicKeyBase64: string }> {
    const subtle = requireSubtleCrypto();
    const pair = await subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    const rawPub = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
    const handleId = `web-ecdh-${nextHandleId++}`;
    ecdhHandles.set(handleId, pair);
    return {
      handleId,
      publicKeyBase64: encodeBase64(rawPub),
    };
  },

  async agreeEcdh(
    handleId: number | string,
    peerPublicKeyBase64: string,
    roomId: string,
  ): Promise<string> {
    const key = String(handleId);
    const pair = ecdhHandles.get(key);
    ecdhHandles.delete(key);
    if (!pair) {
      throw new Error("Unknown ECDH handle");
    }
    const peerRaw = decodeBase64(peerPublicKeyBase64);
    const peerPub = await crypto.subtle.importKey(
      "raw",
      peerRaw,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    const sharedBits = await crypto.subtle.deriveBits(
      { name: "ECDH", public: peerPub },
      pair.privateKey,
      256,
    );
    return hkdfDeriveAesKeyBase64(new Uint8Array(sharedBits), roomId);
  },
};

export function createRelaySession(config: RelayConfig, deviceId: string): RelaySession {
  return new RelaySession(config, deviceId, webCryptoBackend);
}
