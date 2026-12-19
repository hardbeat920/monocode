import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Mail,
  Map as MapIcon,
  Rocket,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { SUPPORT_EMAIL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Roadmap — PulseCode",
  description:
    "Where PulseCode is going: now, next, later, and not planned. A direction, not a dated contract.",
};

const ROADMAP_SECTIONS = [
  {
    id: "now",
    title: "Now",
    subtitle: "Available in the current beta build",
    icon: CheckCircle2,
    accent: true,
    items: [
      "Windows-native desktop workspace with 26+ agent CLIs and parallel Git worktrees.",
      "Pulse orchestration with dependency DAGs, scoped workers, and run caps.",
      "Per-CLI permission policies, approval gates, audit log export, and cost/token budgets.",
      "Android companion with push approvals, biometric confirmation, and diff review.",
      "Self-hosted end-to-end encrypted relay for phone sessions.",
      "pulsecode CLI and MCP server for local scripts and MCP clients.",
      "Outbound webhooks, Microsoft Teams approval cards, and Skill Pack import/export.",
      "Signed updater artifacts, SHA-256 checksums, SBOM, winget manifest, portable ZIP, and local diagnostics export.",
      "Public comparison pages, migration guides, and pricing page with pilot waitlist.",
    ],
  },
  {
    id: "next",
    title: "Next",
    subtitle: "Actively being built or validated; no dates promised",
    icon: Rocket,
    accent: false,
    items: [
      "Billing sandbox and signed license fulfillment (prices stay unannounced until it passes).",
      "Team pilot with design partners and a 30-day feedback cycle.",
      "Live Microsoft Teams webhook verification and physical Android approval pass.",
      "Winget public submission and Windows Authenticode signing when the certificate is funded.",
    ],
  },
  {
    id: "later",
    title: "Later",
    subtitle: "Wanted, not started; order is not fixed",
    icon: Clock3,
    accent: false,
    items: [
      "Hosted end-to-end encrypted relay, cross-device sync, and shared sessions.",
      "Team automations, shared approval queues, organization audit view, budgets, and roles.",
      "SSO, SCIM, MDM, and retention controls for enterprise deployments.",
      "macOS and Linux builds after the Windows wedge has 90 days of signal.",
      "Public community space (Discord or equivalent) once the owner creates and moderates it.",
      "Domain cutover to a dedicated PulseCode domain.",
    ],
  },
  {
    id: "not-planned",
    title: "Not planned",
    subtitle: "Intentional non-goals for the current strategy",
    icon: MapIcon,
    accent: false,
    items: [
      "Making the core source code public.",
      "Reselling model tokens or hosting models.",
      "Becoming a general-purpose cloud agent platform.",
      "A full mobile terminal; the phone stays focused on approvals, chat, and diff review.",
      "Custom tax and accounting back office; a merchant of record will handle tax.",
      "Paywalling or removing features that are already free in the beta.",
    ],
  },
] as const;

export default function RoadmapPage() {
  const featureRequestHref = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("PulseCode feature request")}`;
  return (
    <div className="min-h-screen bg-transparent text-[var(--color-foreground)]">
      <Navbar />
      <main id="main" tabIndex={-1} className="mx-auto max-w-5xl px-4 py-14 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm text-[var(--color-muted-foreground)] transition-colors hover:text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to PulseCode
        </Link>

        <header className="mt-8 max-w-3xl">
          <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
            Roadmap
          </p>
          <h1 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight sm:text-5xl">
            Where PulseCode is going
          </h1>
          <p className="mt-4 text-base leading-7 text-[var(--color-muted-foreground)] sm:text-lg">
            A direction, not a dated contract. Priorities can change as we learn from operators.
            Last updated: 2026-12-17.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a
              href={featureRequestHref}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[var(--color-accent)] px-5 py-2.5 text-sm font-semibold text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              <Mail className="h-4 w-4" aria-hidden="true" />
              Request a feature
            </a>
            <Link
              href="/pricing#waitlist"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-card)]/85 px-5 py-2.5 text-sm font-medium transition-colors hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              Join the pilot waitlist
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </header>

        <div className="mt-12 space-y-8">
          {ROADMAP_SECTIONS.map((section) => (
            <section
              key={section.id}
              id={section.id}
              aria-labelledby={`${section.id}-heading`}
              className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:p-8"
            >
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-background)]">
                  <section.icon
                    className={
                      section.accent
                        ? "h-5 w-5 text-[var(--color-accent)]"
                        : "h-5 w-5 text-[var(--color-muted-foreground)]"
                    }
                    aria-hidden="true"
                  />
                </span>
                <div>
                  <h2
                    id={`${section.id}-heading`}
                    className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold"
                  >
                    {section.title}
                  </h2>
                  <p className="mt-1 text-sm text-[var(--color-muted-foreground)]">
                    {section.subtitle}
                  </p>
                </div>
              </div>
              <ul className="mt-5 grid gap-3 sm:grid-cols-2">
                {section.items.map((item) => (
                  <li
                    key={item}
                    className="flex items-start gap-2 text-sm leading-6 text-[var(--color-subtle-foreground)]"
                  >
                    <span
                      className={
                        section.accent
                          ? "mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent)]"
                          : "mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-muted-foreground)]"
                      }
                      aria-hidden="true"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <section
          aria-labelledby="request-heading"
          className="mt-10 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:p-8"
        >
          <h2
            id="request-heading"
            className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold"
          >
            How priorities are chosen
          </h2>
          <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">
            We prioritize approval-first Windows workflows, enterprise deployment, and keeping
            code and credentials on the operator&apos;s machine. Tell us the workflow you are
            trying to run, your team size, and what you use today.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <a
              href={featureRequestHref}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-background)] px-5 py-2.5 text-sm font-medium transition-colors hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              <Mail className="h-4 w-4" aria-hidden="true" />
              Email a feature request
            </a>
            <Link
              href="/changelog"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[var(--color-border)] px-5 py-2.5 text-sm font-medium transition-colors hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              Read the changelog
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
