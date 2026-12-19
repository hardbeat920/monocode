# PulseCode Mobile Companion Attachment Protocol

This document defines the inline limit checks and chunked attachment upload protocol shared by the direct LAN QUIC link and the E2EE WebSocket relay.

## Capability Negotiation

The desktop catalog response (`workspace.list`) advertises chunked attachment support via:

```json
{
  "attachmentsChunked": true,
  "capabilities": ["attachments.chunked.v1"]
}
```

If neither flag is present, the mobile client falls back to inline-only validation and refuses oversized requests before encrypting or transmitting bytes.

## Inline Limits

| Transport | Frame Limit | Encoding | Inline Raw Limit |
|---|---|---|---|
| E2EE Relay | 2 MiB (`MAX_RELAY_FRAME_BYTES`) | Double base64 (JSON-RPC base64 inside AES-256-GCM envelope base64) | ~1.1 MiB total per message |
| Direct LAN QUIC | 32 MiB (`REQUEST_LIMIT`) | Single base64 inside JSON frame | ~18 MiB raw (24 MiB base64 total) |

Relay plaintext ceiling:

```text
P_max = floor((F - E) / 4) * 3 - T
B_max = floor((P_max - M) / 4) * 3
```

Where `F = 2 MiB`, `E = 260 B` (worst-case envelope overhead, scaled up for longer room/sender IDs), `T = 16 B` (AES-256-GCM tag), and `M = 4096 B` (JSON-RPC margin for inline messages).

When the serialized request fits inline on the active transport, `conversation.send` and `session.start` keep using the legacy inline `attachments` array. Otherwise, when chunking is advertised, all attachments for that message are uploaded via `attachments.*` and referenced via `attachmentIds`.

## Chunked Upload Methods

All methods travel inside the existing authenticated channel (QUIC mutual TLS or E2EE relay envelope) and are scoped to the authenticated `deviceId`.

### `attachments.begin`

Request:

```json
{
  "uploadId": "uuid",
  "name": "report.pdf",
  "mime": "application/pdf",
  "totalBytes": 8388608,
  "chunkSize": 524286,
  "chunkCount": 16,
  "sha256": "optional-64-char-hex"
}
```

Response:

```json
{
  "uploadId": "uuid",
  "accepted": true,
  "chunkSize": 524286,
  "chunkCount": 16,
  "maxInFlight": 3
}
```

The receiver may lower `chunkSize` (clamped between 64 KiB and 1 MiB) and recomputes `chunkCount` accordingly. Re-sending `begin` with identical metadata from the same device is idempotent.

### `attachments.chunk`

Request:

```json
{
  "uploadId": "uuid",
  "index": 0,
  "dataBase64": "..."
}
```

Response:

```json
{
  "uploadId": "uuid",
  "index": 0
}
```

Chunks may arrive out of order. Duplicate writes with identical bytes are idempotent; mismatched duplicates return `BAD_INDEX`.

### `attachments.status`

Request:

```json
{
  "uploadId": "uuid"
}
```

Response:

```json
{
  "uploadId": "uuid",
  "receivedIndexes": [0, 1, 2],
  "chunkSize": 524286,
  "chunkCount": 16
}
```

### `attachments.commit`

Request:

```json
{
  "uploadId": "uuid"
}
```

Response:

```json
{
  "uploadId": "uuid",
  "attachmentId": "128-bit-random-hex",
  "verified": false
}
```

`verified` is `true` only when the sender provided `sha256` and the streaming SHA-256 of the reassembled file matched. If verification fails, the temp file is deleted and `HASH_MISMATCH` is returned.

### `attachments.abort`

Request:

```json
{
  "uploadId": "uuid"
}
```

Response:

```json
{
  "uploadId": "uuid",
  "aborted": true
}
```

### Sending with `attachmentIds`

`conversation.send` and `session.start` accept `attachmentIds: string[]` instead of inline `attachments`. Mixing inline `attachments` and `attachmentIds` in the same request is rejected with `BAD_INDEX`.

On resolve, the desktop atomically consumes each single-use ID (bound to the uploading `deviceId`), streams the file into permanent desktop attachment staging (`stage_attachment_from_file_sync`), deletes the temp upload file unconditionally on success or failure, and passes path-based descriptors `{ name, mimeType, path, size }` to the desktop WebView.

## Receiver Limits

| Limit | Default |
|---|---|
| Max single file size (receiver) | 18 MiB raw (matches mobile's 24 MiB base64 total ceiling; `pickFiles` enforces 10 MiB raw on mobile) |
| Max attachments per message | 10 |
| Max total message size (receiver) | 18 MiB raw |
| Desktop staging embed limit | 20 MiB |
| Max concurrent active uploads per device | 4 |
| Max total pending bytes (active + committed-unclaimed) | 64 MiB |
| Active upload inactivity TTL | 5 minutes |
| Committed-but-unclaimed TTL | 30 minutes |
| Default chunk size | 524,286 B (512 KiB rounded down to a multiple of 3 for zero-copy base64 slicing) |
| Default sliding window (`maxInFlight`) | 3 |

Temp files live under `<app_data_dir>/mobile-upload-temp` with owner-only permissions on Unix (`0o700` dir, `0o600` files). Stale temp files are cleaned on desktop app startup. All file handles are closed after every operation so Windows never blocks renames or deletes.

## Error Codes

Errors are returned as `[CODE] message` strings over the existing RPC error envelope:

| Code | Meaning |
|---|---|
| `TOO_LARGE` | File size, chunk size, attachment count, or combined message size exceeds limits. |
| `TOO_MANY_UPLOADS` | Device already has 4 active uploads in progress. |
| `QUOTA_EXCEEDED` | Pending queue (active + committed-unclaimed) exceeds 64 MiB. |
| `BAD_INDEX` | Invalid upload ID, out-of-range index, invalid base64, mismatched duplicate, invalid SHA-256 format, or mixed inline + `attachmentIds`. |
| `INCOMPLETE` | `commit` called with missing chunks or size mismatch. |
| `HASH_MISMATCH` | Optional SHA-256 digest did not match the reassembled file; temp file deleted. |
| `EXPIRED` | Upload/attachment ID not found, expired, already consumed (single-use), or owned by a different device. |
| `UNSUPPORTED` | Missing authenticated device/room identity or older desktop without chunked support. |
| `INTERNAL` | Local filesystem or staging failure. |

## Resume Semantics

- Uploads are keyed by `uploadId` and bound to the authenticated `deviceId`, not to a single socket.
- If a chunk request fails transiently (for example during an airplane-mode toggle or when QUIC drops and falls back to the E2EE relay), the client backs off exponentially (up to 3 retries), calls `attachments.status`, and sends only missing chunks.
- Because the desktop relay bridge serializes `seq` numbers in `relayCore.ts`, concurrent in-flight chunks (`maxInFlight = 3`) remain strictly ordered for the replay guard and ECDH ratchet.

## Companion Router Error Behavior Change

When a desktop GUI host is attached, `companion_router.rs` now returns errors directly instead of falling back to `"Companion method unavailable headless"` for:

- any `attachments.*` RPC error, and
- typed `[CODE] ...` errors returned by `conversation.send` and `session.start`.

Untyped errors on `conversation.send` and `session.start` preserve the previous fallback behavior.
