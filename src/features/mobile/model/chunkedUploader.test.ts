import { describe, expect, it, vi } from "vitest";
import {
  estimateRelayFrameBytes,
  RELAY_MAX_FRAME_BYTES,
  utf8ByteLength,
} from "../../../../mobile/src/features/connection/attachmentLimits";
import {
  createUploadError,
  DEFAULT_CHUNK_TARGET_BYTES,
  deriveChunkSize,
  isAbortError,
  parseAttachmentError,
  sliceBase64Chunk,
  supportsChunkedAttachments,
  uploadAttachmentsChunked,
  type AttachmentErrorCode,
  type ResumableUploadEntry,
  type UploadProgress,
} from "../../../../mobile/src/features/connection/chunkedUploader";

describe("chunkedUploader", () => {
  it("derives chunk sizes that always fit inside relay and tiny transport limits", () => {
    const relayChunk = deriveChunkSize("relay");
    expect(relayChunk).toBe(DEFAULT_CHUNK_TARGET_BYTES);
    expect(relayChunk % 3).toBe(0);

    const samplePayload = JSON.stringify({
      jsonrpc: "2.0",
      id: "00000000-0000-0000-0000-000000000000",
      method: "attachments.chunk",
      params: {
        uploadId: "up-1234567890",
        index: 15,
        dataBase64: "A".repeat(Math.ceil(relayChunk / 3) * 4),
      },
    });
    expect(estimateRelayFrameBytes(utf8ByteLength(samplePayload))).toBeLessThanOrEqual(
      RELAY_MAX_FRAME_BYTES,
    );

    // Tiny fake transport forces chunk size down to fit its frame limit.
    const tinyFrameLimit = 10 * 1024;
    const tinyChunk = deriveChunkSize("relay", { maxFrameBytes: tinyFrameLimit });
    expect(tinyChunk).toBeGreaterThan(0);
    expect(tinyChunk).toBeLessThan(tinyFrameLimit);
    const tinyPayload = JSON.stringify({
      jsonrpc: "2.0",
      id: "00000000-0000-0000-0000-000000000000",
      method: "attachments.chunk",
      params: {
        uploadId: "up-tiny",
        index: 0,
        dataBase64: "A".repeat(Math.ceil(tinyChunk / 3) * 4),
      },
    });
    expect(estimateRelayFrameBytes(utf8ByteLength(tinyPayload))).toBeLessThanOrEqual(
      tinyFrameLimit,
    );
  });

  it("slices base64 accurately for both multiple-of-3 and arbitrary chunk sizes", () => {
    const original = Buffer.from("The quick brown fox jumps over the lazy dog! 1234567890");
    const fullB64 = original.toString("base64");

    for (const chunkSize of [9, 12, 7, 10, 1]) {
      const rebuilt: Buffer[] = [];
      for (let offset = 0; offset < original.length; offset += chunkSize) {
        const len = Math.min(chunkSize, original.length - offset);
        const pieceB64 = sliceBase64Chunk(fullB64, offset, len);
        rebuilt.push(Buffer.from(pieceB64, "base64"));
      }
      expect(Buffer.concat(rebuilt).equals(original)).toBe(true);
    }
  });

  it("uploads with sliding window, honors receiver-lowered chunkSize, and reports progress", async () => {
    const bytes = Buffer.alloc(100, 0x42);
    const b64 = bytes.toString("base64");
    const received = new Map<number, Buffer>();
    let inFlight = 0;
    let peakInFlight = 0;
    const progressEvents: UploadProgress[] = [];

    const call = vi.fn(async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      if (method === "attachments.begin") {
        // Receiver lowers chunkSize to 20 and maxInFlight to 2.
        return {
          uploadId: params.uploadId,
          accepted: true,
          chunkSize: 20,
          chunkCount: 5,
          maxInFlight: 2,
        } as T;
      }
      if (method === "attachments.chunk") {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        received.set(params.index as number, Buffer.from(params.dataBase64 as string, "base64"));
        inFlight -= 1;
        return { uploadId: params.uploadId, index: params.index } as T;
      }
      if (method === "attachments.commit") {
        return {
          uploadId: params.uploadId,
          attachmentId: "att-abc123",
          verified: false,
        } as T;
      }
      throw new Error(`Unexpected method ${method}`);
    });

    const ids = await uploadAttachmentsChunked(
      [{ id: "f1", name: "report.pdf", mimeType: "application/pdf", size: bytes.length, data: b64 }],
      call,
      {
        transport: "relay",
        maxInFlight: 3,
        createUploadId: () => "up-1",
        onProgress: (p) => progressEvents.push(p),
      },
    );

    expect(ids).toEqual(["att-abc123"]);
    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(received.size).toBe(5);
    const assembled = Buffer.concat([0, 1, 2, 3, 4].map((i) => received.get(i)!));
    expect(assembled.equals(bytes)).toBe(true);
    expect(progressEvents.some((p) => p.percent === 100)).toBe(true);
    expect(progressEvents.at(-1)?.phase).toBe("committing");
  });

  it("retries failed chunks and resumes via status without resending received chunks", async () => {
    const bytes = Buffer.alloc(60, 0x7a);
    const serverChunks = new Set<number>();
    const chunkAttempts = new Map<number, number>();

    const call = vi.fn(async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      if (method === "attachments.begin") {
        return { uploadId: "up-r", accepted: true, chunkSize: 20, chunkCount: 3, maxInFlight: 1 } as T;
      }
      if (method === "attachments.chunk") {
        const idx = params.index as number;
        const n = (chunkAttempts.get(idx) ?? 0) + 1;
        chunkAttempts.set(idx, n);
        // Chunk 1 drops after being accepted by desktop (lost ack), then status confirms it.
        if (idx === 1 && n === 1) {
          serverChunks.add(1);
          throw new Error("Relay connection closed");
        }
        serverChunks.add(idx);
        return { uploadId: "up-r", index: idx } as T;
      }
      if (method === "attachments.status") {
        return {
          uploadId: "up-r",
          receivedIndexes: Array.from(serverChunks).sort((a, b) => a - b),
          chunkSize: 20,
          chunkCount: 3,
        } as T;
      }
      if (method === "attachments.commit") {
        return { uploadId: "up-r", attachmentId: "att-resume", verified: false } as T;
      }
      throw new Error(`Unexpected ${method}`);
    });

    const ids = await uploadAttachmentsChunked(
      [{ id: "f1", name: "a.bin", mimeType: "application/octet-stream", size: 60, data: bytes.toString("base64") }],
      call,
      {
        transport: "relay",
        sleep: async () => undefined,
        createUploadId: () => "up-r",
      },
    );

    expect(ids).toEqual(["att-resume"]);
    // Chunk 1 was confirmed received by status, so it must NOT have been sent a second time!
    expect(chunkAttempts.get(1)).toBe(1);
    expect(chunkAttempts.get(0)).toBe(1);
    expect(chunkAttempts.get(2)).toBe(1);
  });

  it("aborts remote upload cleanly when canceled", async () => {
    const controller = new AbortController();
    const methods: string[] = [];

    const call = vi.fn(async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      methods.push(method);
      if (method === "attachments.begin") {
        return { uploadId: "up-c", accepted: true, chunkSize: 10, chunkCount: 3, maxInFlight: 1 } as T;
      }
      if (method === "attachments.chunk") {
        controller.abort();
        throw new Error("Upload canceled");
      }
      if (method === "attachments.abort") {
        return { uploadId: params.uploadId, aborted: true } as T;
      }
      throw new Error(`Unexpected ${method}`);
    });

    let caught: unknown;
    try {
      await uploadAttachmentsChunked(
        [{ id: "f1", name: "cancel.bin", mimeType: "application/octet-stream", size: 30, data: Buffer.alloc(30, 1).toString("base64") }],
        call,
        {
          transport: "relay",
          signal: controller.signal,
          createUploadId: () => "up-c",
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(isAbortError(caught)).toBe(true);
    expect(methods).toContain("attachments.abort");
  });

  it("maps every required error code and detects desktop capability flags", () => {
    const codes: AttachmentErrorCode[] = [
      "TOO_LARGE",
      "TOO_MANY_UPLOADS",
      "QUOTA_EXCEEDED",
      "BAD_INDEX",
      "INCOMPLETE",
      "HASH_MISMATCH",
      "EXPIRED",
      "UNSUPPORTED",
      "INTERNAL",
    ];
    for (const code of codes) {
      const parsed = parseAttachmentError(new Error(`[${code}] detail`));
      expect(parsed.code).toBe(code);
      const userErr = createUploadError(new Error(`[${code}] detail`));
      expect(userErr.message.length).toBeGreaterThan(5);
      expect(userErr.message).not.toContain(`[${code}]`);
    }

    expect(parseAttachmentError(new Error("Unsupported mobile operation")).code).toBe("UNSUPPORTED");
    expect(parseAttachmentError(new Error("Relay method not permitted: attachments.begin")).code).toBe("UNSUPPORTED");

    expect(supportsChunkedAttachments({ attachmentsChunked: true })).toBe(true);
    expect(supportsChunkedAttachments({ capabilities: ["attachments.chunked.v1"] })).toBe(true);
    expect(supportsChunkedAttachments({})).toBe(false);
  });

  it("survives a 10s disconnect and resumes only missing chunks without resending acked ones", async () => {
    const bytes = Buffer.alloc(60, 0x33);
    const serverChunks = new Set<number>();
    const chunkSends = new Map<number, number>();
    const phases: string[] = [];
    let fakeNow = 1_000;
    let offlineUntil = 0;

    const call = vi.fn(async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      if (method === "attachments.begin") {
        return { uploadId: "up-10s", accepted: true, chunkSize: 20, chunkCount: 3, maxInFlight: 1 } as T;
      }
      if (method === "attachments.status") {
        if (fakeNow < offlineUntil) throw new Error("Relay connection closed");
        return {
          uploadId: "up-10s",
          receivedIndexes: Array.from(serverChunks).sort((a, b) => a - b),
          chunkSize: 20,
          chunkCount: 3,
        } as T;
      }
      if (method === "attachments.chunk") {
        const idx = params.index as number;
        chunkSends.set(idx, (chunkSends.get(idx) ?? 0) + 1);
        if (idx === 0) {
          serverChunks.add(0);
          return { uploadId: "up-10s", index: 0 } as T;
        }
        if (idx === 1 && offlineUntil === 0) {
          // Simulate a 10s outage right after chunk 0 succeeded.
          offlineUntil = fakeNow + 10_000;
          throw new Error("Relay connection closed");
        }
        if (fakeNow < offlineUntil) {
          throw new Error("Relay connection closed");
        }
        serverChunks.add(idx);
        return { uploadId: "up-10s", index: idx } as T;
      }
      if (method === "attachments.commit") {
        return { uploadId: "up-10s", attachmentId: "att-10s", verified: false } as T;
      }
      throw new Error(`Unexpected ${method}`);
    });

    const ids = await uploadAttachmentsChunked(
      [{ id: "f1", name: "ten.bin", mimeType: "application/octet-stream", size: 60, data: bytes.toString("base64") }],
      call,
      {
        transport: "relay",
        resumeDeadlineMs: 60_000,
        now: () => fakeNow,
        sleep: async (ms) => {
          fakeNow += ms;
        },
        onProgress: (p) => phases.push(p.phase),
        createUploadId: () => "up-10s",
      },
    );

    expect(ids).toEqual(["att-10s"]);
    expect(phases).toContain("retrying");
    // Chunk 0 was already acked before the 10s outage -> sent exactly once!
    expect(chunkSends.get(0)).toBe(1);
    expect(chunkSends.get(2)).toBe(1);
  });

  it("keeps remote upload alive past 60s deadline and reuses uploadId on manual retry", async () => {
    const bytes = Buffer.alloc(60, 0x55);
    const file = {
      id: "f1",
      name: "retry.pdf",
      mimeType: "application/pdf",
      size: 60,
      data: bytes.toString("base64"),
    };
    const resumable = new Map<string, ResumableUploadEntry>();
    const serverChunks = new Set<number>();
    const chunkSends = new Map<number, number>();
    let beginCalls = 0;
    let abortCalls = 0;
    let fakeNow = 0;
    let isOffline = false;

    const call = vi.fn(async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      if (method === "attachments.begin") {
        beginCalls += 1;
        return { uploadId: `up-manual-${beginCalls}`, accepted: true, chunkSize: 20, chunkCount: 3, maxInFlight: 1 } as T;
      }
      if (method === "attachments.abort") {
        abortCalls += 1;
        return { uploadId: params.uploadId, aborted: true } as T;
      }
      if (method === "attachments.status") {
        if (isOffline) throw new Error("Relay connection closed");
        return {
          uploadId: params.uploadId,
          receivedIndexes: Array.from(serverChunks).sort((a, b) => a - b),
          chunkSize: 20,
          chunkCount: 3,
        } as T;
      }
      if (method === "attachments.chunk") {
        const idx = params.index as number;
        chunkSends.set(idx, (chunkSends.get(idx) ?? 0) + 1);
        if (idx === 0) {
          serverChunks.add(0);
          return { uploadId: params.uploadId, index: 0 } as T;
        }
        if (isOffline) throw new Error("Relay connection closed");
        serverChunks.add(idx);
        return { uploadId: params.uploadId, index: idx } as T;
      }
      if (method === "attachments.commit") {
        return { uploadId: params.uploadId, attachmentId: "att-manual", verified: false } as T;
      }
      throw new Error(`Unexpected ${method}`);
    });

    // First send drops permanently past the 60s resume deadline.
    isOffline = true;
    await expect(
      uploadAttachmentsChunked([file], call, {
        transport: "relay",
        resumeDeadlineMs: 60_000,
        resumableUploads: resumable,
        now: () => fakeNow,
        sleep: async (ms) => {
          fakeNow += ms;
        },
        createUploadId: () => "up-manual-1",
      }),
    ).rejects.toThrow(/Tap Send again to resume/i);

    // Must NOT abort the remote upload so manual retry can resume within TTL!
    expect(abortCalls).toBe(0);
    expect(resumable.size).toBe(1);

    // User reconnects and taps Send again -> reuses up-manual-1, skips chunk 0!
    isOffline = false;
    chunkSends.clear();
    const ids = await uploadAttachmentsChunked([file], call, {
      transport: "relay",
      resumableUploads: resumable,
      now: () => fakeNow,
      sleep: async (ms) => {
        fakeNow += ms;
      },
      createUploadId: () => "up-manual-SHOULD-NOT-BE-USED",
    });

    expect(ids).toEqual(["att-manual"]);
    expect(beginCalls).toBe(1);
    expect(chunkSends.get(0)).toBeUndefined();
    expect(chunkSends.get(1)).toBe(1);
    expect(chunkSends.get(2)).toBe(1);
    expect(resumable.size).toBe(0);
  });
});
