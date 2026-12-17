import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Download,
  ShieldCheck,
  Users,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { PricingWaitlistForm } from "@/components/PricingWaitlistForm";
import {
  PRICING_FAQS,
  PRICING_FEATURES,
  PRICING_LAST_VERIFIED,
  PRICING_TIERS,
  availabilityLabel,
} from "@/lib/pricing";

export const metadata: Metadata = {
  title: "Pricing — PulseCode",
  description:
    "PulseCode is free during beta. Pro, Team, and Enterprise pricing will be announced with the Team release. Join the pilot waitlist for early access and founder pricing.",
};

function MatrixCell({ value }: { value: "included" | "planned" | "not-planned" }) {
  if (value === "not-planned") {
    return (
      <>
        <span aria-hidden="true" className="text-[var(--color-muted-foreground)]">
          —
        </span>
        <span className="sr-only">Not planned</span>
      </>
    );
  }
  return (
    <span
      className={
        value === "included"
          ? "font-medium text-[var(--color-foreground)]"
          : "font-medium text-[var(--color-accent)]"
      }
    >
      {availabilityLabel(value)}
    </span>
  );
}

export default function PricingPage() {
  return (
    <div className="min-h-screen bg-transparent text-[var(--color-foreground)]">
      <Navbar />
      <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm text-[var(--color-muted-foreground)] transition-colors hover:text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to PulseCode
        </Link>

        <header className="mt-8 max-w-3xl">
          <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
            Pricing
          </p>
          <h1 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight sm:text-5xl">
            Free during beta
          </h1>
          <p className="mt-4 text-base leading-7 text-[var(--color-muted-foreground)] sm:text-lg">
            PulseCode is free during beta. Pro, Team, and Enterprise pricing will be announced
            with the Team release. Join the pilot to get early access and founder pricing.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              href="/#download"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[var(--color-accent)] px-5 py-2.5 text-sm font-semibold text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download PulseCode
            </Link>
            <a
              href="#waitlist"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-card)]/85 px-5 py-2.5 text-sm font-medium transition-colors hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              Join the pilot waitlist
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
        </header>

        <section aria-labelledby="plans" className="mt-12">
          <h2 id="plans" className="sr-only">
            Plans
          </h2>
          <div className="grid gap-4 lg:grid-cols-4">
            {PRICING_TIERS.map((tier) => (
              <article
                key={tier.id}
                className={
                  tier.status === "available"
                    ? "flex flex-col rounded-2xl border-2 border-[var(--color-accent)] bg-[var(--color-card)]/95 p-5"
                    : "flex flex-col rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-5"
                }
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-[family-name:var(--font-space-grotesk)] text-xl font-bold">
                    {tier.name}
                  </h3>
                  <span className="rounded-full border border-[var(--color-border)] px-2.5 py-1 font-mono text-[11px] text-[var(--color-muted-foreground)]">
                    {tier.status === "available" ? "Available now" : "Planned"}
                  </span>
                </div>
                <p className="mt-3 font-[family-name:var(--font-space-grotesk)] text-lg font-semibold text-[var(--color-accent)]">
                  {tier.priceLabel}
                </p>
                <p className="mt-1 text-xs font-medium uppercase tracking-wide text-[var(--color-muted-foreground)]">
                  {tier.audience}
                </p>
                <p className="mt-3 text-sm leading-6 text-[var(--color-muted-foreground)]">
                  {tier.summary}
                </p>
                <ul className="mt-4 space-y-2.5 text-sm leading-6 text-[var(--color-subtle-foreground)]">
                  {tier.highlights.map((highlight) => (
                    <li key={highlight} className="flex items-start gap-2">
                      {tier.status === "available" ? (
                        <CheckCircle2
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]"
                          aria-hidden="true"
                        />
                      ) : (
                        <Clock3
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-muted-foreground)]"
                          aria-hidden="true"
                        />
                      )}
                      <span>{highlight}</span>
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </section>

        <section
          aria-labelledby="founder-promise"
          className="mt-10 flex flex-col gap-4 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:flex-row sm:items-start sm:gap-5 sm:p-8"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-background)]">
            <ShieldCheck className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
          </span>
          <div>
            <h2
              id="founder-promise"
              className="font-[family-name:var(--font-space-grotesk)] text-xl font-bold"
            >
              The founder promise
            </h2>
            <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">
              Every feature available in PulseCode today stays free for existing installs. New
              collaboration, governance, and enterprise capabilities will be paid additions — no
              data lock, no forced account, no offline break, and no removal of an existing Free
              feature.
            </p>
          </div>
        </section>

        <section aria-labelledby="compare-features" className="mt-12">
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2
              id="compare-features"
              className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold"
            >
              What is included today and what is planned
            </h2>
          </div>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-[var(--color-muted-foreground)]">
            Free includes every current feature. Pro, Team, and Enterprise items are labeled
            Planned and are not available for purchase yet.
          </p>
          <div className="mt-5 overflow-x-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85">
            <table className="w-full min-w-[720px] border-collapse text-left text-sm">
              <caption className="sr-only">
                Feature availability by plan: Free available today, paid tiers planned.
              </caption>
              <thead>
                <tr className="border-b border-[var(--color-border)]">
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Capability
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Free <span className="block text-xs font-normal text-[var(--color-muted-foreground)]">available today</span>
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Pro <span className="block text-xs font-normal text-[var(--color-muted-foreground)]">planned</span>
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Team <span className="block text-xs font-normal text-[var(--color-muted-foreground)]">planned</span>
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Enterprise <span className="block text-xs font-normal text-[var(--color-muted-foreground)]">planned</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {PRICING_FEATURES.map((row) => (
                  <tr key={row.feature} className="border-b border-[var(--color-border)] last:border-0">
                    <th scope="row" className="px-4 py-3 font-medium text-[var(--color-foreground)]">
                      {row.feature}
                    </th>
                    <td className="px-4 py-3">
                      <MatrixCell value={row.free} />
                    </td>
                    <td className="px-4 py-3">
                      <MatrixCell value={row.pro} />
                    </td>
                    <td className="px-4 py-3">
                      <MatrixCell value={row.team} />
                    </td>
                    <td className="px-4 py-3">
                      <MatrixCell value={row.enterprise} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section id="waitlist" aria-labelledby="waitlist-heading" className="mt-12 scroll-mt-24">
          <div className="mb-5 max-w-3xl">
            <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
              Pilot
            </p>
            <h2
              id="waitlist-heading"
              className="mt-2 font-[family-name:var(--font-space-grotesk)] text-2xl font-bold"
            >
              Join the pilot waitlist
            </h2>
            <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">
              We are running a 30-day Team pilot with a small group of design partners. Leave your
              details and tell us what would make a paid plan worth it for your team.
            </p>
          </div>
          <PricingWaitlistForm />
        </section>

        <section aria-labelledby="faq" className="mt-12">
          <h2 id="faq" className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold">
            Pricing FAQ
          </h2>
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            {PRICING_FAQS.map((faq) => (
              <article
                key={faq.question}
                className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-5 sm:p-6"
              >
                <h3 className="font-[family-name:var(--font-space-grotesk)] text-base font-semibold">
                  {faq.question}
                </h3>
                <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">
                  {faq.answer}
                </p>
              </article>
            ))}
          </div>
        </section>

        <p className="mt-10 text-xs text-[var(--color-muted-foreground)]">
          Pricing details last verified: {PRICING_LAST_VERIFIED}. Compare PulseCode with{" "}
          <Link href="/compare/orca" className="text-[var(--color-accent)] underline underline-offset-4">
            Orca
          </Link>
          ,{" "}
          <Link href="/compare/paseo" className="text-[var(--color-accent)] underline underline-offset-4">
            Paseo
          </Link>
          ,{" "}
          <Link href="/compare/conductor" className="text-[var(--color-accent)] underline underline-offset-4">
            Conductor
          </Link>
          , or{" "}
          <Link href="/compare/emdash" className="text-[var(--color-accent)] underline underline-offset-4">
            Emdash
          </Link>
          .
        </p>
      </main>
    </div>
  );
}
