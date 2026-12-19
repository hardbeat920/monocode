# Pulse CLI, Socket & Headless Daemon Orchestration v2 Design

**Date:** 2026-12-11
**Status:** Proposed Design (Pending User Approval)
**Applies to:** `crates/monocode-core`, `crates/monocode-daemon`, `src-tauri`, `src/features/orchestration`, `src/features/agent-app`, `src/features/monos`, `crates/monocode-gpui`

## Intent & Why

PulseCode already has strong orchestration primitives split across three disconnected places:
1. `monocode control` ([control_cli.rs](../../src-tauri/src/control_cli.rs), [control.rs](../../src-tauri/src/control.rs)) coordinates worker tasks (`delegate`, `wait`, `steer`, `respond`, `answer`, `review`), but only runs when the Tauri window is open and assumes a shared checkout in [orchestration.rs](../../crates/monocode-core/src/orchestration.rs).
2. `monocode app` ([agentApp.ts](../../src/features/agent-app/model/agentApp.ts), [app_access.rs](../../crates/monocode-core/src/app_access.rs)) lets Pulses (`Mono`) and `/operator` sessions launch regular child sessions (`sessions.start`), yet cannot spawn/discover/message child **Pulses**, wait on dependency `gate`s, or exchange structured peer messages.
3. `monocode-daemon` ([orchestrator.rs](../../crates/monocode-daemon/src/orchestrator.rs), [pty.rs](../../crates/monocode-daemon/src/pty.rs)) persists `orchestrator_tasks` in the shared `pulsecode.db` SQLite WAL database with budget caps and `CREDENTIAL_ENV_STRIP_LIST`, but has no agent execution loop or Pulse engine when the desktop GUI is closed.

Meanwhile, Orca (`ask`/`gate` CLI queues + worktree isolation) and Herdr (rust-core persistent runtime, `working/idle/blocked` status, agent-to-agent sockets) show that serious multi-agent engineering requires **programmable, worktree-isolated sub-agent Pulses that survive window closes and avoid port/file collisions**.

## Goals, Non-Goals & Anti-Goals

- **Goals:**
  - Dual-mode execution: every `pulses.*` and `control` primitive works identically when launched from an interactive Tauri window **or** headlessly inside `monocode-daemon` (e.g., `service_mode` after closing GUI, CLI-driven swarms, or remote SSH daemon).
  - First-class child Pulses (`pulses.spawn`, `pulses.list`, `pulses.get`, `pulses.steer`, `pulses.stop`) with role/persona, provider/model/effort, optional git worktree isolation (`shared | worktree | existing`), budget limits (`maxTurns`, `timeoutSecs`, `maxTokens`), and optional credential isolation (`CREDENTIAL_ENV_STRIP_LIST`).
  - Normalized lifecycle states (`queued`, `working`, `idle`, `blocked`, `completed`, `failed`, `cancelled`) with structured `blockedReason` (`approval`, `question`, `loop_detected`, `budget_exceeded`).
  - Coordination primitives: DAG dependency `pulses.gate` (`all | any`, timeout, instant wake on `blocked`) and SQLite-backed peer mailbox (`pulses.ask`, `pulses.reply`, `pulses.inbox`).
  - Deterministic per-worktree port lease (`worktrees.leasePort`, injected as `PULSECODE_PORT` and `PORT`) shared with Track 2 (Embedded Preview) so parallel worktrees never collide on localhost dev ports.
  - Infinite-loop guardrail: detect `MAX_IDENTICAL_TOOL_FAILURES = 4` repeated identical failing tool invocations and transition the Pulse to `blocked` (`loop_detected`).
- **Non-Goals:**
  - Building a cloud VM sandbox (Firecracker microVMs remain remote/external).
  - Replacing existing per-user `worktree_hooks.rs` SHA-256 trust policy — all worktree hooks still honor existing SHA-256 verification.
- **Anti-Goals:**
  - Duplicating orchestration logic separately in Tauri JS and Rust daemon: `monocode-daemon` + `monocode-core` own canonical persistence and headless execution; Tauri/React renders UI state and handles interactive GUI-window approvals when attached.
  - Letting child Pulses bypass credential stripping, path/scope validation, or grant token checks.

## Constraints

- **Database Sharing:** Tauri (`src-tauri/src/session_store.rs`) and `monocode-daemon` (`crates/monocode-daemon/src/lib.rs`) already share `data_dir/pulsecode.db` under SQLite WAL mode. All new orchestration/mailbox/port tables must live in `pulsecode.db` via idempotent schema migrations in `monocode-core`.
- **CLI Backwards Compatibility:** Existing `monocode control <action>` and `monocode app <action>` contracts in `src-tauri/src/control_cli.rs` must continue working unchanged for existing `/operator` and orchestration plan cards.
- **11-Provider Parity:** Harness spawning in daemon mode must support all 11 providers defined in `crates/monocode-core/src/provider/kind.rs` (`claude`, `codex`, `cursor`, `grok`, `opencode`, `pi`, `omp`, `fx`, `hermes`, `antigravity`, `devin`) using the existing provider discovery and CLI invocation abstractions in `crates/monocode-core/src/provider/`.
- **Windows Console & Process Tree Hygiene:** Subprocess and git spawning on Windows must avoid visible console flashes (matching `hide_window_console`) and clean up process trees on `cancel`/`stop`.

## Approaches Considered

1. **Approach A — Extend Tauri `ControlHost` Only (React-owned state):**
   - *How:* Add `pulses.*` and `gate`/`ask` inside `src-tauri/src/control.rs` + `src/features/agent-app/model/agentApp.ts` + `src/app/App.tsx`.
   - *Trade-off:* Fast for UI-only features, **fails the user requirement ("dono me kaam kre")** — closing the desktop window or connecting over headless SSH stops all Pulses and leaves `monocode-daemon`'s `orchestrator_tasks` disconnected.
2. **Approach B — Headless `monocode-daemon` Engine as Source of Truth + Dual-Transport CLI + Live Tauri UI Bridge (Selected):**
   - *How:*
     - Implement the canonical Pulse runtime, SQLite schema (`pulse_nodes`, `pulse_messages`, `worktree_leases`), loop detector, and `pulses.*` / `worktrees.leasePort` RPCs in `crates/monocode-core` + `crates/monocode-daemon`.
     - Teach `control_cli.rs` (`PulseCode control` / `PulseCode app`) and a new `monocode-daemon ctl` subcommand to route automatically: route `pulses.*` (especially blocking `pulses.gate` / `pulses.ask`) directly to `monocode-daemon`'s async tokio WebSocket RPC (avoiding `ControlHost`'s 8-thread / 24-pending / 35s cap in `src-tauri/src/control.rs`), while routing UI-only actions or live split-pane spawns through `PULSECODE_CONTROL_ENDPOINT` / `PULSECODE_APP_ENDPOINT` when interactive inside a Tauri window and falling back to `PULSECODE_DAEMON_URL` / `daemon-lock.json` when headless/detached!
     - Mirror `pulses.*` into `crates/monocode-core/src/mono/bridge.rs` (`monocode_app` MCP tool) so ACP/MCP-enabled providers get native tool calls alongside shell CLI.
     - Tauri's `App.tsx` subscribes to `DaemonNotification` events (`pulse.statusChanged`, `pulse.message`, `pulse.gateReady`) via `DaemonRpcClient` so UI-launched and daemon-launched Pulses show live in the sidebar, Pulse Overview, and split panes.
   - *Trade-off:* Higher upfront Rust coordination across `monocode-daemon` and `src-tauri`, but eliminates dual implementations and cleanly unifies GUI + headless workflows.
3. **Approach C — Node/TypeScript Headless Worker (`host/`):**
   - *How:* Extend `host/server.ts` HTTP JSON server with Pulse orchestration.
   - *Trade-off:* Fragments Rust SQLite access (`pulsecode.db` locked across Node + Rust), keeps Windows packaging heavier (`node` requirement), and abandons the existing `crates/monocode-daemon/src/orchestrator.rs` foundation.

## Architectural Decisions (Made Calls)

1. **Shared SQLite Schema (`crates/monocode-core/src/store/`):**
   - Add three tables alongside existing `orchestrator_tasks` in `pulsecode.db`:
     - `pulse_nodes`: `id`, `parent_pulse_id`, `root_session_id`, `role`, `title`, `harness`, `model`, `cwd`, `worktree_cwd`, `status` (`queued|working|idle|blocked|completed|failed|cancelled`), `blocked_reason_json`, `leased_port`, `pid`, `turns_used`, `max_turns`, `tokens_used`, `max_tokens`, `timeout_secs`, `isolate_credentials`, `created_at_ms`, `updated_at_ms`.
     - `pulse_messages`: `id`, `thread_id`, `from_pulse_id`, `to_pulse_id`, `kind` (`ask|reply|event|steer`), `reply_to_id`, `payload_json`, `read_at_ms`, `created_at_ms`.
     - `worktree_leases`: `worktree_cwd PRIMARY KEY`, `repo_root`, `pulse_id`, `port_start`, `port_count`, `env_json`, `created_at_ms`.
2. **CLI & RPC Unification:**
   - Extend `APP_ACTIONS` in `src-tauri/src/control_cli.rs` and `SUPPORTED_METHODS` in `crates/monocode-daemon/src/lib.rs` with:
     - `pulses.spawn` `{role, title?, prompt, harness?, model?, effort?, workspaceMode?: "worktree"|"shared"|"existing", worktreeCwd?, baseBranch?, budget?: {maxTurns?, timeoutSecs?, maxTokens?}, isolateCredentials?, reveal?, placement?}` -> `{pulseId, worktreeCwd?, leasedPort?, status}`
     - `pulses.list` `{parentId?, status?, includeCompleted?}`
     - `pulses.get` `{pulseId, includeTranscriptTail?}`
     - `pulses.gate` `{pulseIds: string[], mode?: "all"|"any", timeoutSeconds?: number, wakeOnBlocked?: boolean}` -> blocks on daemon tokio `watch`/broadcast (max 25s per CLI call, repeatable via cursor) and returns `{settled, pending, blocked, failed}`.
     - `pulses.ask` `{toPulseId, question, awaitReply?: boolean, timeoutSeconds?: number}`
     - `pulses.reply` `{messageId, answer}`
     - `pulses.inbox` `{pulseId?, unreadOnly?: boolean}`
     - `pulses.steer` `{pulseId, text}` / `pulses.stop` `{pulseId}` / `pulses.respond` `{pulseId, requestId, decision}`
     - `worktrees.leasePort` `{worktreeCwd, count?: number}` -> `{portStart, portCount, env: {PULSECODE_PORT, PORT}}`
3. **Dual Execution Handoff (Desktop Open vs Closed):**
   - Every child Pulse record lives in `pulse_nodes`.
   - When the parent runs inside an active Tauri window (`PULSECODE_CONTROL_ENDPOINT` / `PULSECODE_APP_ENDPOINT` present), Tauri creates the UI session/tab (`reveal` optional), registers the live harness process in `pulse_nodes`, forwards child approvals/questions (`blocked`) to the coordinator or UI, and mirrors status updates to `monocode-daemon`.
   - When spawned without an active GUI window (or created while `service_mode` keeps `monocode-daemon` running after GUI exit), `monocode-daemon`'s `PulseSupervisor` spawns the provider harness headlessly via `crates/monocode-core/src/provider/` + `portable_pty` / piped stdio, enforces `max_turns` / `max_tokens` / `timeout_secs` + loop detection, writes transcript blocks to `pulsecode.db`, and pauses at `blocked` when user approval or `pulses.ask` input is needed. If the Tauri GUI later opens, it hydrates `pulse_nodes` directly from `pulsecode.db`.
4. **Loop Detection Guardrail (Default Enabled, Left-to-Builder Tunable):**
   - Track a sliding ring buffer of the last 6 tool-call signatures (`hash(toolName + normalizedArgs)`) with failure status per active turn. 4 consecutive failed calls with identical signature interrupt the tool turn, transition `status` to `blocked` with `blockedReason: { kind: "loop_detected", tool, count: 4 }`, and notify the parent Pulse / user inbox.
5. **UI Surface Changes (`src/app/shell/Sidebar.tsx`, `src/features/orchestration/ui/`):**
   - Replace static worker status rows with live Pulse tree pills showing `Working / Idle / Blocked / Loop` badges, leased dev port chip (e.g., `:4102`), unread `ask` badge, and one-click **"Open Worktree Preview"** action (linking into Track 2).

- **What Is Left to the Builder / Resolved Design Calls:**
  - **Shared Daemon CLI Transport:** `src-tauri/Cargo.toml` already depends on `monocode-daemon`. Expose a shared `monocode_daemon::ctl` WebSocket JSON-RPC client helper inside `crates/monocode-daemon` so both `monocode control/app` (`src-tauri/src/control_cli.rs` fallback when `PULSECODE_CONTROL_ENDPOINT`/`PULSECODE_APP_ENDPOINT` is absent or GUI is closed) and `monocode-daemon ctl` reuse the same implementation cleanly.
  - **SQLite Idempotency:** Place `ensure_pulse_tables(&conn)` (`CREATE TABLE IF NOT EXISTS pulse_nodes / pulse_messages / worktree_leases` + indices) in `crates/monocode-core/src/store/pulse.rs`, invoked by both `monocode-daemon` (`from_connection`) and `src-tauri/src/session_store.rs` (`schema_migrations` v20 + `shared_schema.sql`), making startup order irrelevant.
  - **Port Leasing Bounds:** Allocate `4100–4899` stepping by `10` ports per worktree with an OS TCP bind probe (`TcpListener::bind(("127.0.0.1", port))`) before committing a row to `worktree_leases`.
  - **Idle Mailbox Wakeup:** `pulses.ask` with `wake: true` enqueues a structured `<pulse_message>` turn onto an `idle` recipient Pulse in `PulseSupervisor` (or buffers into `pulse_messages` if busy).
