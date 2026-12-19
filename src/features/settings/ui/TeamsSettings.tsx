import { useCallback, useEffect, useState } from "react";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import {
  generateTeamsSecret,
  getTeamsConfig,
  saveTeamsConfig,
  testTeams,
  type TeamsConfigView,
} from "../model/teams";

export function TeamsSettings() {
  const [config, setConfig] = useState<TeamsConfigView | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [callbackBaseUrl, setCallbackBaseUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const applyView = useCallback((next: TeamsConfigView) => {
    setConfig(next);
    setEnabled(Boolean(next.enabled));
    setWebhookUrl(next.webhookUrl ?? "");
    setCallbackBaseUrl(next.callbackBaseUrl ?? "");
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getTeamsConfig()
      .then((next) => {
        if (cancelled) return;
        if (next) applyView(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(String(err instanceof Error ? err.message : err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [applyView]);

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await saveTeamsConfig({
        enabled,
        webhookUrl,
        sharedSecret: secret.trim() || undefined,
        callbackBaseUrl,
      });
      applyView(next);
      setSecret("");
      setNotice("Teams approval settings saved.");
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
      const value = await generateTeamsSecret();
      setSecret(value);
      setShowSecret(true);
      setCopiedSecret(false);
      setConfig((current) =>
        current ? { ...current, secretSet: true } : current,
      );
      setNotice(
        "New Teams shared secret generated. Copy it if you need it for verification; it stays stored locally.",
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
      const next = await saveTeamsConfig({
        enabled,
        webhookUrl,
        sharedSecret: secret.trim() || undefined,
        callbackBaseUrl,
      });
      applyView(next);
      const delivery = await testTeams();
      setSecret("");
      setNotice(
        delivery.status === "delivered"
          ? `Teams test card delivered (${delivery.statusCode ?? 200}).`
          : `Teams test failed after ${delivery.attempts} attempts${delivery.error ? `: ${delivery.error}` : ""}.`,
      );
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      id="setting-teams-approvals"
      data-setting-id="teams-approvals"
      className="rounded-xl border border-stroke p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-medium text-content">
            Microsoft Teams approvals
          </h2>
          <p className="mt-1 max-w-2xl text-[12px] leading-5 text-content/60">
            Send pending decision gates to a Teams Workflows or Incoming Webhook
            as an Adaptive Card with Approve and Deny buttons. Each button opens
            a signed, expiring callback URL handled by this daemon.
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
          Teams webhook URL
          <input
            type="url"
            value={webhookUrl}
            onChange={(event) => setWebhookUrl(event.target.value)}
            placeholder="https://…logic.azure.com/workflows/…"
            spellCheck={false}
            className="h-9 rounded-md border border-stroke bg-content/[0.04] px-2.5 text-[12px] text-content outline-none focus:border-content/30"
          />
          <span className="text-[11px] text-content/45">
            HTTPS required. Create a Workflows webhook in the Teams channel
            where approvals should be posted.
          </span>
        </label>

        <label className="grid gap-1.5 text-[12px] text-content/70">
          Public callback base URL
          <input
            type="url"
            value={callbackBaseUrl}
            onChange={(event) => setCallbackBaseUrl(event.target.value)}
            placeholder="https://pulsecode.example.com (optional)"
            spellCheck={false}
            className="h-9 rounded-md border border-stroke bg-content/[0.04] px-2.5 text-[12px] text-content outline-none focus:border-content/30"
          />
          <span className="text-[11px] text-content/45">
            Must reach this daemon from Teams (for example a reverse proxy or
            tunnel), otherwise the buttons cannot resolve gates. When left
            empty, localhost is used for local testing only.
          </span>
        </label>

        <label className="grid gap-1.5 text-[12px] text-content/70">
          Shared secret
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
                  : "Generate a shared secret"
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
            Signs callback tokens with HMAC-SHA256. Stored locally in the
            daemon database and never sent to Microsoft.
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
  );
}
