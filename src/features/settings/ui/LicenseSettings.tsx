import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  activateLicense,
  claimFounderLicense,
  deactivateLicense,
  getLicenseStatus,
  hasFeature,
  isInGracePeriod,
  LICENSE_SOURCE_LABEL,
  PLAN_LABEL,
  type LicenseStatus,
} from "../model/entitlements";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function LicenseSettings() {
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [licenseKey, setLicenseKey] = useState("");
  const [busy, setBusy] = useState<"activate" | "claim" | "deactivate" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setStatus(await getLicenseStatus());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    let active = true;
    void getLicenseStatus()
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch((err) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, []);

  const activate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (!licenseKey.trim()) {
      setError("Paste a license key first");
      return;
    }
    setBusy("activate");
    try {
      const next = await activateLicense(licenseKey);
      setStatus(next);
      setLicenseKey("");
      setNotice("License activated");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const claimFounder = async () => {
    setBusy("claim");
    setError(null);
    setNotice(null);
    try {
      const next = await claimFounderLicense();
      setStatus(next);
      setNotice("Founder Pro claimed for 12 months");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const deactivate = async () => {
    setBusy("deactivate");
    setError(null);
    setNotice(null);
    try {
      const next = await deactivateLicense();
      setStatus(next);
      setNotice("License removed from this device");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const grace = status ? isInGracePeriod(status) : false;
  const includedAuditExport = status
    ? hasFeature(status, "audit_export")
    : false;

  return (
    <section
      id="setting-license-plan"
      data-setting-id="license-plan"
      className="pt-8 first:pt-0"
    >
      <div className="flex items-end gap-4 pb-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13px] font-semibold text-content">
            License &amp; plan
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-content/45">
            PulseCode is free during beta. Pro, Team, and Enterprise pricing
            will be announced with the Team release. License keys verify offline
            on this device; no account is required. Existing features stay free,
            and local data is never locked.
          </p>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-content/5 px-4 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-content">
                {status ? PLAN_LABEL[status.plan] : "Loading…"}
              </span>
              {status ? (
                <span className="rounded-full border border-content/10 px-2 py-0.5 text-[10px] font-medium text-content/55">
                  {LICENSE_SOURCE_LABEL[status.source]}
                </span>
              ) : null}
              {grace ? (
                <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                  Grace period · {status?.graceDaysRemaining} day(s) left
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-[12px] text-content/45">
              {status?.source === "founder"
                ? `Founder Pro is active through ${status.expires ?? "—"}.`
                : status?.active
                  ? `Active license for ${status.licensee ?? "this device"}.`
                  : status?.expired
                    ? "The license expired past its grace period. PulseCode is back on Free; your data is untouched."
                    : "Free plan. No license is required to use PulseCode."}
            </p>
          </div>
          {status?.hasStoredLicense ? (
            <button
              type="button"
              onClick={() => void deactivate()}
              disabled={busy !== null}
              className="h-8 rounded-md border border-content/10 px-3 text-[12px] text-content/65 hover:bg-content/5 hover:text-content disabled:opacity-40"
            >
              {busy === "deactivate" ? "Removing…" : "Deactivate this device"}
            </button>
          ) : null}
        </div>

        {status ? (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 border-b border-content/5 px-4 py-3 text-[12px] sm:grid-cols-4">
            <div>
              <dt className="text-content/40">Seats</dt>
              <dd className="mt-0.5 text-content/75">{status.seats}</dd>
            </div>
            <div>
              <dt className="text-content/40">Expires</dt>
              <dd className="mt-0.5 text-content/75">
                {status.expires ?? "Never"}
              </dd>
            </div>
            <div>
              <dt className="text-content/40">Licensee</dt>
              <dd className="mt-0.5 truncate text-content/75">
                {status.licensee ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="text-content/40">Plan features</dt>
              <dd className="mt-0.5 text-content/75">
                {includedAuditExport ? "Audit export" : "None"}
              </dd>
            </div>
          </dl>
        ) : null}

        {status?.error ? (
          <p
            role="alert"
            className="border-b border-content/5 px-4 py-2.5 text-[12px] text-red-400"
          >
            {status.error}
          </p>
        ) : null}

        <form onSubmit={activate} className="px-4 py-3.5">
          <label className="block text-[11px] text-content/50">
            License key
            <textarea
              aria-label="License key"
              value={licenseKey}
              onChange={(event) => setLicenseKey(event.target.value)}
              placeholder="pc1.…"
              rows={3}
              spellCheck={false}
              className="mt-1 w-full resize-y rounded-md border border-content/10 bg-background-base px-2.5 py-2 font-mono text-[11px] text-content outline-none placeholder:text-content/25 focus:border-accent/50"
            />
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={busy !== null}
              className="h-8 rounded-md bg-content px-3 text-[12px] font-medium text-background-base hover:bg-content/85 disabled:opacity-40"
            >
              {busy === "activate" ? "Activating…" : "Activate license"}
            </button>
            <button
              type="button"
              onClick={() => void load()}
              disabled={busy !== null}
              className="h-8 rounded-md border border-content/10 px-3 text-[12px] text-content/60 hover:bg-content/5 hover:text-content disabled:opacity-40"
            >
              Refresh
            </button>
          </div>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-content/5 px-4 py-3">
          <div>
            <p className="text-[12px] font-medium text-content">Founder Pro</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-content/45">
              {status?.founderClaimed
                ? `Founder claim recorded${
                    status.founderExpires
                      ? ` · Pro through ${status.founderExpires}`
                      : ""
                  }.`
                : status?.founderEligible
                  ? `This install predates the public announcement and can claim 12 months of Pro at no cost.`
                  : `Founder claims are for installs created before ${status?.founderCutoff ?? "the public announcement"}.`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void claimFounder()}
            disabled={
              busy !== null ||
              !status?.founderEligible ||
              Boolean(status.founderClaimed)
            }
            className="h-8 rounded-md border border-content/10 px-3 text-[12px] text-content/70 hover:bg-content/5 hover:text-content disabled:opacity-40"
          >
            {busy === "claim" ? "Claiming…" : "Claim founder Pro"}
          </button>
        </div>

        {notice ? (
          <p
            role="status"
            className="border-t border-content/5 px-4 py-2.5 text-[12px] text-emerald-400"
          >
            {notice}
          </p>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="border-t border-content/5 px-4 py-2.5 text-[12px] text-red-400"
          >
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
