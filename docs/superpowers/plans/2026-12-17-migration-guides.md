# Competitor Migration Guides Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add honest, source-backed migration guides for Orca, Paseo, and Conductor on the PulseCode website, with exact menu paths and a clear "what carries over / what stays behind" breakdown.

**Architecture:** A shared `website/src/lib/migrationGuides.ts` data module and `website/src/components/MigrationGuide.tsx` renderer keep the three guides consistent. Each guide has a thin Next.js App Router page under `/docs/migrate/<competitor>`. The docs index links to all three guides, and the sitemap includes the new routes.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Tailwind CSS v4 tokens, lucide-react icons.

**Spec:** `docs/superpowers/plans/2026-12-15-closed-source-growth.md` — Task 5.2 (Migration guides), plus the comparison facts in `website/src/lib/compare.ts` and website copy rules in `scripts/push-gate.mjs`.

## Global Constraints

- Public copy describes the product as it is today. Never mention a rebrand, rename, former name, legacy branding, `mono`/`monos`/`monocode`, internal repo URLs, or "closed-source".
- Do not claim automatic import of competitor settings, sessions, or plugins. Repos and Git worktrees are reused from disk; agent CLIs are detected on `PATH`; auth stays with each CLI.
- Do not make unverified claims about competitor behavior. Link to the existing comparison pages (`/compare/orca`, `/compare/paseo`, `/compare/conductor`) instead of repeating long competitor feature claims.
- No screenshots are required; use exact PulseCode menu paths and copyable commands.
- Mark each guide with `Last verified: 2026-12-17`.
- Use existing website styling tokens (`--color-*`, `font-[family-name:var(--font-space-grotesk)]`, `max-w-5xl`, `rounded-2xl`, etc.) and `Navbar` + `WEBSITE_URL`.

## File Structure

- Create: `website/src/lib/migrationGuides.ts` — typed guide content, shared "carries over / stays behind" copy, metadata helper, and path/URL helpers.
- Create: `website/src/components/MigrationGuide.tsx` — shared page layout: header, last-verified badge, carries-over grid, what-stays-behind list, numbered steps, comparison/other-guide links.
- Create: `website/src/app/docs/migrate/orca/page.tsx` — metadata + `<MigrationGuide slug="orca" />`.
- Create: `website/src/app/docs/migrate/paseo/page.tsx` — metadata + `<MigrationGuide slug="paseo" />`.
- Create: `website/src/app/docs/migrate/conductor/page.tsx` — metadata + `<MigrationGuide slug="conductor" />`.
- Modify: `website/src/app/docs/page.tsx` — add a "Migrating from another ADE" section linking to the three guides; update metadata description.
- Modify: `website/src/app/sitemap.ts` — add `/docs/migrate/orca`, `/docs/migrate/paseo`, `/docs/migrate/conductor`.
- Modify: `docs/superpowers/plans/2026-12-15-closed-source-growth.md` — after verification, mark Task 5.2 status and checkboxes complete.
- Test manually via typecheck, web checks, production build, and a route/link check.

---

### Task 1: Shared migration content and renderer

**Files:**
- Create: `website/src/lib/migrationGuides.ts`
- Create: `website/src/components/MigrationGuide.tsx`

**Interfaces:**
- Consumes: `WEBSITE_URL` and `Metadata` patterns from `website/src/lib/site.ts` / `website/src/lib/compare.ts`; `Navbar` from `website/src/components/Navbar.tsx`; icons from `lucide-react`.
- Produces: `MigrationSlug = "orca" | "paseo" | "conductor"`; `migrationGuides: Record<MigrationSlug, MigrationGuideData>`; `migrationMetadata(slug)`; `migrationPath(slug)`; `<MigrationGuide slug={slug} />`.

- [x] **Step 1: Create the typed data module**

Create `website/src/lib/migrationGuides.ts` with these exact interfaces and content structure:

```ts
import type { Metadata } from "next";
import { WEBSITE_URL } from "@/lib/site";

export type MigrationSlug = "orca" | "paseo" | "conductor";

export interface MigrationStep {
  title: string;
  body: string;
  command?: string;
}

export interface MigrationGuideData {
  slug: MigrationSlug;
  name: string;
  tagline: string;
  intro: string;
  lastVerified: string;
  bestFor: string;
  steps: MigrationStep[];
  staysBehind: string[];
  compareHref: string;
  sourceUrl: string;
}

export const MIGRATION_LAST_VERIFIED = "2026-12-17";

export const SHARED_CARRIES_OVER = [
  "Git repositories already on disk: choose Projects → + → Open folder… and select the same repository. Nothing is exported or copied.",
  "Existing Git worktrees: standard Git worktrees stay on disk and can be selected in PulseCode; create new ones from the session checkout picker or Settings → Worktrees → Project worktrees.",
  "Installed agent CLIs: PulseCode detects supported CLIs found on your PATH under Settings → Providers. Each CLI keeps its own login and config.",
] as const;

export const SHARED_NOT_IMPORTED = [
  "PulseCode preferences and permission policies: configure them fresh in Settings; nothing is read from the previous app.",
  "PulseCode conversation history: sessions are stored by PulseCode; previous-app chats are not imported.",
  "Plugins and competitor-specific extensions: their formats are not imported. Recreate MCP servers in Settings → MCP and file skills under Settings → Skills.",
] as const;

export function migrationPath(slug: MigrationSlug): string {
  return `/docs/migrate/${slug}`;
}

export function migrationUrl(slug: MigrationSlug): string {
  return `${WEBSITE_URL}/docs/migrate/${slug}`;
}

export function migrationMetadata(slug: MigrationSlug): Metadata {
  const guide = migrationGuides[slug];
  const canonical = migrationUrl(slug);
  return {
    title: `Migrate from ${guide.name} to PulseCode`,
    description: `Move from ${guide.name} to PulseCode: reuse your repositories, Git worktrees, and installed agent CLIs, and see exactly what stays behind. Last verified ${guide.lastVerified}.`,
    alternates: { canonical },
    openGraph: {
      title: `Migrate from ${guide.name} to PulseCode`,
      description: `Reuse your repos, worktrees, and agent CLIs. See what carries over and what stays behind when moving from ${guide.name}.`,
      type: "article",
      url: canonical,
    },
  };
}
```

Then add `migrationGuides` with all three entries using this exact content (keep sentences factual; adjust line wrapping freely):

**Orca entry:**
- `name: "Orca"`, `tagline: "Keep your repos, worktrees, and CLI agents. Leave Orca-specific plugins and settings behind."`
- `intro: "Orca and PulseCode both run CLI coding agents in Git worktrees. On the same Windows machine, PulseCode can open the folders and worktrees you already have; there is no export file to move."`
- `bestFor: "Teams on Windows that want the same repositories and CLI agents in an approval-first workspace."`
- Steps:
  1. `Install PulseCode` — "Download the Windows installer or Android companion from the downloads section. If your agent CLIs are already installed on this PC, keep them; PulseCode will detect them on PATH."
  2. `Open the same repository` — "In PulseCode, choose Projects → + → Open folder… and select the repository folder Orca was using. Uncommitted edits remain in that working copy."
  3. `Reuse or recreate worktrees` — "Select an existing Git worktree from the checkout picker, or create a new one from the branch picker. Orca workspace metadata is not imported; standard Git worktrees remain usable."
  4. `Check providers and defaults` — "Open Settings → Providers and confirm the installed CLIs. Set the default provider/model for new sessions; CLI logins stay in each CLI's own config."
  5. `Recreate integrations` — "Re-add MCP servers under Settings → MCP, file skills under Settings → Skills, and repo hooks in `.pulsecode/hooks.json` or `.pulsecode/worktree.json`. Orca plugins, Bots, skills registry entries, and VM recipes are not imported."
  6. `Start the first session` — "Choose New session, pick the repository and checkout, select a provider, and send a prompt. Approval gates use PulseCode's own permission policy."
- `staysBehind`: `["Orca's plugin directory and plugin settings", "Orca Bots, scheduled automations, and agent skills registry entries", "Orca remote/VM recipes and Remote Orca Server pairing", "Orca chat history and app preferences"]`
- `compareHref: "/compare/orca"`, `sourceUrl: "https://orca.dev/"`.

**Paseo entry:**
- `name: "Paseo"`, `tagline: "Bring the same repository and CLI logins. Recreate Paseo plugins, triggers, and daemon connections separately."`
- `intro: "Paseo runs agents against local repositories and worktrees through its daemon. PulseCode starts its own local service with the desktop app, so existing repos and PATH-installed CLIs can be reused without exporting sessions."`
- `bestFor: "Windows users moving from a Paseo desktop/daemon setup to a local approval-first workspace."`
- Steps:
  1. `Install PulseCode` — "Install PulseCode for Windows (and the Android companion if you want mobile approvals). Keep your existing agent CLIs installed on PATH."
  2. `Open the same repository` — "Use Projects → + → Open folder… and select the repository. If the repo lived on another machine, clone it first with `git clone <url>`."
  3. `Choose a worktree` — "Reuse an existing Git worktree or create a new one from the session checkout picker. Paseo's daemon and workspace state are not imported; the Git checkouts themselves remain standard."
  4. `Verify providers and auth` — "Open Settings → Providers. PulseCode lists supported CLIs found on PATH; sign in through each CLI if its login is missing. Set a default provider/model for new sessions."
  5. `Recreate servers, skills, and hooks` — "Re-add MCP servers in Settings → MCP, manage file skills in Settings → Skills, and place repo hooks in `.pulsecode/`. Paseo application plugins, Hub triggers, heartbeats, and custom provider plugins are not imported."
  6. `Pair your phone and start` — "Pair the Android companion from Settings → Connections → Your phones → Pair device. Then choose New session, select the repo and checkout, and send your first prompt."
- `staysBehind`: `["Paseo application plugins and custom provider plugins", "Paseo Hub triggers, scheduled runs/heartbeats, and hosted Hub data", "Paseo daemon configuration, CLI/SDK scripts, and remote connections", "Paseo chat history and app preferences"]`
- `compareHref: "/compare/paseo"`, `sourceUrl: "https://paseo.sh/"`.

**Conductor entry:**
- `name: "Conductor"`, `tagline: "Move your Windows work to a local repo and CLI setup. Conductor Cloud and Mac-only state stay behind."`
- `intro: "Conductor is a Mac app with local workspaces and Conductor Cloud. Moving to PulseCode means moving the Git repository to Windows, then opening it locally; cloud workspaces and app-specific configuration are not transferred."`
- `bestFor: "Teams standardizing on Windows that want local repositories and agent CLIs with approval-first execution."`
- Steps:
  1. `Push or clone the repository` — "Commit and push work you want to keep from your Mac, then install Git and PulseCode on Windows. Clone the repository on Windows with `git clone <url>` or copy the repository folder if it is already available."
  2. `Open the repository` — "In PulseCode choose Projects → + → Open folder… and select the cloned folder. Conductor checkouts on macOS are not visible to Windows; recreate local branches/worktrees after cloning."
  3. `Install supported agent CLIs` — "Install the CLI agents you use on Windows and sign in to each. Open Settings → Providers to confirm PulseCode detects them on PATH and choose a default model."
  4. `Recreate worktree workflow` — "Create PulseCode worktrees from the session checkout picker or manage them in Settings → Worktrees → Project worktrees. Add repo setup/teardown commands to `.pulsecode/hooks.json` or `.pulsecode/setup.ps1` / `.pulsecode/teardown.ps1`."
  5. `Recreate MCP and prompts` — "Re-add MCP server configuration under Settings → MCP and save reusable instructions as file skills under Settings → Skills or project rules. Conductor custom system prompts, actions, slash commands, and scripts are not imported."
  6. `Start locally` — "Choose New session, pick the repository and provider, and send a prompt. Conductor Cloud sandboxes and cloud chats remain in Conductor; PulseCode runs locally unless you configure an experimental remote host."
- `staysBehind`: `["Conductor Cloud workspaces, sandboxes, and cloud chat history", "Conductor team/organization settings and shared cloud workspaces", "Conductor custom prompts, actions, slash commands, and setup/archive scripts", "Conductor iOS remote control pairing and cloud billing"]`
- `compareHref: "/compare/conductor"`, `sourceUrl: "https://www.conductor.build/"`.

- [x] **Step 2: Create the shared renderer**

Create `website/src/components/MigrationGuide.tsx` with this structure:

```tsx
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
```

Use the existing `--color-accent`, `--color-on-accent`, `--color-accent-hover`, and `--color-ring` tokens from `website/src/app/globals.css` (confirmed present). Keep the component accessible: one `h1`, labeled sections, `aria-hidden` icons, focus-visible outlines, keyboard-focusable `<pre>` blocks.

### Task 2: Pages, docs index, and sitemap

**Files:**
- Create: `website/src/app/docs/migrate/orca/page.tsx`
- Create: `website/src/app/docs/migrate/paseo/page.tsx`
- Create: `website/src/app/docs/migrate/conductor/page.tsx`
- Modify: `website/src/app/docs/page.tsx`
- Modify: `website/src/app/sitemap.ts`

**Interfaces:**
- Consumes: `migrationMetadata`, `migrationPath`, `MigrationSlug` from `website/src/lib/migrationGuides.ts`; `<MigrationGuide>` from `website/src/components/MigrationGuide.tsx`.
- Produces: routes `/docs/migrate/orca`, `/docs/migrate/paseo`, `/docs/migrate/conductor`.

- [x] **Step 1: Add the three thin route pages**

For each competitor create `website/src/app/docs/migrate/<slug>/page.tsx`:

```tsx
import type { Metadata } from "next";
import { MigrationGuide } from "@/components/MigrationGuide";
import { migrationMetadata } from "@/lib/migrationGuides";

export const metadata: Metadata = migrationMetadata("orca");

export default function OrcaMigrationPage() {
  return <MigrationGuide slug="orca" />;
}
```

Repeat with `"paseo"`/`PaseoMigrationPage` and `"conductor"`/`ConductorMigrationPage`.

- [x] **Step 2: Link guides from the docs index**

In `website/src/app/docs/page.tsx`:
- Add `ArrowRight` (or existing icon) and `MIGRATION_LINKS` card row under the enterprise link or after the enterprise section:
  - `Migrate from Orca` → `migrationPath("orca")` with one-line text: "Reuse repos, worktrees, and PATH-installed CLIs."
  - `Migrate from Paseo` → `migrationPath("paseo")` with one-line text: "Bring the same repo and CLI logins; recreate Paseo integrations."
  - `Migrate from Conductor` → `migrationPath("conductor")` with one-line text: "Move from Mac/Cloud to a local Windows repo and CLI setup."
- Add a heading "Migrating from another ADE" and an accessible `<nav aria-label="Migration guides">` or section with links using the existing card styling.
- Update `metadata.description` to include migration guides (still no banned words; keep under 160-ish chars if possible).
- Keep existing docs sections unchanged.

- [x] **Step 3: Add routes to sitemap**

In `website/src/app/sitemap.ts`, add three entries mirroring the existing compare entries:

```ts
{
  url: `${WEBSITE_URL}/docs/migrate/orca`,
  changeFrequency: "monthly",
  priority: 0.6,
},
{
  url: `${WEBSITE_URL}/docs/migrate/paseo`,
  changeFrequency: "monthly",
  priority: 0.6,
},
{
  url: `${WEBSITE_URL}/docs/migrate/conductor`,
  changeFrequency: "monthly",
  priority: 0.6,
},
```

### Task 3: Verify, update plan status, and commit

**Files:**
- Modify: `docs/superpowers/plans/2026-12-15-closed-source-growth.md`

- [x] **Step 1: Typecheck the website**

Run:
```bash
npm --prefix website exec -- tsc --noEmit
```
Expected: exit 0, no TypeScript errors.

- [x] **Step 2: Run the web checks and production build**

Run:
```bash
npm run check:web
npm --prefix website run build
```
Expected: `check:web` passes, `next build` succeeds and lists `/docs/migrate/orca`, `/docs/migrate/paseo`, and `/docs/migrate/conductor` as generated routes.

- [x] **Step 3: Verify links and public copy**

Run the website copy gate and a route file check:
```bash
node --input-type=module -e "import { checkWebsiteCopy } from './scripts/push-gate.mjs'; const errors = checkWebsiteCopy(process.cwd()); if (errors.length) { console.error(errors.join('\n')); process.exit(1); } console.log('website copy: OK');"
test -f website/src/app/docs/migrate/orca/page.tsx
test -f website/src/app/docs/migrate/paseo/page.tsx
test -f website/src/app/docs/migrate/conductor/page.tsx
grep -R "migrationPath\|/docs/migrate" -n website/src/app/docs/page.tsx website/src/app/sitemap.ts
```
Expected: copy gate prints `website copy: OK`, all files exist, and links/sitemap entries reference all three routes. Confirm every href in the new pages resolves to a real route or external URL.

- [x] **Step 4: Mark Task 5.2 complete in the growth plan**

In `docs/superpowers/plans/2026-12-15-closed-source-growth.md`:
- Add `**Status (2026-12-17):** implemented; ...` under Task 5.2 with verification results.
- Check Steps 1–5 in Task 5.2.
- Update the top status line to include "Phase 5.2 implemented · Phases 5.3–5.5 and 6 pending".
- Do not touch Task 5.3 or later beyond the status line.

- [x] **Step 5: Commit**

The work landed as three split commits:
- `6146d33b` — `docs: add migration guide data and layout` (`website/src/lib/migrationGuides.ts`, `website/src/components/MigrationGuide.tsx`)
- `e515eb0b` — `docs: add competitor migration guides` (`website/src/app/docs/migrate/{orca,paseo,conductor}/page.tsx`, `website/src/app/docs/page.tsx`, `website/src/app/sitemap.ts`)
- `91f62285` — `docs: mark Task 5.2 implemented` (`docs/superpowers/plans/2026-12-15-closed-source-growth.md`, `docs/superpowers/plans/2026-12-17-migration-guides.md`)

The final polish commit (`docs: polish migration guides and plan records`) updates `website/src/app/sitemap.ts` to use `migrationUrl`, renders `guide.tagline` in `website/src/components/MigrationGuide.tsx`, and corrects the plan records.

```bash
git add website/src/lib/migrationGuides.ts website/src/components/MigrationGuide.tsx website/src/app/docs/migrate website/src/app/docs/page.tsx website/src/app/sitemap.ts docs/superpowers/plans/2026-12-15-closed-source-growth.md docs/superpowers/plans/2026-12-17-migration-guides.md
git commit -m "docs: polish migration guides and plan records"
```


## Self-Review

- **Spec coverage:** All Task 5.2 requirements are covered: automatic vs non-imported data, three guides with exact menu paths, "what stays behind" per guide, link/build verification, and commit.
- **Placeholder scan:** No TBD/TODO or vague "handle edge cases" steps; content includes exact paths, copy, commands, and verification commands.
- **Type consistency:** `MigrationSlug`, `MigrationGuideData`, `migrationMetadata`, `migrationPath`, `SHARED_CARRIES_OVER`, `SHARED_NOT_IMPORTED`, and `<MigrationGuide slug>` are defined once and reused consistently.
