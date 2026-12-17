"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { ArrowRight, Mail } from "lucide-react";
import { SUPPORT_EMAIL } from "@/lib/site";
import { WAITLIST_TEAM_SIZES } from "@/lib/pricing";

export function PricingWaitlistForm() {
  const [status, setStatus] = useState<string | null>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = String(data.get("email") ?? "").trim();
    const company = String(data.get("company") ?? "").trim();
    const teamSize = String(data.get("teamSize") ?? "").trim();
    const willingness = String(data.get("willingness") ?? "").trim();

    if (!email || !company || !teamSize) {
      setStatus("Please fill in your email, company, and team size.");
      return;
    }

    const subject = "PulseCode pilot waitlist";
    const body = [
      `Email: ${email}`,
      `Company: ${company}`,
      `Team size: ${teamSize}`,
      `What I would pay for: ${willingness || "Not sure yet"}`,
    ].join("\n");

    setStatus(
      "Opening your email app with these details — send the message to join the pilot waitlist.",
    );
    window.location.href = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  return (
    <form
      action={`mailto:${SUPPORT_EMAIL}`}
      method="post"
      encType="text/plain"
      onSubmit={handleSubmit}
      className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:p-8"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-background)]">
          <Mail className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
        </span>
        <div>
          <h2 className="font-[family-name:var(--font-space-grotesk)] text-xl font-bold">
            Join the pilot waitlist
          </h2>
          <p className="mt-1 text-sm leading-6 text-[var(--color-muted-foreground)]">
            Tell us about your team and what you would pay for. This opens your email app
            with the details filled in.
          </p>
        </div>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="waitlist-email" className="text-sm font-medium">
            Work email
          </label>
          <input
            id="waitlist-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            className="mt-2 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm text-[var(--color-foreground)] outline-none focus-visible:border-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
          />
        </div>
        <div>
          <label htmlFor="waitlist-company" className="text-sm font-medium">
            Company
          </label>
          <input
            id="waitlist-company"
            name="company"
            type="text"
            autoComplete="organization"
            required
            className="mt-2 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm text-[var(--color-foreground)] outline-none focus-visible:border-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
          />
        </div>
        <div>
          <label htmlFor="waitlist-team-size" className="text-sm font-medium">
            Team size
          </label>
          <select
            id="waitlist-team-size"
            name="teamSize"
            required
            defaultValue=""
            className="mt-2 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm text-[var(--color-foreground)] outline-none focus-visible:border-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
          >
            <option value="" disabled>
              Select team size
            </option>
            {WAITLIST_TEAM_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="waitlist-willingness" className="text-sm font-medium">
            What would you pay for? <span className="text-[var(--color-muted-foreground)]">(optional)</span>
          </label>
          <textarea
            id="waitlist-willingness"
            name="willingness"
            rows={3}
            placeholder="Hosted relay, team audit, SSO, support, something else…"
            className="mt-2 w-full resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-muted-foreground)] focus-visible:border-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
          />
        </div>
      </div>

      <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <p id="waitlist-privacy" className="max-w-xl text-xs leading-5 text-[var(--color-muted-foreground)]">
          Submitting opens your email app addressed to {SUPPORT_EMAIL}. This site does not store
          your answers; we use them only to follow up about the PulseCode pilot.
        </p>
        <button
          type="submit"
          className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg bg-[var(--color-accent)] px-5 py-2.5 text-sm font-semibold text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
        >
          Open email to join
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <p id="waitlist-status" role="status" aria-live="polite" className="mt-3 min-h-5 text-sm text-[var(--color-accent)]">
        {status}
      </p>
    </form>
  );
}
