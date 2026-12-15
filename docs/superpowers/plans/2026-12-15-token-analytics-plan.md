# Project 3B: Token Spend, Cost & ROI Analytics — Implementation Plan

## Steps

1. **Rust SQLite Aggregation (`src-tauri/src/session_store.rs`, `src-tauri/src/lib.rs`)**
   - Define `TokenTotals`, `DailyTokenBucket`, `ModelTokenBucket`, `SessionTokenSummary`, `TokenAnalyticsReport` (`#[serde(rename_all = "camelCase")]`).
   - Implement `compute_token_analytics(conn: &Connection, since_ms: Option<i64>, project_cwd: Option<&str>) -> rusqlite::Result<TokenAnalyticsReport>` and helper `extract_block_usage(blocks_json: &str)` using `serde_json::Value`.
   - Expose `#[tauri::command(async)] pub fn session_token_analytics(...)` using `store.read_conn` with `store.conn` fallback.
   - Register `session_store::session_token_analytics` in `src-tauri/src/lib.rs` `tauri::generate_handler!`.
   - Add Rust unit tests in `src-tauri/src/session_store.rs` covering empty DB, multi-turn `turnMetrics`, edit tool counting, `since_ms` filtering, and `project_cwd` filtering.

2. **TypeScript Analytics Model (`src/features/analytics/model/tokenAnalytics.ts`, `tokenAnalytics.test.ts`)**
   - Define TypeScript types mirroring `TokenAnalyticsReport` plus `ModelPricing`, `CostBreakdown`, `AnalyticsSummary`, `BudgetStatus`.
   - Implement `DEFAULT_MODEL_PRICING`, `resolveModelPricing`, `computeCostBreakdown`, `summarizeAnalytics`, `exportAnalyticsCsv`, and `localStorage` helpers (`loadAnalyticsConfig`, `saveAnalyticsConfig`).
   - Add `invokeSessionTokenAnalytics` wrapper calling `@tauri-apps/api/core` `invoke("session_token_analytics", ...)`.
   - Write comprehensive Vitest unit tests in `src/features/analytics/model/tokenAnalytics.test.ts`.

3. **Analytics UI & Settings Wiring**
   - Create `src/features/analytics/ui/AnalyticsPage.tsx` using PulseCode's existing `SettingsCard`, `SettingsRow`, `SettingsHeader` / Tailwind tokens.
   - Update `src/features/settings/model/settings.ts`: add `"analytics"` to `SettingsSectionId` and `SETTINGS_SECTIONS` (group `"workspace"`, label `"Spend & ROI"`).
   - Update `src/app/shell/SettingsRail.tsx`: add `analytics: Gauge` to `SECTION_ICONS`.
   - Update `src/features/settings/ui/SettingsView.tsx`: render `<AnalyticsPage cwd={cwd} recents={recents} />` when `section === "analytics"`.
   - Update `src/features/settings/model/settings.test.ts` to include `"analytics"` in the expected section list.

4. **Verification**
   - `cargo fmt --check --manifest-path src-tauri/Cargo.toml`
   - `cargo check --workspace`
   - `cargo test --manifest-path src-tauri/Cargo.toml token_analytics`
   - `npx tsc --noEmit`
   - `npx vitest run src/features/analytics/ src/features/settings/model/settings.test.ts`
