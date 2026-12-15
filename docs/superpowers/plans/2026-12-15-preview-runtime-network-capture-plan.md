# Preview Runtime, Console, Network & Asset Capture Implementation Plan

**Spec:** [2026-12-15-preview-runtime-network-capture-design.md](../specs/2026-12-15-preview-runtime-network-capture-design.md)

## Goal
Upgrade PulseCode's embedded preview instrumentation and UI from throttled `error`/`unhandledrejection` capture to structured `runtime`, `console`, `network`, and `resource` capture with per-signature cooldowns, burst protection, collapsible deduped entries, category filters, formatted Fix-in-Chat output, and a race-safe manual **Re-check** loop.

## Tasks

### Task 1: Instrument `src-tauri/src/preview/inspector.js`
- Replace `lastErrorAt` 250ms global throttle with:
  - Per-signature `Map` (`recentSignatures`, bounded to 100 entries) keyed by `${kind}|${message}|${requestUrl || ""}` with `1000ms` cooldown.
  - Sliding 2-second burst cap (`30` messages per `2000ms`) so tight loops cannot flood IPC.
- Add helpers:
  - `sanitizeRequestUrl(rawUrl)`: handles `Request` / relative URLs via `new URL(rawUrl, window.location.href)`, collapses `data:` / `blob:` URIs to `"data:..."` / `"blob:..."`, strips userinfo and hash, masks sensitive query params (`token`, `key`, `secret`, `password`, `auth`, `sig`, `code`) as `"[redacted]"`, truncates cleanly to 256 chars.
  - `formatConsoleArgs(args)` & top stack-frame parser for `Error` instances.
- Wire four error hooks safely (`try/catch`, native behavior preserved):
  1. `window.addEventListener("error", ..., false)` (`kind: "runtime"` when `!(event.target instanceof Element)`)
  2. `window.addEventListener("error", ..., true)` (`kind: "resource"` when `event.target instanceof Element && event.target !== window`, extracting `img`/`script`/`link`/`video`/`audio` and `src`/`href`)
  3. `window.addEventListener("unhandledrejection", ...)` (`kind: "runtime"`)
  4. `console.error` wrapper with boolean `inConsoleReport` re-entrancy guard (`kind: "console"`)
  5. `window.fetch` wrapper (`status >= 400` or rejected promise excluding `AbortError`; omits `status` on network rejection)
  6. `XMLHttpRequest.prototype` (`open`, `abort`, `send` with `WeakMap` metadata and `WeakSet`-tracked one-time `loadend` listener; ignores aborted requests; reports `status >= 400` or `status === 0`)

### Task 2: Extend `src-tauri/src/preview/mod.rs`
- Derive `PartialEq, Eq` on `ConsoleErrorPayload` (replacing manual `PartialEq`) and add `kind`, `method`, `status`, `duration_ms`, `request_url` (all `#[serde(default, skip_serializing_if = "Option::is_none")]`).
- Mirror those optional fields onto `PreviewConsoleErrorEvent` and emit them in `handle_raw_ipc_message`.
- Normalize & validate in `validate_ipc_message` under `"consoleError"`:
  - `kind`: whitelist `["runtime", "console", "network", "resource"]` (unknown -> `None`)
  - `method`: uppercase trimmed max `16` chars (empty -> `None`)
  - `request_url`: max `256` chars
- Add unit tests in `preview::tests` covering minimal legacy `"consoleError"`, full `"network"`/`"resource"` payloads, truncation bounds, and unknown `kind` filtering.

### Task 3: Add `src/features/preview/model/errorCapture.ts` & update `preview.ts`
- Extend `PreviewConsoleErrorPayload` in `src/features/preview/model/preview.ts` with optional `kind`, `method`, `status`, `durationMs`, `requestUrl`.
- Create `src/features/preview/model/errorCapture.ts`:
  - Types: `PreviewErrorKind`, `PreviewErrorEntry`, `PreviewErrorFilter`, `PreviewRecheckPhase`.
  - Pure functions: `normalizePreviewErrorPayload`, `appendPreviewError` (collapse key, increment `count`, bump to latest, cap `50`), `filterPreviewErrors`, `countPreviewErrors`, `formatPreviewErrorsPrompt` (up to `12` entries cleanly formatted for Fix in Chat).
- Create `src/features/preview/model/errorCapture.test.ts` covering all pure behaviors.

### Task 4: Wire `src/features/preview/ui/PreviewPane.tsx`
- Track `consoleErrors` as `PreviewErrorEntry[]`, `errorFilter` (`PreviewErrorFilter`), and `recheckPhase` (`PreviewRecheckPhase`) using `recheckTokenRef`, `recheckPhaseRef`, `consoleErrorsRef`, `settleTimerRef`, and `reloadTimeoutRef` (cleaned up on unmount and `source.id` change).
- Update native (`onPreviewConsoleError`, `onPreviewNavigated`) and web (`postMessage`, `<iframe onLoad>`) listeners to normalize incoming payloads, transition `reloading -> settling -> clean/issues`, and keep regular navigation from showing stale `Clean`.
- Render toolbar **Re-check** button, green **Clean** pill, category filter tabs in the Popover (`All`, `Runtime`, `Console`, `Network`, `Assets`), HTTP badges / repeat counts (`xN`), **Fix in Chat**, and **Clear**.

### Task 5: Verify
- `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`
- `cargo test --package pulsecode --lib preview::tests`
- `cargo check --workspace`
- `npx vitest run src/features/preview/`
- `npx tsc --noEmit`
