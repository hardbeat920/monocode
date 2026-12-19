import { useCallback, useEffect, useState, type FormEvent } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  AUDIT_EVENT_OPTIONS,
  exportAuditJsonl,
  listAuditEvents,
  verifyAuditLog,
  type AuditEvent,
  type AuditVerification,
} from "../model/audit";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatTime(ts: number): string {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? String(ts) : date.toLocaleString();
}

function summarizePayload(payload: unknown): string {
  try {
    const text =
      typeof payload === "string" ? payload : JSON.stringify(payload);
    if (!text) return "—";
    return text.length > 120 ? `${text.slice(0, 117)}…` : text;
  } catch {
    return "—";
  }
}

export function AuditLog() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [eventFilter, setEventFilter] = useState("");
  const [query, setQuery] = useState("");
  const [verification, setVerification] = useState<AuditVerification | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"verify" | "export" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rows, checked] = await Promise.all([
        listAuditEvents({
          event: eventFilter || undefined,
          query: query.trim() || undefined,
          limit: 200,
        }),
        verifyAuditLog(),
      ]);
      setEvents(Array.isArray(rows) ? rows : []);
      setVerification(checked ?? null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [eventFilter, query]);

  useEffect(() => {
    void load();
  }, [load]);

  const applyFilters = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void load();
  };

  const verify = async () => {
    setBusy("verify");
    setError(null);
    try {
      setVerification((await verifyAuditLog()) ?? null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const exportLog = async () => {
    setError(null);
    setExportStatus(null);
    try {
      const path = await save({
        defaultPath: "pulsecode-audit.jsonl",
        filters: [{ name: "JSONL", extensions: ["jsonl"] }],
      });
      if (typeof path !== "string" || !path.trim()) return;
      setBusy("export");
      const result = await exportAuditJsonl(path);
      setVerification(result.verification);
      setExportStatus(
        result.verification.valid
          ? `Exported ${result.count} event(s) to ${result.path} · chain valid`
          : `Exported ${result.count} event(s) to ${result.path} · chain broken${
              result.verification.brokenAt
                ? ` at event #${result.verification.brokenAt}`
                : ""
            }`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      id="setting-audit-log"
      data-setting-id="audit-log"
      className="pt-8 first:pt-0"
    >
      <div className="flex items-end gap-4 pb-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13px] font-semibold text-content">Audit log</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-content/45">
            Append-only record of sessions, permission decisions, policy
            changes, updates, skill packs, and webhook deliveries. Each event is
            hash-chained to the previous one.
          </p>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
        <form
          onSubmit={applyFilters}
          className="flex flex-wrap items-end gap-2 border-b border-content/5 p-3"
        >
          <label className="min-w-[160px] flex-1 text-[11px] text-content/50">
            Event
            <select
              aria-label="Audit event filter"
              value={eventFilter}
              onChange={(event) => setEventFilter(event.target.value)}
              className="mt-1 h-8 w-full rounded-md border border-content/10 bg-background-base px-2 text-[12px] text-content outline-none focus:border-accent/50"
            >
              <option value="">All events</option>
              {AUDIT_EVENT_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-[180px] flex-[2] text-[11px] text-content/50">
            Search
            <input
              aria-label="Audit search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="session, actor, or details"
              className="mt-1 h-8 w-full rounded-md border border-content/10 bg-background-base px-2.5 text-[12px] text-content outline-none placeholder:text-content/25 focus:border-accent/50"
            />
          </label>
          <div className="flex items-center gap-1.5">
            <button
              type="submit"
              disabled={loading}
              className="h-8 rounded-md border border-content/10 px-3 text-[12px] font-medium text-content/70 hover:bg-content/5 hover:text-content disabled:opacity-40"
            >
              Apply
            </button>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="h-8 rounded-md border border-content/10 px-3 text-[12px] text-content/60 hover:bg-content/5 hover:text-content disabled:opacity-40"
            >
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void verify()}
              disabled={busy !== null}
              className="h-8 rounded-md border border-content/10 px-3 text-[12px] text-content/60 hover:bg-content/5 hover:text-content disabled:opacity-40"
            >
              {busy === "verify" ? "Verifying…" : "Verify chain"}
            </button>
            <button
              type="button"
              onClick={() => void exportLog()}
              disabled={busy !== null}
              className="h-8 rounded-md bg-content px-3 text-[12px] font-medium text-background-base hover:bg-content/85 disabled:opacity-40"
            >
              {busy === "export" ? "Exporting…" : "Export JSONL"}
            </button>
          </div>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-content/5 px-4 py-2.5 text-[11px]">
          {verification ? (
            <p
              role="status"
              className={
                verification.valid ? "text-emerald-400" : "text-red-400"
              }
            >
              {verification.valid
                ? `Chain valid · ${verification.count} event(s)`
                : `Chain broken at event #${verification.brokenAt ?? "?"}${
                    verification.reason ? ` · ${verification.reason}` : ""
                  }`}
            </p>
          ) : (
            <span className="text-content/40">Not verified yet</span>
          )}
          {exportStatus ? (
            <p role="status" className="text-content/50">
              {exportStatus}
            </p>
          ) : null}
        </div>

        {error ? (
          <p
            role="alert"
            className="border-b border-content/5 px-4 py-2.5 text-[12px] text-red-400"
          >
            {error}
          </p>
        ) : null}

        {loading ? (
          <p className="px-4 py-6 text-[12px] text-content/45">
            Loading audit events…
          </p>
        ) : events.length === 0 ? (
          <p className="px-4 py-6 text-[12px] text-content/45">
            No audit events match these filters.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left text-[11px]">
              <thead className="text-content/40">
                <tr>
                  <th className="px-3 py-2 font-medium">Time</th>
                  <th className="px-3 py-2 font-medium">Event</th>
                  <th className="px-3 py-2 font-medium">Actor</th>
                  <th className="px-3 py-2 font-medium">Session</th>
                  <th className="px-3 py-2 font-medium">Details</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr
                    key={event.id}
                    data-audit-event={event.event}
                    className="border-t border-content/5 align-top"
                  >
                    <td className="whitespace-nowrap px-3 py-2 text-content/45">
                      {formatTime(event.ts)}
                    </td>
                    <td className="px-3 py-2 font-medium text-content/80">
                      {event.event}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-content/55">
                      {event.actor}
                    </td>
                    <td className="max-w-[140px] truncate px-3 py-2 text-content/45">
                      {event.sessionId ?? "—"}
                    </td>
                    <td className="px-3 py-2 text-content/50">
                      {summarizePayload(event.payload)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
