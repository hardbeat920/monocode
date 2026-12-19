# OpenUI Inline Blocks & `/ui` Mode Design

**Date:** 2026-12-19
**Status:** Approved

## Goal

Render rich, interactive generative UI components inline inside PulseCode chat transcripts whenever any supported CLI agent (`Claude`, `Codex`, `OpenCode`, `Pi`, `OMP`, etc., as well as Pulses and Markdown previews) emits a ```` ```openui ```` fenced block—without replacing PulseCode's transcript, violating Tauri's strict `script-src 'self'` CSP, or requiring runtime package installs.

## Architecture

1. **Zero-Dependency OpenUI Runtime (`src/features/openui/`)**
   - **`openuiParser.ts`**: Parses OpenUI Lang line-oriented statements (`id = Component(...)` assignments + top-level root expression + optional structured JSON fallback if a model outputs JSON inside ```` ```openui ````). Supports strings, numbers, booleans, arrays, objects, named arguments (`key: value`), symbol references, line comments (`//` / `#`), cycle detection, and progressive streaming tolerance.
   - **`openuiCatalog.tsx`**: PulseCode-native React component library aligned to the app's CSS custom properties and dark/light color scheme (`useColorScheme()`), rendering CSP-safe layout, typography, pure-SVG charts, sortable tables, tabs, and interactive forms/buttons:
     - **Layout:** `Stack`, `Row`, `Col`, `Grid`, `Card`, `Section`, `Divider`, `Tabs`, `Tab`
     - **Display:** `Heading`/`Title`, `Text`, `Badge`, `Metric`, `Progress`, `Callout`, `List`, `ListItem`, `KeyValue`/`KvList`, `Table`, `BarChart`, `LineChart`, `Code`, `Link`
     - **Interactive:** `Form`, `Input`, `Select`, `Checkbox`, `Button`, `Action`
   - **`openuiContext.tsx`**: Lightweight React context (`OpenUiActionContext`) providing safe external/workspace link handling (`onOpenFile`, `openUrl`) and interactive action dispatch (`onAction`) without prop drilling across `HistoryTurn` or `ActivityPhases`.
   - **`OpenUiBlock.tsx`**: Transcript fence renderer analogous to `MermaidBlock` in `AgentMarkdown.tsx`:
     - Header bar with **OpenUI** badge, optional title, **Preview / Code** view toggle, and copy action.
     - Progressive rendering when partial streaming output already resolves a valid tree; clean `<CodeBlock>` fallback while waiting for an initial valid tree (`incomplete`) or if completed syntax fails validation.
     - React ErrorBoundary wrapper so malformed runtime props can never blank a transcript turn.

2. **`AgentMarkdown.tsx` Integration**
   - Intercepts fenced code blocks with `language === "openui"` (alongside `mermaid`) in `MarkdownCode`, passing `code`, `incomplete`, `onOpenFile`, and `cwd`.

3. **`/ui` Composer Command & Prompt Context**
   - **`openuiCommand.ts`**: Defines `UI_COMMAND` (`/ui`), `consumeUiCommand(text)`, `isUiUserTurn(block)`, `uiUserPrompt(block)`, and `openUiPromptContext()`.
   - **`Composer.tsx` & `modeCommands.tsx`**: Registers `/ui` as a first-class mode command (`slashItems`, leading highlight/icon indentation, pill toggle, `+` menu entry, and automatic token preservation in `extractOptimizableDraft`).
   - **`App.tsx` & `session.ts`**: Marks submitted `/ui` turns cleanly (`block.openUi = true`), shows stripped prompt text in the user message bubble (`uiUserPrompt`), and appends `<pulsecode_openui>` prompt guidance to `appContext` in both standard sessions and Pulses without polluting the visible transcript.

4. **Interactive Actions (`SessionPane.tsx` -> `AgentTranscript.tsx`)**
   - Clicking an OpenUI `Button` or submitting a `Form` builds a clear follow-up prompt (including form field values or action payload):
     - Sends immediately via `onSubmit` when the session is idle and writable.
     - Prefills the composer (`addSelectionToChat(..., "plain")`) when the session is busy so user turns are never dropped.
     - Shows disabled/read-only state with hint on static previews (`MarkdownPreview`).
