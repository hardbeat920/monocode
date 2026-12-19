<div align="center">

<img src="./public/pulsecode.png" alt="PulseCode" width="96" height="96" />

# PulseCode

**Tabs are sessions.**  
*The Windows-native, approval-first workspace for all your coding agents.*

[![Website](https://img.shields.io/badge/Website-pulsecode--one.vercel.app-22C55E?style=flat-square)](https://pulsecode-one.vercel.app)
[![Desktop](https://img.shields.io/badge/Desktop-Windows%20x64-38BDF8?style=flat-square)](https://pulsecode-one.vercel.app/api/download?platform=windows)
[![Android](https://img.shields.io/badge/Companion-Android%20APK-22C55E?style=flat-square)](https://pulsecode-one.vercel.app/api/download?platform=android)

[Download Desktop & Android](https://pulsecode-one.vercel.app/#download) · [Documentation](https://pulsecode-one.vercel.app/docs) · [Changelog](https://pulsecode-one.vercel.app/changelog) · [Security](https://pulsecode-one.vercel.app/security)

<br />

<img src="./website/public/images/pulsecode-workspace.jpg" alt="PulseCode Desktop Workspace" width="100%" />

</div>

---

## Brand & Design System

PulseCode pairs the **Living Core Prism** mark with an obsidian-and-emerald architectural workspace (`Geist Sans` + `JetBrains Mono`).

<img src="./docs/pulsecode-brandkit.jpg" alt="PulseCode Brand Kit & System Overview" width="100%" />

---

## What PulseCode Does

PulseCode is a native desktop workspace (Tauri 2 + Rust daemon + React/TypeScript UI) and E2EE mobile companion for running coding agents side by side without losing track of what each session is doing.

**Why teams pick it:**

- **Windows-native deployment** — a native Tauri 2 app with signed updater artifacts and a Windows-first workflow.
- **Approval-first remote operation** — answer pending tool prompts from Android over a self-hosted E2EE relay, with per-CLI access modes.
- **One workspace, many agents** — 26+ providers, isolated Git worktrees, and an issue-to-PR flow without per-agent tool sprawl.
- **Portable skill packs** — export `.agents/skills` as a ZIP, then import on another machine with preview, collision checks, and secret exclusion.

### Supported Agents (26+ & Custom ACP/CLI)

- **Claude Code** · **Codex** · **Cursor** · **Gemini CLI** · **GitHub Copilot**
- **Aider** · **Goose** · **Qwen Code** · **Amp** · **Cline** · **Kiro** · **Roo Code**
- **Crush** · **Mistral Vibe** · **Kimi** · **Junie** · **Auggie** · **Qoder**
- **Grok Build** · **OpenCode** · **Antigravity** · **Pi** · **omp** · **fx** · **Hermes Agent** · **Devin**

### Core Capabilities

- **Composer & Controls:** `VoicePill` voice-to-prompt input, `EffortSlider` reasoning effort control, and expandable `ThoughtLine` reasoning traces.
- **Pulses Orchestration:** Spawn and coordinate parallel sub-tasks across isolated Git worktrees with live starburst status indicators.
- **Embedded Preview & Element Picker:** Inspect live local web apps inside the workspace and click any DOM element to send its context straight into the composer.
- **Remote Daemons & E2EE Web Relay:** Connect to SSH remote daemons or pair the **PulseCode Android Companion** via QR code over end-to-end encrypted relay, and answer a pending tool prompt from the phone with Allow or Deny.
- **Silent Auto-Updater & Version Comparison:** Background updates on Windows with post-update *What's New* version comparison (`v0.1.1+`), plus in-app Android updates that check the release feed, download the APK in place with progress, and hand it to the system installer.
- **Public CLI & MCP:** `pulsecode-cli status`, `sessions`, `worktrees`, approvals and preview commands over the local daemon, plus `pulsecode-cli mcp` for Claude Code, Codex and other MCP clients.

---

## Downloads & Support

Grab the latest Windows installer (`PulseCode_<version>_x64-setup.exe`), the installer-free portable ZIP (`PulseCode-<version>-portable.zip`), and Android companion (`PulseCode-<version>-android.apk`) from [pulsecode-one.vercel.app](https://pulsecode-one.vercel.app/#download).

The portable ZIP includes `bin\pulsecode-cli.exe` and the `bin\pulsecode.cmd` shim. See [`docs/integrations/mcp.md`](docs/integrations/mcp.md) for MCP client setup.

For support, bug reports, or enterprise builds, reach out to `itisaddy7@gmail.com`.
