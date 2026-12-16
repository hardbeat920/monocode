import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Session } from "../../sessions/model/session";
import type { TokenAnalyticsReport } from "../../analytics/model/tokenAnalytics";
import {
  evaluateProviderBudget,
  evaluateSessionBudget,
  evaluateTurnBudget,
  evaluateUsageBudget,
  loadUsageBudgetConfig,
  providerUsageFromReport,
  saveUsageBudgetConfig,
  sessionTokenUsage,
  setProviderBudget,
  setSessionBudget,
  USAGE_BUDGET_STORAGE_KEY,
  type UsageBudgetConfig,
} from "./budget";

function mockLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
    },
  });
}

function session(metrics: Array<Record<string, number>>): Session {
  return {
    id: "session-1",
    cwd: "D:/repo",
    harness: "claude",
    model: "claude-sonnet-4-6",
    runtimeMode: "supervised",
    title: "Budget test",
    blocks: metrics.map((turnMetrics, index) => ({
      id: `turn-${index}`,
      role: "user" as const,
      text: "hello",
      turnMetrics,
    })),
    createdAt: 0,
    updatedAt: 0,
  } as Session;
}

const report: TokenAnalyticsReport = {
  totals: {
    sessionCount: 1,
    turnCount: 1,
    editCount: 0,
    durationMs: 0,
    inputTokens: 80_000,
    outputTokens: 20_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  },
  byDay: [],
  byModel: [
    {
      harness: "claude",
      model: "claude-sonnet-4-6",
      sessionCount: 1,
      turnCount: 1,
      editCount: 0,
      durationMs: 0,
      inputTokens: 80_000,
      outputTokens: 20_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
  ],
  topSessions: [],
};

describe("usage budgets", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(USAGE_BUDGET_STORAGE_KEY);
  });

  it("warns at 80% and stops at 100%", () => {
    const rule = { unit: "tokens" as const, limit: 100 };
    expect(evaluateUsageBudget(79, rule).status).toBe("ok");
    const warn = evaluateUsageBudget(80, rule);
    expect(warn.status).toBe("warn");
    expect(warn.percent).toBe(80);
    expect(warn.reason).toContain("Budget warning");
    const stop = evaluateUsageBudget(100, rule);
    expect(stop.status).toBe("stop");
    expect(stop.percent).toBe(100);
    expect(stop.reason).toContain("Budget exceeded");
  });

  it("treats missing or invalid limits as unset", () => {
    expect(evaluateUsageBudget(100, null).status).toBe("unset");
    expect(evaluateUsageBudget(100, { unit: "usd", limit: 0 }).status).toBe(
      "unset",
    );
    expect(
      evaluateUsageBudget(100, { unit: "usd", limit: Number.NaN }).status,
    ).toBe("unset");
  });

  it("sums persisted turn metrics per session", () => {
    const totals = sessionTokenUsage(
      session([
        { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 1 },
        { inputTokens: 50, outputTokens: 10 },
      ]),
    );
    expect(totals).toEqual({
      inputTokens: 150,
      outputTokens: 30,
      cacheReadTokens: 5,
      cacheWriteTokens: 1,
      totalTokens: 186,
    });

    const evaluated = evaluateSessionBudget(
      session([{ inputTokens: 80, outputTokens: 20 }]),
      { session: { "session-1": { unit: "tokens", limit: 100 } }, provider: {} },
      { monthlyBudgetUsd: null, customPricing: {} },
    );
    expect(evaluated.status).toBe("stop");
  });

  it("evaluates provider usage from the persisted analytics report", () => {
    const usage = providerUsageFromReport(report, "claude", {
      monthlyBudgetUsd: null,
      customPricing: {},
    });
    expect(usage.tokens).toBe(100_000);
    expect(usage.usd).toBeGreaterThan(0);

    const evaluated = evaluateProviderBudget(
      "claude",
      report,
      {
        session: {},
        provider: { claude: { unit: "tokens", limit: 100_000 } },
      },
      { monthlyBudgetUsd: null, customPricing: {} },
    );
    expect(evaluated.status).toBe("stop");
    expect(evaluated.used).toBe(100_000);
  });

  it("chooses the stricter of session and provider budgets before a turn", () => {
    const result = evaluateTurnBudget({
      session: session([{ inputTokens: 10, outputTokens: 5 }]),
      harness: "claude",
      report,
      config: {
        session: { "session-1": { unit: "tokens", limit: 1_000 } },
        provider: { claude: { unit: "tokens", limit: 100_000 } },
      },
      analyticsConfig: { monthlyBudgetUsd: null, customPricing: {} },
    });
    expect(result.session.status).toBe("ok");
    expect(result.provider.status).toBe("stop");
    expect(result.status).toBe("stop");
    expect(result.reason).toContain("Budget exceeded");
  });

  it("persists session and provider budgets", () => {
    setProviderBudget("codex", { unit: "usd", limit: 12.5 });
    setSessionBudget("session-1", { unit: "tokens", limit: 50_000 });
    const config: UsageBudgetConfig = loadUsageBudgetConfig();
    expect(config.provider.codex).toEqual({ unit: "usd", limit: 12.5 });
    expect(config.session["session-1"]).toEqual({
      unit: "tokens",
      limit: 50_000,
    });

    setSessionBudget("session-1", null);
    expect(loadUsageBudgetConfig().session["session-1"]).toBeUndefined();

    saveUsageBudgetConfig({ session: {}, provider: {} });
    expect(loadUsageBudgetConfig()).toEqual({ session: {}, provider: {} });
  });
});
