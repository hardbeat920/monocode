import Link from "next/link";
import {
  ArrowLeft,
  CalendarCheck,
  Download,
  ExternalLink,
  GitCompare,
  Info,
  Layers,
  ShieldCheck,
  Trophy,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import {
  COMPARISON_ROWS,
  COMPETITORS,
  COMPETITOR_SLUGS,
  PULSECODE_DIFFERENCES,
  PULSECODE_PROFILE,
  comparisonPath,
  type Competitor,
  type ProductProfile,
} from "@/lib/compare";

function formatVerifiedDate(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function comparisonValue(competitor: Competitor, key: keyof ProductProfile): string {
  switch (key) {
    case "positioning":
      return competitor.positioning;
    case "platforms":
      return competitor.platforms;
    case "license":
      return competitor.license;
    case "agents":
      return competitor.agents;
    case "mobile":
      return competitor.mobile;
    case "remote":
      return competitor.remote;
    case "review":
      return competitor.review;
    case "extensibility":
      return competitor.extensibility;
    case "pricing":
      return competitor.pricing;
  }
}

export function ComparisonPage({ competitor }: { competitor: Competitor }) {
  const { name, slug, tagline, sourceUrls, whereCompetitorWins, caveats } = competitor;
  const verifiedLabel = formatVerifiedDate(competitor.lastVerified);
  const otherCompetitors = COMPETITOR_SLUGS.filter((item) => item !== slug).map(
    (item) => COMPETITORS[item],
  );

  return (
    <div className="min-h-screen bg-transparent text-[var(--color-foreground)]">
      <Navbar />
      <main id="main" className="mx-auto max-w-5xl px-4 py-14 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm text-[var(--color-muted-foreground)] transition-colors hover:text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to PulseCode
        </Link>

        <p className="mt-10 font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
          Compare
        </p>
        <h1 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight sm:text-4xl">
          PulseCode vs {name}
        </h1>
        <p className="mt-4 max-w-3xl text-base leading-7 text-[var(--color-muted-foreground)]">
          {tagline} This page compares {name} with PulseCode on platforms, agents, mobile, remote
          access, review, extensibility, and pricing. Every claim about {name} comes from its
          official documentation and repository, linked below.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-[var(--color-muted-foreground)]">
          <span className="inline-flex items-center gap-2">
            <CalendarCheck className="h-4 w-4 text-[var(--color-accent)]" aria-hidden="true" />
            Last verified:{" "}
            <time dateTime={competitor.lastVerified} className="font-medium text-[var(--color-foreground)]">
              {verifiedLabel}
            </time>
          </span>
          <span className="inline-flex items-center gap-2">
            <GitCompare className="h-4 w-4 text-[var(--color-accent)]" aria-hidden="true" />
            Facts checked against official sources
          </span>
        </div>

        <section aria-labelledby="comparison" className="mt-12">
          <h2
            id="comparison"
            className="font-[family-name:var(--font-space-grotesk)] text-2xl font-semibold tracking-tight"
          >
            Side-by-side comparison
          </h2>
          <div
            role="region"
            aria-label={`PulseCode and ${name} comparison table`}
            tabIndex={0}
            className="mt-5 overflow-x-auto rounded-2xl border border-[var(--color-border)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
          >
            <table className="w-full min-w-[720px] border-collapse text-left text-sm">
              <caption className="sr-only">
                Comparison of PulseCode and {name} across positioning, platforms, license, agents,
                mobile, remote access, review, extensibility, and pricing. Last verified{" "}
                {verifiedLabel}.
              </caption>
              <thead>
                <tr className="bg-[var(--color-muted)]/60">
                  <th scope="col" className="w-44 px-5 py-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-muted-foreground)]">
                    Category
                  </th>
                  <th scope="col" className="px-5 py-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-accent)]">
                    PulseCode
                  </th>
                  <th scope="col" className="px-5 py-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-foreground)]">
                    {name}
                  </th>
                </tr>
              </thead>
              <tbody>
                {COMPARISON_ROWS.map(({ key, label }) => (
                  <tr
                    key={key}
                    className="border-t border-[var(--color-border)]/70 bg-[var(--color-card)] align-top"
                  >
                    <th scope="row" className="px-5 py-4 font-medium text-[var(--color-foreground)]">
                      {label}
                    </th>
                    <td className="px-5 py-4 leading-6 text-[var(--color-muted-foreground)]">
                      {PULSECODE_PROFILE[key]}
                    </td>
                    <td className="px-5 py-4 leading-6 text-[var(--color-muted-foreground)]">
                      {comparisonValue(competitor, key)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="competitor-wins" className="mt-12">
          <div className="flex items-center gap-2">
            <Trophy className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2
              id="competitor-wins"
              className="font-[family-name:var(--font-space-grotesk)] text-2xl font-semibold tracking-tight"
            >
              Where {name} wins
            </h2>
          </div>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--color-muted-foreground)]">
            {name} is a strong choice in the areas below. If they match your needs, use it.
          </p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {whereCompetitorWins.map(({ title, body }) => (
              <div
                key={title}
                className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)] p-5"
              >
                <h3 className="text-base font-semibold">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="pulsecode-difference" className="mt-12">
          <div className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2
              id="pulsecode-difference"
              className="font-[family-name:var(--font-space-grotesk)] text-2xl font-semibold tracking-tight"
            >
              How PulseCode differs
            </h2>
          </div>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--color-muted-foreground)]">
            PulseCode focuses on Windows teams that need an approval-first, local-first agent
            workspace. These are the differences we build around.
          </p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {PULSECODE_DIFFERENCES.map(({ title, body }) => (
              <div
                key={title}
                className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)] p-5"
              >
                <ShieldCheck className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
                <h3 className="mt-3 text-base font-semibold">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">{body}</p>
              </div>
            ))}
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href="/#download"
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-semibold text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download PulseCode
            </Link>
            <Link
              href="/docs"
              className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-4 py-2 text-sm font-semibold transition-colors hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              Read the docs
            </Link>
          </div>
        </section>

        {caveats && caveats.length > 0 && (
          <section
            aria-labelledby="caveats"
            className="mt-12 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)] p-6"
          >
            <div className="flex items-start gap-3">
              <Info className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
              <div>
                <h2
                  id="caveats"
                  className="font-[family-name:var(--font-space-grotesk)] text-xl font-semibold"
                >
                  What we could not verify
                </h2>
                <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-[var(--color-muted-foreground)]">
                  {caveats.map((caveat) => (
                    <li key={caveat}>{caveat}</li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
        )}

        <section aria-labelledby="sources" className="mt-12">
          <h2
            id="sources"
            className="font-[family-name:var(--font-space-grotesk)] text-2xl font-semibold tracking-tight"
          >
            Official {name} sources
          </h2>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--color-muted-foreground)]">
            Product details change. These are the official pages and repositories we checked on{" "}
            <time dateTime={competitor.lastVerified}>{verifiedLabel}</time>.
          </p>
          <ul className="mt-5 grid gap-2 sm:grid-cols-2">
            {sourceUrls.map(({ label, url }) => (
              <li key={url}>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] px-4 py-2 text-sm transition-colors hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
                >
                  <span className="min-w-0">
                    <span className="font-medium">{label}</span>
                    <span className="ml-2 break-all text-xs text-[var(--color-muted-foreground)]">
                      {url}
                    </span>
                  </span>
                  <ExternalLink
                    className="h-4 w-4 shrink-0 text-[var(--color-muted-foreground)]"
                    aria-hidden="true"
                  />
                </a>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="more-comparisons" className="mt-12">
          <h2
            id="more-comparisons"
            className="font-[family-name:var(--font-space-grotesk)] text-xl font-semibold tracking-tight"
          >
            More comparisons
          </h2>
          <div className="mt-4 flex flex-wrap gap-3">
            {otherCompetitors.map((other) => (
              <Link
                key={other.slug}
                href={comparisonPath(other.slug)}
                className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
              >
                PulseCode vs {other.name}
              </Link>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
