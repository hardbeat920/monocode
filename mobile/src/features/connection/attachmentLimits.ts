/**
 * Pure, dependency-free transport limit math and pre-flight validation for
 * mobile-to-desktop companion attachments.
 *
 * Kept free of React Native imports so the root Vitest suite can test it
 * directly without adding a separate mobile test runner.
 *
 * NOTE: Mirror product limits with desktop:
 * - `src/features/sessions/model/attachments.ts` (`MAX_EMBED_BYTES = 20 MiB`)
 * - `src/features/mobile/model/mobileAttachments.ts` (`MAX_MOBILE_ATTACHMENTS = 10`)
 * - `crates/pulsecode-daemon/src/relay_server.rs` (`MAX_RELAY_FRAME_BYTES = 2 MiB`)
 * - `crates/mobile-link/src/lib.rs` (`REQUEST_LIMIT = 32 MiB`)
 * The drift test in `src/features/mobile/model/attachmentLimits.test.ts` enforces parity.
 */

export type AttachmentTransportKind = "quic" | "relay";

/** Max number of attachments accepted per message from mobile. */
export const PRODUCT_MAX_ATTACHMENTS = 10;
/** Max raw byte size per individual file selected on mobile. */
export const PRODUCT_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Max combined base64 length across all attachments in one message (~18 MiB raw). */
export const PRODUCT_MAX_TOTAL_BASE64 = 24 * 1024 * 1024;
/** Approximate raw byte ceiling matching `PRODUCT_MAX_TOTAL_BASE64`. */
export const PRODUCT_MAX_TOTAL_RAW_BYTES = Math.floor((PRODUCT_MAX_TOTAL_BASE64 * 3) / 4);
/** Desktop staging cap per file (`src/features/sessions/model/attachments.ts`). */
export const DESKTOP_MAX_EMBED_BYTES = 20 * 1024 * 1024;

/** Relay WebSocket frame size ceiling (`crates/pulsecode-daemon/src/relay_server.rs`). */
export const RELAY_MAX_FRAME_BYTES = 2 * 1024 * 1024;
/** Direct LAN QUIC request frame ceiling (`crates/mobile-link/src/lib.rs`). */
export const QUIC_REQUEST_LIMIT_BYTES = 32 * 1024 * 1024;

/**
 * Worst-case relay JSON envelope wrapper overhead in bytes:
 * `{"type":"envelope","envelope":{"v":1,"roomId":"...","senderId":"...","seq":...,"nonceBase64":"<16 chars>","ciphertextBase64":""}}`
 * Static wrapper + v + max safe seq + 16-char base64 nonce is ~141 bytes.
 */
export const RELAY_ENVELOPE_STATIC_OVERHEAD_BYTES = 148;
/** Default worst-case envelope overhead when room/sender IDs are unknown. */
export const RELAY_ENVELOPE_OVERHEAD_BYTES = 260;
/** AES-256-GCM authentication tag appended to ciphertext before base64 encoding. */
export const RELAY_GCM_TAG_BYTES = 16;
/** Default JSON-RPC wrapper margin (method, id, metadata, small prompt text). */
export const DEFAULT_RPC_JSON_MARGIN_BYTES = 4096;

export const RELAY_FRAME_LIMIT_ERROR_RE = /relay frame exceeds size limit/i;

const textEncoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function base64EncodedLength(rawBytes: number): number {
  if (rawBytes <= 0) return 0;
  return Math.ceil(rawBytes / 3) * 4;
}

export function estimateRelayEnvelopeOverhead(roomId?: string, senderId?: string): number {
  if (!roomId && !senderId) return RELAY_ENVELOPE_OVERHEAD_BYTES;
  const dynamicBytes = utf8ByteLength(roomId ?? "") + utf8ByteLength(senderId ?? "");
  return Math.max(RELAY_ENVELOPE_OVERHEAD_BYTES, RELAY_ENVELOPE_STATIC_OVERHEAD_BYTES + dynamicBytes);
}

/**
 * Max plaintext JSON bytes that fit inside a single E2EE relay frame.
 *
 * `P_max = floor((F - E) / 4) * 3 - T`
 */
export function maxRelayPlaintextBytes(
  maxFrameBytes: number = RELAY_MAX_FRAME_BYTES,
  envelopeOverheadBytes: number = RELAY_ENVELOPE_OVERHEAD_BYTES,
): number {
  const maxCiphertextBase64 = Math.max(0, maxFrameBytes - envelopeOverheadBytes);
  const maxCiphertextBytes = Math.floor(maxCiphertextBase64 / 4) * 3;
  return Math.max(0, maxCiphertextBytes - RELAY_GCM_TAG_BYTES);
}

/**
 * Serialized relay WebSocket frame size (bytes) for an E2EE envelope wrapping
 * a plaintext JSON payload of `plaintextBytes` UTF-8 bytes.
 */
export function estimateRelayFrameBytes(
  plaintextBytes: number,
  envelopeOverheadBytes: number = RELAY_ENVELOPE_OVERHEAD_BYTES,
): number {
  const ciphertextBytes = Math.max(0, plaintextBytes) + RELAY_GCM_TAG_BYTES;
  return base64EncodedLength(ciphertextBytes) + envelopeOverheadBytes;
}

/**
 * Derived inline raw attachment byte limit for a single request on `transport`.
 *
 * Over relay, attachment bytes are double base64-encoded:
 * raw -> base64 in JSON-RPC -> AES-256-GCM (+16 B tag) -> base64 in envelope.
 * With `F = 2 MiB`, `E = 260 B`, `T = 16 B`, `M = 4096 B`, this yields ~1.12 MiB raw.
 */
export function maxInlineAttachmentBytes(
  transport: AttachmentTransportKind,
  options: {
    maxFrameBytes?: number;
    envelopeOverheadBytes?: number;
    jsonOverheadBytes?: number;
  } = {},
): number {
  const jsonOverheadBytes = options.jsonOverheadBytes ?? DEFAULT_RPC_JSON_MARGIN_BYTES;
  if (transport === "relay") {
    const maxFrameBytes = options.maxFrameBytes ?? RELAY_MAX_FRAME_BYTES;
    const envelopeOverheadBytes = options.envelopeOverheadBytes ?? RELAY_ENVELOPE_OVERHEAD_BYTES;
    const plaintextMax = maxRelayPlaintextBytes(maxFrameBytes, envelopeOverheadBytes);
    const maxAttachBase64 = Math.max(0, plaintextMax - jsonOverheadBytes);
    return Math.floor(maxAttachBase64 / 4) * 3;
  }
  const maxFrameBytes = options.maxFrameBytes ?? QUIC_REQUEST_LIMIT_BYTES;
  const maxAttachBase64 = Math.max(0, maxFrameBytes - jsonOverheadBytes);
  return Math.min(PRODUCT_MAX_TOTAL_RAW_BYTES, Math.floor(maxAttachBase64 / 4) * 3);
}

/** Format byte count cleanly for user-facing messages (base-1024, matching composer UI). */
export function formatByteLimit(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = Math.max(1, Math.round(bytes / 1024));
  return `${kb} KB`;
}

export function resolveAttachmentTransport(
  activeTransport: "none" | "quic" | "relay",
  hasLanRoute: boolean,
): AttachmentTransportKind {
  if (activeTransport === "relay") return "relay";
  if (activeTransport === "quic") return "quic";
  return hasLanRoute ? "quic" : "relay";
}

export function isRelayFrameSizeError(message: string): boolean {
  return RELAY_FRAME_LIMIT_ERROR_RE.test(message);
}

export function formatRelayTooLargeMessage(options: {
  rawAttachmentBytes?: number;
  attachmentCount?: number;
  maxInlineBytes?: number;
  hasOversizedText?: boolean;
}): string {
  const maxInlineBytes = options.maxInlineBytes ?? maxInlineAttachmentBytes("relay");
  const limitLabel = formatByteLimit(maxInlineBytes);
  const rawBytes = options.rawAttachmentBytes ?? 0;
  const count = options.attachmentCount ?? (rawBytes > 0 ? 1 : 0);

  if (rawBytes > 0) {
    const subject = count === 1 ? "This file is" : "These files are";
    const sizeLabel = formatByteLimit(rawBytes);
    if (options.hasOversizedText) {
      return `${subject} ${sizeLabel}, and with your message text this exceeds the relay limit of about ${limitLabel} per message. Connect over LAN or update the desktop app to send larger files.`;
    }
    return `${subject} ${sizeLabel}. Over relay the limit is about ${limitLabel} per message. Connect over LAN or update the desktop app to send larger files.`;
  }

  return `This message is too large to send over relay (limit is about ${limitLabel} of attachments per message). Connect over LAN or shorten your message.`;
}

export function formatRelayServerError(message: string): string {
  if (isRelayFrameSizeError(message)) {
    return formatRelayTooLargeMessage({});
  }
  return message || "Relay error";
}

export type InlineLimitCheckResult =
  | {
      ok: true;
      transport: AttachmentTransportKind;
      frameBytes: number;
      maxFrameBytes: number;
      plaintextBytes: number;
      maxInlineBytes: number;
    }
  | {
      ok: false;
      code: "TOO_LARGE";
      transport: AttachmentTransportKind;
      frameBytes: number;
      maxFrameBytes: number;
      plaintextBytes: number;
      maxInlineBytes: number;
      message: string;
    };

export function checkInlineRequestLimit(input: {
  transport: AttachmentTransportKind;
  method: string;
  id: string;
  params: unknown;
  attachmentRawBytes?: number;
  attachmentCount?: number;
  attachmentBase64Bytes?: number;
  maxFrameBytes?: number;
  envelopeOverheadBytes?: number;
}): InlineLimitCheckResult {
  const { transport, method, id, params } = input;
  const attachmentRawBytes = input.attachmentRawBytes ?? 0;
  const attachmentCount = input.attachmentCount ?? 0;
  const attachmentBase64Bytes = input.attachmentBase64Bytes ?? 0;

  const wirePayload =
    transport === "relay"
      ? { jsonrpc: "2.0", id, method, params: params ?? {} }
      : { version: 1, id, method, params: params ?? {} };
  const plaintextBytes = utf8ByteLength(JSON.stringify(wirePayload));

  if (transport === "relay") {
    const maxFrameBytes = input.maxFrameBytes ?? RELAY_MAX_FRAME_BYTES;
    const envelopeOverheadBytes = input.envelopeOverheadBytes ?? RELAY_ENVELOPE_OVERHEAD_BYTES;
    const frameBytes = estimateRelayFrameBytes(plaintextBytes, envelopeOverheadBytes);
    const maxInlineBytes = maxInlineAttachmentBytes("relay", {
      maxFrameBytes,
      envelopeOverheadBytes,
    });
    if (frameBytes > maxFrameBytes) {
      const hasOversizedText = attachmentRawBytes > 0 && attachmentRawBytes <= maxInlineBytes;
      return {
        ok: false,
        code: "TOO_LARGE",
        transport,
        frameBytes,
        maxFrameBytes,
        plaintextBytes,
        maxInlineBytes,
        message: formatRelayTooLargeMessage({
          rawAttachmentBytes: attachmentRawBytes,
          attachmentCount,
          maxInlineBytes,
          hasOversizedText,
        }),
      };
    }
    return {
      ok: true,
      transport,
      frameBytes,
      maxFrameBytes,
      plaintextBytes,
      maxInlineBytes,
    };
  }

  const maxFrameBytes = input.maxFrameBytes ?? QUIC_REQUEST_LIMIT_BYTES;
  const maxInlineBytes = maxInlineAttachmentBytes("quic", { maxFrameBytes });
  if (attachmentBase64Bytes > PRODUCT_MAX_TOTAL_BASE64 || plaintextBytes > maxFrameBytes) {
    const sizeLabel =
      attachmentRawBytes > 0 ? formatByteLimit(attachmentRawBytes) : formatByteLimit(plaintextBytes);
    const limitLabel = formatByteLimit(maxInlineBytes);
    return {
      ok: false,
      code: "TOO_LARGE",
      transport,
      frameBytes: plaintextBytes,
      maxFrameBytes,
      plaintextBytes,
      maxInlineBytes,
      message:
        attachmentRawBytes > 0
          ? `${attachmentCount === 1 ? "This file is" : "These files are"} ${sizeLabel}. Over LAN the limit is about ${limitLabel} per message. Remove some attachments and try again.`
          : `This message exceeds the connection limit (${formatByteLimit(maxFrameBytes)}). Shorten your message or remove some attachments.`,
    };
  }

  return {
    ok: true,
    transport,
    frameBytes: plaintextBytes,
    maxFrameBytes,
    plaintextBytes,
    maxInlineBytes,
  };
}
