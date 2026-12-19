import { useEffect, useState } from "react";
import {
  formatUsd,
  invokeSessionTokenAnalytics,
  loadAnalyticsConfig,
  type TokenAnalyticsReport,
} from "../../analytics/model/tokenAnalytics";
import {
  HARNESSES,
  HARNESS_TITLE,
  type HarnessId,
  type Session,
} from "../../sessions/model/session";
import {
  formatBudgetValue,
  loadUsageBudgetConfig,
  sessionUsage,
  setProviderBudget,
  setSessionBudget,
  subscribeUsageBudgets,
  type UsageBudgetRule,
  type UsageUnit,
} from "../model/budget";
import { UsagePanel } from "./UsagePanel";

type Props = {
  liveSessions?: Session[];
};

function BudgetEditor({
  label,
  rule,
  onSave,
}: {
  label: string;
  rule?: UsageBudgetRule;
  onSave: (rule: UsageBudgetRule | null) => void;
}) {
  const [unit, setUnit] = useState<UsageUnit>(rule?.unit ?? "tokens");
  const [limit, setLimit] = useState(rule ? String(rule.limit) : "");

  useEffect(() => {
    setUnit(rule?.unit ?? "tokens");
    setLimit(rule ? String(rule.limit) : "");
  }, [rule?.unit, rule?.limit]);

  const parsed = Number(limit.trim());
  const valid =
    limit.trim() !== "" && Number.isFinite(parsed) && parsed > 0;

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <select
        aria-label={`${label} budget unit`}
        value={unit}
        onChange={(event) => setUnit(event.target.value as UsageUnit)}
        className="rounded-md border border-stroke bg-surface px-2 py-1 text-[12px] text-content outline-none focus:border-accent"
      >
        <option value="tokens">Tokens</option>
        <option value="usd">USD</option>
      </select>
      <input
        aria-label={`${label} budget limit`}
        type="number"
        min="0"
        step={unit === "usd" ? "0.01" : "1000"}
        placeholder={unit === "usd" ? "25" : "500000"}
        value={limit}
        onChange={(event) => setLimit(event.target.value)}
        className="w-28 rounded-md border border-stroke bg-surface px-2 py-1 text-[12px] text-content outline-none focus:border-accent"
      />
      <button
        type="button"
        disabled={!valid}
        onClick={() => onSave({ unit, limit: parsed })}
        className="rounded-md border border-content/10 px-2.5 py-1 text-[12px] font-medium text-content transition-colors hover:bg-content/5 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Save
      </button>
      {rule ? (
        <button
          type="button"
          onClick={() => onSave(null)}
          className="rounded-md px-2 py-1 text-[12px] text-content/45 hover:bg-content/5 hover:text-content"
        >
          Clear
        </button>
      ) : null}
    </div>
  );
}

export function BudgetSettings({ liveSessions = [] }: Props) {
  const [, setVersion] = useState(0);
  const [report, setReport] = useState<TokenAnalyticsReport | null>(null);

  useEffect(
    () => subscribeUsageBudgets(() => setVersion((value) => value + 1)),
    [],
  );

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>))
    ) {
      return;
    }
    let alive = true;
    void invokeSessionTokenAnalytics(null, null)
      .then((next) => {
        if (alive) setReport(next);
      })
      .catch(() => {
        // The panel still works from the open sessions when analytics is
        // temporarily unavailable.
      });
    return () => {
      alive = false;
    };
  }, []);

  const config = loadUsageBudgetConfig();
  const analyticsConfig = loadAnalyticsConfig();
  const providers = [...HARNESSES, ...Object.keys(config.provider)]
    .filter((harness, index, all) => all.indexOf(harness) === index);

  return (
    <section
      id="setting-usage-budgets"
      data-setting-id="usage-budgets"
      className="flex flex-col gap-5 pt-8 first:pt-0"
    >
      <div>
        <h2 className="text-[13px] font-semibold text-content">
          Budget controls
        </h2>
        <p className="mt-1 text-[12px] leading-relaxed text-content/45">
          Set per-provider and per-session limits in tokens or estimated USD.
          PulseCode warns at 80% and stops the next turn at 100%.
        </p>
      </div>

      <UsagePanel sessions={liveSessions} report={report} />

      <div>
        <div className="pb-2 text-[12px] font-medium text-content/70">
          Provider budgets
        </div>
        <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
          {providers.map((harness) => (
            <div
              key={harness}
              className="settings-row flex flex-wrap items-center gap-4 border-b border-content/5 px-4 py-3 last:border-b-0"
            >
              <div className="min-w-[120px] flex-1 text-[13px] font-medium text-content">
                {HARNESS_TITLE[harness as HarnessId] ?? harness}
              </div>
              <BudgetEditor
                label={HARNESS_TITLE[harness as HarnessId] ?? harness}
                rule={config.provider[harness]}
                onSave={(rule) => setProviderBudget(harness, rule)}
              />
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="pb-2 text-[12px] font-medium text-content/70">
          Session budgets
        </div>
        {liveSessions.length === 0 ? (
          <div className="rounded-xl border border-content/10 bg-content/3 px-4 py-3 text-[12px] text-content/50">
            Open a session to set a per-session budget from here.
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
            {liveSessions.map((session) => {
              const usage = sessionUsage(session, analyticsConfig);
              const label = session.title || "Untitled session";
              return (
                <div
                  key={session.id}
                  className="settings-row flex flex-wrap items-center gap-4 border-b border-content/5 px-4 py-3 last:border-b-0"
                >
                  <div className="min-w-[160px] flex-1">
                    <div className="truncate text-[13px] font-medium text-content">
                      {label}
                    </div>
                    <div className="mt-0.5 text-[11px] text-content/45">
                      {formatBudgetValue(usage.tokens, "tokens")} ·{" "}
                      {formatUsd(usage.usd)}
                    </div>
                  </div>
                  <BudgetEditor
                    label={label}
                    rule={config.session[session.id]}
                    onSave={(rule) => setSessionBudget(session.id, rule)}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
