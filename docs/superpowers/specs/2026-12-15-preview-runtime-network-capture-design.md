# Project 1C (Phase 1): Preview Runtime, Console, Network & Asset Error Capture + Manual Re-check

**Date:** 2026-12-15
**Status:** Ready for Approval — Builder Check Passed
**Scope:** Small-to-medium vertical slice across the embedded Preview inspector script (`src-tauri/src/preview/inspector.js`), Rust IPC validator/emitter (`src-tauri/src/preview/mod.rs`), Preview TypeScript models (`src/features/preview/model/`), and `PreviewPane.tsx`.

---

## 1. Problem & Goal

Currently, PulseCode's embedded preview (`PreviewPane.tsx` + `src-tauri/src/preview/inspector.js`) only captures synchronous `window.addEventListener("error")` and `unhandledrejection` events, gated behind a single global `250ms` `lastErrorAt` throttle. As a result:

1. Distinct errors firing together during initial page load or render are silently dropped after the first error.
2. React/framework errors logged via `console.error(...)` are missed unless an uncaught throw occurs.
3. Failed API requests (`fetch` / `XMLHttpRequest` returning `>= 400`, throwing network errors, or timing out) and broken assets (`<img>`, `<script>`, `<link>`) are invisible.
4. After an agent fixes code, developers have no one-click **Re-check Page** action that clears stale errors, reloads the preview, waits briefly for async hydration/fetches, and clearly signals whether the page is now clean or still failing.

This design builds **Option 2 (Enhanced Capture + Manual Re-check)** cleanly first, keeping state helpers pure and composable so an event-driven automatic agent QA loop can layer on top later without rewriting capture or UI.

---

## 2. Goals & Non-Goals

### Goals
- Capture four distinct categories in `inspector.js`:
  - `runtime`: uncaught `window` `error` (when `event.target === window`) and `unhandledrejection`
  - `console`: `console.error(...)` calls (recursion-safe, handles `Error` instances, primitives, and circular objects safely)
  - `network`: `window.fetch` failures (HTTP `status >= 400` or rejected promise) and `XMLHttpRequest` failures (`status >= 400`, `error`, `timeout`) with `method`, `requestUrl`, `status`, and `durationMs`
  - `resource`: capturing-phase `error` events where `event.target !== window` for failed `<img src>`, `<script src>`, `<link href>`, `<video src>`, `<audio src>` loads
- Replace the global `250ms` dropper with a **per-signature cooldown** (`1000ms` keyed by `kind + message + requestUrl`) plus a high-water burst cap (`30` reports per 2-second sliding window) so simultaneous distinct boot errors are captured while infinite render loops cannot flood IPC.
- Preserve 100% backwards compatibility for `"consoleError"` / `"preview:console-error"` IPC payloads (all new fields optional).
- Collapse repeated identical errors in the UI (`count` increment, capped ring buffer of `50` unique/recent entries) with category filter tabs (`All`, `Runtime`, `Console`, `Network`, `Assets`).
- Provide **Re-check** in `PreviewPane` (toolbar button + popover action): clears captured errors for the current check run, reloads the preview, waits for page load + a short settle window (`1200ms`) for initial hydration/fetches, and transitions toolbar state cleanly between `checking`, `clean` ("Verified Clean"), and `issues` (with count).
- Format network, runtime, console, and asset context cleanly in **Fix in Chat** (`requestAddToChat(..., "plain")`).

### Non-Goals
- Automatic submission or auto-retrying agent turns without user click (kept cleanly extensible for a follow-up increment).
- Launching WebView2 with `--remote-debugging-port` / CDP (avoids multi-window lock conflicts and macOS incompatibility).
- Intercepting inside third-party cross-origin `<iframe>` elements embedded within the target page (standard same-origin/browser security boundary).

---

## 3. Architecture & Data Contracts

### 3.1 Injected Inspector Script (`src-tauri/src/preview/inspector.js`)

All instrumentation runs inside the existing `window.__pulsePreviewInitialized` guard (plus `window.top !== window.self` early return), and every hook wraps calls inside `try/catch` so native behavior of the inspected web app is never altered or broken:

1. **Dedupe & Rate Protection:**
   - Replace `lastErrorAt` with a small in-memory `Map<string, number>` (`recentSignatures`, bounded to max `100` entries by evicting oldest on overflow) storing last-sent timestamp per `${kind}|${message}|${requestUrl || ""}`. Skip emission if `< 1000ms` since identical signature.
   - Maintain a sliding 2-second burst counter (`burstWindowStart`, `burstCount`, max `30` messages per `2000ms`) to shield Tauri IPC against tight `requestAnimationFrame` / React infinite error loops.

2. **Safe Serialization & URL Sanitization:**
   - Normalize arbitrary `console.error` arguments (`args`): extract `err.message` (and top stack frame `source`/`line` if matchable from `https?://...:(\d+):\d+`) for `Error` instances, `String(val)` for primitives, and bounded `JSON.stringify` (`try/catch` for circular objects) truncated to `512` chars.
   - Sanitize request URLs via `new URL(rawUrl, window.location.href)` inside `try/catch`:
     - Collapse `data:` and `blob:` URIs to `"data:..."` / `"blob:..."` so large inline payloads never bloat telemetry.
     - Strip userinfo (`username`/`password`) and `#hash`, mask sensitive query parameter values (`token`, `key`, `secret`, `password`, `auth`, `sig`, `code`) to `"[redacted]"`, and truncate the resulting `origin + pathname + search` cleanly to `256` chars.

3. **Hooks:**
   - **`window.addEventListener("error", ..., false)`** -> `kind: "runtime"` when `!(event.target instanceof Element)`.
   - **`window.addEventListener("error", ..., true)`** -> capturing-phase check: if `event.target instanceof Element` and `event.target !== window`, read tag (`img`, `script`, `link`, `video`, `audio`) and sanitized `src` or `href`, emit `kind: "resource"`, `message: "Failed to load <tag>"`, `requestUrl`.
   - **`window.addEventListener("unhandledrejection", ...)`** -> `kind: "runtime"`.
   - **`console.error` wrapper:** Store `origConsoleError = console.error.bind(console)`. Inside wrapper: set a boolean re-entrancy guard `inConsoleReport`, emit `kind: "console"`, reset guard in `finally`, and always invoke `origConsoleError(...args)`.
   - **`window.fetch` wrapper:** Store `origFetch`. Resolve URL via `input instanceof Request ? input.url : String(input ?? "")` and `method` from `init?.method ?? (input instanceof Request ? input.method : "GET")`, uppercased. Record `startAt = performance.now()`.
     - If `!response.ok` (`response.status >= 400`): emit `kind: "network"`, `method`, `status: response.status`, `durationMs`, `requestUrl`, `message: "${method} ${response.status} ${response.statusText || ""}".trim()`. Return `response` untouched.
     - On rejected promise (ignoring `AbortError` when `err?.name === "AbortError"`): emit `kind: "network"`, `method`, omit `status` (`undefined`), `durationMs`, `requestUrl`, `message: "Network request failed: ${errMsg}"`, then rethrow `err`.
   - **`XMLHttpRequest.prototype` patch:** Wrap `open(method, url)` to store `{ method, requestUrl, aborted: false }` in a `WeakMap<XMLHttpRequest, Meta>`. Hook `abort()` to mark `meta.aborted = true`. Wrap `send()` to record `meta.startAt = performance.now()`, mark active generation, and attach a one-time `loadend` listener tracked via a `WeakSet<XMLHttpRequest>` (preventing duplicate listeners when callers reuse an `XMLHttpRequest` instance). In `loadend`, ignore `meta.aborted === true`; emit `kind: "network"` when `xhr.status >= 400` (with `status: xhr.status`) or `xhr.status === 0` (network/timeout failure, omitting `status`).

### 3.2 Rust IPC & Event Schema (`src-tauri/src/preview/mod.rs`)

Extend `ConsoleErrorPayload` and `PreviewConsoleErrorEvent` with optional backwards-compatible fields (keeping existing JSON wire names camelCase):

```rust
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleErrorPayload {
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_url: Option<String>,
}
```

In `validate_ipc_message` under `"consoleError"`:
- Normalize `kind` against allowed whitelist `["runtime", "console", "network", "resource"]` (unknown or missing defaults to `None` -> frontend defaults to `"runtime"`).
- Truncate `method` to uppercase max `16` chars, `request_url` to max `256` chars.
- Preserve existing `message` (`512` chars) and `source` (`256` chars) truncation.
- Mirror these optional fields onto `PreviewConsoleErrorEvent` emitted on `"preview:console-error"`.
- Zero new Tauri commands or new event channel names required.

### 3.3 Frontend Types & Pure Capture/Re-check Logic (`src/features/preview/model/`)

1. **`src/features/preview/model/preview.ts`:**
   - Extend `PreviewConsoleErrorPayload` with matching optional `kind?: PreviewErrorKind`, `method?: string`, `status?: number`, `durationMs?: number`, `requestUrl?: string`.

2. **New pure module `src/features/preview/model/errorCapture.ts`:**
   - `export type PreviewErrorKind = "runtime" | "console" | "network" | "resource";`
   - `export type PreviewErrorEntry = PreviewConsoleErrorPayload & { id: string; at: number; kind: PreviewErrorKind; count: number; };`
   - `export type PreviewErrorFilter = "all" | PreviewErrorKind;`
   - `export type PreviewRecheckPhase = "idle" | "reloading" | "settling" | "clean" | "issues";`
   - Pure functions:
     - `normalizePreviewErrorPayload(payload)`: coerces unknown/missing `kind` to `"runtime"`.
     - `appendPreviewError(entries, payload, options?: { maxEntries?: number; now?: number; id?: string })`:
       - Dedupe/collapse key: `${kind}|${message}|${method ?? ""}|${status ?? ""}|${requestUrl ?? ""}|${source ?? ""}|${line ?? ""}`.
       - If an entry with the same key already exists in `entries`, update its `at`, latest `durationMs`, increment `count`, and move it to the end (most recent); otherwise append `{ ...normalized, count: 1 }` and trim head to `maxEntries` (`50`).
     - `filterPreviewErrors(entries, filter)`: filters by `"all"` or matching `kind`.
     - `countPreviewErrors(entries)`: returns `{ total, runtime, console, network, resource }` (counting unique entries or total events; display unique entry count on tabs and badge so numbers always match list rows!).
     - `formatPreviewErrorsPrompt(url, entries)`: formats up to `12` most recent distinct issues cleanly grouped or prefixed, including `[NET GET 500 /api/users (42ms)]`, `[ASSET <img src="...">]`, `[CONSOLE]`, or `message (file:line)` + repeat count `(xN)` if `count > 1`, ready for `requestAddToChat(text, "plain")`.

### 3.4 `PreviewPane.tsx` UI & Re-check Lifecycle

1. **Toolbar Indicators:**
   - **Re-check button:** Compact button next to the error/status area (`title="Reload and verify no runtime or network errors"`). Disabled / spinning icon while `recheckPhase === "reloading" || recheckPhase === "settling"`.
   - **Verified Clean pill:** Shown when `recheckPhase === "clean"` and `consoleErrors.length === 0` (green check pill `"Clean"` with dismiss `×` or auto-clears if a new error arrives later).
   - **Error Count pill (`consoleErrors.length > 0`):** Shows alert icon + entry count; if any network/asset errors are present, shows tooltip summary (e.g., `"2 runtime, 1 network"`).

2. **Re-check State Machine & Timers (Race-Safe):**
   - On **Re-check** click:
     - Generate monotonic `recheckTokenRef.current += 1`.
     - Reset `consoleErrors` to `[]`, close popover if desired or keep open showing `"Checking…"`, set `recheckPhase = "reloading"`.
     - Trigger reload:
       - `nativeMode`: `previewNavigate(source.id, "reload")`
       - web fallback (`!nativeMode`): increment `iframeKey`
   - On page load finished (`onPreviewNavigated` in native mode OR `<iframe onLoad>` in web mode):
     - If `recheckPhaseRef.current === "reloading"`, transition to `"settling"` and start `1200ms` settle timer (`settleTimerRef`).
   - Safety fallback timer (`5000ms` armed when `"reloading"` starts):
     - If `onPreviewNavigated` / `onLoad` does not fire (e.g. stalled navigation or local preview server error), finish transition gracefully so UI never stays stuck in `"reloading"`.
   - When settle timer completes (guarded by `recheckTokenRef.current`):
     - If `consoleErrorsRef.current.length === 0` -> `recheckPhase = "clean"`.
     - Else -> `recheckPhase = "issues"`.
   - If any new error arrives while `"clean"`, transition `recheckPhase` to `"issues"`.
   - Clean up all timers on unmount or `source.id` change.
   - Regular browser navigation outside Re-check keeps `consoleErrors` intact until the user clicks **Clear** or **Re-check**, and resets a `"clean"` banner back to `"idle"` so a stale `"Clean"` badge never persists on a different route.

3. **Errors Popover Enhancements:**
   - Filter tabs bar: `All (N)`, plus non-zero category chips `Runtime`, `Console`, `Network`, `Assets`.
   - Each error row shows:
     - Category pill (`RUNTIME`, `CONSOLE`, `NET`, `ASSET`) + HTTP `METHOD STATUS` badge + `durationMs` when present + repeat badge (`×N`) if `count > 1`.
     - Main error message (`break-words`) and `requestUrl` or `source:line` subtitle.
   - Header actions: **Fix in Chat** (`requestAddToChat(formatPreviewErrorsPrompt(currentUrl, visibleErrors), "plain")`, sending the currently filtered list or all entries when `"all"` is active), **Re-check**, and **Clear**.

---

## 4. Verification Plan

1. **Rust tests (`src-tauri/src/preview/mod.rs`):**
   - `cargo test --package pulsecode --lib preview::tests` covering `validate_ipc_message` for both minimal legacy `"consoleError"` and extended `"network"` / `"console"` / `"resource"` fields, truncation bounds, and whitelist behavior for unknown `kind`.
   - `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` and `cargo check --workspace`.
2. **Frontend unit tests (`src/features/preview/model/errorCapture.test.ts` + `preview.test.ts`):**
   - Pure dedupe/collapsing (`count++`), max cap (`50`), category counts & filters, `formatPreviewErrorsPrompt` formatting for all 4 kinds, and `preview` IPC types/attachments.
3. **Frontend component/type verification:**
   - `npx vitest run src/features/preview/`
   - `npx tsc --noEmit`
