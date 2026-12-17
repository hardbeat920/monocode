import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleSlash,
  ExternalLink,
  GitBranch,
  ListChecks,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { SITE_VERSION } from "@/lib/site";
import {
  migrationGuides,
  migrationPath,
  SHARED_CARRIES_OVER,
  SHARED_NOT_IMPORTED,
  type MigrationSlug,
} from "@/lib/migrationGuides";

export function MigrationGuide({ slug }: { slug: MigrationSlug }) {
  const guide = migrationGuides[slug];
  const otherGuides = (Object.keys(migrationGuides) as MigrationSlug[])
    .filter((key) => key !== slug)
    .map((key) => migrationGuides[key]);

  return (
    <div className="min-h-screen bg-transparent text-[var(--color-foreground)]">
      <Navbar />
      <main id="main" tabIndex={-1} className="mx-auto max-w-5xl px-4 py-14 sm:px-6 lg:px-8">
        <Link href="/docs" className="inline-flex items-center gap-2 text-sm text-[var(--color-muted-foreground)] transition-colors hover:text-[var(--color-foreground)]">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Docs</span>
        </Link>

        <header className="mt-6 border-b border-[var(--color-border)] pb-8">
          <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
            Migration guide · from {guide.name}
          </p>
          <h1 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight sm:text-5xl">
            Move from {guide.name} to PulseCode
          </h1>
          <p className="mt-3 max-w-3xl text-base leading-relaxed text-[var(--color-muted-foreground)]">
            {guide.intro}
          </p>
          <p className="mt-2 max-w-3xl text-base leading-relaxed text-[var(--color-muted-foreground)]">
            {guide.tagline}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-[var(--color-muted-foreground)]">
            <span className="rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-3 py-1.5 font-mono">
              Last verified: {guide.lastVerified}
            </span>
            <span>{guide.bestFor}</span>
          </div>
        </header>

        <section aria-labelledby="carries-over" className="mt-10">
          <div className="flex items-center gap-2">
            <GitBranch className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 id="carries-over" className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold">
              What carries over
            </h2>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {SHARED_CARRIES_OVER.map((item) => (
              <div key={item} className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-4">
                <CheckCircle2 className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
                <p className="mt-3 text-sm leading-6 text-[var(--color-muted-foreground)]">{item}</p>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="stays-behind" className="mt-10 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:p-8">
          <div className="flex items-center gap-2">
            <CircleSlash className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 id="stays-behind" className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold">
              What stays behind
            </h2>
          </div>
          <div className="mt-4 grid gap-6 sm:grid-cols-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--color-foreground)]">Not imported automatically</h3>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-[var(--color-muted-foreground)]">
                {SHARED_NOT_IMPORTED.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--color-foreground)]">Specific to {guide.name}</h3>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-[var(--color-muted-foreground)]">
                {guide.staysBehind.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
          </div>
        </section>

        <section aria-labelledby="migration-steps" className="mt-10">
          <div className="flex items-center gap-2">
            <ListChecks className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 id="migration-steps" className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold">
              Step-by-step migration
            </h2>
          </div>
          <ol className="mt-5 space-y-4">
            {guide.steps.map((step, index) => (
              <li key={step.title} className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-5 sm:p-6">
                <div className="flex items-start gap-3">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-background)] font-mono text-xs text-[var(--color-accent)]">
                    {index + 1}
                  </span>
                  <div className="min-w-0">
                    <h3 className="font-[family-name:var(--font-space-grotesk)] text-lg font-semibold">{step.title}</h3>
                    <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">{step.body}</p>
                    {step.command && (
                      <pre tabIndex={0} role="region" aria-label={`Command: ${step.title}`} className="mt-3 overflow-x-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-code-bg)] p-3 font-mono text-xs text-[var(--color-code-fg)]">
                        <code>{step.command}</code>
                      </pre>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="mt-10 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6">
          <p className="text-sm leading-6 text-[var(--color-muted-foreground)]">
            Need the details on platforms, licensing, supported agents, or where {guide.name} wins? Read the{" "}
            <Link href={guide.compareHref} className="text-[var(--color-accent)] underline underline-offset-4">
              honest PulseCode vs {guide.name} comparison
            </Link>
            {" "}with sources and last-verified dates.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Link href="/#download" className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]">
              Download PulseCode {SITE_VERSION}
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <a href={guide.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[var(--color-border)] px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--color-card)]">
              {guide.name} official site
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
        </section>

        <section aria-labelledby="other-guides" className="mt-10">
          <h2 id="other-guides" className="font-[family-name:var(--font-space-grotesk)] text-xl font-semibold tracking-tight">
            More migration guides
          </h2>
          <div className="mt-4 flex flex-wrap gap-3">
            {otherGuides.map((other) => (
              <Link key={other.slug} href={migrationPath(other.slug)} className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]">
                Migrate from {other.name}
              </Link>
            ))}
            <Link href="/docs" className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--color-border)] px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--color-card)]">
              Back to Docs
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
