import { invoke } from "@tauri-apps/api/core";

export interface TokenTotals {
  sessionCount: number;
  turnCount: number;
  editCount: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface DailyTokenBucket {
  day: string;
  sessionCount: number;
  turnCount: number;
  editCount: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelTokenBucket {
  harness: string;
  model: string;
  sessionCount: number;
  turnCount: number;
  editCount: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface SessionTokenSummary {
  id: string;
  title: string;
  cwd: string;
  harness: string;
  model: string;
  updatedAt: number;
  turnCount: number;
  editCount: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface TokenAnalyticsReport {
  totals: TokenTotals;
  byDay: DailyTokenBucket[];
  byModel: ModelTokenBucket[];
  topSessions: SessionTokenSummary[];
}

export interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion: number;
  cacheWritePerMillion: number;
}

export interface CostBreakdown {
  inputCostUsd: number;
  outputCostUsd: number;
  cacheReadCostUsd: number;
  cacheWriteCostUsd: number;
  totalCostUsd: number;
  cacheSavingsUsd: number;
}

export type BudgetStatus = "unset" | "ok" | "warning" | "exceeded";

export interface AnalyticsConfig {
  monthlyBudgetUsd: number | null;
  customPricing: Record<string, ModelPricing>;
}

export interface EnrichedDailyBucket extends DailyTokenBucket {
  totalTokens: number;
  costUsd: number;
  cacheSavingsUsd: number;
}

export interface EnrichedModelBucket extends ModelTokenBucket {
  totalTokens: number;
  cacheHitPercent: number;
  cost: CostBreakdown;
  costPerEditUsd: number | null;
}

export interface EnrichedSessionSummary extends SessionTokenSummary {
  totalTokens: number;
  cacheHitPercent: number;
  cost: CostBreakdown;
}

export interface AnalyticsSummary {
  totals: TokenTotals & {
    totalTokens: number;
    cacheHitPercent: number;
    tokensPerTurn: number;
    costPerEditUsd: number | null;
    cost: CostBreakdown;
  };
  budgetStatus: BudgetStatus;
  budgetUsedPercent: number | null;
  byDay: EnrichedDailyBucket[];
  byModel: EnrichedModelBucket[];
  topSessions: EnrichedSessionSummary[];
}

const ANALYTICS_CONFIG_KEY = "pulsecode.analytics.config";

/** Default per-1M token pricing (USD). Longest pattern match wins. */
export const DEFAULT_MODEL_PRICING: Array<{ pattern: string; pricing: ModelPricing }> = [
  {
    pattern: "claude-opus-4",
    pricing: {
      inputPerMillion: 15,
      outputPerMillion: 75,
      cacheReadPerMillion: 1.5,
      cacheWritePerMillion: 18.75,
    },
  },
  {
    pattern: "claude-sonnet-4",
    pricing: {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
  },
  {
    pattern: "claude-haiku-4",
    pricing: {
      inputPerMillion: 0.8,
      outputPerMillion: 4,
      cacheReadPerMillion: 0.08,
      cacheWritePerMillion: 1,
    },
  },
  {
    pattern: "opus",
    pricing: {
      inputPerMillion: 15,
      outputPerMillion: 75,
      cacheReadPerMillion: 1.5,
      cacheWritePerMillion: 18.75,
    },
  },
  {
    pattern: "sonnet",
    pricing: {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
  },
  {
    pattern: "haiku",
    pricing: {
      inputPerMillion: 0.8,
      outputPerMillion: 4,
      cacheReadPerMillion: 0.08,
      cacheWritePerMillion: 1,
    },
  },
  {
    pattern: "gpt-5",
    pricing: {
      inputPerMillion: 2.5,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.25,
      cacheWritePerMillion: 2.5,
    },
  },
  {
    pattern: "gpt-4.1",
    pricing: {
      inputPerMillion: 2,
      outputPerMillion: 8,
      cacheReadPerMillion: 0.5,
      cacheWritePerMillion: 2,
    },
  },
  {
    pattern: "gpt-4o",
    pricing: {
      inputPerMillion: 2.5,
      outputPerMillion: 10,
      cacheReadPerMillion: 1.25,
      cacheWritePerMillion: 2.5,
    },
  },
  {
    pattern: "o4-mini",
    pricing: {
      inputPerMillion: 1.1,
      outputPerMillion: 4.4,
      cacheReadPerMillion: 0.275,
      cacheWritePerMillion: 1.1,
    },
  },
  {
    pattern: "o3",
    pricing: {
      inputPerMillion: 2,
      outputPerMillion: 8,
      cacheReadPerMillion: 0.5,
      cacheWritePerMillion: 2,
    },
  },
  {
    pattern: "gemini-2.5-pro",
    pricing: {
      inputPerMillion: 1.25,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.31,
      cacheWritePerMillion: 1.25,
    },
  },
  {
    pattern: "gemini-2.5-flash",
    pricing: {
      inputPerMillion: 0.3,
      outputPerMillion: 2.5,
      cacheReadPerMillion: 0.075,
      cacheWritePerMillion: 0.3,
    },
  },
  {
    pattern: "grok",
    pricing: {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.75,
      cacheWritePerMillion: 3,
    },
  },
  {
    pattern: "deepseek",
    pricing: {
      inputPerMillion: 0.27,
      outputPerMillion: 1.1,
      cacheReadPerMillion: 0.07,
      cacheWritePerMillion: 0.27,
    },
  },
];

const HARNESS_FALLBACK_PRICING: Record<string, ModelPricing> = {
  claude: {
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  codex: {
    inputPerMillion: 2.5,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.25,
    cacheWritePerMillion: 2.5,
  },
  grok: {
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.75,
    cacheWritePerMillion: 3,
  },
  antigravity: {
    inputPerMillion: 1.25,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.31,
    cacheWritePerMillion: 1.25,
  },
};

export const GLOBAL_FALLBACK_PRICING: ModelPricing = {
  inputPerMillion: 2.5,
  outputPerMillion: 10,
  cacheReadPerMillion: 0.25,
  cacheWritePerMillion: 2.5,
};

export function resolveModelPricing(
  harness: string,
  model: string,
  customPricing: Record<string, ModelPricing> = {},
): ModelPricing {
  const normalizedModel = model.trim().toLowerCase();
  const normalizedHarness = harness.trim().toLowerCase();

  for (const [key, pricing] of Object.entries(customPricing)) {
    const normalizedKey = key.trim().toLowerCase();
    if (normalizedKey && normalizedModel === normalizedKey) {
      return pricing;
    }
  }
  for (const [key, pricing] of Object.entries(customPricing)) {
    const normalizedKey = key.trim().toLowerCase();
    if (normalizedKey && normalizedModel.includes(normalizedKey)) {
      return pricing;
    }
  }

  let bestMatch: { length: number; pricing: ModelPricing } | null = null;
  for (const entry of DEFAULT_MODEL_PRICING) {
    if (
      normalizedModel.includes(entry.pattern) &&
      (!bestMatch || entry.pattern.length > bestMatch.length)
    ) {
      bestMatch = { length: entry.pattern.length, pricing: entry.pricing };
    }
  }
  if (bestMatch) return bestMatch.pricing;

  return HARNESS_FALLBACK_PRICING[normalizedHarness] ?? GLOBAL_FALLBACK_PRICING;
}

export function computeCostBreakdown(
  tokens: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  },
  pricing: ModelPricing,
): CostBreakdown {
  const perMillion = 1_000_000;
  const inputCostUsd = (tokens.inputTokens / perMillion) * pricing.inputPerMillion;
  const outputCostUsd = (tokens.outputTokens / perMillion) * pricing.outputPerMillion;
  const cacheReadCostUsd =
    (tokens.cacheReadTokens / perMillion) * pricing.cacheReadPerMillion;
  const cacheWriteCostUsd =
    (tokens.cacheWriteTokens / perMillion) * pricing.cacheWritePerMillion;
  const totalCostUsd =
    inputCostUsd + outputCostUsd + cacheReadCostUsd + cacheWriteCostUsd;
  const uncachedCacheReadUsd =
    (tokens.cacheReadTokens / perMillion) * pricing.inputPerMillion;
  const cacheSavingsUsd = Math.max(0, uncachedCacheReadUsd - cacheReadCostUsd);

  return {
    inputCostUsd,
    outputCostUsd,
    cacheReadCostUsd,
    cacheWriteCostUsd,
    totalCostUsd,
    cacheSavingsUsd,
  };
}

function addCostBreakdowns(a: CostBreakdown, b: CostBreakdown): CostBreakdown {
  return {
    inputCostUsd: a.inputCostUsd + b.inputCostUsd,
    outputCostUsd: a.outputCostUsd + b.outputCostUsd,
    cacheReadCostUsd: a.cacheReadCostUsd + b.cacheReadCostUsd,
    cacheWriteCostUsd: a.cacheWriteCostUsd + b.cacheWriteCostUsd,
    totalCostUsd: a.totalCostUsd + b.totalCostUsd,
    cacheSavingsUsd: a.cacheSavingsUsd + b.cacheSavingsUsd,
  };
}

function zeroCostBreakdown(): CostBreakdown {
  return {
    inputCostUsd: 0,
    outputCostUsd: 0,
    cacheReadCostUsd: 0,
    cacheWriteCostUsd: 0,
    totalCostUsd: 0,
    cacheSavingsUsd: 0,
  };
}

function computeCacheHitPercent(inputTokens: number, cacheReadTokens: number): number {
  const denominator = inputTokens + cacheReadTokens;
  if (denominator <= 0) return 0;
  return Math.round((cacheReadTokens / denominator) * 1000) / 10;
}

function sumTokens(bucket: {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}): number {
  return (
    bucket.inputTokens +
    bucket.outputTokens +
    bucket.cacheReadTokens +
    bucket.cacheWriteTokens
  );
}

export function summarizeAnalytics(
  report: TokenAnalyticsReport,
  config: AnalyticsConfig = { monthlyBudgetUsd: null, customPricing: {} },
): AnalyticsSummary {
  const rawTotals = report.totals ?? {
    sessionCount: 0,
    turnCount: 0,
    editCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  const rawByModel = Array.isArray(report.byModel) ? report.byModel : [];
  const rawTopSessions = Array.isArray(report.topSessions)
    ? report.topSessions
    : [];
  const rawByDay = Array.isArray(report.byDay) ? report.byDay : [];

  const byModel: EnrichedModelBucket[] = rawByModel.map((bucket) => {
    const pricing = resolveModelPricing(
      bucket.harness,
      bucket.model,
      config.customPricing,
    );
    const cost = computeCostBreakdown(bucket, pricing);
    const totalTokens = sumTokens(bucket);
    const cacheHitPercent = computeCacheHitPercent(
      bucket.inputTokens,
      bucket.cacheReadTokens,
    );
    const costPerEditUsd =
      bucket.editCount > 0 ? cost.totalCostUsd / bucket.editCount : null;
    return {
      ...bucket,
      totalTokens,
      cacheHitPercent,
      cost,
      costPerEditUsd,
    };
  });

  byModel.sort((a, b) => b.cost.totalCostUsd - a.cost.totalCostUsd);

  const topSessions: EnrichedSessionSummary[] = rawTopSessions.map((session) => {
    const pricing = resolveModelPricing(
      session.harness,
      session.model,
      config.customPricing,
    );
    const cost = computeCostBreakdown(session, pricing);
    return {
      ...session,
      totalTokens: sumTokens(session),
      cacheHitPercent: computeCacheHitPercent(
        session.inputTokens,
        session.cacheReadTokens,
      ),
      cost,
    };
  });

  topSessions.sort((a, b) => b.cost.totalCostUsd - a.cost.totalCostUsd);

  // Use model-weighted average pricing for daily buckets since daily SQLite buckets combine models.
  const totalCostFromModels = byModel.reduce(
    (acc, item) => addCostBreakdowns(acc, item.cost),
    zeroCostBreakdown(),
  );
  const totalReportTokens = sumTokens(rawTotals);
  const effectiveCostPerToken =
    totalReportTokens > 0 ? totalCostFromModels.totalCostUsd / totalReportTokens : 0;
  const effectiveSavingsPerCacheToken =
    rawTotals.cacheReadTokens > 0
      ? totalCostFromModels.cacheSavingsUsd / rawTotals.cacheReadTokens
      : 0;

  const byDay: EnrichedDailyBucket[] = rawByDay.map((day) => {
    const totalTokens = sumTokens(day);
    return {
      ...day,
      totalTokens,
      costUsd: totalTokens * effectiveCostPerToken,
      cacheSavingsUsd: day.cacheReadTokens * effectiveSavingsPerCacheToken,
    };
  });

  const cacheHitPercent = computeCacheHitPercent(
    rawTotals.inputTokens,
    rawTotals.cacheReadTokens,
  );
  const tokensPerTurn =
    rawTotals.turnCount > 0 ? totalReportTokens / rawTotals.turnCount : 0;
  const costPerEditUsd =
    rawTotals.editCount > 0
      ? totalCostFromModels.totalCostUsd / rawTotals.editCount
      : null;

  const budget = config.monthlyBudgetUsd;
  let budgetStatus: BudgetStatus = "unset";
  let budgetUsedPercent: number | null = null;
  if (budget !== null && budget > 0) {
    budgetUsedPercent = (totalCostFromModels.totalCostUsd / budget) * 100;
    if (budgetUsedPercent >= 100) {
      budgetStatus = "exceeded";
    } else if (budgetUsedPercent >= 80) {
      budgetStatus = "warning";
    } else {
      budgetStatus = "ok";
    }
  }

  return {
    totals: {
      ...rawTotals,
      totalTokens: totalReportTokens,
      cacheHitPercent,
      tokensPerTurn,
      costPerEditUsd,
      cost: totalCostFromModels,
    },
    budgetStatus,
    budgetUsedPercent,
    byDay,
    byModel,
    topSessions,
  };
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportAnalyticsCsv(summary: AnalyticsSummary): string {
  const lines: string[] = [
    "scope,name,harness,model,sessions,turns,edits,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cache_hit_percent,cost_usd,cache_savings_usd",
  ];
  for (const row of summary.byModel) {
    lines.push(
      [
        "model",
        row.model,
        row.harness,
        row.model,
        row.sessionCount,
        row.turnCount,
        row.editCount,
        row.inputTokens,
        row.outputTokens,
        row.cacheReadTokens,
        row.cacheWriteTokens,
        row.cacheHitPercent.toFixed(1),
        row.cost.totalCostUsd.toFixed(4),
        row.cost.cacheSavingsUsd.toFixed(4),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const row of summary.topSessions) {
    lines.push(
      [
        "session",
        row.title || row.id,
        row.harness,
        row.model,
        1,
        row.turnCount,
        row.editCount,
        row.inputTokens,
        row.outputTokens,
        row.cacheReadTokens,
        row.cacheWriteTokens,
        row.cacheHitPercent.toFixed(1),
        row.cost.totalCostUsd.toFixed(4),
        row.cost.cacheSavingsUsd.toFixed(4),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return lines.join("\n");
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function loadAnalyticsConfig(): AnalyticsConfig {
  try {
    const raw = localStorage.getItem(ANALYTICS_CONFIG_KEY);
    if (!raw) return { monthlyBudgetUsd: null, customPricing: {} };
    const parsed = JSON.parse(raw) as Partial<AnalyticsConfig>;
    const monthlyBudgetUsd =
      typeof parsed.monthlyBudgetUsd === "number" &&
      Number.isFinite(parsed.monthlyBudgetUsd) &&
      parsed.monthlyBudgetUsd > 0
        ? parsed.monthlyBudgetUsd
        : null;
    const customPricing: Record<string, ModelPricing> = {};
    if (parsed.customPricing && typeof parsed.customPricing === "object") {
      for (const [k, v] of Object.entries(parsed.customPricing)) {
        if (
          v &&
          typeof v === "object" &&
          typeof v.inputPerMillion === "number" &&
          typeof v.outputPerMillion === "number" &&
          typeof v.cacheReadPerMillion === "number" &&
          typeof v.cacheWritePerMillion === "number"
        ) {
          customPricing[k] = v;
        }
      }
    }
    return { monthlyBudgetUsd, customPricing };
  } catch {
    return { monthlyBudgetUsd: null, customPricing: {} };
  }
}

export function saveAnalyticsConfig(config: AnalyticsConfig): void {
  try {
    localStorage.setItem(ANALYTICS_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors.
  }
}

export async function invokeSessionTokenAnalytics(
  sinceMs: number | null,
  projectCwd: string | null,
): Promise<TokenAnalyticsReport> {
  return invoke<TokenAnalyticsReport>("session_token_analytics", {
    sinceMs,
    projectCwd,
  });
}
