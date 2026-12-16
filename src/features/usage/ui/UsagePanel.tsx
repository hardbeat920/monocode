import { useEffect, useState } from "react";
import {
  loadAnalyticsConfig,
  type TokenAnalyticsReport,
} from "../../analytics/model/tokenAnalytics";
import {
  HARNESS_TITLE,
  type HarnessId,
  type Session,
} from "../../sessions/model/session";
import {
  evaluateProviderBudget,
  evaluateSessionBudget,
  formatBudgetValue,
  loadUsageBudgetConfig,
  subscribeUsageBudgets,
  type UsageBudgetEvaluation,
} from "../model/budget";

type Props = {
  sessions?: Session[];
  report?: TokenAnalyticsReport | null;
};

function statusLabel(evaluation: UsageBudgetEvaluation): string {
  if (evaluation.status === "stop") return "Stop";
  if (evaluation.status === "warn") return "Warning";
  return "OK";
}

function statusClass(evaluation: UsageBudgetEvaluation): string {
  if (evaluation.status === "stop") return "bg-red-500/15 text-red-400";
  if (evaluation.status === "warn") return "bg-amber-500/15 text-amber-400";
  return "bg-emerald-500/10 text-emerald-400";
}

export function UsagePanel({ sessions = [], report = null }: Props) {
  const [, setVersion] = useState(0);

  useEffect(
    () => subscribeUsageBudgets(() => setVersion((value) => value + 1)),
    [],
  );

  const config = loadUsageBudgetConfig();
  const analyticsConfig = loadAnalyticsConfig();
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const providerRows = Object.entries(config.provider)
    .map(([harness, rule]) => ({
      key: `provider:${harness}`,
      label: HARNESS_TITLE[harness as HarnessId] ?? harness,
      rule,
      evaluation: evaluateProviderBudget(
        harness,
        report,
        config,
        analyticsConfig,
      ),
    }))
    .filter((row) => row.evaluation.status !== "unset");
  const sessionRows = Object.entries(config.session)
    .map(([sessionId, rule]) => {
      const session = sessionById.get(sessionId);
      if (!session) return null;
      return {
        key: `session:${sessionId}`,
        label: session.title || "Untitled session",
        rule,
        evaluation: evaluateSessionBudget(session, config, analyticsConfig),
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  const rows = [...providerRows, ...sessionRows];
  if (rows.length === 0) {
    return (
      <div
        className="rounded-xl border border-content/10 bg-content/3 px-4 py-3 text-[12px] text-content/50"
        data-testid="usage-panel-empty"
      >
        No session or provider budgets yet. Add a limit below to get an 80%
        warning and a stop at 100% before the next turn.
      </div>
    );
  }

  return (
    <div
      className="overflow-hidden rounded-xl border border-content/10 bg-content/3"
      data-testid="usage-panel"
    >
      {rows.map((row) => {
        const percent = row.evaluation.percent ?? 0;
        const width = Math.min(100, Math.max(0, percent));
        return (
          <div
            key={row.key}
            className="flex flex-wrap items-center gap-3 border-b border-content/5 px-4 py-3 last:border-b-0"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[12px] font-medium text-content">
                  {row.label}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${statusClass(row.evaluation)}`}
                >
                  {statusLabel(row.evaluation)}
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-content/10">
                <div
                  className={`h-full transition-all ${
                    row.evaluation.status === "stop"
                      ? "bg-red-500"
                      : row.evaluation.status === "warn"
                        ? "bg-amber-400"
                        : "bg-emerald-400"
                  }`}
                  style={{ width: `${width}%` }}
                />
              </div>
            </div>
            <div className="shrink-0 text-right text-[11px] text-content/50">
              {formatBudgetValue(row.evaluation.used, row.rule.unit)} /{" "}
              {formatBudgetValue(row.evaluation.limit ?? 0, row.rule.unit)}
              {row.evaluation.percent !== null
                ? ` · ${row.evaluation.percent.toFixed(0)}%`
                : ""}
            </div>
          </div>
        );
      })}
    </div>
  );
}
