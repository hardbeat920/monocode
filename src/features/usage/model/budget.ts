import type { Session } from "../../sessions/model/session";
import {
  computeCostBreakdown,
  formatUsd,
  loadAnalyticsConfig,
  resolveModelPricing,
  summarizeAnalytics,
  type AnalyticsConfig,
  type TokenAnalyticsReport,
} from "../../analytics/model/tokenAnalytics";

export type UsageUnit = "tokens" | "usd";

export type UsageBudgetRule = {
  unit: UsageUnit;
  limit: number;
};

export type UsageBudgetConfig = {
  session: Record<string, UsageBudgetRule>;
  provider: Record<string, UsageBudgetRule>;
};

export type UsageBudgetStatus = "unset" | "ok" | "warn" | "stop";

export type UsageBudgetEvaluation = {
  status: UsageBudgetStatus;
  used: number;
  limit: number | null;
  percent: number | null;
  reason?: string;
};

export type UsageAmounts = {
  tokens: number;
  usd: number;
};

export type SessionTokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
};

export type TurnBudgetEvaluation = {
  status: UsageBudgetStatus;
  reason?: string;
  session: UsageBudgetEvaluation;
  provider: UsageBudgetEvaluation;
};

export const USAGE_BUDGET_STORAGE_KEY = "pulsecode.usage.budgets";
export const USAGE_BUDGET_CHANGE_EVENT = "pulsecode:usage-budgets-change";
export const USAGE_BUDGET_WARN_PERCENT = 80;

const EMPTY_EVALUATION: UsageBudgetEvaluation = {
  status: "unset",
  used: 0,
  limit: null,
  percent: null,
};

function finiteNonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

function isUsageUnit(value: unknown): value is UsageUnit {
  return value === "tokens" || value === "usd";
}

function parseRule(value: unknown): UsageBudgetRule | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (!isUsageUnit(record.unit)) return undefined;
  if (
    typeof record.limit !== "number" ||
    !Number.isFinite(record.limit) ||
    record.limit <= 0
  ) {
    return undefined;
  }
  return { unit: record.unit, limit: record.limit };
}

function parseScope(value: unknown): Record<string, UsageBudgetRule> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const rules: Record<string, UsageBudgetRule> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const trimmed = key.trim();
    if (!trimmed) continue;
    const rule = parseRule(raw);
    if (rule) rules[trimmed] = rule;
  }
  return rules;
}

export function emptyUsageBudgetConfig(): UsageBudgetConfig {
  return { session: {}, provider: {} };
}

export function loadUsageBudgetConfig(): UsageBudgetConfig {
  try {
    if (typeof localStorage === "undefined") return emptyUsageBudgetConfig();
    const raw = localStorage.getItem(USAGE_BUDGET_STORAGE_KEY);
    if (!raw) return emptyUsageBudgetConfig();
    const parsed = JSON.parse(raw) as Partial<UsageBudgetConfig>;
    return {
      session: parseScope(parsed.session),
      provider: parseScope(parsed.provider),
    };
  } catch {
    return emptyUsageBudgetConfig();
  }
}

function notifyBudgetChange(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(USAGE_BUDGET_CHANGE_EVENT));
  }
}

export function saveUsageBudgetConfig(config: UsageBudgetConfig): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(USAGE_BUDGET_STORAGE_KEY, JSON.stringify(config));
    }
  } catch {
    // Storage can be unavailable in private windows; keep the app usable.
  }
  notifyBudgetChange();
}

export function setSessionBudget(
  sessionId: string,
  rule: UsageBudgetRule | null,
): void {
  const config = loadUsageBudgetConfig();
  if (rule && parseRule(rule)) {
    config.session[sessionId] = { unit: rule.unit, limit: rule.limit };
  } else {
    delete config.session[sessionId];
  }
  saveUsageBudgetConfig(config);
}

export function setProviderBudget(
  harness: string,
  rule: UsageBudgetRule | null,
): void {
  const config = loadUsageBudgetConfig();
  if (rule && parseRule(rule)) {
    config.provider[harness] = { unit: rule.unit, limit: rule.limit };
  } else {
    delete config.provider[harness];
  }
  saveUsageBudgetConfig(config);
}

export function subscribeUsageBudgets(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(USAGE_BUDGET_CHANGE_EVENT, listener);
  return () => window.removeEventListener(USAGE_BUDGET_CHANGE_EVENT, listener);
}

export function hasProviderBudgets(config: UsageBudgetConfig): boolean {
  return Object.keys(config.provider).length > 0;
}

export function formatBudgetValue(value: number, unit: UsageUnit): string {
  if (unit === "usd") return formatUsd(value);
  return `${Math.round(value).toLocaleString("en-US")} tokens`;
}

/**
 * Evaluate a usage total against a rule. Reaching 80% warns; reaching 100%
 * stops the next turn until the budget is raised or cleared.
 */
export function evaluateUsageBudget(
  used: number,
  rule: UsageBudgetRule | null | undefined,
): UsageBudgetEvaluation {
  const parsedRule = rule ? parseRule(rule) : undefined;
  if (!parsedRule) return { ...EMPTY_EVALUATION };

  const normalizedUsed = finiteNonNegative(used);
  const percent = (normalizedUsed / parsedRule.limit) * 100;
  const usedLabel = formatBudgetValue(normalizedUsed, parsedRule.unit);
  const limitLabel = formatBudgetValue(parsedRule.limit, parsedRule.unit);

  if (normalizedUsed >= parsedRule.limit) {
    return {
      status: "stop",
      used: normalizedUsed,
      limit: parsedRule.limit,
      percent,
      reason: `Budget exceeded: ${usedLabel} of ${limitLabel} used. Raise or clear the budget before the next turn.`,
    };
  }
  if (percent >= USAGE_BUDGET_WARN_PERCENT) {
    return {
      status: "warn",
      used: normalizedUsed,
      limit: parsedRule.limit,
      percent,
      reason: `Budget warning: ${usedLabel} of ${limitLabel} used.`,
    };
  }
  return {
    status: "ok",
    used: normalizedUsed,
    limit: parsedRule.limit,
    percent,
  };
}

export function sessionTokenUsage(
  session: Pick<Session, "blocks">,
): SessionTokenUsage {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;

  for (const block of session.blocks) {
    const metrics = block.turnMetrics;
    if (!metrics) continue;
    inputTokens += finiteNonNegative(metrics.inputTokens);
    outputTokens += finiteNonNegative(metrics.outputTokens);
    cacheReadTokens += finiteNonNegative(metrics.cacheReadTokens);
    cacheWriteTokens += finiteNonNegative(metrics.cacheWriteTokens);
  }

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens:
      inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  };
}

export function sessionUsage(
  session: Pick<Session, "blocks" | "harness" | "model">,
  analyticsConfig: AnalyticsConfig = loadAnalyticsConfig(),
): UsageAmounts {
  const totals = sessionTokenUsage(session);
  const pricing = resolveModelPricing(
    session.harness,
    session.model,
    analyticsConfig.customPricing,
  );
  const cost = computeCostBreakdown(totals, pricing);
  return { tokens: totals.totalTokens, usd: cost.totalCostUsd };
}

export function providerUsageFromReport(
  report: TokenAnalyticsReport | null | undefined,
  harness: string,
  analyticsConfig: AnalyticsConfig = loadAnalyticsConfig(),
): UsageAmounts {
  if (!report) return { tokens: 0, usd: 0 };
  const summary = summarizeAnalytics(report, analyticsConfig);
  let tokens = 0;
  let usd = 0;
  for (const row of summary.byModel) {
    if (row.harness !== harness) continue;
    tokens += finiteNonNegative(row.totalTokens);
    usd += finiteNonNegative(row.cost.totalCostUsd);
  }
  return { tokens, usd };
}

function amountForUnit(usage: UsageAmounts, unit: UsageUnit): number {
  return unit === "usd" ? usage.usd : usage.tokens;
}

export function evaluateSessionBudget(
  session: Pick<Session, "id" | "blocks" | "harness" | "model">,
  config: UsageBudgetConfig = loadUsageBudgetConfig(),
  analyticsConfig: AnalyticsConfig = loadAnalyticsConfig(),
): UsageBudgetEvaluation {
  const rule = config.session[session.id];
  if (!rule) return { ...EMPTY_EVALUATION };
  const usage = sessionUsage(session, analyticsConfig);
  return evaluateUsageBudget(amountForUnit(usage, rule.unit), rule);
}

export function evaluateProviderBudget(
  harness: string,
  report: TokenAnalyticsReport | null | undefined,
  config: UsageBudgetConfig = loadUsageBudgetConfig(),
  analyticsConfig: AnalyticsConfig = loadAnalyticsConfig(),
  fallbackUsage?: UsageAmounts,
): UsageBudgetEvaluation {
  const rule = config.provider[harness];
  if (!rule) return { ...EMPTY_EVALUATION };
  const usage =
    report
      ? providerUsageFromReport(report, harness, analyticsConfig)
      : (fallbackUsage ?? { tokens: 0, usd: 0 });
  return evaluateUsageBudget(amountForUnit(usage, rule.unit), rule);
}

const STATUS_RANK: Record<UsageBudgetStatus, number> = {
  unset: 0,
  ok: 1,
  warn: 2,
  stop: 3,
};

/** Combine session and provider budgets; the stricter one wins. */
export function evaluateTurnBudget(input: {
  session?: Pick<Session, "id" | "blocks" | "harness" | "model"> | null;
  harness: string;
  report?: TokenAnalyticsReport | null;
  config?: UsageBudgetConfig;
  analyticsConfig?: AnalyticsConfig;
}): TurnBudgetEvaluation {
  const config = input.config ?? loadUsageBudgetConfig();
  const analyticsConfig = input.analyticsConfig ?? loadAnalyticsConfig();
  const sessionEvaluation = input.session
    ? evaluateSessionBudget(input.session, config, analyticsConfig)
    : { ...EMPTY_EVALUATION };
  const fallbackUsage = input.session
    ? sessionUsage(input.session, analyticsConfig)
    : undefined;
  const providerEvaluation = evaluateProviderBudget(
    input.harness,
    input.report,
    config,
    analyticsConfig,
    fallbackUsage,
  );

  const status =
    STATUS_RANK[sessionEvaluation.status] >= STATUS_RANK[providerEvaluation.status]
      ? sessionEvaluation.status
      : providerEvaluation.status;
  const reason =
    status === "stop"
      ? sessionEvaluation.status === "stop"
        ? sessionEvaluation.reason
        : providerEvaluation.reason
      : status === "warn"
        ? sessionEvaluation.status === "warn"
          ? sessionEvaluation.reason
          : providerEvaluation.reason
        : undefined;

  return {
    status,
    ...(reason ? { reason } : {}),
    session: sessionEvaluation,
    provider: providerEvaluation,
  };
}

export function isBudgetStop(evaluation: UsageBudgetEvaluation): boolean {
  return evaluation.status === "stop";
}
