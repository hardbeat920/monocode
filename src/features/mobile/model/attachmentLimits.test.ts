import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  base64EncodedLength,
  checkInlineRequestLimit,
  DESKTOP_MAX_EMBED_BYTES,
  estimateRelayEnvelopeOverhead,
  estimateRelayFrameBytes,
  formatRelayServerError,
  maxInlineAttachmentBytes,
  maxRelayPlaintextBytes,
  PRODUCT_MAX_ATTACHMENTS,
  PRODUCT_MAX_FILE_BYTES,
  PRODUCT_MAX_TOTAL_BASE64,
  PRODUCT_MAX_TOTAL_RAW_BYTES,
  QUIC_REQUEST_LIMIT_BYTES,
  RELAY_ENVELOPE_OVERHEAD_BYTES,
  RELAY_GCM_TAG_BYTES,
  RELAY_MAX_FRAME_BYTES,
  resolveAttachmentTransport,
  utf8ByteLength,
} from "../../../../mobile/src/features/connection/attachmentLimits";
import {
  RelaySession,
  type RelayCryptoBackend,
  type RelayEnvelope,
} from "../../../../mobile/src/features/connection/relayCore";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");

function makeBase64OfLength(length: number): string {
  return "A".repeat(length);
}

describe("attachmentLimits", () => {
  it("derives relay inline limits using the double-base64 formula", () => {
    const pMax = maxRelayPlaintextBytes(RELAY_MAX_FRAME_BYTES, RELAY_ENVELOPE_OVERHEAD_BYTES);
    expect(pMax).toBe(
      Math.floor((RELAY_MAX_FRAME_BYTES - RELAY_ENVELOPE_OVERHEAD_BYTES) / 4) * 3 -
        RELAY_GCM_TAG_BYTES,
    );

    const bMax = maxInlineAttachmentBytes("relay");
    // 2 MiB frame -> ~1.12 MiB raw after double base64 + GCM tag + JSON margin
    expect(bMax).toBeGreaterThan(1.1 * 1024 * 1024);
    expect(bMax).toBeLessThan(1.15 * 1024 * 1024);

    // Every plaintext byte up to pMax fits inside RELAY_MAX_FRAME_BYTES
    expect(estimateRelayFrameBytes(pMax, RELAY_ENVELOPE_OVERHEAD_BYTES)).toBeLessThanOrEqual(
      RELAY_MAX_FRAME_BYTES,
    );
    // Crossing pMax + 3 exceeds RELAY_MAX_FRAME_BYTES
    expect(estimateRelayFrameBytes(pMax + 3, RELAY_ENVELOPE_OVERHEAD_BYTES)).toBeGreaterThan(
      RELAY_MAX_FRAME_BYTES,
    );
  });

  it("handles relay exact boundary just under and just over the frame limit", () => {
    const id = "00000000-0000-0000-0000-000000000000";
    const method = "conversation.send";
    const envelopeOverhead = estimateRelayEnvelopeOverhead("mc-room-1", "mobile-1");
    const pMax = maxRelayPlaintextBytes(RELAY_MAX_FRAME_BYTES, envelopeOverhead);

    const emptyParams = {
      conversationId: "conv-1",
      text: "hi",
      attachments: [{ name: "a.bin", mimeType: "application/octet-stream", data: "" }],
    };
    const emptyPlaintext = utf8ByteLength(
      JSON.stringify({ jsonrpc: "2.0", id, method, params: emptyParams }),
    );
    const exactBase64Fit = pMax - emptyPlaintext;

    const underParams = {
      ...emptyParams,
      attachments: [{ ...emptyParams.attachments[0], data: makeBase64OfLength(exactBase64Fit) }],
    };
    const under = checkInlineRequestLimit({
      transport: "relay",
      method,
      id,
      params: underParams,
      attachmentRawBytes: Math.floor((exactBase64Fit * 3) / 4),
      attachmentCount: 1,
      attachmentBase64Bytes: exactBase64Fit,
      envelopeOverheadBytes: envelopeOverhead,
    });
    expect(under.ok).toBe(true);
    expect(under.frameBytes).toBeLessThanOrEqual(RELAY_MAX_FRAME_BYTES);

    const overLen = exactBase64Fit + 4;
    const overParams = {
      ...emptyParams,
      attachments: [{ ...emptyParams.attachments[0], data: makeBase64OfLength(overLen) }],
    };
    const over = checkInlineRequestLimit({
      transport: "relay",
      method,
      id,
      params: overParams,
      attachmentRawBytes: Math.floor((overLen * 3) / 4),
      attachmentCount: 1,
      attachmentBase64Bytes: overLen,
      envelopeOverheadBytes: envelopeOverhead,
    });
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.code).toBe("TOO_LARGE");
      expect(over.message).toMatch(/This file is 1\.1 MB/);
      expect(over.message).toMatch(/Over relay the limit is about 1\.1 MB per message/);
    }
  });

  it("checks the whole serialized request (text + multiple files) over relay", () => {
    const id = "cmd-1";
    const method = "conversation.send";
    const chunkLen = base64EncodedLength(700 * 1024); // ~0.7 MB each, ~1.4 MB combined
    const params = {
      conversationId: "conv-1",
      text: "Please review both files",
      attachments: [
        { name: "one.pdf", mimeType: "application/pdf", data: makeBase64OfLength(chunkLen) },
        { name: "two.pdf", mimeType: "application/pdf", data: makeBase64OfLength(chunkLen) },
      ],
    };
    const result = checkInlineRequestLimit({
      transport: "relay",
      method,
      id,
      params,
      attachmentRawBytes: 2 * 700 * 1024,
      attachmentCount: 2,
      attachmentBase64Bytes: 2 * chunkLen,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toMatch(/^These files are 1\.4 MB\./);
    }

    // Small file + huge prompt text must also be rejected cleanly
    const textHeavy = checkInlineRequestLimit({
      transport: "relay",
      method,
      id,
      params: {
        conversationId: "conv-1",
        text: "x".repeat(1_600_000),
        attachments: [{ name: "tiny.txt", mimeType: "text/plain", data: "aGk=" }],
      },
      attachmentRawBytes: 2,
      attachmentCount: 1,
      attachmentBase64Bytes: 4,
    });
    expect(textHeavy.ok).toBe(false);
    if (!textHeavy.ok) {
      expect(textHeavy.message).toMatch(/with your message text/);
    }
  });

  it("handles QUIC/LAN boundaries against PRODUCT_MAX_TOTAL_BASE64 and REQUEST_LIMIT", () => {
    const id = "cmd-lan";
    const method = "session.start";
    const under = checkInlineRequestLimit({
      transport: "quic",
      method,
      id,
      params: { projectId: "p1", text: "hi" },
      attachmentRawBytes: PRODUCT_MAX_TOTAL_RAW_BYTES,
      attachmentCount: 2,
      attachmentBase64Bytes: PRODUCT_MAX_TOTAL_BASE64,
    });
    expect(under.ok).toBe(true);

    const over = checkInlineRequestLimit({
      transport: "quic",
      method,
      id,
      params: { projectId: "p1", text: "hi" },
      attachmentRawBytes: PRODUCT_MAX_TOTAL_RAW_BYTES + 3,
      attachmentCount: 2,
      attachmentBase64Bytes: PRODUCT_MAX_TOTAL_BASE64 + 4,
    });
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.code).toBe("TOO_LARGE");
      expect(over.message).toMatch(/Over LAN the limit is about/);
    }
  });

  it("resolves active transport safely and maps relay frame-size errors", () => {
    expect(resolveAttachmentTransport("relay", true)).toBe("relay");
    expect(resolveAttachmentTransport("quic", false)).toBe("quic");
    expect(resolveAttachmentTransport("none", true)).toBe("quic");
    expect(resolveAttachmentTransport("none", false)).toBe("relay");

    expect(formatRelayServerError("Relay frame exceeds size limit")).toMatch(
      /too large to send over relay/i,
    );
    expect(formatRelayServerError("Room peer limit reached")).toBe("Room peer limit reached");
  });

  it("keeps transport and product constants in sync with Rust and desktop sources", () => {
    const relayServer = readFileSync(
      resolve(REPO_ROOT, "crates/pulsecode-daemon/src/relay_server.rs"),
      "utf8",
    );
    expect(relayServer).toContain("const MAX_RELAY_FRAME_BYTES: usize = 2 * 1024 * 1024;");
    expect(RELAY_MAX_FRAME_BYTES).toBe(2 * 1024 * 1024);

    const mobileLink = readFileSync(resolve(REPO_ROOT, "crates/mobile-link/src/lib.rs"), "utf8");
    expect(mobileLink).toContain("pub const REQUEST_LIMIT: usize = 32 * 1024 * 1024;");
    expect(QUIC_REQUEST_LIMIT_BYTES).toBe(32 * 1024 * 1024);

    const desktopStaging = readFileSync(
      resolve(REPO_ROOT, "src/features/sessions/model/attachments.ts"),
      "utf8",
    );
    expect(desktopStaging).toContain("export const MAX_EMBED_BYTES = 20 * 1024 * 1024;");
    expect(DESKTOP_MAX_EMBED_BYTES).toBe(20 * 1024 * 1024);

    const desktopMobile = readFileSync(
      resolve(REPO_ROOT, "src/features/mobile/model/mobileAttachments.ts"),
      "utf8",
    );
    expect(desktopMobile).toContain("const MAX_MOBILE_ATTACHMENTS = 10;");
    expect(PRODUCT_MAX_ATTACHMENTS).toBe(10);
    expect(PRODUCT_MAX_FILE_BYTES).toBe(10 * 1024 * 1024);
    expect(PRODUCT_MAX_TOTAL_BASE64).toBe(24 * 1024 * 1024);
  });
});

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(_url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    });
  }

  send(data: string): void {
    this.sent.push(data);
    const parsed = JSON.parse(data) as { type?: string; roomId?: string; role?: string };
    if (parsed.type === "register") {
      queueMicrotask(() => {
        this.onmessage?.({
          data: JSON.stringify({
            type: "registered",
            roomId: parsed.roomId,
            role: parsed.role,
            peerCount: 1,
          }),
        });
      });
    }
  }

  emitServerError(message: string): void {
    this.onmessage?.({ data: JSON.stringify({ type: "error", message }) });
  }

  emitEnvelope(envelope: RelayEnvelope): void {
    this.onmessage?.({ data: JSON.stringify({ type: "envelope", envelope }) });
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe("RelaySession pre-flight and post-register error handling", () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    globalThis.WebSocket = originalWebSocket;
    vi.restoreAllMocks();
  });

  function createFakeCrypto(): { crypto: RelayCryptoBackend; encryptCalls: number } {
    const state = { encryptCalls: 0 };
    const crypto: RelayCryptoBackend = {
      async deriveKey() {
        return "key";
      },
      async encrypt(_key, roomId, senderId, seq, plaintext) {
        state.encryptCalls += 1;
        return {
          v: 1,
          roomId,
          senderId,
          seq,
          nonceBase64: "AAAAAAAAAAAAAAAA",
          ciphertextBase64: Buffer.from(plaintext, "utf8").toString("base64"),
        };
      },
      async decrypt(_key, envelope) {
        return Buffer.from(envelope.ciphertextBase64, "base64").toString("utf8");
      },
      async createEcdhKeypair() {
        return { handleId: 1, publicKeyBase64: "" };
      },
      async agreeEcdh() {
        return "key";
      },
    };
    return {
      crypto,
      get encryptCalls() {
        return state.encryptCalls;
      },
    };
  }

  it("rejects oversized relay requests before encrypting or sending any frame", async () => {
    const fakeCrypto = createFakeCrypto();
    const session = new RelaySession(
      { url: "ws://127.0.0.1:9999", room: "room-1", secret: "secret" },
      "mobile-1",
      fakeCrypto.crypto,
    );
    await session.ensureConnected();
    // Wait for the background ECDH hello microtask if any
    await new Promise((r) => setTimeout(r, 10));
    const ws = FakeWebSocket.instances[0];
    const sentBefore = ws.sent.length;
    const encryptBefore = fakeCrypto.encryptCalls;

    await expect(
      session.request("conversation.send", {
        conversationId: "conv-1",
        text: "big file",
        attachments: [
          {
            name: "big.pdf",
            mimeType: "application/pdf",
            data: makeBase64OfLength(3 * 1024 * 1024),
          },
        ],
      }),
    ).rejects.toThrow(/Over relay the limit is about 1\.1 MB per message/);

    expect(fakeCrypto.encryptCalls).toBe(encryptBefore);
    expect(ws.sent.length).toBe(sentBefore);
    session.close();
  });

  it("surfaces post-register frame-limit errors immediately to the largest in-flight request", async () => {
    const fakeCrypto = createFakeCrypto();
    const session = new RelaySession(
      { url: "ws://127.0.0.1:9999", room: "room-1", secret: "secret" },
      "mobile-1",
      fakeCrypto.crypto,
    );
    await session.ensureConnected();
    const ws = FakeWebSocket.instances[0];

    const smallReq = session.request<{ ok: boolean }>("conversation.read", { conversationId: "c1" }, "small-1");
    const largeReq = session.request(
      "conversation.send",
      {
        conversationId: "c1",
        text: "a".repeat(1000),
      },
      "large-1",
    );

    await new Promise((r) => setTimeout(r, 10));
    ws.emitServerError("Relay frame exceeds size limit");

    await expect(largeReq).rejects.toThrow(/too large to send over relay/i);

    // Small unrelated request must still be able to complete normally.
    ws.emitEnvelope({
      v: 1,
      roomId: "room-1",
      senderId: "daemon-1",
      seq: 1,
      nonceBase64: "AAAAAAAAAAAAAAAA",
      ciphertextBase64: Buffer.from(
        JSON.stringify({ jsonrpc: "2.0", id: "small-1", result: { ok: true } }),
        "utf8",
      ).toString("base64"),
    });
    await expect(smallReq).resolves.toEqual({ ok: true });
    session.close();
  });

  it("fails all pending requests immediately on other post-register relay errors", async () => {
    const fakeCrypto = createFakeCrypto();
    const session = new RelaySession(
      { url: "ws://127.0.0.1:9999", room: "room-1", secret: "secret" },
      "mobile-1",
      fakeCrypto.crypto,
    );
    await session.ensureConnected();
    const ws = FakeWebSocket.instances[0];

    const req1 = session.request("conversation.read", { conversationId: "c1" }, "id-1");
    const req2 = session.request("workspace.list", {}, "id-2");
    await new Promise((r) => setTimeout(r, 10));
    ws.emitServerError("Envelope roomId mismatch");

    await expect(req1).rejects.toThrow("Envelope roomId mismatch");
    await expect(req2).rejects.toThrow("Envelope roomId mismatch");
    session.close();
  });
});
