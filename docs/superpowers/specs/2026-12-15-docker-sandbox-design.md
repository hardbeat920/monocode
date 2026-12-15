# Project 3C: Isolated Docker / Container Sandbox Mode — Design Spec

## Overview
Provide optional, per-session or default Docker container isolation for PulseCode agent CLI sessions (`harness_spawn`). When enabled, agent CLIs run inside a dedicated container with controlled filesystem mounts, network policies, resource limits, and secure environment-variable forwarding.

## Goals
1. Detect Docker CLI & daemon availability (`docker info`) and list active PulseCode-managed sandbox containers (`pulsecode.sandbox=true`).
2. Wrap `harness_spawn` in `docker run --rm -i` when `SandboxConfig.enabled` is true, without breaking stdio JSON-RPC / ACP / NDJSON streams (no `-t` TTY allocation).
3. Never leak secrets in `docker run` CLI arguments: forward provider account and lease env vars via `-e KEY` paired with `cmd.env(KEY, VALUE)`.
4. Provide a `Sandbox` settings page under Workspace for configuring default image, network mode (`bridge` | `none` | `host`), mount mode (`rw` | `ro`), CPU/memory limits, running an image smoke test, and managing live containers.
5. Provide a compact per-session Sandbox toggle pill in the Composer footer next to `AccessPicker`.

## Non-Goals
- Automatic Dockerfile generation or remote Docker daemon SSH tunneling.
- Running Windows `.exe` binaries inside Linux containers (container mode invokes the CLI by binary basename/command name installed in the image).

## Architecture

### Backend (`src-tauri/src/sandbox.rs` + `harness.rs` + `lib.rs`)
- `SandboxConfig`:
  - `enabled: bool`
  - `image: String` (default `"node:22-bookworm-slim"`)
  - `network_mode: String` (`"bridge" | "none" | "host"`, default `"bridge"`)
  - `mount_mode: String` (`"rw" | "ro"`, default `"rw"`)
  - `memory_mb: Option<u64>`
  - `cpus: Option<f64>`
  - `extra_env_keys: Vec<String>`
- `DockerStatus`: `{ available: bool, daemon_running: bool, version: Option<String>, error: Option<String>, containers: Vec<SandboxContainer> }`
- `SandboxContainer`: `{ id: String, name: String, image: String, status: String, session_id: Option<String> }`
- Tauri commands:
  - `sandbox_status() -> Result<DockerStatus, String>`
  - `sandbox_test_image(image: String) -> Result<String, String>`
  - `sandbox_kill_container(container_id: String) -> Result<(), String>`
- `harness_spawn` accepts `sandbox: Option<SandboxConfig>`:
  - When `enabled == true`, validates config (`image` non-empty, valid `network_mode` & `mount_mode`), verifies Docker daemon is running, builds `docker run` command with `--rm -i`, `--label pulsecode.sandbox=true`, `--label pulsecode.session_id=<id>`, `--name pulsecode-sbx-<short>`, `-w /workspace`, `-v <workdir>:/workspace:<mount_mode>`, `--network <network_mode>`, optional `--memory` / `--cpus`, and `-e KEY` for forwarded env vars.

### Frontend (`src/features/sandbox/` + `child.ts` + `settings` + `Composer`)
- `src/features/sandbox/model/sandbox.ts`:
  - `SandboxConfig`, `DockerStatus`, `SandboxContainer`, `DEFAULT_SANDBOX_CONFIG`
  - `loadSandboxConfig()` / `saveSandboxConfig()` persisted in `localStorage` (`pulsecode.sandbox.config.v1`)
  - `loadSessionSandboxEnabled(sessionId)` / `saveSessionSandboxEnabled(sessionId, enabled)` (or defaults to `config.enabled`)
  - Validation & Tauri invoke wrappers (`fetchDockerStatus`, `testSandboxImage`, `killSandboxContainer`)
- `src/integrations/harness/core/child.ts`:
  - `spawnChild` reads active sandbox config (or explicit override) and passes `sandbox` to `harness_spawn` when enabled (skipping probe/auth child IDs like `probe*` or `auth*` unless explicitly requested, so catalog probes stay fast on host).
- `src/features/sandbox/ui/SandboxPage.tsx`:
  - Settings page under `workspace` group (`id: "sandbox"`, label `"Sandbox"`, `Shield` icon).
- `src/features/sessions/ui/Composer.tsx`:
  - Compact `Docker` / `Host` shield toggle pill next to `AccessPicker` (only shown when `!compact && harness !== "fx"`).
