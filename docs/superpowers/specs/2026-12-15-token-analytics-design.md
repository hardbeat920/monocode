# Project 3B: Token Spend, Cost & ROI Analytics

## Goal

Give PulseCode users full visibility into token consumption, estimated API cost, prompt-cache savings, per-harness/per-model efficiency, monthly budget alerts, and CSV export across all persisted sessions — without sending full transcript `blocks_json` payloads over Tauri IPC.

## Architecture

1. **Rust SQLite Aggregation (`src-tauri/src/session_store.rs`, `src-tauri/src/lib.rs`)**
   - Command: `session_token_analytics(since_ms: Option<i64>, project_cwd: Option<String>) -> Result<TokenAnalyticsReport, String>`
   - Uses `SessionStore.read_conn` (falling back to `conn`) to scan `sessions` (`id`, `cwd`, `harness`, `model`, `title`, `created_at`, `updated_at`, `blocks_json`) filtered optionally by `updated_at >= since_ms` and normalized `cwd`.
   - Parses `blocks_json` with lightweight `serde_json::Value` inspection (avoiding full transcript allocation) to aggregate per-session and per-model/harness:
     - `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`
     - `turnCount` (assistant blocks with `turnMetrics` or `durationMs`)
     - `editCount` (tool blocks whose `tool` / `name` indicates file edits/writes: `edit`, `write`, `replace`, `patch`, `str_replace_editor`, `apply_patch`, `multiedit`, `create_file`, `edit_file`, `write_file`)
     - `durationMs` (sum of `durationMs` across blocks)
   - Groups output into:
     - `byDay`: daily buckets (`YYYY-MM-DD`, UTC or local? UTC epoch day string `YYYY-MM-DD`) with token counts, turns, and edits.
     - `byModel`: `(harness, model)` buckets with session count, turn count, edit count, duration, and token sums.
     - `topSessions`: top 25 sessions by total tokens (`input + output + cacheRead + cacheWrite`) with `id`, `title`, `cwd`, `harness`, `model`, `updatedAt`, token sums, `turnCount`, `editCount`, `durationMs`.
     - `totals`: overall session count, turn count, edit count, duration, and token sums.

2. **TypeScript Pricing, ROI, Budget & Export (`src/features/analytics/model/tokenAnalytics.ts`)**
   - Built-in per-1M token pricing table (`DEFAULT_MODEL_PRICING`) covering Claude (Opus, Sonnet, Haiku), OpenAI/Codex (GPT-5, o3, o4-mini, GPT-4.1, GPT-4o), Gemini (2.5 Pro, 2.5 Flash), Grok, DeepSeek, and fallback defaults per harness.
   - Supports user-overridden custom pricing rates and monthly budget threshold (`pulsecode.analytics.budgetUsd`, `pulsecode.analytics.customPricing`) in `localStorage`.
   - Pure computation functions:
     - `resolveModelPricing(harness, model, customPricing)`: longest/most-specific substring match, falling back to harness default or global default.
     - `computeCostBreakdown(tokens, pricing)`: computes `inputCostUsd`, `outputCostUsd`, `cacheReadCostUsd`, `cacheWriteCostUsd`, `totalCostUsd`, and `cacheSavingsUsd` (what `cacheReadTokens` would have cost at full uncached `inputPerMillion` minus `cacheReadCostUsd`).
     - `summarizeAnalytics(report, options)`: enriches `byDay`, `byModel`, `topSessions`, `totals` with cost, cache savings, cache hit %, cost per edit, tokens per turn, and budget status (`ok` | `warning` >= 80% | `exceeded` >= 100%).
     - `exportAnalyticsCsv(summary)`: RFC-4180 CSV export for top sessions and model breakdown.

3. **Settings UI Integration (`src/features/analytics/ui/AnalyticsPage.tsx`, `src/features/settings/`)**
   - Adds `"analytics"` (`Spend & ROI`, `Gauge` icon) to `SettingsSectionId` under the `"workspace"` group.
   - `AnalyticsPage` provides:
     - Filters: Time range (`7d`, `30d`, `90d`, `All time`) and Project scope (`All projects` or current workspace `cwd` + recent projects).
     - KPI Summary Cards: Total Spend (USD), Cache Savings (USD + cache hit %), Total Tokens (in/out/cache), ROI Efficiency (cost/edit, turns, edits).
     - Monthly Budget Bar: editable monthly budget USD input with visual progress bar and warning/exceeded state.
     - Daily Spend & Token Trend: compact bar chart of daily spend/tokens over the selected window.
     - Model & Harness Breakdown Table: sortable/clear comparison of harness, model, turns, edits, cache hit %, and estimated cost.
     - Top Sessions Table: highest-spend sessions with project, harness/model, tokens, and cost.
     - Custom Pricing Drawer/Panel + `Export CSV` button.
