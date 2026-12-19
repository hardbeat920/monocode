# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Chunked Mobile Attachments over E2EE Relay and QUIC**: Added streaming chunked attachment uploads (`attachments.begin`, `attachments.chunk`, `attachments.status`, `attachments.commit`, `attachments.abort`) with capability negotiation (`attachmentsChunked: true`, `capabilities: ["attachments.chunked.v1"]`), progress reporting, cancel support, retry/resume via `attachments.status`, optional streaming SHA-256 verification, and device-bound single-use `attachmentIds` resolution for `conversation.send` and `session.start`.

### Fixed

- **Transport-Aware Inline Attachment Limits and Relay Errors**: Pre-flight checks derive the exact double-base64 relay frame limit (~1.1 MB raw per message inside the 2 MiB relay frame cap), reject oversized requests before encryption or transmission, and surface post-registration relay `error` frames immediately instead of timing out after 20 seconds.
- **Desktop Companion Typed Error Forwarding**: Attachment RPC errors (`attachments.*`) and typed `[CODE]` errors returned by the desktop GUI for `conversation.send` and `session.start` now propagate directly to the companion client instead of falling back to `"Companion method unavailable headless"`.
- **Inline Mobile Attachment Total Cap**: Desktop `mobileAttachments` now enforces the 24 MiB combined base64 ceiling on inline payloads to match the mobile client.

## [0.2.8] - 2026-12-19

### Added

- **Composer Prompt Optimizer**: Optimize a draft prompt from the composer with selectable modes, a shortcut, and settings integration, while keeping the original prompt available for review.

### Fixed

- **Pi Provider Startup and Thinking Recovery**: Surface recent startup diagnostics when Pi times out before RPC output, sync the real thinking level from `get_state`, and avoid retrying the failed reasoning level after a 400 error.
- **Artifact Card Deletion**: Preserve the JSON array when deleting artifact cards.
- **Mobile Device Identity**: Generate P-256 identity keys explicitly for mobile pairing proofs.

### Improved

- **Desktop and Website Toolchain**: Upgraded Vite 8, TypeScript 7, Vitest 5, happy-dom 21, Shiki 4, streamdown code 2, emojibase 18, and refreshed CodeMirror compatibility pins.
- **Mobile SDK and Runtime**: Upgraded to Expo SDK 58, React Native 0.88, React 19.3, and Expo Router 58, and fixed Android CMake builds for long project paths.
- **Rust Dependency Stack**: Upgraded networking/TLS, storage, parsing, native UI, and platform crates, including ureq 3.6, tokio-tungstenite 0.30, keyring 4.2, jni 0.22, rquickjs 0.15, and rusqlite 0.44.

## [0.2.7] - 2026-12-17

### Added

- **Public Roadmap and Pricing Pages**: `/roadmap` lists Now, Next, Later, and Not planned work, while `/pricing` explains that PulseCode is free during beta and opens a pilot waitlist without storing answers or showing prices.
- **External Sessions and Subagent Tabs**: Discover existing sessions from supported CLI agents, open subagent work in dedicated tabs, and see refreshed provider logos and Pulse starburst animations.
- **Compatibility and Migration Guides**: Compare PulseCode with Orca, Paseo, Emdash, and Conductor, and follow migration guides for Orca, Paseo, and Conductor.

### Fixed

- **CLI Permission Modes**: Safe, Standard, and Full modes are enforced consistently across ACP, OpenCode, and Pi-based providers.

### Improved

- **Windows CLI on PATH**: The Windows installer now bundles `pulsecode-cli.exe` and adds its `bin` directory to the user PATH during install, removes only that entry on uninstall, and preserves long PATH values and environment variables.

## [0.2.6] - 2026-12-17

### Added

- **Mobile Push Approvals & Diff Review**: Approval notifications open a dedicated approval screen with biometric confirmation for Allow, and sessions now include a Review changes screen with unified diffs, file comments, and Send to session over the encrypted relay.
- **Local Diagnostics**: Settings → Providers → Diagnostics shows app, OS, GPU, and session summaries, copies a redacted report, and exports a local ZIP with logs and crash markers. Nothing is uploaded automatically.

### Fixed

- **Per-CLI Permission Policies**: Safe, Standard, and Full ceilings are now enforced consistently across FX, Cursor, Grok, Hermes, Antigravity, Codex, OpenCode, Pi/omp, Aider, and custom ACP CLIs, including project-boundary checks for edits and explicit approval for shell and network access.

### Improved

- **Performance Transparency**: Published reproducible Windows x64 benchmarks covering cold start, memory with eight sessions, idle CPU, and installer size.

## [0.2.5] - 2026-12-16

### Added

- **Offline License & Founder Pro**: Activate signed offline license keys from Settings with plan, seats, expiry, and a 14-day grace period. Eligible early installs can claim 12 months of Pro once without an account; existing Free features remain free.

### Fixed

- **Antigravity and Devin Modes**: Runtime modes now follow the modes each CLI advertises, so Plan, Auto-accept edits, and Full access pick a supported mode across CLI versions.
- **OMP Retries and Pi Async Subagents**: OMP turns now recover cleanly after transient stream retries instead of showing a stale error, and Pi background subagents settle when a later wait reports their result.

## [0.2.4] - 2026-12-16

### Added

- **Per-CLI Permission Policies**: Configure safe, standard, or full permission ceilings per supported agent CLI from Settings, with policy decisions audited.
- **Append-Only Audit Log**: Settings now shows a tamper-evident, hash-chained event log with search, chain verification, and JSONL export.
- **Token and Cost Budgets**: Set per-session or per-provider token and USD limits; sessions warn at 80% and stop before the next turn at 100%.
- **Decision Gates and Checkpoints**: Pulses can pause before writes, shell actions, or merges for explicit approval, with checkpoints that can be restored when clean.
- **Microsoft Teams Approvals**: Post approval cards to a Microsoft Teams Workflow webhook with signed Approve and Deny action links.

### Improved

- **File Previews**: Preview panes now use the editor's syntax highlighting and language detection across a wider set of file types.
- **Pulse Visuals**: Updated Pulse starburst and mascot visuals across desktop and mobile.

## [0.2.3] - 2026-12-16

### Added

- **Portable Skill Packs**: Export selected agent skills as a ZIP and import them on another machine or teammate workspace. Preview shows valid and invalid skills, flags name collisions, and imports into Personal or Project scope with an explicit replace option.

## [0.2.2] - 2026-12-15

### Fixed

- **Settings View Resilience**: Guarded incomplete backend payloads across Connections, Webhooks, Analytics, and Docker Sandbox settings pages so opening Settings never crashes to a blank screen.
- **Settings Error & Suspense Boundaries**: Added local error and suspense boundaries around Settings and individual settings sections with Retry and Back to General recovery actions.
- **Webhook Delivery Retries**: Retried failed outgoing webhook deliveries up to three times with backoff before surfacing failure status.

## [0.2.1] - 2026-12-15

### Added

- **Worktree A/B Race & Merge**: Run competing agent approaches side by side in isolated worktrees, compare diffs in the race bar, and merge the winning branch.
- **Mobile Diff Triage, Push Alerts & Voice Dictation**: Triage diff hunks from the mobile companion, receive actionable push alerts, and dictate prompts by voice.
- **Preview Runtime Capture & Auto-QA Loop**: Capture live browser runtime and network errors in the preview pane and trigger an automated QA verification loop.
- **Inline Ctrl+K Edits & Tab Next-Edit**: Edit selections inline with `Ctrl+K` and accept Tab ghost-text completions in the file editor.
- **Local Codebase Semantic Index**: Index workspace files locally for fast context retrieval and semantic symbol search.
- **LSP Diagnostics Auto-Fix**: Surface language-server diagnostics in the editor and send them to the agent for targeted fixes.
- **Unified Project Rules & Memory**: Manage shared project rules and persistent project memory from Settings.
- **Token Spend & ROI Analytics**: Inspect token usage, estimated spend, and productivity metrics in the Analytics settings view.
- **Docker Sandbox Mode**: Run agent CLI turns inside ephemeral Docker containers with configurable workspace mounts, network policy, CPU/memory caps, and a per-session composer toggle.

## [0.2.0] - 2026-12-15

### Changed

- **Pulse Agents And Automatic Migration**: Agent sessions and chats are Pulse agents. Saved tabs, transcript data, and agent files carry over automatically on first launch. A `pulsecode.db.bak-<timestamp>` copy is written before the data tables are updated: downgrading to an older build is not supported after this update, and the backup is for a manual rollback.
- **Settings Carry Over**: Existing settings and localStorage entries stay in effect, and the app saves to the current keys from then on.
- **Mobile And Companion Compatibility**: The mobile and companion event and catalog formats stay compatible with the previous release.

### Fixed

- **OMP Edit And Resend**: omp still exposes the pre-rename `get_branch_messages` RPC, so editing the last message no longer stops at `Unknown command: get_fork_messages`.
- **Devin Permissions**: Runtime modes now use only the modes a Devin session advertises, unsupported AI review is hidden, so Full access no longer falls back to Devin's default mode; Full access also answers standing permission requests without prompting.
- **Dynamic Permissions**: Auto is offered only for CLIs with a native AI reviewer. OMP now passes the chosen approval mode at launch, overriding a global yolo default; its permission prompts are answered by mode (Full access approves, Auto-accept edits approves edits, Supervised asks).

## [0.1.9] - 2026-12-13

### Added

- **Token-Authenticated Release Delivery**: The website reads GitHub releases with a server-side token, so downloads and the updater feed keep working when the repository is private and API limits rise from 60 to 5,000 requests an hour.
- **Updater Proxy Endpoint**: The desktop and Android updaters fetch the update manifest through the website, with GitHub as the fallback.

### Changed

- **Website Polish**: The navbar no longer overflows on small screens, and the loader, SEO metadata, download selector, and docs are current.

### Fixed

- **Desktop**: Toasts no longer cover the Windows window controls, and window controls stay visible in focused layouts. The updater dialog shows Retry Check, Retry Install, and Checking correctly. The Alt menu, including an open dropdown, dismisses on Escape and outside click. Modals fit narrow windows and clear their native overlay, and release-note dates render cleanly.
- **Desktop Core**: Windows `.cmd`/`.bat` CLIs unwrap to `node.exe`, so harness spawns and Cursor detection work. Dictation errors and orphaned processes are handled. The LAN QR prefers real LAN addresses and reports live relay state.
- **Web Companion In The Installer**: The companion's assets keep their directory structure, so the installed companion no longer loads a blank screen.
- **Mobile**: Bottom sheets clear the keyboard and safe area, failed APK downloads are removed, link failures are caught, and the web companion gets its own headers and workspace menu instead of raw route names.
- **Website And Release**: Release notes are extracted with the same rule the gate checks, legacy changelog history is gone from the bundle, and `robots.txt` and `sitemap.xml` exist again.

## [0.1.8] - 2026-12-13

### Added

- **Answer Approvals From Your Phone**: When a desktop session is blocked on a tool prompt, the companion shows the request and an Allow/Deny card. The desktop accepts the answer only for the session and request that are still waiting.
- **Android In-App Updates**: Settings → App updates checks the release feed, downloads the APK in place with progress, and hands it to the system installer, including the install-permission flow.
- **Update Feed API**: `GET /api/latest` returns the current version, notes, and platform assets for the companion updater.
- **Release Key Tooling & Store Listing**: A script to create and verify the Android upload keystore, and a Play Store listing draft.
- **Launch Film And Reproducible Demo Harness**: One prompt through several agent CLIs in parallel worktrees, rendered to video from the recorded run.

### Changed

- **Website Story**: The hero reads "Your agents. Your machine. Your relay.", and the spec panels lead with the self-hosted E2EE relay, Pulse orchestration, and the daemon RPC surface.

### Fixed

- **Mobile Waiting State**: The catalog now reports the pending approval's request id and label, so the phone shows and answers the exact prompt.

## [0.1.7] - 2026-12-12

### Added

- **Hardened Remote, Relay & Companion Connectivity**: Improved SSH remote stability, encrypted companion relay reliability, and mobile workspace synchronization.
- **Agent & Harness Reliability**: Strengthened ACP transport handling, provider discovery, worktree hook execution, and voice dictation responsiveness.

### Fixed

- **Brand & Surface Consistency**: Unified PulseCode branding across desktop, companion mobile, installers, notifications, and the website.
- **Release & Update Verification**: Tightened release packaging, updater manifest validation, and website download and changelog delivery.

## [0.1.6] - 2026-12-12

### Added

- **PulseCode Mobile Branding**: Added the full-color PulseCode icon badge and wordmark across Android Home, Drawer, Sidebar, Connect, and Settings screens, and refreshed Android launcher icons.
- **Redesigned What's New Experience**: Improved dialog contrast, comparison card hierarchy, typography spacing, and clearer release summaries.

### Fixed

- **Unified Download & Help Portal**: Routed desktop QR downloads, Help links, and app update redirects seamlessly through `https://pulsecode-one.vercel.app`.

## [0.1.5] - 2026-12-12

### Added

- **26+ Agent CLIs & ACP Harnesses**: Expanded agent discovery and native ACP support across Gemini CLI, GitHub Copilot, Aider, Goose, Qwen Code, Amp, Cline, Kiro, Roo Code, Crush, Mistral Vibe, Kimi, Junie, Auggie, Qoder, Hermes Agent, and Devin.
- **Signed Release Verification**: Added cryptographic signature verification across desktop installers, Android packages, and update feeds.

### Fixed

- Polished Agent CLI settings cards with retry actions, dynamic voice dictation waveforms, update status dialogs, and mobile session syncing.
- Synchronized version metadata consistently across desktop, companion mobile apps, and the product website.

## [0.1.4] - 2026-12-11

### Added

- **Silent Background Auto-Updater & Update Dialog**: Automatically checks and downloads signed desktop updates on startup and periodic intervals, surfaces one-click **Restart to update** actions in the sidebar rail, and provides an Update Settings modal with release notes and status.
- **Android Companion QR Scanner**: Automatically resolves the latest Android companion release and displays a scannable QR code directly inside Mobile Settings and the Update dialog for instant phone installs.
- **Post-Update What's New Comparison**: Automatically opens What's New once after upgrading, comparing your previous release against your current version across Major and Minor highlights (`0.1.1+`).

### Fixed

- Prevented false What's New popups on fresh installs, same-version restarts, cancelled or aborted installers, downgrades, and window handoffs.
- Hardened update feed encoding and verified Android package availability before advertising mobile updates.

## [0.1.3] - 2026-12-11

### Added

- **Pulse Orchestration v2**: Added coordinated background Pulse task execution, gating, awaiting, and health inspection synchronized across the desktop app and background daemon.
- **Embedded App Preview & Design Mode Picker**: Added a live browser preview pane with interactive element inspection and structured visual context attachments right inside the composer.
- **Android Companion & Zero-Knowledge E2EE Relay**: Added the Android companion app alongside end-to-end encrypted relay pairing for phones and mobile browsers.

### Fixed

- Resolved workspace editor state conflicts and restored default Command Palette ordering alongside live app preview controls.

## [0.1.2] - 2026-12-10

### Added

- **Multilingual Voice Dictation**: Added dictation engine switching (Auto vs Whisper), speech language selection (English US, English India, Hindi/Hinglish, and System default), and Whisper endpoint fallback in Settings.
- **Quick Composer Voice & Effort Controls**: Added live voice dictation and the animated Faster -> Smarter effort selector directly inside Quick Composer.

### Fixed

- Fixed Windows installer signature generation for seamless automatic in-app updates.
- Fixed Windows provider discovery edge cases, sidebar rail labels, and remaining legacy brand references.

## [0.1.1] - 2026-12-09

### Added

- **Pulses Brand Identity**: Renamed autonomous workers to **Pulses** with custom Living Core Starburst iconography.
- **Windows Provider Discovery**: Improved global binary and model discovery on Windows for Pi, omp, and Antigravity.
- **Live Reasoning & Voice Input**: Added expandable dynamic reasoning steps, live Windows speech-to-text dictation, and effort controls.
