/**
 * Pure, dependency-free chunked attachment uploader for mobile-to-desktop
 * companion links (QUIC LAN and E2EE Relay).
 *
 * Kept free of React Native imports so the root Vitest suite can test the
 * planner, sliding window, retry/resume logic, base64 slicing, and error
 * mapping directly.
 */

import {
  estimateRelayEnvelopeOverhead,
  maxInlineAttachmentBytes,
  QUIC_REQUEST_LIMIT_BYTES,
  RELAY_MAX_FRAME_BYTES,
  type AttachmentTransportKind,
} from "./attachmentLimits";

export const DEFAULT_CHUNK_TARGET_BYTES = Math.floor((512 * 1024) / 3) * 3; // 524,286 B (512 KiB, mult of 3)
export const MIN_CHUNK_BYTES = 64 * 1024;
export const MAX_CHUNK_BYTES = 1024 * 1024;
export const CHUNK_RPC_JSON_MARGIN_BYTES = 1024;
export const DEFAULT_MAX_IN_FLIGHT = 3;
/** Overall deadline while waiting for reconnect/resume (well under desktop 5 min TTL). */
export const DEFAULT_RESUME_DEADLINE_MS = 60_000;
export const DEFAULT_RETRY_BASE_MS = 500;
export const DEFAULT_RETRY_MAX_BACKOFF_MS = 3_000;

export type AttachmentErrorCode =
  | "TOO_LARGE"
  | "TOO_MANY_UPLOADS"
  | "QUOTA_EXCEEDED"
  | "BAD_INDEX"
  | "INCOMPLETE"
  | "HASH_MISMATCH"
  | "EXPIRED"
  | "UNSUPPORTED"
  | "INTERNAL";

export interface UploadFileInput {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  /** File bytes encoded as standard base64 (without data URI prefix). */
  data: string;
}

export interface UploadProgress {
  fileIndex: number;
  fileCount: number;
  fileName: string;
  fileUploadedBytes: number;
  fileTotalBytes: number;
  uploadedBytes: number;
  totalBytes: number;
  percent: number;
  phase: "uploading" | "retrying" | "committing";
}

export interface BeginAck {
  uploadId: string;
  accepted: boolean;
  chunkSize: number;
  chunkCount: number;
  maxInFlight: number;
}

export interface StatusResult {
  uploadId: string;
  receivedIndexes: number[];
  chunkSize: number;
  chunkCount: number;
}

export interface CommitResult {
  uploadId: string;
  attachmentId: string;
  verified: boolean;
}

export type ChunkRpcCaller = <T>(
  method: string,
  params: Record<string, unknown>,
  id?: string,
) => Promise<T>;

export interface ResumableUploadEntry {
  uploadId: string;
  chunkSize: number;
  chunkCount: number;
  maxInFlight: number;
}

export interface UploadOptions {
  transport: AttachmentTransportKind;
  getTransport?: () => AttachmentTransportKind;
  maxFrameBytes?: number;
  roomId?: string;
  deviceId?: string;
  /** Overall reconnect/resume deadline in milliseconds (default 60s). */
  resumeDeadlineMs?: number;
  retryBaseMs?: number;
  retryMaxBackoffMs?: number;
  maxInFlight?: number;
  signal?: AbortSignal;
  onProgress?: (progress: UploadProgress) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Wait until a transport is ready again before retrying `attachments.status` / chunk sends. */
  waitForConnection?: (timeoutMs: number, signal?: AbortSignal) => Promise<void>;
  /** Optional map allowing manual retry ("Send again") to reuse the same `uploadId`. */
  resumableUploads?: Map<string, ResumableUploadEntry>;
  createUploadId?: () => string;
  computeSha256?: (file: UploadFileInput) => Promise<string | undefined>;
}

const KNOWN_CODES: ReadonlySet<string> = new Set<AttachmentErrorCode>([
  "TOO_LARGE",
  "TOO_MANY_UPLOADS",
  "QUOTA_EXCEEDED",
  "BAD_INDEX",
  "INCOMPLETE",
  "HASH_MISMATCH",
  "EXPIRED",
  "UNSUPPORTED",
  "INTERNAL",
]);

/** Cheap fingerprint used to match a file across manual Send retries without full-file hashing. */
export function resumableUploadKey(file: Pick<UploadFileInput, "name" | "size" | "data">): string {
  const head = file.data.slice(0, 32);
  const tail = file.data.slice(-32);
  return `${file.name}\0${file.size}\0${file.data.length}\0${head}\0${tail}`;
}

export function parseAttachmentError(reason: unknown): {
  code: AttachmentErrorCode | null;
  message: string;
} {
  const raw = reason instanceof Error ? reason.message : String(reason ?? "");
  const match = raw.match(/^\[([A-Z_]+)\]\s*(.*)$/s);
  if (match && KNOWN_CODES.has(match[1])) {
    return { code: match[1] as AttachmentErrorCode, message: match[2].trim() };
  }
  if (/unsupported mobile operation|relay method not permitted/i.test(raw)) {
    return { code: "UNSUPPORTED", message: raw };
  }
  return { code: null, message: raw };
}

export function formatAttachmentErrorMessage(
  code: AttachmentErrorCode | null,
  rawMessage: string,
): string {
  switch (code) {
    case "TOO_LARGE":
      return rawMessage || "This file is too large to send.";
    case "TOO_MANY_UPLOADS":
      return "Too many uploads are already running. Wait for one to finish and try again.";
    case "QUOTA_EXCEEDED":
      return "Desktop upload queue is full. Wait a moment and try again.";
    case "BAD_INDEX":
      return "Upload data became out of sync. Please try sending again.";
    case "INCOMPLETE":
      return "Some file chunks did not reach the desktop. Please retry.";
    case "HASH_MISMATCH":
      return "File verification failed on the desktop. Please try sending again.";
    case "EXPIRED":
      return "This upload expired before finishing. Please try sending again.";
    case "UNSUPPORTED":
      return "Update the desktop app to send large files over this connection.";
    case "INTERNAL":
      return rawMessage || "Desktop could not save this file. Please try again.";
    default:
      return rawMessage || "Could not upload attachment.";
  }
}

export function createUploadError(reason: unknown): Error {
  const parsed = parseAttachmentError(reason);
  const err = new Error(formatAttachmentErrorMessage(parsed.code, parsed.message));
  if (parsed.code) {
    (err as Error & { code?: AttachmentErrorCode }).code = parsed.code;
  }
  return err;
}

export function isAbortError(reason: unknown): boolean {
  return (
    reason instanceof Error &&
    (reason.name === "AbortError" || /upload cancel+ed/i.test(reason.message))
  );
}

function makeAbortError(): Error {
  const err = new Error("Upload canceled.");
  err.name = "AbortError";
  return err;
}

/**
 * Derive a raw chunk size guaranteed to fit inside one transport frame (with
 * double-base64 overhead on relay) and clamped to `[MIN_CHUNK_BYTES, DEFAULT_CHUNK_TARGET_BYTES]`.
 *
 * For tiny test transports whose frame ceiling cannot fit `MIN_CHUNK_BYTES`,
 * returns the exact largest multiple-of-3 byte size that still fits.
 */
export function deriveChunkSize(
  transport: AttachmentTransportKind,
  options: {
    maxFrameBytes?: number;
    roomId?: string;
    deviceId?: string;
    preferredBytes?: number;
  } = {},
): number {
  const preferred = options.preferredBytes ?? DEFAULT_CHUNK_TARGET_BYTES;
  const maxFrameBytes =
    options.maxFrameBytes ??
    (transport === "relay" ? RELAY_MAX_FRAME_BYTES : QUIC_REQUEST_LIMIT_BYTES);
  const envelopeOverheadBytes =
    transport === "relay"
      ? estimateRelayEnvelopeOverhead(options.roomId, options.deviceId)
      : undefined;

  const fitBytes = maxInlineAttachmentBytes(transport, {
    maxFrameBytes,
    envelopeOverheadBytes,
    jsonOverheadBytes: CHUNK_RPC_JSON_MARGIN_BYTES,
  });

  const bounded = Math.min(preferred, MAX_CHUNK_BYTES, fitBytes);
  const mult3 = Math.floor(bounded / 3) * 3;
  if (mult3 >= 3) return mult3;
  return Math.max(0, bounded);
}

/**
 * Slice raw bytes `[byteOffset, byteOffset + byteLength)` from a base64 string
 * and return them as base64.
 *
 * Uses O(1) substring slicing when `byteOffset` is a multiple of 3 and either
 * `byteLength` is a multiple of 3 or reaches the end of the base64 input.
 */
export function sliceBase64Chunk(
  dataBase64: string,
  byteOffset: number,
  byteLength: number,
): string {
  if (byteLength <= 0) return "";
  if (byteOffset % 3 === 0) {
    const startChar = (byteOffset / 3) * 4;
    const exactEnd = startChar + Math.ceil(byteLength / 3) * 4;
    if (byteLength % 3 === 0 || exactEnd >= dataBase64.length) {
      return dataBase64.slice(startChar, exactEnd);
    }
  }
  const firstQuad = Math.floor(byteOffset / 3);
  const lastQuad = Math.ceil((byteOffset + byteLength) / 3);
  const windowB64 = dataBase64.slice(firstQuad * 4, lastQuad * 4);
  const windowBytes = decodeBase64(windowB64);
  const innerStart = byteOffset - firstQuad * 3;
  return encodeBase64(windowBytes.slice(innerStart, innerStart + byteLength));
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64(b64: string): Uint8Array {
  if (typeof globalThis.atob === "function") {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const clean = b64.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_CHARS.indexOf(clean[i]);
    const b = B64_CHARS.indexOf(clean[i + 1]);
    const c = i + 2 < clean.length ? B64_CHARS.indexOf(clean[i + 2]) : 0;
    const d = i + 3 < clean.length ? B64_CHARS.indexOf(clean[i + 3]) : 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[pos++] = (n >> 16) & 0xff;
    if (i + 2 < clean.length) out[pos++] = (n >> 8) & 0xff;
    if (i + 3 < clean.length) out[pos++] = n & 0xff;
  }
  return out.subarray(0, pos);
}

function encodeBase64(bytes: Uint8Array): string {
  if (typeof globalThis.btoa === "function") {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return globalThis.btoa(bin);
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(n >> 18) & 63];
    out += B64_CHARS[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64_CHARS[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64_CHARS[n & 63] : "=";
  }
  return out;
}

function defaultUploadId(): string {
  if (typeof globalThis !== "undefined" && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `up-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(makeAbortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isRetryableChunkError(reason: unknown): boolean {
  if (isAbortError(reason)) return false;
  const parsed = parseAttachmentError(reason);
  if (
    parsed.code === "TOO_LARGE" ||
    parsed.code === "BAD_INDEX" ||
    parsed.code === "HASH_MISMATCH" ||
    parsed.code === "EXPIRED" ||
    parsed.code === "UNSUPPORTED" ||
    parsed.code === "TOO_MANY_UPLOADS" ||
    parsed.code === "QUOTA_EXCEEDED"
  ) {
    return false;
  }
  return true;
}

export function supportsChunkedAttachments(catalog: {
  attachmentsChunked?: boolean;
  capabilities?: string[];
}): boolean {
  if (catalog.attachmentsChunked === true) return true;
  return Array.isArray(catalog.capabilities)
    ? catalog.capabilities.includes("attachments.chunked.v1")
    : false;
}

/**
 * Upload one or more files using the chunked `attachments.*` protocol and
 * return the committed single-use `attachmentIds` in input order.
 *
 * Transient disconnects wait up to `resumeDeadlineMs` (default 60s, below the
 * desktop's 5 min upload TTL), poll `attachments.status`, and send only
 * missing chunks. On deadline expiry the remote upload is intentionally left
 * alive so a manual retry can resume the same `uploadId`.
 */
export async function uploadAttachmentsChunked(
  files: UploadFileInput[],
  call: ChunkRpcCaller,
  options: UploadOptions,
): Promise<string[]> {
  if (files.length === 0) return [];
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const createUploadId = options.createUploadId ?? defaultUploadId;
  const resumeDeadlineMs = options.resumeDeadlineMs ?? DEFAULT_RESUME_DEADLINE_MS;
  const retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  const retryMaxBackoffMs = options.retryMaxBackoffMs ?? DEFAULT_RETRY_MAX_BACKOFF_MS;
  const resumable = options.resumableUploads;

  const totalBytes = files.reduce((sum, f) => sum + Math.max(0, f.size), 0);
  let completedFilesBytes = 0;
  const attachmentIds: string[] = [];

  for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
    const file = files[fileIndex];
    if (options.signal?.aborted) throw makeAbortError();

    const activeTransport = options.getTransport?.() ?? options.transport;
    const proposedChunkSize = deriveChunkSize(activeTransport, {
      maxFrameBytes: options.maxFrameBytes,
      roomId: options.roomId,
      deviceId: options.deviceId,
    });
    if (proposedChunkSize <= 0) {
      throw new Error("Transport frame limit is too small for chunked upload.");
    }

    const fileKey = resumableUploadKey(file);
    let uploadId = "";
    let chunkSize = proposedChunkSize;
    let chunkCount = file.size === 0 ? 0 : Math.ceil(file.size / proposedChunkSize);
    let maxInFlight = Math.max(1, options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT);
    const received = new Set<number>();

    const cached = resumable?.get(fileKey);
    if (cached) {
      try {
        const status = await call<StatusResult>("attachments.status", {
          uploadId: cached.uploadId,
        });
        uploadId = cached.uploadId;
        chunkSize = status.chunkSize > 0 ? status.chunkSize : cached.chunkSize;
        chunkCount = status.chunkCount >= 0 ? status.chunkCount : cached.chunkCount;
        maxInFlight = Math.max(1, Math.min(options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT, cached.maxInFlight));
        if (Array.isArray(status.receivedIndexes)) {
          for (const doneIdx of status.receivedIndexes) received.add(doneIdx);
        }
      } catch (statusErr) {
        const parsed = parseAttachmentError(statusErr);
        if (parsed.code === "EXPIRED") {
          resumable?.delete(fileKey);
        } else if (options.signal?.aborted) {
          throw makeAbortError();
        }
      }
    }

    if (!uploadId) {
      uploadId = createUploadId();
      const sha256 = options.computeSha256 ? await options.computeSha256(file) : undefined;
      let ack: BeginAck;
      try {
        ack = await call<BeginAck>("attachments.begin", {
          uploadId,
          name: file.name,
          mime: file.mimeType,
          totalBytes: file.size,
          chunkSize: proposedChunkSize,
          chunkCount,
          ...(sha256 ? { sha256 } : {}),
        });
      } catch (reason) {
        throw createUploadError(reason);
      }

      chunkSize = ack.chunkSize > 0 ? ack.chunkSize : proposedChunkSize;
      chunkCount =
        ack.chunkCount >= 0
          ? ack.chunkCount
          : file.size === 0
            ? 0
            : Math.ceil(file.size / chunkSize);
      maxInFlight = Math.max(
        1,
        Math.min(
          options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT,
          ack.maxInFlight || DEFAULT_MAX_IN_FLIGHT,
        ),
      );
      resumable?.set(fileKey, { uploadId, chunkSize, chunkCount, maxInFlight });
    }

    const reportProgress = (phase: UploadProgress["phase"]) => {
      const fileUploadedBytes = Math.min(
        file.size,
        Array.from(received).reduce((sum, idx) => {
          const start = idx * chunkSize;
          return sum + Math.max(0, Math.min(chunkSize, file.size - start));
        }, 0),
      );
      const uploadedBytes = Math.min(totalBytes, completedFilesBytes + fileUploadedBytes);
      const percent = totalBytes === 0 ? 100 : Math.round((uploadedBytes / totalBytes) * 100);
      options.onProgress?.({
        fileIndex,
        fileCount: files.length,
        fileName: file.name,
        fileUploadedBytes,
        fileTotalBytes: file.size,
        uploadedBytes,
        totalBytes,
        percent,
        phase,
      });
    };

    const abortRemote = async () => {
      resumable?.delete(fileKey);
      await call("attachments.abort", { uploadId }).catch(() => undefined);
    };

    // Shared reconnect deadline for this file so a single outage waits up to ~60s total.
    let reconnectStartedAt: number | null = null;
    const makeReconnectTimeoutError = () => {
      const timeoutErr = new Error(
        `Connection lost while uploading ${file.name}. Tap Send again to resume from ${Math.round(
          (received.size / Math.max(1, chunkCount)) * 100,
        )}%.`,
      );
      (timeoutErr as Error & { retryable?: boolean }).retryable = true;
      return timeoutErr;
    };
    const waitAndReconcile = async (index: number, attempt: number) => {
      const currentTime = now();
      const started = reconnectStartedAt ?? currentTime;
      reconnectStartedAt = started;
      const elapsed = currentTime - started;
      const remaining = resumeDeadlineMs - elapsed;
      if (remaining <= 0) {
        throw makeReconnectTimeoutError();
      }

      reportProgress("retrying");
      const delay = Math.min(retryMaxBackoffMs, retryBaseMs * 2 ** Math.min(attempt - 1, 4), remaining);
      if (options.waitForConnection) {
        await options.waitForConnection(Math.max(1, delay), options.signal);
      } else {
        await sleep(delay, options.signal);
      }
      if (options.signal?.aborted) throw makeAbortError();

      // Reconcile received indexes after reconnect so we never resend completed chunks.
      try {
        const status = await call<StatusResult>("attachments.status", { uploadId });
        if (Array.isArray(status.receivedIndexes)) {
          for (const doneIdx of status.receivedIndexes) received.add(doneIdx);
        }
        reconnectStartedAt = null;
        if (received.has(index)) {
          reportProgress("uploading");
          return true;
        }
        return false;
      } catch (statusErr) {
        const parsed = parseAttachmentError(statusErr);
        if (parsed.code === "EXPIRED") {
          resumable?.delete(fileKey);
          throw createUploadError(statusErr);
        }
        if (now() - started >= resumeDeadlineMs) {
          throw makeReconnectTimeoutError();
        }
        return false;
      }
    };

    const sendChunkWithRetry = async (index: number): Promise<void> => {
      const byteOffset = index * chunkSize;
      const byteLength = Math.max(0, Math.min(chunkSize, file.size - byteOffset));
      const dataBase64 = sliceBase64Chunk(file.data, byteOffset, byteLength);

      let attempt = 0;
      while (true) {
        if (options.signal?.aborted) throw makeAbortError();
        if (received.has(index)) return;
        try {
          await call("attachments.chunk", { uploadId, index, dataBase64 });
          received.add(index);
          reconnectStartedAt = null;
          reportProgress("uploading");
          return;
        } catch (reason) {
          if (options.signal?.aborted) throw makeAbortError();
          if (!isRetryableChunkError(reason)) {
            throw createUploadError(reason);
          }
          attempt += 1;
          const alreadyReceived = await waitAndReconcile(index, attempt);
          if (alreadyReceived) return;
        }
      }
    };

    try {
      reportProgress("uploading");
      const pendingIndexes: number[] = [];
      for (let i = 0; i < chunkCount; i++) {
        if (!received.has(i)) pendingIndexes.push(i);
      }

      let cursor = 0;
      let fatalError: unknown = null;
      const worker = async () => {
        while (!fatalError) {
          if (options.signal?.aborted) {
            fatalError = makeAbortError();
            return;
          }
          const currentIdx = pendingIndexes[cursor++];
          if (currentIdx === undefined) return;
          if (received.has(currentIdx)) continue;
          try {
            await sendChunkWithRetry(currentIdx);
          } catch (err) {
            fatalError = err;
            return;
          }
        }
      };

      const workers = Array.from(
        { length: Math.min(maxInFlight, Math.max(1, pendingIndexes.length)) },
        () => worker(),
      );
      await Promise.all(workers);
      if (fatalError) throw fatalError;

      if (options.signal?.aborted) throw makeAbortError();
      reportProgress("committing");
      const commit = await call<CommitResult>("attachments.commit", { uploadId });
      resumable?.delete(fileKey);
      attachmentIds.push(commit.attachmentId);
      completedFilesBytes += Math.max(0, file.size);
      reportProgress("committing");
    } catch (reason) {
      if (isAbortError(reason)) {
        await abortRemote();
        throw reason;
      }
      // Keep the upload alive on desktop TTL for transient disconnect / resume-deadline errors.
      const keepForResume =
        (reason as { retryable?: boolean } | null)?.retryable === true ||
        isRetryableChunkError(reason);
      if (!keepForResume) {
        await abortRemote();
      }
      throw createUploadError(reason);
    }
  }

  return attachmentIds;
}
