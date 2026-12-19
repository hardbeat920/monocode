import { describe, expect, it } from "vitest";
import {
  RelayReplayGuard,
  webCryptoBackend,
} from "@/features/connection/relayTransport.web";
import { Storage } from "@/platform/storage.web";
import { SecureStorage } from "@/platform/secureStorage.web";
import {
  canDictate,
  formatElapsed,
  insertDictation,
  meterLevel,
} from "@/features/sessions/dictation.web";

describe("storage.web", () => {
  it("persists and clears sync/async KV items and secure items", async () => {
    await Storage.setItem("pulse.test.key", "hello");
    expect(Storage.getItemSync("pulse.test.key")).toBe("hello");
    expect(await Storage.getItem("pulse.test.key")).toBe("hello");

    await Storage.removeItem("pulse.test.key");
    expect(Storage.getItemSync("pulse.test.key")).toBeNull();

    await SecureStorage.setItemAsync("pulse.identity", "{\"id\":1}");
    expect(await SecureStorage.getItemAsync("pulse.identity")).toBe("{\"id\":1}");
    await SecureStorage.deleteItemAsync("pulse.identity");
    expect(await SecureStorage.getItemAsync("pulse.identity")).toBeNull();
  });
});

describe("relayTransport.web", () => {
  it("derives AES-GCM key from pairing secret, encrypts/decrypts with AAD, and guards replays", async () => {
    const rawSecret = new Uint8Array(32).fill(7);
    const secretB64 = btoa(String.fromCharCode(...rawSecret));
    const roomId = "room-web-1";
    const key = await webCryptoBackend.deriveKey(secretB64, roomId);

    const envelope = await webCryptoBackend.encrypt(
      key,
      roomId,
      "web-client-1",
      1,
      JSON.stringify({ method: "workspace.list" }),
    );
    expect(envelope.v).toBe(1);
    expect(envelope.roomId).toBe(roomId);
    expect(envelope.seq).toBe(1);

    const plaintext = await webCryptoBackend.decrypt(key, envelope);
    expect(JSON.parse(plaintext)).toEqual({ method: "workspace.list" });

    // Tampered AAD metadata must fail GCM authentication.
    await expect(
      webCryptoBackend.decrypt(key, { ...envelope, seq: 2 }),
    ).rejects.toThrow();

    const guard = new RelayReplayGuard();
    guard.checkAndRecord("web-client-1", 1);
    guard.checkAndRecord("web-client-1", 2);
    expect(() => guard.checkAndRecord("web-client-1", 2)).toThrow();
    expect(() => guard.checkAndRecord("web-client-1", 0)).toThrow();
  });

  it("completes ephemeral P-256 ECDH key agreement yielding matching session keys", async () => {
    const roomId = "room-ecdh-1";
    const alice = await webCryptoBackend.createEcdhKeypair();
    const bob = await webCryptoBackend.createEcdhKeypair();

    const aliceKey = await webCryptoBackend.agreeEcdh(
      alice.handleId,
      bob.publicKeyBase64,
      roomId,
    );
    const bobKey = await webCryptoBackend.agreeEcdh(
      bob.handleId,
      alice.publicKeyBase64,
      roomId,
    );
    expect(aliceKey).toBe(bobKey);

    const msg = await webCryptoBackend.encrypt(aliceKey, roomId, "alice", 1, "secret-ping");
    expect(await webCryptoBackend.decrypt(bobKey, msg)).toBe("secret-ping");
  });
});

describe("dictation.web", () => {
  it("formats elapsed time, normalizes dB meters, and inserts text cleanly", () => {
    expect(typeof canDictate()).toBe("boolean");
    expect(formatElapsed(65_400)).toBe("1:05");
    expect(meterLevel(undefined)).toBe(0);
    expect(meterLevel(-30)).toBeCloseTo(0.5);
    expect(
      insertDictation("hello world", "pulse", { start: 5, end: 5 }),
    ).toEqual({
      text: "hello pulse world",
      cursor: 11,
    });
  });
});
