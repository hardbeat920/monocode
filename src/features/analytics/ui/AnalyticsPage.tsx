import { useCallback, useEffect, useMemo, useState } from "react";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import {
  ArrowDownCircle,
  Gauge,
  Plus,
  RefreshCw,
  Trash2,
} from "../../../shared/ui/icons";
import { formatTokens } from "../../sessions/model/contextUsage";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import type { HarnessId } from "../../sessions/model/session";
import type { RecentProject } from "../../projects/model/recents";
import {
  exportAnalyticsCsv,
  formatUsd,
  invokeSessionTokenAnalytics,
  loadAnalyticsConfig,
  saveAnalyticsConfig,
  summarizeAnalytics,
  type AnalyticsConfig,
  type ModelPricing,
  type TokenAnalyticsReport,
} from "../model/tokenAnalytics";

type Props = {
  cwd: string;
  recents?: RecentProject[];
};

type TimeWindow = "7d" | "30d" | "90d" | "all";

const WINDOW_LABELS: Array<{ id: TimeWindow; label: string; days: number | null }> = [
  { id: "7d", label: "7d", days: 7 },
  { id: "30d", label: "30d", days: 30 },
  { id: "90d", label: "90d", days: 90 },
  { id: "all", label: "All time", days: null },
];

function computeSinceMs(window: TimeWindow): number | null {
  const entry = WINDOW_LABELS.find((item) => item.id === window);
  if (!entry || entry.days === null) return null;
  return Date.now() - entry.days * 86_400_000;
}

function projectDisplayName(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function AnalyticsPage({ cwd, recents = [] }: Props) {
  const [window, setWindow] = useState<TimeWindow>("30d");
  const [projectScope, setProjectScope] = useState<string>("all");
  const [report, setReport] = useState<TokenAnalyticsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<AnalyticsConfig>(() => loadAnalyticsConfig());
  const [budgetInput, setBudgetInput] = useState<string>(() => {
    const initial = loadAnalyticsConfig().monthlyBudgetUsd;
    return initial ? String(initial) : "";
  });
  const [customModel, setCustomModel] = useState("");
  const [customIn, setCustomIn] = useState("3");
  const [customOut, setCustomOut] = useState("15");
  const [customCacheRead, setCustomCacheRead] = useState("0.3");
  const [customCacheWrite, setCustomCacheWrite] = useState("3.75");
  const [showPricingEditor, setShowPricingEditor] = useState(false);

  const projectOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const candidate of [cwd, ...recents.map((item) => item.path)]) {
      const trimmed = candidate.trim();
      if (!trimmed) continue;
      const key = trimmed.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        list.push(trimmed);
      }
    }
    return list;
  }, [cwd, recents]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sinceMs = computeSinceMs(window);
      const targetCwd = projectScope === "all" ? null : projectScope;
      const data = await invokeSessionTokenAnalytics(sinceMs, targetCwd);
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [window, projectScope]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const summary = useMemo(
    () => (report ? summarizeAnalytics(report, config) : null),
    [report, config],
  );

  const updateConfig = useCallback((next: AnalyticsConfig) => {
    setConfig(next);
    saveAnalyticsConfig(next);
  }, []);

  const handleSaveBudget = () => {
    const parsed = Number.parseFloat(budgetInput.trim());
    updateConfig({
      ...config,
      monthlyBudgetUsd: Number.isFinite(parsed) && parsed > 0 ? parsed : null,
    });
  };

  const handleAddCustomPricing = () => {
    const pattern = customModel.trim();
    if (!pattern) return;
    const pricing: ModelPricing = {
      inputPerMillion: Math.max(0, Number.parseFloat(customIn) || 0),
      outputPerMillion: Math.max(0, Number.parseFloat(customOut) || 0),
      cacheReadPerMillion: Math.max(0, Number.parseFloat(customCacheRead) || 0),
      cacheWritePerMillion: Math.max(0, Number.parseFloat(customCacheWrite) || 0),
    };
    updateConfig({
      ...config,
      customPricing: {
        ...config.customPricing,
        [pattern]: pricing,
      },
    });
    setCustomModel("");
  };

  const handleRemoveCustomPricing = (pattern: string) => {
    const nextPricing = { ...config.customPricing };
    delete nextPricing[pattern];
    updateConfig({ ...config, customPricing: nextPricing });
  };

  const handleExportCsv = () => {
    if (!summary) return;
    const csv = exportAnalyticsCsv(summary);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pulsecode-analytics-${window}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const maxDailyCost = useMemo(() => {
    if (!summary || summary.byDay.length === 0) return 0;
    return Math.max(...summary.byDay.map((d) => d.costUsd), 0.0001);
  }, [summary]);

  return (
    <div className="flex flex-col gap-5 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-content">Spend &amp; ROI</h2>
          <p className="text-xs text-content/55">
            Local token consumption, prompt-cache savings, and cost per edit across sessions.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border border-stroke bg-surface p-0.5">
            {WINDOW_LABELS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setWindow(item.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                  window === item.id
                    ? "bg-selection text-content"
                    : "text-content/55 hover:text-content"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <select
            aria-label="Project scope"
            value={projectScope}
            onChange={(e) => setProjectScope(e.target.value)}
            className="rounded-md border border-stroke bg-surface px-2.5 py-1 text-xs text-content outline-none focus:border-accent"
          >
            <option value="all">All projects</option>
            {projectOptions.map((path) => (
              <option key={path} value={path}>
                {projectDisplayName(path)}
              </option>
            ))}
          </select>
          <SecondaryButton onClick={() => void refresh()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </SecondaryButton>
          <SecondaryButton onClick={handleExportCsv} disabled={!summary}>
            <ArrowDownCircle className="h-3.5 w-3.5" />
            Export CSV
          </SecondaryButton>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
          Failed to load analytics: {error}
        </div>
      ) : null}

      {summary ? (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <KpiCard
              label="Estimated Spend"
              value={formatUsd(summary.totals.cost.totalCostUsd)}
              hint={`${summary.totals.sessionCount} sessions · ${summary.totals.turnCount} turns`}
            />
            <KpiCard
              label="Cache Savings"
              value={formatUsd(summary.totals.cost.cacheSavingsUsd)}
              hint={`${summary.totals.cacheHitPercent.toFixed(1)}% cache hit rate`}
              accent="text-emerald-400"
            />
            <KpiCard
              label="Total Tokens"
              value={formatTokens(summary.totals.totalTokens)}
              hint={`${formatTokens(summary.totals.inputTokens)} in · ${formatTokens(summary.totals.outputTokens)} out`}
            />
            <KpiCard
              label="ROI / Cost per Edit"
              value={
                summary.totals.costPerEditUsd !== null
                  ? formatUsd(summary.totals.costPerEditUsd)
                  : "—"
              }
              hint={`${summary.totals.editCount} file edits · ${formatTokens(Math.round(summary.totals.tokensPerTurn))}/turn`}
            />
          </div>

          <div className="rounded-xl border border-stroke bg-surface/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Gauge className="h-4 w-4 text-content/60" />
                <span className="text-xs font-medium text-content">
                  Monthly Budget Alert
                </span>
                {summary.budgetStatus === "warning" ? (
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-400">
                    {summary.budgetUsedPercent?.toFixed(0)}% used
                  </span>
                ) : null}
                {summary.budgetStatus === "exceeded" ? (
                  <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-400">
                    Budget exceeded ({summary.budgetUsedPercent?.toFixed(0)}%)
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="5"
                  placeholder="USD (e.g. 50)"
                  value={budgetInput}
                  onChange={(e) => setBudgetInput(e.target.value)}
                  className="w-28 rounded-md border border-stroke bg-surface px-2.5 py-1 text-xs text-content outline-none focus:border-accent"
                />
                <SecondaryButton onClick={handleSaveBudget}>Save</SecondaryButton>
                <SecondaryButton
                  onClick={() => setShowPricingEditor((prev) => !prev)}
                >
                  {showPricingEditor ? "Hide rates" : "Custom rates"}
                </SecondaryButton>
              </div>
            </div>
            {summary.budgetUsedPercent !== null ? (
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-content/10">
                <div
                  className={`h-full transition-all ${
                    summary.budgetStatus === "exceeded"
                      ? "bg-red-500"
                      : summary.budgetStatus === "warning"
                        ? "bg-amber-400"
                        : "bg-emerald-400"
                  }`}
                  style={{
                    width: `${Math.min(100, Math.max(0, summary.budgetUsedPercent))}%`,
                  }}
                />
              </div>
            ) : null}

            {showPricingEditor ? (
              <div className="mt-4 border-t border-stroke pt-3">
                <div className="mb-2 text-xs font-medium text-content/80">
                  Custom Model Pricing ($ per 1M tokens)
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                  <input
                    type="text"
                    placeholder="Model pattern"
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                    className="col-span-2 rounded-md border border-stroke bg-surface px-2.5 py-1 text-xs text-content outline-none focus:border-accent"
                  />
                  <input
                    type="number"
                    step="0.1"
                    placeholder="In $/1M"
                    value={customIn}
                    onChange={(e) => setCustomIn(e.target.value)}
                    className="rounded-md border border-stroke bg-surface px-2 py-1 text-xs text-content outline-none focus:border-accent"
                  />
                  <input
                    type="number"
                    step="0.1"
                    placeholder="Out $/1M"
                    value={customOut}
                    onChange={(e) => setCustomOut(e.target.value)}
                    className="rounded-md border border-stroke bg-surface px-2 py-1 text-xs text-content outline-none focus:border-accent"
                  />
                  <input
                    type="number"
                    step="0.05"
                    placeholder="Cache R"
                    value={customCacheRead}
                    onChange={(e) => setCustomCacheRead(e.target.value)}
                    className="rounded-md border border-stroke bg-surface px-2 py-1 text-xs text-content outline-none focus:border-accent"
                  />
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      step="0.1"
                      placeholder="Cache W"
                      value={customCacheWrite}
                      onChange={(e) => setCustomCacheWrite(e.target.value)}
                      className="w-full rounded-md border border-stroke bg-surface px-2 py-1 text-xs text-content outline-none focus:border-accent"
                    />
                    <SecondaryButton onClick={handleAddCustomPricing}>
                      <Plus className="h-3.5 w-3.5" />
                    </SecondaryButton>
                  </div>
                </div>
                {Object.keys(config.customPricing).length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {Object.entries(config.customPricing).map(([pattern, rate]) => (
                      <div
                        key={pattern}
                        className="flex items-center gap-2 rounded-md border border-stroke bg-surface px-2 py-1 text-[11px] text-content/80"
                      >
                        <span className="font-medium text-content">{pattern}</span>
                        <span>
                          ${rate.inputPerMillion}/${rate.outputPerMillion}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveCustomPricing(pattern)}
                          className="text-content/45 hover:text-red-400"
                          aria-label={`Remove custom rate ${pattern}`}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="rounded-xl border border-stroke bg-surface/60 p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-medium text-content">Daily Spend Trend</span>
              <span className="text-[11px] text-content/50">
                {summary.byDay.length} active days
              </span>
            </div>
            {summary.byDay.length === 0 ? (
              <div className="py-6 text-center text-xs text-content/45">
                No token metrics recorded in this window yet.
              </div>
            ) : (
              <div className="flex h-28 items-end gap-1 overflow-x-auto pb-1">
                {summary.byDay.map((day) => {
                  const pct = Math.max(4, Math.round((day.costUsd / maxDailyCost) * 100));
                  return (
                    <div
                      key={day.day}
                      title={`${day.day}: ${formatUsd(day.costUsd)} (${formatTokens(day.totalTokens)} tokens, ${day.editCount} edits)`}
                      className="group flex min-w-[14px] flex-1 flex-col items-center gap-1"
                    >
                      <div className="flex h-20 w-full items-end">
                        <div
                          className="w-full rounded-t bg-accent/70 transition-colors group-hover:bg-accent"
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                      <span className="text-[9px] text-content/40">
                        {day.day.slice(5)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-stroke bg-surface/60 p-4">
            <div className="mb-3 text-xs font-medium text-content">
              Breakdown by Harness &amp; Model
            </div>
            {summary.byModel.length === 0 ? (
              <div className="py-4 text-xs text-content/45">No model data yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-stroke text-[11px] text-content/50">
                      <th className="pb-2 pr-3 font-medium">Model</th>
                      <th className="pb-2 pr-3 font-medium">Sessions</th>
                      <th className="pb-2 pr-3 font-medium">Edits</th>
                      <th className="pb-2 pr-3 font-medium">Tokens</th>
                      <th className="pb-2 pr-3 font-medium">Cache Hit</th>
                      <th className="pb-2 pr-3 font-medium">Cost / Edit</th>
                      <th className="pb-2 text-right font-medium">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stroke/50">
                    {summary.byModel.map((row) => (
                      <tr key={`${row.harness}:${row.model}`}>
                        <td className="py-2 pr-3">
                          <div className="flex items-center gap-2">
                            <HarnessIcon
                              harness={row.harness as HarnessId}
                              className="h-3.5 w-3.5"
                            />
                            <span className="font-medium text-content">
                              {row.model || row.harness}
                            </span>
                          </div>
                        </td>
                        <td className="py-2 pr-3 text-content/70">{row.sessionCount}</td>
                        <td className="py-2 pr-3 text-content/70">{row.editCount}</td>
                        <td className="py-2 pr-3 text-content/70">
                          {formatTokens(row.totalTokens)}
                        </td>
                        <td className="py-2 pr-3 text-emerald-400">
                          {row.cacheHitPercent.toFixed(1)}%
                        </td>
                        <td className="py-2 pr-3 text-content/70">
                          {row.costPerEditUsd !== null
                            ? formatUsd(row.costPerEditUsd)
                            : "—"}
                        </td>
                        <td className="py-2 text-right font-medium text-content">
                          {formatUsd(row.cost.totalCostUsd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-stroke bg-surface/60 p-4">
            <div className="mb-3 text-xs font-medium text-content">
              Top Sessions by Spend
            </div>
            {summary.topSessions.length === 0 ? (
              <div className="py-4 text-xs text-content/45">No sessions found.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-stroke text-[11px] text-content/50">
                      <th className="pb-2 pr-3 font-medium">Session</th>
                      <th className="pb-2 pr-3 font-medium">Project</th>
                      <th className="pb-2 pr-3 font-medium">Model</th>
                      <th className="pb-2 pr-3 font-medium">Tokens</th>
                      <th className="pb-2 pr-3 font-medium">Edits</th>
                      <th className="pb-2 text-right font-medium">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stroke/50">
                    {summary.topSessions.slice(0, 15).map((session) => (
                      <tr key={session.id}>
                        <td className="max-w-[220px] truncate py-2 pr-3 font-medium text-content">
                          {session.title || session.id}
                        </td>
                        <td className="max-w-[140px] truncate py-2 pr-3 text-content/65">
                          {projectDisplayName(session.cwd)}
                        </td>
                        <td className="py-2 pr-3 text-content/70">
                          {session.model || session.harness}
                        </td>
                        <td className="py-2 pr-3 text-content/70">
                          {formatTokens(session.totalTokens)}
                        </td>
                        <td className="py-2 pr-3 text-content/70">{session.editCount}</td>
                        <td className="py-2 text-right font-medium text-content">
                          {formatUsd(session.cost.totalCostUsd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

function KpiCard({
  label,
  value,
  hint,
  accent,
}: {
  label: string;
  value: string;
  hint: string;
  accent?: string;
}) {
  return (
    <div className="rounded-xl border border-stroke bg-surface/60 p-3.5">
      <div className="text-[11px] text-content/55">{label}</div>
      <div className={`mt-1 text-lg font-semibold ${accent ?? "text-content"}`}>
        {value}
      </div>
      <div className="mt-0.5 text-[11px] text-content/45">{hint}</div>
    </div>
  );
}
