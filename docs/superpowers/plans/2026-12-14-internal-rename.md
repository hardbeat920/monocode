# Internal Rename to PulseCode/Pulse Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename crates, binaries, Rust/TypeScript symbols, IPC commands, events, storage keys, SQLite tables and the agent data folder from `monocode`/`mono` to `pulsecode`/`pulse` without losing data or breaking installs, updater assets, app IDs or the companion protocol.

**Architecture:** Compiler-driven rename in isolated commits. External contracts stay frozen (spec §7.3.1). Runtime state migrates with backups and fallbacks: SQLite `ALTER TABLE` in one transaction after a backup; the agent data folder is copied, never moved; mobile JSON emits both keys for one release. The persona domain becomes `PulseAgent*` so it cannot collide with the existing daemon `Pulse*` supervision types.

**Tech Stack:** Rust (cargo workspace, Tauri), rusqlite, TypeScript/React, Vitest, Node build scripts, NSIS/macOS bundle scripts, Expo/Android.

**Spec:** `docs/superpowers/specs/2026-12-13-pulsecode-rebrand-and-agent-reminders-design.md` (§7.3)

## Global Constraints

- Phases 1 and 2 are merged; their tests are green before Task 1 starts.
- Never touch: `Xenonesis/monocode` URLs and `hardbeat920/monocode` pod source, `com.pulsecode.mobile`, `com.hardbeat920.monocode-mobile`, Expo slug `monocode-mobile`, updater endpoint, `PulseCode_*` asset names, `MONOCODE_UPLOAD_*` (add `PULSECODE_UPLOAD_*` aliases only), native link module names, GPUI NSIS install dir/registry key, checkout git author `monocode`.
- Every commit must build: `cargo check --workspace` after Rust changes, `npx tsc --noEmit` after TS changes.
- Runtime migrations are additive and idempotent. No migration deletes old data in this release.
- Release notes must state no downgrade after the SQLite table rename.
- Use `rg` inventories from the spec; do not blind-replace strings across data or URLs.

---

### Task 1: Baseline and inventory

**Files:** none (verification artifacts only)

- [ ] **Step 1: Prove the baseline**

```bash
git status --short          # expect clean
npm run check:web
cargo check --workspace
node --test scripts/*.test.mjs
```

Expected: all pass. Record the commit SHA.

- [ ] **Step 2: Save the inventory**

```bash
rg -l "monocode" crates src-tauri src scripts mobile website docs .github -g '!node_modules' -g '!*.lock' > /tmp/monocode-files.txt
wc -l /tmp/monocode-files.txt
rg -o '\b[A-Za-z_]*Mono[A-Za-z_]*\b' src -g '!*test*' | sort -u > /tmp/mono-symbols.txt
wc -l /tmp/mono-symbols.txt
rg -n 'monocode:' src src-tauri -g '!*test*' > /tmp/events.txt
rg -n 'mono_transcript|mono_turns|mono_blocks|CREATE TABLE mono' src-tauri/src > /tmp/tables.txt
```

- [ ] **Step 3: Commit nothing**

This task produces evidence only; keep it in the PR description.

---

### Task 2: Rename crates, package names and binary targets

**Files:**
- Move: `crates/monocode-core` → `crates/pulsecode-core`, `crates/monocode-daemon` → `crates/pulsecode-daemon`,
  `crates/monocode-gpui` → `crates/pulsecode-gpui`
- Modify: `Cargo.toml` (members, profile package name), `src-tauri/Cargo.toml`, `src-tauri/src/**` imports,
  `package.json`, `mobile/package.json`, `host/build.mjs`, `host/package.mjs`,
  `scripts/bump-version.mjs`, `scripts/build-native.mjs`, `scripts/dev-native.mjs`,
  `scripts/bundle-native-macos.sh`, `scripts/native-installer.nsi`, `scripts/*.test.mjs`,
  `.github/workflows/*.yml`, `mobile/scripts/*`
- Test: `cargo metadata`, existing Node script tests

**Interfaces:**
- Produces: crates `pulsecode-core`, `pulsecode-daemon`, `pulsecode-gpui`, `pulsecode-mobile-link`; Tauri package
  `pulsecode`, lib `pulsecode_lib`; binaries `pulsecode-*`; npm names `pulsecode-desktop`, `pulsecode-mobile`; host bundle
  `pulsecode-host.mjs`.
- Consumes: frozen external contracts unchanged.

- [ ] **Step 1: Move the crate directories**

```bash
git mv crates/monocode-core crates/pulsecode-core
git mv crates/monocode-daemon crates/pulsecode-daemon
git mv crates/monocode-gpui crates/pulsecode-gpui
```

- [ ] **Step 2: Update manifests**

- Root `Cargo.toml`: members and `[profile.native-dev.package."pulsecode-gpui"]`.
- Each moved `Cargo.toml`: `name = "pulsecode-*"`.
- `crates/mobile-link/Cargo.toml`: `name = "pulsecode-mobile-link"` (directory stays).
- `src-tauri/Cargo.toml`: `name = "pulsecode"`, `[lib] name = "pulsecode_lib"`, path deps `pulsecode-*`.
- `package.json`: `name = "pulsecode-desktop"` and the `host` script path `build/host/pulsecode-host.mjs`.
- `mobile/package.json`: `name = "pulsecode-mobile"` (Expo `app.json` `name`/`slug` stay frozen).

- [ ] **Step 3: Update every reference**

```bash
rg -n "monocode-(core|daemon|gpui|mobile-link)|monocode_core|monocode_daemon|monocode_mobile_link|monocode_lib" \
  crates src-tauri scripts mobile host .github -g '!node_modules' -g '!*.lock'
```

Rewrite each reference to the new crate path/name. Do not change release asset names or URLs. In
`scripts/bump-version.mjs`, replace the package list. In `host/build.mjs`/`package.mjs`, rename the output and file names.
In `scripts/native-installer.nsi`, keep `InstallDir` and registry key exactly; rename only display strings.

- [ ] **Step 4: Verify the workspace resolves**

```bash
cargo metadata --no-deps --format-version 1 | jq -r '.packages[].name' | sort
cargo check --workspace
node --test scripts/*.test.mjs
npx tsc --noEmit
```

Expected: names are `pulsecode*`; no `monocode-*` package; tests pass. If a test asserts an old binary path, update that
test in this commit.

- [ ] **Step 5: Commit**

```bash
git add Cargo.toml Cargo.lock crates src-tauri package.json mobile/package.json host scripts .github mobile/scripts
git commit -m "refactor: rename workspace crates and packages to pulsecode"
```

---

### Task 3: Rename the persona domain in Rust symbols

**Files:**
- Move: `src-tauri/src/mono.rs` → `src-tauri/src/pulse_agent.rs`,
  `src-tauri/src/mono_transcript.rs` → `src-tauri/src/pulse_agent_transcript.rs`,
  `src-tauri/src/codex_mono_store.rs` → `src-tauri/src/codex_pulse_store.rs`,
  `crates/pulsecode-core/src/mono/` → `crates/pulsecode-core/src/pulse_agent/`,
  `crates/pulsecode-core/src/store/monos.rs` → `crates/pulsecode-core/src/store/pulse_agents.rs`
- Modify: every `mono*`/`Mono*` Rust identifier and module declaration
- Test: `cargo check --workspace`, `cargo test --workspace`

**Interfaces:**
- Produces: `PulseAgent*` types/functions, `pulse_agent` modules. Existing daemon `Pulse*` types are untouched.
- Consumes: Task 2 package names.

- [ ] **Step 1: Move files and update module declarations**

```bash
git mv src-tauri/src/mono.rs src-tauri/src/pulse_agent.rs
git mv src-tauri/src/mono_transcript.rs src-tauri/src/pulse_agent_transcript.rs
git mv src-tauri/src/codex_mono_store.rs src-tauri/src/codex_pulse_store.rs
git mv crates/pulsecode-core/src/mono crates/pulsecode-core/src/pulse_agent
git mv crates/pulsecode-core/src/store/monos.rs crates/pulsecode-core/src/store/pulse_agents.rs
```

Update `mod`/`use` paths in `src-tauri/src/lib.rs`, `crates/pulsecode-core/src/lib.rs`, `store/mod.rs` (or the file that
declares `mod monos;`), and every `crate::mono::`/`crate::mono_transcript::`/`codex_mono_store` reference.

- [ ] **Step 2: Rename the symbols**

For exported items, use the language server rename (`lsp` rename) so every reference moves:

- `Mono` → `PulseAgent`; `MonoContext` → `PulseAgentContext`; `MonoFiles` → `PulseAgentFiles`; `MonoLook` →
  `PulseAgentLook`; `MonoPage` → `PulseAgentPage`; `MonoCard` → `PulseAgentCard`; `MonoFileConflict` →
  `PulseAgentFileConflict`.
- Functions: `mono_*` → `pulse_agent_*`, `find_mono` → `find_pulse_agent`, `list_monos` → `list_pulse_agents`,
  `mono_for_session` → `pulse_agent_for_session`.
- Fields/variables named `mono` → `pulse_agent` when they are identifiers, not strings.

Do not rename daemon types `Pulse`, `PulseId`, `PulseStatus`, or the `pulses.*` action strings.

- [ ] **Step 3: Check for leftovers**

```bash
rg -n '\bMono[A-Za-z_]*|mono_[a-z_]*|mod mono|use .*::mono' src-tauri/src crates/pulsecode-core/src \
  -g '!*test*'
```

Remaining hits are only SQL/table names (Task 6), strings (Task 4/5), or historical comments. Convert comments to Pulse
unless they describe a SQLite/event name that this phase later changes.

- [ ] **Step 4: Verify**

```bash
cargo check --workspace
cargo test --workspace --no-fail-fast
```

Expected: PASS. Tests may still use session ids like `"mono"`; that is test data, not a symbol, and stays.

- [ ] **Step 5: Commit**

```bash
git add crates src-tauri
git commit -m "refactor: rename the Mono domain to PulseAgent in Rust"
```

---

### Task 4: Rename Tauri commands, TypeScript symbols and the feature folder

**Files:**
- Move: `src/features/monos` → `src/features/pulses`
- Modify: `src-tauri/src/lib.rs`, `src-tauri/src/pulse_agent_chat.rs` and command definitions,
  `src/**` imports and identifiers
- Test: `npx tsc --noEmit`, `npx vitest run`

**Interfaces:**
- Produces: commands `pulse_agent_load`, `pulse_agent_read`, `pulse_agent_save`, `pulse_agent_chat_*`,
  `pulse_agent_menu_bar_set_visible`, `pulse_agent_session_find`; TS `PulseAgent*` types and `pulses` feature.
- Consumes: Task 3 Rust identifiers.

- [ ] **Step 1: Rename commands**

```bash
rg -n 'fn mono_[a-z_]+|invoke\("mono_[a-z_]+' src-tauri/src src -g '!*test*'
```

Rename each function and its registration in `src-tauri/src/lib.rs` to `pulse_agent_*`; update every `invoke("...")`
string in `src/**`. Windows event/command names are same-build only, so no alias is needed.

- [ ] **Step 2: Move the feature folder and rename TS symbols**

```bash
git mv src/features/monos src/features/pulses
```

Update imports ending `/monos/...` to `/pulses/...`. Use the language server rename for exported types and functions:
`Mono` → `PulseAgent`, `MonoLook` → `PulseAgentLook`, `listMonos` → `listPulseAgents`, `findMono` → `findPulseAgent`,
`monoForSession` → `pulseAgentForSession`, `isMonoSession` → `isPulseAgentSession`, `useMonoHabits` →
`usePulseAgentHabits`. The goal is no `Mono` identifier in `src/**`; the daemon `Pulse*` names are already distinct.

- [ ] **Step 3: Update tests and snapshots**

```bash
npx tsc --noEmit
npx vitest run
```

Fix every compile error and failing assertion. Update snapshots with `npx vitest run -u` only where the diff is purely the
rename.

- [ ] **Step 4: Commit**

```bash
git add src src-tauri
git commit -m "refactor: rename Mono commands and frontend symbols to PulseAgent"
```

---

### Task 5: Events, notifications and storage keys

**Files:**
- Modify: all `monocode:*` emitters/listeners and `mono-*` custom events under `src/**`, `src-tauri/**`, `mobile/**`
- Create: `src/shared/lib/storageMigration.ts` (one-time legacy-key reader)
- Modify: `src/features/settings/model/displayPrefs.ts` and other `flagStore` users with keys containing `mono`
- Test: focused Vitest files plus `npx tsc --noEmit`

**Interfaces:**
- Produces: `pulsecode:*` and `pulse-*` events; `readMigratedStorage(key, legacyKey)`; new storage keys with old fallback.
- Consumes: existing event constants.

- [ ] **Step 1: Rename events mechanically**

```bash
rg -n 'monocode:' src src-tauri mobile -g '!node_modules' -g '!*test*'
```

Replace `monocode:` with `pulsecode:` in every emitter and listener, including tests and iframe `postMessage` types
(`HtmlArtifactFrame` and any HTML template it drives). Replace `mono-` custom event names with `pulse-`. Keep `mono` in
unrelated identifiers if Task 4 has not reached them; compiler/tsc will catch mismatches.

- [ ] **Step 2: Write the storage migration test**

`src/shared/lib/storageMigration.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readMigratedStorage } from "./storageMigration";

describe("readMigratedStorage", () => {
  beforeEach(() => localStorage.clear());

  it("reads the new key first", () => {
    localStorage.setItem("pulsecode.x", "new");
    localStorage.setItem("monocode.x", "old");
    expect(readMigratedStorage("pulsecode.x", "monocode.x")).toBe("new");
  });

  it("falls back to the legacy key and copies it forward once", () => {
    localStorage.setItem("monocode.x", "old");
    expect(readMigratedStorage("pulsecode.x", "monocode.x")).toBe("old");
    expect(localStorage.getItem("pulsecode.x")).toBe("old");
  });

  it("returns null when neither exists", () => {
    expect(readMigratedStorage("pulsecode.x", "monocode.x")).toBeNull();
  });
});
```

Run: `npx vitest run src/shared/lib/storageMigration.test.ts` — expect FAIL (module missing).

- [ ] **Step 3: Implement the helper and use it for renamed keys**

```ts
export function readMigratedStorage(
  key: string,
  legacyKey: string,
): string | null {
  if (typeof localStorage === "undefined") return null;
  const current = localStorage.getItem(key);
  if (current !== null) return current;
  const legacy = localStorage.getItem(legacyKey);
  if (legacy === null) return null;
  try {
    localStorage.setItem(key, legacy);
  } catch {
    // Private mode/quota: still return the value for this session.
  }
  return legacy;
}
```

Find keys:

```bash
rg -n '"[^"]*mono[^"]*"' src/features/settings src/shared -g '!*test*'
```

For each key that persists user state, rename to the `pulse*` spelling and wire `readMigratedStorage(newKey, oldKey)` at
the read site. Write the new key on save. Keep the old key in place.

- [ ] **Step 4: Verify**

```bash
npx vitest run src/shared/lib/storageMigration.test.ts src/features/settings src/app
npx tsc --noEmit
```

- [ ] **Step 5: Commit**

```bash
git add src mobile src-tauri
git commit -m "refactor: rename events and storage keys to pulsecode"
```

---

### Task 6: SQLite table migration

**Files:**
- Modify: `src-tauri/src/pulse_agent_transcript.rs` (table and index names)
- Modify: `src-tauri/src/session_store.rs` (`migrate`, version 20, tests)
- Test: `src-tauri/src/pulse_agent_transcript.rs` tests and `session_store` migration tests

**Interfaces:**
- Produces: tables `pulse_agent_transcripts`, `pulse_agent_turns`, `pulse_agent_blocks`; migration version 20.
- Consumes: Task 3 renamed module.

- [ ] **Step 1: Write the failing migration test**

In `pulse_agent_transcript.rs` tests, or `session_store.rs` tests:

```rust
#[test]
fn migrates_legacy_mono_transcript_tables() {
    let file = std::env::temp_dir().join(format!(
        "pulsecode-legacy-{}.db",
        uuid::Uuid::new_v4()
    ));

    // Start from a real (new) store, then rewind the three tables and the
    // version row to their pre-rename state.
    {
        let store = SessionStore::open(file.clone()).unwrap();
        let conn = store.lock_conn().unwrap();
        conn.execute_batch(
            "DROP INDEX IF EXISTS pulse_agent_blocks_user;
             ALTER TABLE pulse_agent_blocks RENAME TO mono_blocks;
             ALTER TABLE pulse_agent_turns RENAME TO mono_turns;
             ALTER TABLE pulse_agent_transcripts RENAME TO mono_transcripts;
             CREATE INDEX mono_blocks_user ON mono_blocks(session_id, is_user, is_draft);
             DELETE FROM schema_migrations WHERE version = 20;",
        )
        .unwrap();
    }

    let store = SessionStore::open(file.clone()).unwrap();
    let conn = store.lock_conn().unwrap();
    let table: String = conn
        .query_row(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pulse_agent_blocks'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(table, "pulse_agent_blocks");
    let version: i64 = conn
        .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, 20);
    drop(conn);
    drop(store);

    // Idempotent on the next launch.
    let store = SessionStore::open(file.clone()).unwrap();
    let conn = store.lock_conn().unwrap();
    let legacy: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('mono_transcripts','mono_turns','mono_blocks')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(legacy, 0);

    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", file.display()));
    }
}
```

Keep the test in `session_store.rs`'s test module so it can use `SessionStore`. Run:

`cargo test --manifest-path src-tauri/Cargo.toml --lib migrates_legacy_mono_transcript_tables`
Expected: FAIL — the migration does not exist yet.

- [ ] **Step 2: Add the migration**

In `session_store::migrate`, after the `current < 19` block:

```rust
if current < 20 {
    let has_legacy: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master
          WHERE type = 'table' AND name = 'mono_transcripts')",
        [],
        |row| row.get(0),
    )?;
    if has_legacy {
        conn.execute_batch(
            "ALTER TABLE mono_transcripts RENAME TO pulse_agent_transcripts;
             ALTER TABLE mono_turns RENAME TO pulse_agent_turns;
             ALTER TABLE mono_blocks RENAME TO pulse_agent_blocks;
             DROP INDEX IF EXISTS mono_blocks_user;",
        )?;
    }
    crate::pulse_agent_transcript::ensure_tables(conn)?;
    conn.execute(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (20, ?1)",
        params![now_millis()],
    )?;
}
```

Update `pulse_agent_transcript::ensure_tables` and every query to the new table and index names
(`pulse_agent_transcripts`, `pulse_agent_turns`, `pulse_agent_blocks`, `pulse_agent_blocks_user`).
The guard keeps a fresh database working (no legacy tables to rename); `ensure_tables` creates the new schema in both
cases. Later calls to `ensure_tables` remain harmless.

- [ ] **Step 3: Run the transcript and store tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib pulse_agent_transcript
cargo test --manifest-path src-tauri/Cargo.toml --lib session_store
```

Expected: PASS, including a second run of the migration test proving idempotency (open the same temp DB twice).

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/session_store.rs src-tauri/src/pulse_agent_transcript.rs
git commit -m "refactor: migrate legacy mono transcript tables to pulse_agent"
```

---

### Task 7: Agent data folder migration

**Files:**
- Modify: `src-tauri/src/pulse_agent.rs` (directory constants, root resolution, migration)
- Test: new temp-dir tests in `pulse_agent.rs`

**Interfaces:**
- Produces: `<app data>/pulses/`; `migrate_legacy_agents(app)`; old `monos/` retained and readable.
- Consumes: `app_data_dir()`.

- [ ] **Step 1: Write the failing test**

```rust
#[test]
fn copies_legacy_monos_into_pulses_once() {
    let base = std::env::temp_dir().join(format!("pulsecode-dir-{}", uuid::Uuid::new_v4()));
    let old = base.join("monos");
    std::fs::create_dir_all(old.join("m1")).unwrap();
    std::fs::write(old.join("m1").join("SOUL.md"), "soul").unwrap();
    std::fs::write(old.join("index.json"), "[]").unwrap();

    migrate_legacy_pulse_dir(&base).unwrap();
    let new = base.join("pulses");
    assert_eq!(std::fs::read_to_string(new.join("m1/SOUL.md")).unwrap(), "soul");
    assert!(new.join(".migrated-from-monos").exists());
    assert!(old.join("m1/SOUL.md").exists(), "legacy data stays");

    // Rerun must not overwrite a newer pulses/ tree.
    std::fs::write(new.join("m1/SOUL.md"), "edited").unwrap();
    migrate_legacy_pulse_dir(&base).unwrap();
    assert_eq!(std::fs::read_to_string(new.join("m1/SOUL.md")).unwrap(), "edited");
    let _ = std::fs::remove_dir_all(&base);
}
```

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib copies_legacy_monos_into_pulses_once`
Expected: FAIL — function missing.

- [ ] **Step 2: Implement the copy migration**

In `pulse_agent.rs`:

```rust
const PULSES_DIR: &str = "pulses";
const LEGACY_MONOS_DIR: &str = "monos";
const MIGRATED_MARKER: &str = ".migrated-from-monos";

fn migrate_legacy_pulse_dir(data: &Path) -> Result<(), String> {
    let next = data.join(PULSES_DIR);
    let legacy = data.join(LEGACY_MONOS_DIR);
    if next.join(MIGRATED_MARKER).exists() || !legacy.is_dir() || next.exists() {
        return Ok(());
    }
    let staging = data.join(format!("pulses.tmp-{}", uuid::Uuid::new_v4()));
    copy_dir_all(&legacy, &staging)?;
    std::fs::write(staging.join(MIGRATED_MARKER), "1").map_err(|e| e.to_string())?;
    std::fs::rename(&staging, &next).map_err(|e| e.to_string())?;
    Ok(())
}

fn copy_dir_all(from: &Path, to: &Path) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(from).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let target = to.join(entry.file_name());
        if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            copy_dir_all(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
```

Call `migrate_legacy_pulse_dir(&data)?` before resolving the root. Root resolution: use `pulses/`; if it is missing
after migration and `monos/` exists, fall back to `monos/` for this release. Keep the old `agents/` legacy move chain.

- [ ] **Step 3: Run the tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib pulse_agent
```

Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/pulse_agent.rs
git commit -m "refactor: copy agent data from monos to pulses on first launch"
```

---

### Task 8: Mobile relay compatibility

**Files:**
- Modify: `src-tauri/src/mobile_access.rs` (`mobile_publish` validation and `merged_catalog`)
- Modify: `mobile/src/**` types that read `monos`/`monoId`
- Test: `src-tauri/src/mobile_access.rs` tests, mobile unit tests if present

**Interfaces:**
- Consumes: published catalog with `pulses`.
- Produces: merged catalog emits both `pulses` and `monos`; accepts either on publish; mobile reads `pulses` first, falls
  back to `monos`.

- [ ] **Step 1: Write the failing test**

`mobile_publish` takes a window and state, so test the two pure helpers it will use. Add this test to the existing
`mobile_access.rs` test module (the helpers do not exist yet, so it will not compile):

```rust
#[test]
fn catalog_supports_old_and_new_agent_keys() {
    let published = serde_json::json!({
        "projects": [],
        "monos": [{"id": "p1", "name": "Pulse"}],
        "sessions": []
    });
    assert!(valid_catalog(&published));
    let merged = normalized_catalog(published);
    assert_eq!(
        merged["pulses"],
        serde_json::json!([{"id": "p1", "name": "Pulse"}])
    );
}
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --lib catalog_supports_old_and_new_agent_keys`

Expected: FAIL — the helpers and `pulses` handling do not exist.

- [ ] **Step 3: Implement dual keys**

- `mobile_publish`: call `valid_catalog`, then store `normalized_catalog(catalog)`.
- `merged_catalog`: build the merged list under `pulses`, then copy it to `monos` for one release. Keep `projects` and
  `sessions` unchanged. Iterate `["projects", "pulses", "sessions"]` internally.
- Mobile TS: define `type AgentCatalog = { pulses?: Agent[]; monos?: Agent[] }`; read `pulses ?? monos`; send `pulses`
  when publishing if the native bridge allows arbitrary keys.

- [ ] **Step 4: Verify**

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib mobile_access
npx --prefix mobile tsc --noEmit -p mobile   # or the script defined in mobile/package.json
```

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/mobile_access.rs mobile
git commit -m "refactor: serve mobile agents as pulses with monos compatibility"
```

---

### Task 9: Binary aliases, bundling and the push gate

**Files:**
- Modify: `scripts/build-native.mjs`, `scripts/dev-native.mjs`, `scripts/bundle-native-macos.sh`,
  `scripts/native-installer.nsi`, `scripts/package-native.test.mjs`, `scripts/native-release.test.mjs`,
  `.github/workflows/windows-release.yml`, `scripts/push-gate.mjs` and its tests
- Modify: the daemon locator in `src-tauri/src/daemon.rs` (or the module that resolves the daemon binary)

**Interfaces:**
- Produces: new binaries plus old-name copies in the bundle for one release; daemon lookup tries new then old.
- Consumes: Task 2 binary names.

- [ ] **Step 1: Find binary lookups**

```bash
rg -n 'monocode-gpui|monocode-daemon|monocode-mobile-link|pulsecode-' scripts src-tauri .github -g '!node_modules'
```

- [ ] **Step 2: Update build and bundle scripts**

- Produce `pulsecode-gpui`, `pulsecode-daemon`, `pulsecode-mobile-link`.
- Copy the new binary to the old name in the same bundle output (one release):
  `cp pulsecode-gpui monocode-gpui` (and `.exe` on Windows).
- Keep the macOS bundle executable name in sync with `CFBundleExecutable`; if the bundle is renamed, update `Info.plist`
  and the tests together.
- NSIS: keep `InstallDir`/registry keys; change only display strings and shortcut targets to the new executable.
- Update `scripts/push-gate.mjs` checks that name binaries or crate paths. Do not change version parity lists except for
  renamed package names in `scripts/bump-version.mjs` (already done).

- [ ] **Step 3: Add the daemon fallback**

Where the app resolves the bundled daemon, try `pulsecode-daemon` first and `monocode-daemon` second:

```rust
let daemon = ["pulsecode-daemon", "monocode-daemon"]
    .iter()
    .map(|name| sibling.join(if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }))
    .find(|path| path.is_file());
```

- [ ] **Step 4: Verify**

```bash
node --test scripts/*.test.mjs
cargo check --workspace
node scripts/push-gate.mjs   # may require a release build; if so run only its non-release tests and state that
```

- [ ] **Step 5: Commit**

```bash
git add scripts .github src-tauri
git commit -m "build: ship pulsecode binaries with transitional aliases"
```

---

### Task 10: CSS classes and final cleanup

**Files:**
- Modify: `src/styles/index.css`, every component `mono-*` class and selector, snapshots
- Test: `npx vitest run`, browser smoke

**Interfaces:**
- Produces: `pulse-*` classes; no remaining `mono-` in code or classes (except frozen contracts).
- Consumes: Tasks 2–9.

- [ ] **Step 1: Inventory**

```bash
rg -n 'mono-[a-z-]+' src -g '!*test*' | wc -l
rg -o 'mono-[a-z-]+' src -g '!*test*' | sort -u
```

- [ ] **Step 2: Rename classes and selectors**

Map `mono-<rest>` → `pulse-<rest>` consistently in TSX, CSS, tests and snapshots. Do not rename `monos` event payload
fields that Task 8 keeps for compatibility.

- [ ] **Step 3: Final inventory**

```bash
rg -n "monocode" crates src-tauri src scripts mobile website docs .github \
  -g '!node_modules' -g '!*.lock' -g '!docs/superpowers/**'
```

Every remaining hit must be one of:

- a frozen contract (repo URL, app IDs, Expo slug, asset names, signing env, native module, NSIS identity, git author),
- a historical test fixture string (session id `"mono"`),
- a compatibility fallback added by Tasks 6–9 (old table/dir/key/binary names),
- a historical doc that quotes the past.

Anything else is a miss; fix it.

- [ ] **Step 4: Full verification**

```bash
npm run check:web
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --no-fail-fast
node --test scripts/*.test.mjs
npm --prefix website run check
```

For the release build, follow the repo gate; never bypass `.githooks/pre-push`.

- [ ] **Step 5: Manual smoke**

Build and launch the app:

- Existing agents appear with their SOUL/MEMORY/habits intact.
- An old database's transcripts open and new turns save (migration).
- A reminder set in Phase 2 still fires.
- Mobile companion (current installed build) lists agents using the legacy `monos` key.
- `/operator`, CLI help, GPUI/native bundle and updater still work.

- [ ] **Step 6: Commit**

```bash
git add src
git commit -m "refactor: finish pulse naming in styles and remove legacy references"
```

---

### Task 11: Release notes and rollback notes

**Files:**
- Modify: `CHANGELOG.md` (Unreleased section)
- Modify: release checklist in `docs/superpowers/plans/` if the repo has one

- [ ] **Step 1: Add user-facing notes**

```markdown
### Changed
- The app now consistently uses PulseCode and Pulse naming in its prompts, CLI help and documentation.
- Internally, crates, binaries, commands, events and storage keys are renamed for the new brand.
- Existing agents and conversations migrate automatically on first launch; the previous `monos` folder is kept.

### Notes
- After this release, downgrading to an older build is not supported because the database table names migrated.
  Back up `pulsecode.db` before downgrading.
```

- [ ] **Step 2: Commit**

```bash
git add CHANGELOG.md
git commit -m "docs: note the PulseCode internal rename and migration"
```
