import { describe, expect, it } from "vitest";
import {
  bytesToBase64,
  CompanionRelayClient,
  decryptRelayEnvelope,
  deriveRelaySessionKey,
  encryptRelayEnvelope,
  parseRelayPairingUri,
  RelayReplayGuard,
  type RelayWireMessage,
} from "./relayClient";

class MockRelayWebSocket {
  static OPEN = 1;
  readyState = MockRelayWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  private hostKeyPromise: Promise<CryptoKey>;

  constructor(
    public readonly url: string,
    secretB64: string,
    private readonly roomId: string,
  ) {
    this.hostKeyPromise = deriveRelaySessionKey(secretB64, roomId);
    queueMicrotask(() => {
      this.onopen?.();
    });
  }

  send(payload: string) {
    const wire = JSON.parse(payload) as RelayWireMessage;
    if (wire.type !== "envelope" || !wire.envelope) return;

    void (async () => {
      const key = await this.hostKeyPromise;
      const plain = await decryptRelayEnvelope(key, wire.envelope!);
      const req = JSON.parse(plain) as { id: number; method: string };
      const resp = JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        result: { status: "ok", via: "e2ee-relay", method: req.method },
      });
      const respEnv = await encryptRelayEnvelope(
        key,
        this.roomId,
        "host-1",
        99,
        resp,
      );
      this.onmessage?.({
        data: JSON.stringify({
          type: "envelope",
          envelope: respEnv,
        } satisfies RelayWireMessage),
      });
    })();
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe("CompanionRelayClient E2EE", () => {
  const secretB64 = bytesToBase64(new Uint8Array(32).fill(7));

  it("parses pairing URIs and rejects tampered AAD", async () => {
    const uri = `pulsecode://relay?url=${encodeURIComponent("ws://127.0.0.1:8787")}&room=room-1&secret=${encodeURIComponent(secretB64)}`;
    expect(parseRelayPairingUri(uri)).toEqual({
      relayUrl: "ws://127.0.0.1:8787",
      roomId: "room-1",
      pairingSecretBase64: secretB64,
    });

    const key = await deriveRelaySessionKey(secretB64, "room-1");
    const env = await encryptRelayEnvelope(
      key,
      "room-1",
      "phone-1",
      1,
      "secret-rpc",
    );
    expect(await decryptRelayEnvelope(key, env)).toBe("secret-rpc");

    await expect(
      decryptRelayEnvelope(key, { ...env, seq: 2 }),
    ).rejects.toThrow();
  });

  it("encrypts RPC requests and decrypts responses end-to-end", async () => {
    const uri = `pulsecode://relay?url=${encodeURIComponent("ws://127.0.0.1:8787")}&room=room-e2ee&secret=${encodeURIComponent(secretB64)}`;
    const client = CompanionRelayClient.fromPairingUri(
      uri,
      "phone-test",
      (url) =>
        new MockRelayWebSocket(url, secretB64, "room-e2ee") as unknown as WebSocket,
    );

    const res = await client.call<{ status: string; via: string; method: string }>(
      "system.health",
    );
    expect(res).toEqual({
      status: "ok",
      via: "e2ee-relay",
      method: "system.health",
    });
    client.close();
  });

  it("enforces monotonic replay sequences per sender", () => {
    const guard = new RelayReplayGuard();
    expect(() => guard.checkAndRecord("host-1", 0)).toThrow();
    expect(() => guard.checkAndRecord("host-1", 1)).not.toThrow();
    expect(() => guard.checkAndRecord("host-1", 1)).toThrow(/Replayed/);
    expect(() => guard.checkAndRecord("host-1", 3)).not.toThrow();
    expect(() => guard.checkAndRecord("host-1", 2)).toThrow(/Replayed/);
    expect(() => guard.checkAndRecord("host-2", 1)).not.toThrow();
  });
});
