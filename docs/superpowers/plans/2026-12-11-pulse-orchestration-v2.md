# Pulse CLI, Socket & Headless Daemon Orchestration v2 Implementation Plan

> **For agentic workers:** Implement task-by-task following strict TDD where applicable. Every step lists exact files, schemas, RPCs, and verification commands matching `.github/workflows/ci.yml`.

**Goal:** Unify Pulse orchestration so both Tauri desktop sessions and headless `monocode-daemon` runs can spawn isolated child Pulses, await DAG `gate` barriers, exchange structured `ask`/`reply` mailbox messages, lease collision-free worktree ports (`PULSECODE_PORT` / `PORT`), and halt stuck tool loops — while keeping all existing `monocode control` and `monocode app` contracts working.

**Architecture:** `crates/monocode-core` owns the shared SQLite schema (`pulse_nodes`, `pulse_messages`, `worktree_leases`), path/scope validators, and port allocator. `crates/monocode-daemon` owns `PulseSupervisor` (headless execution via existing `monocode_core::provider::run_with_controls` across all 11 providers, loop detection, gate waiters, and shared `monocode_daemon::ctl` WebSocket client helper). `src-tauri/src/control_cli.rs` routes `pulses.*` and headless fallbacks through `monocode_daemon::ctl` while keeping GUI-attached interactive actions (`ControlHost`) live. React UI subscribes to `DaemonNotification` events to show live `Working / Idle / Blocked / Loop` Pulse trees, leased ports, and one-click preview links.

**Tech Stack:** Rust (`rusqlite`, `tokio`, `tokio-tungstenite`, `monocode-core`, `monocode-daemon`), Tauri 2, React 19 / TypeScript, Vitest.

**Design Spec:** `docs/superpowers/specs/2026-12-11-pulse-orchestration-v2-design.md`

---

### Task 1: Shared SQLite Schema & Worktree Port Lease (`crates/monocode-core` + `src-tauri`)

**Files:**
- Create: `crates/monocode-core/src/store/pulse.rs`
- Modify: `crates/monocode-core/src/store.rs` (export `pub mod pulse;`)
- Modify: `crates/monocode-core/src/store/shared_schema.sql` (bump `schema_migrations` to `20`, add `pulse_nodes`, `pulse_messages`, `worktree_leases`)
- Modify: `crates/monocode-daemon/src/lib.rs` (call `ensure_pulse_tables(&conn)` in `DaemonState::from_connection`)
- Modify: `src-tauri/src/session_store.rs` (add idempotent `MIGRATION_V20` calling `ensure_pulse_tables` / matching DDL)

**Interfaces & DDL:**
```sql
CREATE TABLE IF NOT EXISTS pulse_nodes (
  id TEXT PRIMARY KEY,
  parent_pulse_id TEXT,
  root_session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  title TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL,
  worktree_cwd TEXT,
  status TEXT NOT NULL, -- queued|working|idle|blocked|completed|failed|cancelled
  blocked_reason_json TEXT,
  leased_port INTEGER,
  pid INTEGER,
  provider_session_id TEXT,
  turns_used INTEGER NOT NULL DEFAULT 0,
  max_turns INTEGER NOT NULL DEFAULT 24,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  max_tokens INTEGER NOT NULL DEFAULT 500000,
  timeout_secs INTEGER NOT NULL DEFAULT 900,
  isolate_credentials INTEGER NOT NULL DEFAULT 1,
  result_text TEXT,
  error_text TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pulse_nodes_parent_status
  ON pulse_nodes(parent_pulse_id, status, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS pulse_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  from_pulse_id TEXT NOT NULL,
  to_pulse_id TEXT NOT NULL,
  kind TEXT NOT NULL, -- ask|reply|event|steer
  reply_to_id TEXT,
  payload_json TEXT NOT NULL,
  read_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pulse_messages_inbox
  ON pulse_messages(to_pulse_id, read_at_ms, created_at_ms ASC);

CREATE TABLE IF NOT EXISTS worktree_leases (
  worktree_cwd TEXT PRIMARY KEY,
  repo_root TEXT NOT NULL,
  pulse_id TEXT,
  port_start INTEGER NOT NULL,
  port_count INTEGER NOT NULL DEFAULT 10,
  env_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL
);
```

- [ ] **Step 1:** Implement `crates/monocode-core/src/store/pulse.rs` with typed structs (`PulseNodeRecord`, `PulseStatus`, `BlockedReason`, `PulseMessageRecord`, `WorktreeLeaseRecord`) and pure CRUD + `lease_worktree_port(conn, worktree_cwd, repo_root, pulse_id, count)` that probes `TcpListener::bind(("127.0.0.1", candidate))` across `4100..=4890` (step `10`) and avoids any live `worktree_leases` overlap.
- [ ] **Step 2:** Wire `ensure_pulse_tables(&conn)` in `DaemonState::from_connection` (`crates/monocode-daemon/src/lib.rs`) and add `MIGRATION_V20` in `src-tauri/src/session_store.rs` + update `crates/monocode-core/src/store/shared_schema.sql`.
- [ ] **Step 3:** Add Rust unit tests covering idempotent migration from v19, deterministic reuse of an existing `worktree_leases` row, collision avoidance when a TCP port is bound externally, and cleanup on `worktree_leases` removal.
- [ ] **Verify:** `cargo test -p monocode-core store::pulse && cargo test -p monocode session_store`

---

### Task 2: Loop Detector, `PulseSupervisor`, & Daemon RPCs (`crates/monocode-daemon`)

**Files:**
- Create: `crates/monocode-daemon/src/pulse_supervisor.rs`
- Modify: `crates/monocode-daemon/src/lib.rs` (add `pulses.*` and `worktrees.leasePort` to `SUPPORTED_METHODS` and dispatch; emit `DaemonNotification` events)
- Modify: `crates/monocode-daemon/src/pty.rs` (accept optional `env: HashMap<String, String>` in `PtySpawnParams` so worktree terminals automatically inherit `PULSECODE_PORT` and `PORT`)

**Details:**
- [ ] **Step 1:** Implement `LoopDetector` in `pulse_supervisor.rs`: rolling buffer of 6 recent tool calls storing `sha256(tool_name + canonical_args)` + `failed: bool`; triggers `LoopDetected { tool, consecutive_failures: 4 }` when 4 consecutive failed calls match cleanly.
- [ ] **Step 2:** Implement `PulseSupervisor` in `crates/monocode-daemon/src/pulse_supervisor.rs`:
  - `spawn(params)`: validates path/scope, optionally creates worktree via `monocode_core::git` helper or reuses `worktreeCwd`, leases port via `lease_worktree_port`, strips `CREDENTIAL_ENV_STRIP_LIST` when `isolateCredentials` is true, persists `pulse_nodes` row, emits `pulse.spawned`, and runs turns on `tokio::task::spawn_blocking` using `monocode_core::provider::run_with_controls`.
  - Streams `Event::Text`, `Event::Reasoning`, `Event::Tool`, `Event::Approval`, `Event::Question`, `Event::Metrics` -> enforces `max_turns` / `max_tokens` / `timeout_secs` and `LoopDetector` -> updates `pulse_nodes` and emits `pulse.statusChanged` + `pulse.transcriptDelta`.
  - When `Event::Approval` or `Event::Question` arrives: updates `status = "blocked"`, stores `blocked_reason_json`, notifies `gate` waiters, and suspends turn control channel until `pulses.respond` / `pulses.answer` arrives.
  - `gate(pulse_ids, mode, timeout_secs, wake_on_blocked)`: subscribes to `events` broadcast (`Notify` / `watch`), returns immediately if terminal/blocked criteria are already met, otherwise awaits deadline (`<= 25s` per HTTP/CLI hop with repeat cursor).
  - `ask(from, to, question, await_reply, timeout_secs)` + `reply(message_id, answer)` + `inbox(pulse_id, unread_only)`: persists `pulse_messages`, wakes an `idle` recipient Pulse via injected `<pulse_message>` turn when `wake: true`, and resolves `await_reply` callers via `oneshot` / polling channel.
- [ ] **Step 3:** Add RPC methods to `SUPPORTED_METHODS` in `crates/monocode-daemon/src/lib.rs`:
  `pulses.spawn`, `pulses.list`, `pulses.get`, `pulses.gate`, `pulses.ask`, `pulses.reply`, `pulses.inbox`, `pulses.steer`, `pulses.stop`, `pulses.respond`, `pulses.answer`, `worktrees.leasePort`.
- [ ] **Step 4:** Add integration tests in `crates/monocode-daemon` using `DaemonState::open_in_memory`: spawn mock/stateful Pulse records, verify `gate` wakes immediately on `blocked`, verify `ask`/`reply` mailbox round-trip, and verify `LoopDetector` transitions status to `blocked` on 4 identical failing tool calls.
- [ ] **Verify:** `cargo test -p monocode-daemon`

---

### Task 3: Dual-Mode CLI Transport (`monocode_daemon::ctl`, `control_cli.rs`, & MCP Bridge)

**Files:**
- Create: `crates/monocode-daemon/src/ctl.rs`
- Modify: `crates/monocode-daemon/src/lib.rs` (`pub mod ctl;`)
- Modify: `crates/monocode-daemon/src/main.rs` (add `monocode-daemon ctl ACTION [--json ...]`)
- Modify: `src-tauri/src/control_cli.rs` (route `pulses.*`, `worktrees.leasePort`, and headless fallbacks through `monocode_daemon::ctl`)
- Modify: `crates/monocode-core/src/mono/bridge.rs` (expose `pulses.*` and `worktrees.leasePort` on GPUI `monocode_app` MCP tool)

**Routing Rules (Strict Determinism):**
1. Actions `pulses.*` and `worktrees.leasePort` ALWAYS route through `monocode_daemon::ctl` (so long `pulses.gate` waits and detached `spawn` never exhaust `ControlHost`'s 8-thread / 24-pending / 35s loopback limit!).
2. Existing `control` and `app` actions use `PULSECODE_CONTROL_ENDPOINT` / `PULSECODE_APP_ENDPOINT` when Tauri GUI is alive; if env vars are absent or loopback returns `ConnectionRefused` (GUI closed while `service_mode` daemon is running), transparently fall back to `PULSECODE_DAEMON_URL` + `PULSECODE_DAEMON_TOKEN` or `read_live_daemon_lock(default_data_dir())`!
3. Also inject `PULSECODE_DAEMON_URL`, `PULSECODE_DAEMON_TOKEN`, `PULSECODE_PORT`, and `PORT` into spawned worker child environments inside `src-tauri/src/control.rs::configure_child` and `src-tauri/src/harness.rs`!

- [ ] **Step 1:** Implement `crates/monocode-daemon/src/ctl.rs` using `tokio_tungstenite::connect_async` (and `--request-id` idempotency key forwarding).
- [ ] **Step 2:** Wire `monocode-daemon ctl ...` in `crates/monocode-daemon/src/main.rs` and update `src-tauri/src/control_cli.rs` `USAGE` / `APP_USAGE` + fallback routing.
- [ ] **Step 3:** Inject `PULSECODE_PORT` + `PORT` from `worktree_leases` in `src-tauri/src/pty.rs` and `src-tauri/src/harness.rs` so manual terminals and agents in any worktree automatically bind non-colliding dev ports.
- [ ] **Step 4:** Add `pulses.*` / `worktrees.leasePort` actions to `crates/monocode-core/src/mono/bridge.rs` (`HELP` + handler) and `src/app/App.tsx` `<monocode_app>` instructions so interactive Pulses immediately know how to spawn sibling Pulses and await `pulses.gate`.
- [ ] **Verify:** `cargo test --workspace --exclude monocode-gpui` + `monocode-daemon ctl system.health`

---

### Task 4: React UI Live Pulse Tree, Blocked Controls, & Loop Badges (`src/`)

**Files:**
- Create: `src/features/orchestration/model/daemonPulses.ts`
- Modify: `src/app/App.tsx` (subscribe `DaemonRpcClient` `pulse.spawned` / `pulse.statusChanged` / `pulse.message` notifications; render Pulse tree + hydrate from daemon on boot so closing & reopening GUI preserves headless Pulse runs!)
- Modify: `src/features/orchestration/ui/OrchestrationSidebarAgents.tsx` (render `Working` / `Idle` / `Blocked` / `Loop detected` pills, unread `ask` indicator, leased port badge `:4102`, and `"Open Preview"` action)
- Modify: `src/features/agent-app/model/agentApp.ts` (handle Tauri-attached `pulses.spawn` optional `reveal: true` / `placement: "right" | "down"` split placement)

- [ ] **Step 1:** Add `daemonPulses.ts` adapter calling `getActiveDaemonClient().call("pulses.list" / "pulses.gate" / "pulses.ask" / ...)` with typed notifications.
- [ ] **Step 2:** Wire `App.tsx` startup hydration (`pulses.list`) + real-time notification listener + sidebar card updates (`OrchestrationSidebarAgents.tsx`).
- [ ] **Step 3:** Add inline `Needs you` / `Loop Detected` approval & steer banner inside child Pulse card so users can unblock/steer any daemon or Tauri Pulse cleanly.
- [ ] **Verify:** `npm test`, `npx tsc --noEmit`, `cargo fmt --check`, `cargo clippy --workspace --exclude monocode-gpui --all-targets -- -D warnings`, `cargo test --workspace --exclude monocode-gpui`.
