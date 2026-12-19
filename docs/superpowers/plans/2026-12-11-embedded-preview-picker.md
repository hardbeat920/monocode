# Embedded App Preview & Design Mode Element Picker Implementation Plan

> **For agentic workers:** Implement task-by-task following strict TDD where applicable. Every step lists exact files, commands, security bounds, and CI verification steps.

**Goal:** Add a native Embedded App Preview pane inside PulseCode split workspaces (`Classic` + `Inset` layouts) with Design Mode element hovering/picking that captures a HiDPI pixel-accurate cropped PNG screenshot + compact DOM/computed CSS context into the active Composer or Pulse, plus `monocode app` CLI hooks (`preview.open`, `preview.snapshot`) for agent visual self-verification.

**Architecture:** Enable Tauri v2 `"unstable"` feature in `src-tauri/Cargo.toml` to manage child `Webview`s (`Window::add_child`) from `src-tauri/src/preview/` with strict capability isolation (`capabilities/default.json` `"webviews"` scoped away from `"preview-*"`). `PreviewPane.tsx` renders as a `FilePaneTab` inside `PaneTree.tsx` / `FilePane.tsx` (exempt from hibernation), syncs layout bounds via `ResizeObserver`, swaps in a frozen snapshot image when modals/popovers/pane drags occlude the slot (`useNativeOverlayOcclusion`), crops `CapturePreview` / `WKWebView` snapshots via `image` crate in Rust using HiDPI scaling, and dispatches `monocode:add-element-to-chat` to attach image + DOM/CSS context into `Composer.tsx` / `MonoComposer.tsx`.

**Tech Stack:** Rust (`tauri = "2"` `"unstable"`, `webview2-com`, `objc2`, `image = "0.25"`), TypeScript/React 19, Tauri IPC, Vitest.

**Design Spec:** `docs/superpowers/specs/2026-12-11-embedded-preview-picker-design.md`

---

### Task 1: Cargo Dependencies & Strict Webview Security Isolation (`src-tauri/`)

**Files:**
- Modify: `src-tauri/Cargo.toml` (add `"unstable"` to `tauri` dependencies; add `image = { version = "0.25", default-features = false, features = ["png"] }`)
- Modify: `src-tauri/capabilities/default.json` (replace `"windows": ["*"]` with `"windows": ["main", "window-*"]`, `"webviews": ["main", "window-*", "quick-composer", "mono-chat"]` — verify actual secondary window labels in `src-tauri/src/quick_composer.rs` and `mono_chat.rs` first so nothing existing breaks!)

- [ ] **Step 1:** Audit exact `WebviewWindow` labels created across `src-tauri/src/window.rs`, `quick_composer.rs`, `mono_chat.rs` using `rg`. Update `src-tauri/capabilities/default.json` so all existing app windows/webviews retain permissions while `"preview-*"` child webviews receive **zero** Tauri permissions.
- [ ] **Step 2:** Update `src-tauri/Cargo.toml` with `features = ["protocol-asset", "macos-private-api", "unstable"]` on `tauri` and `image = { version = "0.25", default-features = false, features = ["png"] }` (and verify macOS `tauri` block keeps `"unstable"` if duplicated in target block!).
- [ ] **Verify:** `cargo check -p monocode`

---

### Task 2: Rust Child Webview Host & Platform Pixel Capture (`src-tauri/src/preview/`)

**Files:**
- Create: `src-tauri/src/preview/mod.rs`
- Create: `src-tauri/src/preview/inspector.js` (embedded via `include_str!`)
- Create: `src-tauri/src/preview/windows.rs`
- Create: `src-tauri/src/preview/macos.rs`
- Create: `src-tauri/src/preview/linux.rs`
- Modify: `src-tauri/src/lib.rs` (declare `mod preview;`, manage `PreviewHost`, register `preview_*` Tauri commands, destroy child webviews cleanly on parent `WindowEvent::Destroyed`)

**Interfaces:**
- Rust Tauri commands:
  - `preview_open(window, host, id, url, bounds)` -> validates `http://` | `https://`, creates child `Webview` via `window.as_ref().add_child(...)` with `initialization_script(inspector_with_nonce)` and `on_ipc_message` strict JSON validator (`pick`, `consoleError`, `navigated`, `titleChanged`).
  - `preview_sync_bounds(host, id, bounds, visible)` -> updates `LogicalPosition`/`LogicalSize` and `set_visible` / `hide`/`show`.
  - `preview_navigate(host, id, action: "url"|"reload"|"back"|"forward", url?)`
  - `preview_set_inspect(host, id, enabled: bool)` -> evaluates `window.__pulsePreviewSetInspect(bool)` on the child webview.
  - `preview_capture(host, id, rect?, clipToViewport?, saveToTemp?)` -> captures native webview PNG bytes, decodes via `image::load_from_memory`, scales CSS `rect` (`x, y, width, height`) against `(png_width / viewport_width)` & `(png_height / viewport_height)` to crop pixel-accurately, writes temporary PNG via attachment path logic (or returns bounded base64), returns `{ path, width, height, byteSize, dataUrl? }`.
  - `preview_close(host, id)`

- [ ] **Step 1:** Implement `src-tauri/src/preview/inspector.js`:
  - Runs only in `window.top === window.self` (top document).
  - Creates a closed Shadow DOM overlay host (`z-index: 2147483647; pointer-events: none`) showing crisp accent border + dimensions + selector badge during hover (`__pulsePreviewSetInspect(true)`).
  - On click while inspecting (`preventDefault` + `stopPropagation`), computes:
    - unique CSS selector (`nth-of-type` + id/testId preference),
    - optional React/Vue/Svelte component hint (`__reactFiber$` owner name if present),
    - trimmed `outerHTML` (`<= 4096` chars),
    - curated computed style map (~15 visual/layout props: `display`, `position`, `width`, `height`, `padding`, `margin`, `gap`, `fontFamily`, `fontSize`, `fontWeight`, `color`, `backgroundColor`, `border`, `borderRadius`, `zIndex`),
    - CSS `rect` + `viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio }`.
  - Also hooks `window.addEventListener("error")` and `unhandledrejection` to post concise runtime error summaries (`<= 512` chars, debounced).
  - Signs every `window.ipc.postMessage(...)` with the closure's per-preview nonce (`__PULSE_NONCE__`).
- [ ] **Step 2:** Implement `preview/windows.rs` (`webview2-com` `ICoreWebView2::CapturePreview` writing to COM `SHCreateMemStream` / `IStream` -> `Vec<u8>`), `preview/macos.rs` (`WKWebView::takeSnapshotWithConfiguration`), and `preview/linux.rs` (`webkit2gtk` snapshot fallback), plus shared Rust HiDPI PNG cropper + unit tests on fixture PNGs with synthetic `1.0x`, `1.25x`, `2.0x` DPR scaling.
- [ ] **Step 3:** Wire URL validation unit tests (`http://localhost:4100` allowed; `file://`, `javascript:`, `data:` rejected) and nonce mismatch rejection tests in `preview/mod.rs`.
- [ ] **Verify:** `cargo test -p monocode preview` + `cargo clippy -p monocode --all-targets -- -D warnings`

---

### Task 3: Overlay Occlusion Guard + `FilePaneTab` Preview Workspace Surface (`src/`)

**Files:**
- Create: `src/shared/hooks/useNativeOverlayOcclusion.ts`
- Create: `src/features/preview/model/preview.ts`
- Create: `src/features/preview/ui/PreviewPane.tsx`
- Modify: `src/shared/ui/Modal.tsx`, `src/shared/ui/Popover.tsx`, `src/features/workspace/ui/PaneTree.tsx` (report open overlays & sash dragging to occlusion counter)
- Modify: `src/features/workspace/model/layout.ts` (add `AppPreviewSource`, `isAppPreviewTab`, `openAppPreviewTab`)
- Modify: `src/features/workspace/model/workspaceSnapshot.ts` (persist & sanitize `appPreview` tabs)
- Modify: `src/features/files/ui/FilePane.tsx` (render `<PreviewPane />` and exempt `isAppPreviewTab` from `useHibernatedIds`)

- [ ] **Step 1:** Create `useNativeOverlayOcclusion.ts` (reference-counted React context + global pub-sub) incremented whenever `ModalPanel`, open `Popover`, `QuickOpen`, or `PaneTree` pointer resize/drag is active.
- [ ] **Step 2:** Update `layout.ts` and `workspaceSnapshot.ts` with `AppPreviewSource { id, url, title?, worktreeCwd?, device? }` and add `appPreview` tab helpers (with Vitest round-trip tests in `workspaceSnapshot.test.ts`!).
- [ ] **Step 3:** Build `PreviewPane.tsx`:
  - Top bar: Back / Forward / Reload, editable URL bar (pre-filled with Track 1's leased worktree port `http://localhost:<leasedPort>` when opening from a worktree), responsive viewport preset pills (`Desktop` / `Tablet 768` / `Mobile 390`), **Design Mode Inspect toggle** (Crosshair button), **Snapshot** button, Console Error pill (`N errors` -> popover list with `"Fix in Chat"` button), and `"Open in Browser"` external action.
  - Web Companion fallback (`!isTauriRuntime()`): renders `<iframe sandbox="allow-scripts allow-forms">` pointing at isolated preview proxy origin (`127.0.0.1:<preview_proxy_port>`, separate origin from Web Companion!).
  - When occluded (`occluded > 0` or `!visible`): captures quick snapshot URL (or last frame) onto an `<img>` placeholder and sets `preview_sync_bounds(visible: false)` so dropdown menus, modals, and sash drags glide cleanly over the preview!
- [ ] **Verify:** `npm test` + `npx tsc --noEmit`

---

### Task 4: Design Mode Element Picker -> Composer / Pulse Integration & `monocode app` Preview CLI

**Files:**
- Create: `src/features/preview/model/elementContext.ts` (formatting + `UiElementContext` type)
- Create: `src/features/sessions/ui/ElementContextPill.tsx`
- Modify: `src/features/sessions/model/quoteDraft.ts` (add `ADD_ELEMENT_TO_CHAT_EVENT` + `requestAddElementToChat`)
- Modify: `src/features/sessions/model/attachments.ts` / `src/features/sessions/ui/SessionPane.tsx` / `src/features/sessions/ui/Composer.tsx` / `src/features/monos/ui/MonoComposer.tsx` / `src/app/App.tsx`
- Modify: `src-tauri/src/control_cli.rs`, `src/features/agent-app/model/agentApp.ts`, `crates/monocode-daemon/src/lib.rs` (add `preview.open` and `preview.snapshot`)

- [ ] **Step 1:** Define `UiElementContext` (`id`, `url`, `selector`, `tag`, `componentName?`, `outerHtml`, `styles`, `rect`, `screenshotAttachment?`) and prompt formatter (`formatElementPromptBlock`: compact markdown `<ui_element>` block preserving line length limits and clean diffability).
- [ ] **Step 2:** Wire `ADD_ELEMENT_TO_CHAT_EVENT` into `App.tsx` + `SessionPane.tsx` + `MonoComposer.tsx`:
  - Adds `screenshotAttachment` via existing attachment pipeline (`harnessSupportsAttachments(harness)` guard: skips PNG only on `fx`, always injects DOM/CSS chip!).
  - Renders `ElementContextPill.tsx` cleanly inside Composer alongside `AttachmentChip.tsx` (clickable to expand inspected CSS/HTML before sending).
- [ ] **Step 3:** Wire `preview.open` `{url?, worktreeCwd?, reveal?}` and `preview.snapshot` `{previewId?, url?, selector?, fullPage?, returnBase64?}` in `agentApp.ts`, `control_cli.rs`, and `monocode-daemon` proxy bridge so Pulses building frontend UI can programmatically snap screenshots and inspect them.
- [ ] **Verify:** `npm test`, `npx tsc --noEmit`, `cargo test --workspace --exclude monocode-gpui`
