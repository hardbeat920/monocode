import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  computeCostBreakdown,
  exportAnalyticsCsv,
  formatUsd,
  loadAnalyticsConfig,
  resolveModelPricing,
  saveAnalyticsConfig,
  summarizeAnalytics,
  type TokenAnalyticsReport,
} from "./tokenAnalytics";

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

describe("tokenAnalytics", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem("pulsecode.analytics.config");
  });

  it("resolves model pricing with longest match and custom override", () => {
    const sonnet = resolveModelPricing("claude", "claude-sonnet-4-6");
    expect(sonnet.inputPerMillion).toBe(3);
    expect(sonnet.outputPerMillion).toBe(15);

    const opus = resolveModelPricing("claude", "claude-opus-4-6");
    expect(opus.inputPerMillion).toBe(15);

    const custom = resolveModelPricing("codex", "gpt-5.4", {
      "gpt-5.4": {
        inputPerMillion: 5,
        outputPerMillion: 20,
        cacheReadPerMillion: 0.5,
        cacheWritePerMillion: 5,
      },
    });
    expect(custom.inputPerMillion).toBe(5);
  });

  it("computes cost breakdown and cache savings", () => {
    const pricing = resolveModelPricing("claude", "claude-sonnet-4-6");
    const cost = computeCostBreakdown(
      {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadTokens: 2_000_000,
        cacheWriteTokens: 0,
      },
      pricing,
    );
    expect(cost.inputCostUsd).toBeCloseTo(3, 5);
    expect(cost.outputCostUsd).toBeCloseTo(7.5, 5);
    expect(cost.cacheReadCostUsd).toBeCloseTo(0.6, 5);
    expect(cost.totalCostUsd).toBeCloseTo(11.1, 5);
    // 2M cache read tokens would cost $6.00 uncached vs $0.60 cached => $5.40 saved
    expect(cost.cacheSavingsUsd).toBeCloseTo(5.4, 5);
  });

  it("summarizes ROI, budget thresholds, and exports CSV", () => {
    const report: TokenAnalyticsReport = {
      totals: {
        sessionCount: 2,
        turnCount: 4,
        editCount: 2,
        durationMs: 5000,
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 0,
      },
      byDay: [
        {
          day: "2026-12-15",
          sessionCount: 2,
          turnCount: 4,
          editCount: 2,
          durationMs: 5000,
          inputTokens: 1_000_000,
          outputTokens: 500_000,
          cacheReadTokens: 1_000_000,
          cacheWriteTokens: 0,
        },
      ],
      byModel: [
        {
          harness: "claude",
          model: "claude-sonnet-4-6",
          sessionCount: 2,
          turnCount: 4,
          editCount: 2,
          durationMs: 5000,
          inputTokens: 1_000_000,
          outputTokens: 500_000,
          cacheReadTokens: 1_000_000,
          cacheWriteTokens: 0,
        },
      ],
      topSessions: [
        {
          id: "s1",
          title: 'Fix "quotes", fast',
          cwd: "C:\\Repo\\Alpha",
          harness: "claude",
          model: "claude-sonnet-4-6",
          updatedAt: 1_765_000_000_000,
          turnCount: 4,
          editCount: 2,
          durationMs: 5000,
          inputTokens: 1_000_000,
          outputTokens: 500_000,
          cacheReadTokens: 1_000_000,
          cacheWriteTokens: 0,
        },
      ],
    };

    const summary = summarizeAnalytics(report, {
      monthlyBudgetUsd: 12,
      customPricing: {},
    });
    expect(summary.totals.cacheHitPercent).toBe(50);
    expect(summary.totals.cost.totalCostUsd).toBeCloseTo(10.8, 5);
    expect(summary.totals.costPerEditUsd).toBeCloseTo(5.4, 5);
    expect(summary.budgetStatus).toBe("warning");
    expect(summary.budgetUsedPercent).toBeCloseTo(90, 5);

    const csv = exportAnalyticsCsv(summary);
    expect(csv).toContain("scope,name,harness,model");
    expect(csv).toContain('"Fix ""quotes"", fast"');
  });

  it("persists analytics config and formats USD", () => {
    saveAnalyticsConfig({
      monthlyBudgetUsd: 50,
      customPricing: {
        "custom-model": {
          inputPerMillion: 1,
          outputPerMillion: 2,
          cacheReadPerMillion: 0.1,
          cacheWritePerMillion: 1,
        },
      },
    });
    const loaded = loadAnalyticsConfig();
    expect(loaded.monthlyBudgetUsd).toBe(50);
    expect(loaded.customPricing["custom-model"]?.inputPerMillion).toBe(1);
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.0042)).toBe("$0.0042");
    expect(formatUsd(12.345)).toBe("$12.35");
  });
});
