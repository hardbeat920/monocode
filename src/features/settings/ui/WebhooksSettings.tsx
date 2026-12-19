import { useCallback, useEffect, useState } from "react";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { TeamsSettings } from "./TeamsSettings";
import {
  generateWebhookSecret,
  getWebhookConfig,
  getWebhookLog,
  saveWebhookConfig,
  testWebhook,
  WEBHOOK_EVENT_LABELS,
  type WebhookConfig,
  type WebhookDelivery,
  type WebhookEventKind,
} from "../../webhooks/model/webhooks";

const EVENT_ORDER = Object.keys(WEBHOOK_EVENT_LABELS) as WebhookEventKind[];

export function WebhooksSettings() {
  const [config, setConfig] = useState<WebhookConfig | null>(null);
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<WebhookEventKind[]>(EVENT_ORDER);
  const [enabled, setEnabled] = useState(false);
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [log, setLog] = useState<WebhookDelivery[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshLog = useCallback(async () => {
    try {
      const entries = await getWebhookLog();
      setLog(Array.isArray(entries) ? entries : []);
    } catch {
      // A missing daemon/runtime should not hide the form.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getWebhookConfig()
      .then((next) => {
        if (cancelled) return;
        if (!next) {
          setError("Webhook settings are unavailable in this build.");
          return;
        }
        setConfig(next);
        setUrl(next.url ?? "");
        setEvents(Array.isArray(next.events) ? next.events : EVENT_ORDER);
        setEnabled(Boolean(next.enabled));
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setError(String(err instanceof Error ? err.message : err));
      });
    void refreshLog();
    return () => {
      cancelled = true;
    };
  }, [refreshLog]);

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await saveWebhookConfig({
        enabled,
        url,
        secret: secret.trim() || undefined,
        events,
      });
      setConfig(next);
      setSecret("");
      setNotice("Webhook settings saved.");
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const value = await generateWebhookSecret();
      setSecret(value);
      setShowSecret(true);
      setCopiedSecret(false);
      setConfig((current) =>
        current ? { ...current, secretSet: true } : current,
      );
      setNotice(
        "New secret generated. Copy it into your receiver now; it is not shown again.",
      );
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await saveWebhookConfig({
        enabled,
        url,
        secret: secret.trim() || undefined,
        events,
      });
      const delivery = await testWebhook();
      setSecret("");
      setNotice(
        delivery.status === "delivered"
          ? `Test delivered (${delivery.statusCode ?? 200}).`
          : `Test failed after ${delivery.attempts} attempts${delivery.error ? `: ${delivery.error}` : ""}.`,
      );
      await refreshLog();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  };

  const toggleEvent = (kind: WebhookEventKind, checked: boolean) => {
    setEvents((current) =>
      checked
        ? EVENT_ORDER.filter(
            (value) => value === kind || current.includes(value),
          )
        : current.filter((value) => value !== kind),
    );
  };

  return (
    <div className="flex flex-col gap-5">
      <TeamsSettings />
      <section
        id="setting-outbound-webhooks"
        data-setting-id="outbound-webhooks"
        className="rounded-xl border border-stroke p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[13px] font-medium text-content">
              Outbound webhooks
            </h2>
            <p className="mt-1 max-w-2xl text-[12px] leading-5 text-content/60">
              Send signed workflow events to your own endpoint. Requests leave
              this machine only to the URL you set; PulseCode does not proxy or
              store them.
            </p>
          </div>
          <label className="flex items-center gap-2 text-[12px] text-content/70">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            Enabled
          </label>
        </div>

        <div className="mt-4 grid gap-3">
          <label className="grid gap-1.5 text-[12px] text-content/70">
            Endpoint URL
            <input
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.com/pulsecode"
              spellCheck={false}
              className="h-9 rounded-md border border-stroke bg-content/[0.04] px-2.5 text-[12px] text-content outline-none focus:border-content/30"
            />
            <span className="text-[11px] text-content/45">
              HTTPS required. HTTP is accepted only for localhost.
            </span>
          </label>

          <label className="grid gap-1.5 text-[12px] text-content/70">
            Signing secret
            <div className="flex gap-2">
              <input
                type={showSecret ? "text" : "password"}
                value={secret}
                onChange={(event) => {
                  setSecret(event.target.value);
                  setCopiedSecret(false);
                }}
                placeholder={
                  config?.secretSet
                    ? "Secret is set; leave blank to keep it"
                    : "Generate a secret, then copy it"
                }
                spellCheck={false}
                autoComplete="off"
                className="h-9 flex-1 rounded-md border border-stroke bg-content/[0.04] px-2.5 text-[12px] text-content outline-none focus:border-content/30"
              />
              {secret ? (
                <>
                  <SecondaryButton
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                  >
                    {showSecret ? "Hide" : "Show"}
                  </SecondaryButton>
                  <SecondaryButton
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(secret).then(() => {
                        setCopiedSecret(true);
                      });
                    }}
                  >
                    {copiedSecret ? "Copied" : "Copy"}
                  </SecondaryButton>
                </>
              ) : null}
            </div>
            <span className="text-[11px] text-content/45">
              HMAC-SHA256 over the exact JSON body, sent as{" "}
              <code>X-PulseCode-Signature: sha256=&lt;hex&gt;</code>. Secrets
              are stored locally in the app data folder.
            </span>
          </label>

          <div className="flex flex-wrap gap-2">
            <SecondaryButton onClick={() => void generate()} disabled={busy}>
              Generate secret
            </SecondaryButton>
            <SecondaryButton onClick={() => void sendTest()} disabled={busy}>
              {busy ? "Working…" : "Send test"}
            </SecondaryButton>
            <SecondaryButton onClick={() => void save()} disabled={busy}>
              Save
            </SecondaryButton>
          </div>
        </div>

        <fieldset className="mt-4">
          <legend className="text-[12px] text-content/70">Events</legend>
          <div className="mt-2 grid gap-2 @min-[560px]/settings:grid-cols-2">
            {EVENT_ORDER.map((kind) => (
              <label
                key={kind}
                className="flex items-center gap-2 text-[12px] text-content/70"
              >
                <input
                  type="checkbox"
                  checked={events.includes(kind)}
                  onChange={(event) => toggleEvent(kind, event.target.checked)}
                />
                {WEBHOOK_EVENT_LABELS[kind]}
                <span className="font-mono text-[10px] text-content/40">
                  {kind}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {error ? (
          <p role="alert" className="mt-3 text-[12px] text-red-400">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="mt-3 text-[12px] text-content/70">
            {notice}
          </p>
        ) : null}
      </section>

      <section className="rounded-xl border border-stroke p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[13px] font-medium text-content">
            Recent deliveries
          </h2>
          <SecondaryButton onClick={() => void refreshLog()}>
            Refresh
          </SecondaryButton>
        </div>
        {log.length === 0 ? (
          <p className="mt-3 text-[12px] text-content/45">
            No deliveries yet. Save the endpoint and send a test.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="text-content/45">
                <tr>
                  <th className="py-1 pr-3 font-medium">Event</th>
                  <th className="py-1 pr-3 font-medium">Status</th>
                  <th className="py-1 pr-3 font-medium">Attempts</th>
                  <th className="py-1 pr-3 font-medium">Endpoint</th>
                </tr>
              </thead>
              <tbody className="text-content/70">
                {log.map((entry) => (
                  <tr key={entry.id} className="border-t border-stroke/60">
                    <td className="py-1.5 pr-3 font-mono">{entry.event}</td>
                    <td className="py-1.5 pr-3">
                      {entry.status === "delivered"
                        ? `Delivered${entry.statusCode ? ` ${entry.statusCode}` : ""}`
                        : `Failed${entry.error ? `: ${entry.error}` : ""}`}
                    </td>
                    <td className="py-1.5 pr-3">{entry.attempts}</td>
                    <td className="max-w-[22rem] truncate py-1.5 pr-3">
                      {entry.url}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
