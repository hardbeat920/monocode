# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **PulseCode Naming Throughout**: Crates, binaries, commands, and prompts now use PulseCode and Pulse names, and CLI help and documentation match. Desktop bundles still ship the old `monocode-*` command aliases for one release; the next release removes them.
- **Pulse Agents And Automatic Migration**: Agent sessions and chats are Pulse agents. Saved tabs, the transcript database, and the `monos/` data folder migrate automatically on first launch. A `pulsecode.db.bak-<timestamp>` copy is written before the transcript tables are renamed: downgrading to an older build is not supported after this update, and the backup is for a manual rollback.
- **Settings Keys Keep Working**: Old settings and localStorage keys still resolve, and the app writes the new keys from then on.
- **Mobile And Companion Compatibility**: The mobile and companion event and catalog keys use the new names and fall back to the legacy `monos` keys for one release.

## [0.1.9] - 2026-12-13

### Added

- **Token-Authenticated Release Delivery**: The website reads GitHub releases with a server-side token, so downloads and the updater feed keep working when the repository is private and API limits rise from 60 to 5,000 requests an hour.
- **Updater Proxy Endpoint**: The desktop and Android updaters fetch the update manifest through the website, with GitHub as the fallback.

### Changed

- **PulseCode Branding Everywhere**: The Windows binary and publisher are PulseCode, and the companion UI no longer says "Mono(s)".
- **Website Polish**: The navbar no longer overflows on small screens, and the loader, SEO metadata, download selector, and docs stop pointing at legacy `monocode` instructions.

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
