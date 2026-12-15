# Project 3C: Isolated Docker / Container Sandbox Mode — Implementation Plan

1. **Rust Sandbox Module (`src-tauri/src/sandbox.rs`)**
   - Define `SandboxConfig`, `DockerStatus`, `SandboxContainer`.
   - Implement `validate_sandbox_config`, `build_docker_run_args`, `container_name_for_session`, `inner_command_name`.
   - Implement `sandbox_status`, `sandbox_test_image`, `sandbox_kill_container` Tauri commands.
   - Add unit tests for arg construction, validation, container naming, and command basename extraction.
2. **Rust Harness & Lib Wiring (`src-tauri/src/harness.rs`, `src-tauri/src/lib.rs`)**
   - Register `mod sandbox;` and commands in `tauri::generate_handler!`.
   - Update `harness_spawn` to accept `sandbox: Option<crate::sandbox::SandboxConfig>` and wrap `cmd` in `docker run` when enabled, forwarding provider/lease env keys via `-e KEY` without exposing values in argv.
3. **Frontend Sandbox Model (`src/features/sandbox/model/sandbox.ts`, `sandbox.test.ts`, `src/integrations/harness/core/child.ts`)**
   - Implement types, defaults, localStorage persistence, per-session toggle state, and Tauri invoke wrappers.
   - Update `spawnChild` in `child.ts` to attach `sandbox` config when enabled for interactive session spawns.
   - Add unit tests in `sandbox.test.ts`.
4. **Frontend UI (`SandboxPage.tsx`, `SettingsRail.tsx`, `SettingsView.tsx`, `settings.ts`, `Composer.tsx`)**
   - Add `"sandbox"` section to `SETTINGS_SECTIONS` under `"workspace"`.
   - Build `SandboxPage.tsx` with Docker status card, configuration form, image smoke test, and active containers list.
   - Add compact Sandbox toggle pill next to `AccessPicker` in `Composer.tsx`.
5. **Verification**
   - `cargo fmt --check --manifest-path src-tauri/Cargo.toml`
   - `cargo check --workspace`
   - `cargo test --manifest-path src-tauri/Cargo.toml sandbox`
   - `npx tsc --noEmit`
   - `npx vitest run src/features/sandbox/ src/features/settings/model/settings.test.ts`
