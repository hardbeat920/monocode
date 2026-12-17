# Public Roadmap Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish an honest public roadmap at `/roadmap` with `Now`, `Next`, `Later`, and `Not planned` sections, linked from the home footer and sitemap, with a working feature-request path.

**Architecture:** `website/src/app/roadmap/page.tsx` is a single server-rendered page that imports the existing `Navbar` and site tokens. `docs/community/roadmap.md` mirrors the same four sections for contributors and future edits. Because the project has no public Discord invite or form backend yet, feature requests use a prefilled `mailto:` link to `SUPPORT_EMAIL`; no fake Discord placeholder is published. The home footer and `website/src/app/sitemap.ts` link to `/roadmap`.

**Tech Stack:** Next.js App Router, React server component, TypeScript, Tailwind CSS tokens, lucide-react.

**Spec:** `docs/superpowers/plans/2026-12-15-closed-source-growth.md` Task 5.5, `docs/product/positioning.md`, and `docs/product/pricing.md`.

## Global Constraints

- No dates, seasons, quarters, or "coming Q1" promises on the public roadmap; say "now", "next", and "later" and show `Last updated: 2026-12-17`.
- Do not publish prices, countdowns, or checkout links; pricing page remains the source for “Free during beta — paid plans announced with Team”.
- Public copy must describe the product as it is today. Never mention a rebrand, rename, former name, legacy branding, `mono`/`monos`/`monocode`, internal repo URLs, or "open source".
- Do not claim "faster", "lighter", or "lower memory" without a published benchmark; use only shipped capability wording.
- Existing shipped features stay free: never list a shipped Free feature under a paid-only promise.
- No fake Discord link or placeholder URL. Feature requests use `mailto:${SUPPORT_EMAIL}` until the owner creates a real public community channel.
- Follow existing website accessibility: one `h1`, labeled sections, `aria-hidden` decorative icons, focus-visible outlines, keyboard-usable links.

## File Structure

- Create `docs/community/roadmap.md` — canonical roadmap text, status definitions, and how to request a feature.
- Create `website/src/app/roadmap/page.tsx` — public `/roadmap` page with metadata, sections, feature-request CTA, and links.
- Modify `website/src/app/page.tsx` — add `Roadmap` to the home footer next to `Docs` and `Pricing`.
- Modify `website/src/app/sitemap.ts` — add `/roadmap` with `changeFrequency: "monthly"`, `priority: 0.6`.
- Modify `docs/superpowers/plans/2026-12-15-closed-source-growth.md` — mark Task 5.5 status/checkboxes and update top status line.
- Create `docs/superpowers/plans/2026-12-17-roadmap-page.md` — this plan.

## Task 1: Roadmap document and page

**Files:**
- Create: `docs/community/roadmap.md`
- Create: `website/src/app/roadmap/page.tsx`
- Modify: `website/src/app/page.tsx`
- Modify: `website/src/app/sitemap.ts`

**Interfaces:**
- Produces: route `/roadmap` with metadata title `Roadmap — PulseCode`, four sections (`Now`, `Next`, `Later`, `Not planned`), `Last updated: 2026-12-17`, links to `/pricing#waitlist` and `/changelog`, and a feature-request `mailto:` link to `SUPPORT_EMAIL`.
- Consumes: `Navbar`, `SUPPORT_EMAIL`, `SITE_VERSION` and existing CSS tokens `--color-accent`, `--color-on-accent`, `--color-accent-hover`, `--color-card`, `--color-border`, `--color-muted-foreground`, `--color-subtle-foreground`, `--color-ring`.

- [x] **Step 1: Write `docs/community/roadmap.md`**

Use this exact structure and content:

```markdown
# PulseCode public roadmap

Last updated: 2026-12-17

This roadmap is a direction, not a dated contract. Priorities can change as we
learn from operators. Section definitions:

- **Now** — available in the current beta build.
- **Next** — actively being built or validated; no dates promised.
- **Later** — wanted, not started; order is not fixed.
- **Not planned** — intentional non-goals for the current strategy.

## Now

- Windows-native desktop workspace with 26+ agent CLIs and parallel Git worktrees.
- Pulse orchestration with dependency DAGs, scoped workers, and run caps.
- Per-CLI permission policies, approval gates, audit log export, and cost/token budgets.
- Android companion with push approvals, biometric confirmation, and diff review.
- Self-hosted end-to-end encrypted relay for phone sessions.
- `pulsecode` CLI and MCP server for local scripts and MCP clients.
- Outbound webhooks, Microsoft Teams approval cards, and Skill Pack import/export.
- Signed updater artifacts, SHA-256 checksums, SBOM, winget manifest, portable ZIP, and local diagnostics export.
- Public comparison pages, migration guides, and pricing page with pilot waitlist.

## Next

- Billing sandbox and signed license fulfillment (prices stay unannounced until it passes).
- Team pilot with design partners and a 30-day feedback cycle.
- Live Microsoft Teams webhook verification and physical Android approval pass.
- Winget public submission and Windows Authenticode signing when the certificate is funded.

## Later

- Hosted end-to-end encrypted relay, cross-device sync, and shared sessions.
- Team automations, shared approval queues, organization audit view, budgets, and roles.
- SSO, SCIM, MDM, and retention controls for enterprise deployments.
- macOS and Linux builds after the Windows wedge has 90 days of signal.
- Public community space (Discord or equivalent) once the owner creates and moderates it.
- Domain cutover to a dedicated PulseCode domain.

## Not planned

- Making the core source code public.
- Reselling model tokens or hosting models.
- Becoming a general-purpose cloud agent platform.
- A full mobile terminal; the phone stays focused on approvals, chat, and diff review.
- Custom tax and accounting back office; a merchant of record will handle tax.
- Paywalling or removing features that are already free in the beta.

## Request a feature

Email itisaddy7@gmail.com with the subject `PulseCode feature request` and tell us:
the workflow you are trying to run, your team size, and what you use today.
```

- [x] **Step 2: Write `website/src/app/roadmap/page.tsx`**

Create a server component with:

```tsx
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
```

- [x] **Step 3: Add the footer link in `website/src/app/page.tsx`**

Insert after the `Docs` link:

```tsx
<Link href="/roadmap" className="transition-colors hover:text-[var(--color-foreground)]">
  Roadmap
</Link>
```

- [x] **Step 4: Add `/roadmap` to `website/src/app/sitemap.ts`**

Insert before the `/changelog` entry:

```ts
{
  url: `${WEBSITE_URL}/roadmap`,
  changeFrequency: "monthly",
  priority: 0.6,
},
```

## Task 2: Verify, update growth plan status, and commit

**Files:**
- Modify: `docs/superpowers/plans/2026-12-15-closed-source-growth.md`
- Create: `docs/superpowers/plans/2026-12-17-roadmap-page.md`

- [x] **Step 1: Run website typecheck**

Run: `npm --prefix website exec -- tsc --noEmit`
Expected: exit 0.

- [x] **Step 2: Run web checks**

Run: `npm run check:web`
Expected: all tests pass, exit 0.

- [x] **Step 3: Run website production build**

Run: `npm --prefix website run build`
Expected: exit 0 and route table contains `/roadmap`.

- [x] **Step 4: Run website copy gate**

Run:
```bash
node --input-type=module -e "import { checkWebsiteCopy } from './scripts/push-gate.mjs'; const errors = checkWebsiteCopy(process.cwd()); if (errors.length) { console.error(errors.join('\n')); process.exit(1); } console.log('website copy: OK');"
```
Expected: `website copy: OK`.

- [x] **Step 5: Check public roadmap claims and route**

Run:
```bash
grep -nE 'faster|lighter|free forever|rebrand|formerly|monocode|https?://github\.com' website/src/app/roadmap/page.tsx
```
Expected: no matches. `Making the core source code public.` is the intentional Not planned item (public copy avoids the phrase "open source") and must not be flagged.

Serve the built site on a free port (for example `npm --prefix website run start -- -p 3101`), then request `/roadmap` and confirm HTTP 200 plus the four headings `Now`, `Next`, `Later`, `Not planned`. Stop the server afterward.

- [x] **Step 6: Update growth plan**

In `docs/superpowers/plans/2026-12-15-closed-source-growth.md`:

- Add under `### Task 5.5: Public roadmap and community surface`:
  `**Status (2026-12-17):** implemented and verified; public `/roadmap` lists Now, Next, Later, and Not planned with no dates or fake Discord link. Verified website tsc, check:web, production build, copy gate, claims scan, and HTTP route smoke check.`
- Change all Task 5.5 step checkboxes from `- [ ]` to `- [x]`.
- Update the Task 5.5 file list to include `website/src/app/sitemap.ts` and `docs/superpowers/plans/2026-12-17-roadmap-page.md`.
- Update the task's note to say the feature-request path uses `mailto:SUPPORT_EMAIL`; a real Discord invite will be added when the owner creates one, and no placeholder link is published.
- Update the top status line tail (the phase prefix before it stays as shipped) to: `Phase 5.1–5.3 and 5.5 implemented · 2026-12-17 · Phase 5.4 pending billing provider credentials · Phase 6 pending`.

- [x] **Step 7: Commit**

The work shipped as three split commits rather than one:
`2e1645ec` (`docs: add public roadmap page`) — Task 1 implementation;
`20e06725` (`docs: mark Task 5.5 implemented`) — growth plan status and checkboxes;
`9bd41818` (`docs: mark Task 5.5 implemented`) — this implementation plan.
Controller rulings applied: the Not planned item uses the replacement wording `Making the core source code public.` instead of the earlier open-source phrasing, and feature requests are `mailto:SUPPORT_EMAIL` only with no fake Discord placeholder.
