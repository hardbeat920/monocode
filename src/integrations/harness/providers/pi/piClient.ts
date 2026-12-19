import { writeChild } from "../../core/child";
import { parseJsonLine, parseRpcResponse, stringField } from "./piProtocol";

type Pending = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
};

type ChunkBuffer = {
  count: number;
  parts: (Uint8Array | undefined)[];
  received: number;
  bytes: number;
};

const DEFAULT_MAX_REASSEMBLED_BYTES = 64 * 1024 * 1024;
const MAX_CHUNKS_PER_FRAME = 4096;

function decodeBase64Bytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * JSONL request/response multiplexer for `pi --mode rpc` and the identical
 * `omp --mode rpc`. Agent events and extension UI frames go to `onFrame`.
 */
export class PiRpc {
  private nextId = 1;
  private readonly pending = new Map<string, Pending>();
  private readonly chunks = new Map<string, ChunkBuffer>();
  private readonly decoder = new TextDecoder();
  private closed = false;
  private protocolVersion = 1;
  private maxReassembledBytes = DEFAULT_MAX_REASSEMBLED_BYTES;
  private negotiateV2Promise: Promise<boolean> | null = null;

  constructor(
    private readonly sessionId: string,
    private readonly onFrame: (rec: Record<string, unknown>) => void,
    private readonly label = "Pi",
  ) {}

  ensureProtocolV2(): Promise<boolean> {
    if (this.protocolVersion >= 2) return Promise.resolve(true);
    if (this.negotiateV2Promise) return this.negotiateV2Promise;
    if (this.closed) return Promise.resolve(false);
    this.negotiateV2Promise = this.request(
      { type: "negotiate_protocol", protocolVersion: 2 },
      10_000,
    )
      .then(() => {
        this.protocolVersion = 2;
        return true;
      })
      .catch(() => false);
    return this.negotiateV2Promise;
  }

  private handleChunk(rec: Record<string, unknown>): void {
    const chunkId = stringField(rec, "chunkId");
    const index = rec.index;
    const count = rec.count;
    const data = rec.data;
    if (
      !chunkId ||
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > MAX_CHUNKS_PER_FRAME ||
      index >= count ||
      typeof data !== "string"
    ) {
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = decodeBase64Bytes(data);
    } catch {
      this.chunks.delete(chunkId);
      return;
    }
    let entry = this.chunks.get(chunkId);
    if (!entry || entry.count !== count) {
      entry = {
        count,
        parts: new Array<Uint8Array | undefined>(count),
        received: 0,
        bytes: 0,
      };
      this.chunks.set(chunkId, entry);
    }
    if (entry.parts[index] === undefined) {
      if (entry.bytes + bytes.byteLength > this.maxReassembledBytes) {
        this.chunks.delete(chunkId);
        return;
      }
      entry.parts[index] = bytes;
      entry.received += 1;
      entry.bytes += bytes.byteLength;
    }
    if (entry.received < entry.count) return;
    this.chunks.delete(chunkId);
    const combined = new Uint8Array(entry.bytes);
    let offset = 0;
    for (const part of entry.parts) {
      if (!part) return;
      combined.set(part, offset);
      offset += part.byteLength;
    }
    this.pushLine(this.decoder.decode(combined));
  }

  pushLine(line: string) {
    const rec = parseJsonLine(line);
    if (!rec) return;
    if (rec.type === "rpc_chunk") {
      this.handleChunk(rec);
      return;
    }
    if (rec.type === "ready") {
      if (
        typeof rec.maxReassembledFrameBytes === "number" &&
        rec.maxReassembledFrameBytes > 0
      ) {
        this.maxReassembledBytes = rec.maxReassembledFrameBytes;
      }
      if (
        Array.isArray(rec.supportedProtocolVersions) &&
        rec.supportedProtocolVersions.includes(2)
      ) {
        void this.ensureProtocolV2();
      }
    }
    const response = parseRpcResponse(rec);
    if (response?.id && this.pending.has(response.id)) {
      const pending = this.pending.get(response.id);
      this.pending.delete(response.id);
      if (!pending) return;
      if (!response.success) {
        pending.reject(
          new Error(response.error || `${this.label} ${response.command} failed`),
        );
        return;
      }
      pending.resolve(rec);
      return;
    }
    this.onFrame(rec);
  }

  async request(
    command: Record<string, unknown>,
    timeoutMs = 15_000,
  ): Promise<Record<string, unknown>> {
    if (this.closed) throw new Error(`${this.label} process is not running`);
    const id = stringField(command, "id") ?? `mc_${this.nextId++}`;
    if (this.pending.has(id)) throw new Error(`Duplicate RPC request id: ${id}`);
    const payload = { ...command, id };
    const pending = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const type = stringField(command, "type") ?? "command";
        reject(new Error(`${this.label} ${type} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
    void writeChild(this.sessionId, JSON.stringify(payload)).catch((error) => {
      const message =
        error instanceof Error ? error : new Error(String(error));
      const request = this.pending.get(id);
      this.pending.delete(id);
      request?.reject(message);
    });
    return pending;
  }

  close(error?: Error) {
    if (this.closed) return;
    this.closed = true;
    const err = error ?? new Error(`${this.label} process exited`);
    for (const pending of this.pending.values()) pending.reject(err);
    this.pending.clear();
  }

  cancelRequest(id: string): void {
    const pending = this.pending.get(id);
    this.pending.delete(id);
    pending?.reject(new Error(`${this.label} request cancelled`));
  }
}
