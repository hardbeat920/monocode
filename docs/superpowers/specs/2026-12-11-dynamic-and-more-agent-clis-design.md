# Design: Hybrid Agent CLI Expansion & Custom Dynamic CLI Support

**Date:** 2026-12-11  
**Approach:** C — Hybrid (Curated Built-in CLIs + Dynamic Custom CLI / ACP Runner)  
**Size:** Project

---

## 1. Intent & Why

PulseCode currently defines supported coding agents in a static `HARNESSES` array (`src/features/sessions/model/session.ts`), where each agent requires a hardcoded adapter, binary resolver, icon, and model catalog. While installation status and models are probed dynamically, users cannot add new or local CLIs without waiting for an app release, and several widely used coding CLIs are missing.

The goal is to give regular users **zero-config, polished native support** for the top missing Agent CLIs while giving power users the ability to **dynamically register custom CLIs** (including ACP-compatible and generic stdin/stdout agents) directly from Settings.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Expand Built-in CLIs (15 New, ACP-First):** Add native adapters, icons, binary detection, and model discovery for:
  1. **Gemini CLI** (`gemini --acp`)
  2. **GitHub Copilot CLI** (`copilot --acp --stdio`)
  3. **Aider** (`aider`)
  4. **Goose** (`goose acp`)
  5. **Qwen Code** (`qwen`)
  6. **Amp** (`amp`)
  7. **Cline** (`cline`)
  8. **Kiro** (`kiro-cli acp`)
  9. **Roo Code** (`roo`)
  10. **Crush** (`crush`)
  11. **Mistral Vibe** (`vibe-acp`)
  12. **Kimi CLI** (`kimi acp`)
  13. **Junie** (`junie --acp true`)
  14. **Augment Code / Auggie** (`auggie --acp`)
  15. **Qoder CLI** (`qoder --acp`)
- **ACP-First Shared Layer:** Build a reusable **ACP (Agent Client Protocol)** client/transport layer (`src/integrations/harness/acp/`) so both ACP-capable built-in CLIs and user-added custom ACP CLIs share the same structured streaming, tool-call, and session lifecycle handling.
- **Dynamic Custom CLI Registry:** Allow users to add, edit, test, enable/disable, and delete custom Agent CLIs from **Settings -> Agent CLIs** (`+ Add Custom CLI`), persisted in app settings/store.
- **Two Custom Execution Modes:**
  - **ACP (Agent Client Protocol):** Structured JSON-RPC/ACP communication for rich streaming, tool calls, and session support.
  - **Generic CLI (Prompt/Stdout):** Configurable command + args template (e.g. `{prompt}`, `{model}`, `{cwd}`) for any standalone CLI tool.
- **Unified Picker & Session Experience:** Custom CLIs appear alongside built-in CLIs in the Model Picker, Settings, and session tabs when enabled and available on `PATH`.

### Non-Goals
- Auto-discovering arbitrary unknown binaries on the user's `PATH` without user configuration (impossible to infer flags/output formats safely).
- Building a full third-party marketplace or remote plugin download system in this phase.

### Anti-Goals
- Breaking existing built-in `HARNESSES` persistence, session history, or `HarnessId` type safety.
- Requiring users to edit raw JSON config files by hand to add a custom CLI (must have a clean UI form + "Test CLI" button).

---

## 3. Constraints
- **Type Safety & Persistence:** `HarnessId` is currently a union of string literals used across `sessionStore`, `ModelPicker`, `SettingsView`, `orchestration`, etc. Custom CLIs should use a distinct namespace (e.g., `custom:<id>`) or unified `AgentProviderId` (`HarnessId | \`custom:\${string}\``) so existing sessions remain 100% compatible.
- **Cross-Platform:** Binary probing and spawning must work on Windows (`.cmd`, `.exe`, PowerShell/cmd resolution), macOS, and Linux.
- **UI Consistency:** Custom CLIs must respect `Show in picker`, `Use by default`, custom binary path override, and the new `Retry` availability check.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs |
|---|---|---|
| **A: Built-in Only** | Add only native adapters for missing CLIs. | Cleanest UX, but every new CLI requires a new app release. |
| **B: Dynamic/Custom Only** | Replace/supplement with a generic custom CLI runner. | Maximum flexibility, but poor out-of-the-box UX and limited rich UI for popular CLIs. |
| **C: Hybrid (Selected)** | Native adapters for top 5 missing CLIs + UI-driven Custom CLI / ACP runner. | Best of both worlds: zero-config polish for popular CLIs + future-proof extensibility for power users. |

---

## 5. Architecture & Key Decisions

1. **Unified Provider Registry:**
   - Keep `HARNESSES` as the built-in list.
   - Introduce a `customClis` store/config (`id`, `name`, `command`, `argsTemplate`, `protocol: "acp" | "generic"`, `models?: string[]`, `icon?: string`, `enabled: boolean`).
   - Expose a unified selector `getAllProviders()` that merges built-in `HARNESSES` + enabled `customClis`.
2. **Built-in Adapters (5 New):**
   - Implement each in `src/integrations/harness/` following existing patterns (binary resolver, stream/text parser, model list/fallback, `HarnessIcon.tsx` SVG).
3. **Custom CLI Runner:**
   - **ACP mode:** Spawn process, speak ACP over stdio, map ACP events to PulseCode `Block`s.
   - **Generic mode:** Substitute `{prompt}`, `{cwd}`, `{model}` in `argsTemplate`, stream stdout/stderr into assistant response blocks.
4. **Settings UI (`SettingsView.tsx`):**
   - Add `+ Add Custom CLI` button in the **Agent CLIs** header.
   - Modal/inline form with Name, Command, Protocol (`ACP` / `Generic`), Args Template, Optional Models (comma-separated), and a **Test Connection** button.

---

## 6. Left to the Builder
- Exact SVG icon paths for Gemini CLI, Aider, Goose, Qwen Code, and Amp.
- Exact CLI flags for each of the 5 new built-in CLIs (verify against current CLI versions).
- Unit tests for custom CLI config validation, arg template substitution, and provider merging.
