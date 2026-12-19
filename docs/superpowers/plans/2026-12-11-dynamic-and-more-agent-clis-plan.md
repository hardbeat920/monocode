# Implementation Plan: Hybrid Agent CLIs (15 New Built-in + Dynamic Custom/ACP Runner)

**Design Spec:** `docs/superpowers/specs/2026-12-11-dynamic-and-more-agent-clis-design.md`

---

## Phase 1: Shared ACP Client & Transport Layer
1. Create `src/integrations/harness/acp/acpClient.ts`:
   - Spawn stdio JSON-RPC 2.0 process (`initialize`, `session/new`, `session/prompt`, `session/cancel`).
   - Parse streaming ACP notifications (`agent_message_chunk`, `tool_call`, `tool_call_update`, `plan`, `error`) into PulseCode `Block`s.
   - Handle clean process termination and timeout/error recovery.
2. Add unit tests in `src/integrations/harness/acp/acpClient.test.ts` for JSON-RPC framing and event mapping.

## Phase 2: 15 New Built-in Agent CLIs
1. Update `HarnessId` & `HARNESSES` in `src/features/sessions/model/session.ts` with:
   `gemini`, `copilot`, `aider`, `goose`, `qwen`, `amp`, `cline`, `kiro`, `roo`, `crush`, `vibe`, `kimi`, `junie`, `auggie`, `qoder`.
2. Add metadata, titles, install hints, binary resolvers, and default/fallback models in `src/integrations/harness/` and `src/features/sessions/model/models.ts`.
3. Wire ACP-capable CLIs (`gemini`, `copilot`, `goose`, `kiro`, `vibe`, `kimi`, `junie`, `auggie`, `qoder`, etc.) to the shared `acpClient` and non-ACP CLIs (`aider`, `amp`, `roo`, `qwen`, `cline`, `crush` where needed) to their CLI runners.
4. Add crisp SVG icons in `src/features/sessions/ui/HarnessIcon.tsx` for all 15 new CLIs.
5. Update `availability.ts` so `probeHarnessAvailability` checks all 15 new binaries on `PATH`.

## Phase 3: Dynamic Custom CLI Registry & Runner
1. Add `CustomCliConfig` type & persistence in `src/features/settings/model/settings.ts` (stored in settings/localStorage/app store):
   - `id`, `name`, `command`, `argsTemplate`, `protocol: "acp" | "generic"`, `models`, `enabled`.
2. Create `src/integrations/harness/custom/customCliRunner.ts`:
   - `acp` mode: delegates to `acpClient`.
   - `generic` mode: substitutes `{prompt}`, `{model}`, `{cwd}` and streams stdout/stderr.
   - `testCustomCli(config)`: verifies binary exists and runs a quick `--version` / `initialize` check.
3. Update `ModelPicker.tsx` and `sessionStore.ts` to support `custom:<id>` provider IDs seamlessly.

## Phase 4: Settings UI (`+ Add Custom CLI`)
1. In `src/features/settings/ui/SettingsView.tsx` under **Agent CLIs**:
   - Add `+ Add Custom CLI` button in the section header.
   - Build a clean modal/drawer form (Name, Command, Protocol toggle `ACP` / `Generic`, Args Template, Models, **Test** button, Save).
   - Render custom CLIs in the list with Edit / Delete / Retry / Show in picker / Use by default controls.

## Phase 5: Verification
1. Run `.\node_modules\.bin\tsc.cmd --noEmit`.
2. Run unit tests for ACP client, custom CLI arg substitution, and settings.
3. Verify in the running app that all 15 new built-in CLIs + custom CLI creation/testing work cleanly.
