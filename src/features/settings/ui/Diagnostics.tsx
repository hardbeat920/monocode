import { useCallback, useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  exportDiagnostics,
  formatDiagnosticsSummary,
  getDiagnosticsSummary,
  type DiagnosticsSummary,
} from "../model/diagnostics";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function Diagnostics() {
  const [summary, setSummary] = useState<DiagnosticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"export" | "copy" | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await getDiagnosticsSummary();
      setSummary(next ?? null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const copySummary = async () => {
    if (!summary) return;
    setBusy("copy");
    setError(null);
    setStatus(null);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard is not available");
      }
      await navigator.clipboard.writeText(formatDiagnosticsSummary(summary));
      setStatus("Summary copied to clipboard");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const exportBundle = async () => {
    setError(null);
    setStatus(null);
    try {
      const path = await save({
        defaultPath: `pulsecode-diagnostics-${summary?.appVersion ?? "local"}.zip`,
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      });
      if (typeof path !== "string" || !path.trim()) return;
      setBusy("export");
      const result = await exportDiagnostics(path);
      if (result.summary) setSummary(result.summary);
      setStatus(
        `Exported diagnostics bundle (${formatBytes(result.bytes)}) to ${result.path}`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      id="setting-diagnostics"
      data-setting-id="diagnostics"
      className="pt-8 first:pt-0"
    >
      <div className="flex items-end gap-4 pb-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13px] font-semibold text-content">
            Diagnostics
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-content/45">
            Export a local support bundle with app version, OS, GPU, recent
            logs, hang reports, and session counts. Paths and tokens are
            redacted; nothing is uploaded automatically.
          </p>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
        {error ? (
          <p role="alert" className="border-b border-content/5 px-4 py-2.5 text-[12px] text-red-400">
            {error}
          </p>
        ) : null}
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 px-4 py-3.5 text-[12px] sm:grid-cols-3">
          <div>
            <dt className="text-content/45">App</dt>
            <dd className="mt-0.5 text-content">
              {summary ? summary.appVersion : loading ? "Loading…" : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-content/45">OS</dt>
            <dd className="mt-0.5 text-content">
              {summary ? `${summary.os} · ${summary.arch}` : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-content/45">GPU</dt>
            <dd className="mt-0.5 truncate text-content" title={summary?.gpu}>
              {summary ? (summary.gpu ?? "Not reported") : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-content/45">CPU threads</dt>
            <dd className="mt-0.5 text-content">
              {summary ? summary.cpuCount : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-content/45">Sessions / projects</dt>
            <dd className="mt-0.5 text-content">
              {summary
                ? `${summary.sessionCount} / ${summary.projectCount}`
                : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-content/45">Log lines / crash markers</dt>
            <dd className="mt-0.5 text-content">
              {summary
                ? `${summary.logLineCount} / ${summary.crashMarkerCount}`
                : "—"}
            </dd>
          </div>
        </dl>

        <div className="flex flex-wrap items-center gap-1.5 border-t border-content/5 px-4 py-3">
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || busy !== null}
            className="h-8 rounded-md border border-content/10 px-3 text-[12px] text-content/60 hover:bg-content/5 hover:text-content disabled:opacity-40"
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
          <button
            type="button"
            onClick={() => void copySummary()}
            disabled={!summary || busy !== null}
            className="h-8 rounded-md border border-content/10 px-3 text-[12px] text-content/60 hover:bg-content/5 hover:text-content disabled:opacity-40"
          >
            {busy === "copy" ? "Copying…" : "Copy summary"}
          </button>
          <button
            type="button"
            onClick={() => void exportBundle()}
            disabled={busy !== null}
            className="h-8 rounded-md bg-content px-3 text-[12px] font-medium text-background-base hover:bg-content/85 disabled:opacity-40"
          >
            {busy === "export" ? "Exporting…" : "Export diagnostics"}
          </button>
          {status ? (
            <p role="status" className="ml-2 text-[11px] text-content/50">
              {status}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
