import { nativeCall } from "./nativeLink";
import {
  RelaySession,
  type RelayConfig,
  type RelayCryptoBackend,
  type RelayEnvelope,
} from "./relayCore";

export type { RelayConfig, RelayConnectionState, RelayEnvelope } from "./relayCore";
export { RelayReplayGuard, RelaySession } from "./relayCore";

const nativeCryptoBackend: RelayCryptoBackend = {
  async deriveKey(pairingSecretBase64: string, roomId: string): Promise<string> {
    const res = await nativeCall<{ keyBase64: string }>({
      operation: "relayDeriveKey",
      pairingSecretBase64,
      roomId,
    });
    return res.keyBase64;
  },

  async encrypt(
    keyBase64: string,
    roomId: string,
    senderId: string,
    seq: number,
    plaintext: string,
  ): Promise<RelayEnvelope> {
    return nativeCall<RelayEnvelope>({
      operation: "relayEncrypt",
      keyBase64,
      roomId,
      senderId,
      seq,
      plaintext,
    });
  },

  async decrypt(keyBase64: string, envelope: RelayEnvelope): Promise<string> {
    const res = await nativeCall<{ plaintext: string }>({
      operation: "relayDecrypt",
      keyBase64,
      envelope,
    });
    return res.plaintext;
  },

  async createEcdhKeypair(): Promise<{ handleId: number; publicKeyBase64: string }> {
    return nativeCall<{ handleId: number; publicKeyBase64: string }>({
      operation: "relayEcdhKeypair",
    });
  },

  async agreeEcdh(
    handleId: number | string,
    peerPublicKeyBase64: string,
    roomId: string,
  ): Promise<string> {
    const res = await nativeCall<{ keyBase64: string }>({
      operation: "relayEcdhAgree",
      handleId: Number(handleId),
      peerPublicKeyBase64,
      roomId,
    });
    return res.keyBase64;
  },
};

export function createRelaySession(config: RelayConfig, deviceId: string): RelaySession {
  return new RelaySession(config, deviceId, nativeCryptoBackend);
}
