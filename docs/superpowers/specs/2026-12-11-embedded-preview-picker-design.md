# Embedded App Preview & Design Mode Element Picker Design

**Date:** 2026-12-11
**Status:** Proposed Design (Pending User Approval)
**Applies to:** `src-tauri`, `src/features/workspace`, `src/features/files`, `src/features/sessions`, `src/features/preview` (new), `src/app/App.tsx`, `src-tauri/capabilities`

## Intent & Why

PulseCode currently previews static Markdown/SVG files ([FileEditor.tsx](../../src/features/files/ui/FileEditor.tsx)), binary images/videos ([BinaryFileView.tsx](../../src/features/files/ui/BinaryFileView.tsx)), and sandboxed `monoartifact://` HTML documents ([HtmlArtifactFrame.tsx](../../src/features/artifacts/ui/HtmlArtifactFrame.tsx)) inside Mono overview panels. It has **no live embedded web app preview** (`http://localhost:*` or deployed URLs) inside workspace panes, and **no Design Mode element picker** (like Orca's embedded browser) to click a broken UI element, capture its DOM/computed styles + cropped screenshot, and drop it straight into an agent composer or Pulse.

Building a first-class Embedded Preview pane inside PulseCode — integrated with Track 1's per-worktree leased dev ports (`worktrees.leasePort`) — lets developers and Pulses inspect, test, and visually debug frontend changes side-by-side without context-switching to external Chrome windows.

## Goals, Non-Goals & Anti-Goals

- **Goals:**
  - Open any local dev URL (`http://localhost:*`, `http://127.0.0.1:*`), worktree-leased server (`worktrees.leasePort`), or `https://*` URL inside a workspace split pane (`FilePane` tab) across **both Classic and Inset layouts**.
  - **Design Mode Inspector:** One-click crosshair toggle lets the user hover elements with a shadow-DOM highlight overlay (tag, class, dimensions), click to freeze selection, and send **both** a cropped PNG screenshot **and** structured DOM/CSS context into the active Session or Pulse Composer.
  - Device preset & controls: Back/Forward/Reload, URL bar, responsive presets (Desktop / Tablet `768px` / Mobile `390px`), console/runtime error badge capture, and worktree port quick-switcher.
  - Programmatic `monocode app` CLI hooks (`preview.open`, `preview.snapshot`) so a Pulse editing frontend code can launch the preview and capture a screenshot to self-verify layout/contrast.
- **Non-Goals:**
  - Building a full Chrome DevTools replacement (Network waterfall, Memory profiler, etc. — users can still open external browser when full DevTools are needed).
  - Unsandboxed execution of untrusted arbitrary web content inside the main Tauri app origin — child webview MUST stay origin-isolated with zero access to Tauri `__TAURI_INTERNALS__` commands (`on_ipc_message` allowlist only for inspector messages).
- **Anti-Goals:**
  - Relying on HTML5 `<iframe>` + `html2canvas`/SVG `foreignObject` as primary engine: `X-Frame-Options: DENY`, `frame-ancestors`, HMR WebSockets, cross-origin stylesheets, Shadow DOM, and `<canvas>`/`WebGL` break DOM-based screenshots and cross-origin inspection.
  - Mounting preview only in `RightPanel` (Inset layout only) — must work in Classic (`INSET_LAYOUT_DEFAULT = false`) and Inset equally via `PaneTree` / `FilePane`.

## Constraints

- **Tauri v2 Native Child Webview Feature:** `src-tauri/Cargo.toml` uses `tauri = "2"` (2.11.5 in `Cargo.lock`) without `"unstable"`. Embedding child `Webview`s inside a `Window` via `Window::add_child` + `WebviewBuilder` requires adding `"unstable"` to `tauri` features in `src-tauri/Cargo.toml` and updating `src-tauri/capabilities/default.json`.
- **Native Z-Order / Overlay Overlap:** Native child webviews (`WebView2` on Windows, `WKWebView` on macOS, `WebKitWebView` on Linux) paint in an OS surface *above* the parent HTML DOM. Therefore modals, dropdown `Popover`s, context menus, command palettes, and split-pane drag overlays would sit *behind* the native webview unless coordinated!
- **Platform Screenshot Capture:**
  - Windows (`src-tauri/src/windows_permissions.rs` already uses `webview2-com = "0.38"`): use `ICoreWebView2::CapturePreview` (PNG stream) -> crop in Rust via `image = { version = "0.25", default-features = false, features = ["png"] }` (already in `Cargo.lock` via `monocode-core`).
  - macOS: use `objc2` `WKWebView::takeSnapshotWithConfiguration` (CGImage/PNG).
  - Linux: WebKitGTK `snapshot` API (or fallback viewport screenshot).
- **Attachment & Composer Rules:**
  - Image attachments follow `Attachment` in `src/features/sessions/model/session.ts` (`MAX_ATTACHMENTS = 20`, `MAX_EMBED_BYTES = 20 MB`, written via `write_attachment` to `$TMPDIR/monocode-attachments/`).
  - `fx` does not support attachments (`harnessSupportsAttachments`), so Composer must still insert the DOM/CSS text context even when image attachment is omitted for `fx`.
- **Hibernation Exemption:** `FilePane.tsx` uses `useHibernatedIds`; live preview tabs must be exempted alongside `isAgentTab` and `isPlanTab` (while pausing heavy polling/animation when hidden).

## Approaches Considered

1. **Approach A — Native Tauri Child `Webview` (`Window::add_child`) with Overlay Coordination + Reverse-Proxy Fallback (Selected):**
   - *How:*
     - Add `"unstable"` to `tauri` in `src-tauri/Cargo.toml`. Create `src-tauri/src/preview/` managing child webviews via `webview_window.as_ref().add_child(...)` (`Window::add_child`) keyed by `previewId` (`WebviewBuilder::new(label, WebviewUrl::External(url))` — with `"webviews"` scoped in `capabilities/default.json` so preview webviews have zero Tauri invoke access).
     - Frontend `PreviewPane.tsx` renders inside `FilePane.tsx` (`FilePaneTab.appPreview`), measures its viewport slot via `ResizeObserver`, and syncs DIP coordinates + visibility to Rust (`preview_sync_bounds`).
     - **Solving Native Z-Order Overlap Cleanly:** Track an active overlay reference counter (`useNativeOverlayOcclusion` hook hooked into existing shared `Modal.tsx`, `Popover.tsx`, QuickOpen/Search, and `PaneTree` drag/sash resize). When any overlay opens or pane drags, `PreviewPane` atomically captures a cached snapshot `<img src=...>` at the slot and hides the native child webview (`preview_set_visible(false)`) during the overlay — zero visual blink, 100% crisp menus/modals on top!
     - **Design Mode Picker:** Toggle (`preview_set_inspect`) injects a Shadow DOM overlay into the child webview (`pointer-events` capture on hover), walks React/Svelte/Vue component source hints (`__reactFiber$` / `data-source` / class / id) when available, extracts unique CSS selector, trimmed outerHTML (`<= 4 KB`), computed styles (`display`, `position`, `width/height`, `margin/padding`, `color`, `background`, `font`), viewport rect + DPR, and sends an `ElementPick` event to Rust -> Rust calls `capture_preview` -> crops exact DPR rect -> writes PNG via `write_attachment` path -> emits `monocode:add-element-to-chat` to the active `SessionPane` / `MonoComposer`.
     - **Fallback for Web Companion (non-Tauri):** When running in a browser (`!isTauriRuntime()`), `PreviewPane` renders an `<iframe>` routed through a **separate-origin loopback proxy server** (`http://127.0.0.1:<preview_proxy_port>`, distinct origin from Track 3's Web Companion static HTTP origin so proxied apps can never read Web Companion E2EE keys via `allow-same-origin`), or omits `allow-same-origin` with graceful DOM-less view when cross-origin.
   - *Trade-off:* Requires coordinated visibility handoff during modals/menus/drags, but delivers true zero-restriction compatibility (`localhost`, HMR, HTTPS, Canvas/WebGL, pixel-accurate crops).
2. **Approach B — Pure `<iframe>` + `tauri.conf.json` Widened `frame-src` + `html2canvas`:**
   - *Trade-off:* Fails whenever user dev server or staging site sends `X-Frame-Options` or strict CSP, breaks cross-origin DOM reading (`contentDocument === null`), and produces distorted screenshots on WebGL/Tailwind/shadow-DOM apps. Rejected.
3. **Approach C — External Playwright / CDP Headless Chromium Sidecar Streaming Screenshots:**
   - *Trade-off:* Forces shipping/downloading a 150+ MB Chromium binary, higher RAM, mouse/scroll latency over JPEG frames, and worse developer UX than native WebView2/WKWebView already running inside Tauri. Rejected.

## Architectural Decisions (Made Calls)

1. **Workspace Data Model (`src/features/workspace/model/layout.ts` & `workspaceSnapshot.ts`):**
   - Extend `FilePaneTab` with:
     ```ts
     export type AppPreviewSource = {
       id: string;
       url: string;
       title?: string;
       worktreeCwd?: string;
       device?: "desktop" | "tablet" | "mobile";
     };
     ```
   - Persist `appPreview` tabs in `workspaceSnapshot.ts` (`sanitizeFile`) and register in `App.tsx` title/pane helpers (`isAppPreviewTab`) so saved workspaces restore their preview URL across restarts.
   - Add toolbar / Worktree Switcher button `"Open Preview"` (auto-prefills `http://localhost:<leasedPort>` when Track 1 has a leased port for the active worktree, or lets user type/select any URL).
2. **Tauri Security Boundary (`src-tauri/src/preview.rs` & `capabilities/default.json`):**
   - `src-tauri/capabilities/default.json` currently targets `"windows": ["*"]`, which would expose permissions to embedded child webviews inside `"main"`! Scope `default.json` explicitly via `"webviews": ["main", "window-*"]` (excluding `"preview-*"`) so child preview webviews receive **zero** Tauri invoke permissions even when loading external URLs.
   - Communication from `preview_inspector.js` back to Rust uses `WebviewBuilder::on_ipc_message` gated by an unguessable per-preview nonce held inside a sealed closure (`if (window.top !== window.self) return;` for top-frame overlay, plus strict `ElementPickPayload` schema validation and URL allowlist `http://` | `https://`).
   - **HiDPI Capture Scaling:** Measure CSS pixels (`rect`) + `viewportWidth/Height` in JS and scale against actual decoded `CapturePreview` / `takeSnapshot` PNG pixel dimensions (`scaleX = pngWidth / viewportWidth`) in Rust before cropping via `png`, eliminating Windows `1.25x`/`1.5x` DPI crop drift.
3. **Element Context Delivery (`src/features/sessions/model/quoteDraft.ts`, `Composer.tsx`, `MonoComposer.tsx`):**
   - Add `ADD_ELEMENT_TO_CHAT_EVENT = "monocode:add-element-to-chat"` carrying `{ id, url, selector, tag, componentName?, outerHtml, styles, rect, screenshot?: Attachment }`.
   - Active `SessionPane` (or last focused session / active Pulse) attaches `screenshot` (when `harnessSupportsAttachments(session.harness)` is true) and renders a removable **Element Context Pill** (`<tag.class> 320x48`) or inserts a clean markdown block on submit so the prompt stays readable instead of dumping raw CSS walls into the textarea!
4. **Console Error Stream (High-Value Companion Feature):**
   - Hook `window.addEventListener('error')` and `unhandledrejection` inside the initialization script so `PreviewPane` shows a subtle red error counter badge in its URL bar with `"Fix in Chat"` one-click button.
5. **Daemon / CLI & Companion Integration (`preview.open`, `preview.snapshot`):**
   - Register `preview.open` `{url?, worktreeCwd?, reveal?}` and `preview.snapshot` `{previewId?, url?, selector?, fullPage?, returnBase64?}` in `monocode app` (returning `{path, width, height, byteSize}` for local agents to stay under `control_cli.rs`'s 4 MB IPC limit, and optional downscaled `base64` only when requested by GUI/Companion).

## What Is Left to the Builder

- Exact Rust `webview2-com` stream-to-`Vec<u8>` COM `IStream` helper and `objc2` `WKWebView` `takeSnapshotWithConfiguration` implementation (keep per-OS implementations isolated behind `src-tauri/src/preview/{mod.rs,windows.rs,macos.rs,linux.rs}`).
- Tuning exact CSS property whitelist in `preview_inspector.js` (keep ~15 high-signal layout/visual styles so prompts stay concise).
- Exact fallback behavior when running in headless daemon (`preview.open` returns unavailable error if no GUI window is attached, or optional Playwright headless fallback if installed on PATH).
