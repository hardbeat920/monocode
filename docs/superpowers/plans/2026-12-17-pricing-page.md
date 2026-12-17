# Pricing Page Implementation Plan

> **For agentic workers:** Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the public pricing surface with a price-free `/pricing` page that states PulseCode is free during beta, labels Pro/Team/Enterprise as announced with the Team release, and collects pilot waitlist interest.

**Architecture:** `website/src/lib/pricing.ts` holds typed tier, feature-matrix, FAQ, and waitlist option data. A shared client `PricingWaitlistForm` opens a prefilled email to the support mailbox because the static site has no waitlist backend. `website/src/app/pricing/page.tsx` renders the page with existing Navbar and design tokens. Navigation, home footer, and sitemap link to the new route.

**Tech Stack:** Next.js App Router, React 19 client form component, TypeScript, Tailwind CSS tokens, lucide-react.

**Spec:** `docs/superpowers/plans/2026-12-15-closed-source-growth.md` Task 5.3 and `docs/product/pricing.md`.

## Global Constraints

- Public copy must say PulseCode is free during beta; Pro, Team, and Enterprise pricing will be announced with the Team release; join the pilot for early access and founder pricing.
- Do not publish prices, dollar amounts, a countdown, a date, or a checkout.
- Free includes all current features; paid-tier features are labeled “Planned”, never “Available”.
- Never mention a rebrand, rename, legacy brand names, or internal repo URLs.
- Follow existing website styling tokens and accessibility patterns.

## Tasks

### Task 1: Content, waitlist form, and internal policy

**Files:**
- Create: `website/src/lib/pricing.ts`
- Create: `website/src/components/PricingWaitlistForm.tsx`
- Create: `docs/product/pricing.md`

- [x] **Step 1:** Write `docs/product/pricing.md` with internal target tiers, public copy rules, founder promise, billing mechanics, and announcement sequence.
- [x] **Step 2:** Create `website/src/lib/pricing.ts` with Free + planned Pro/Team/Enterprise cards, feature matrix using `included`/`planned`/`not-planned`, FAQs, and team-size options. No dollar amounts.
- [x] **Step 3:** Create `website/src/components/PricingWaitlistForm.tsx` with email, company, team size, optional willingness textarea, accessible labels, `aria-live` status, no-JS mailto fallback, privacy copy, and no storage.

### Task 2: Pricing route, navigation, footer, and sitemap

**Files:**
- Create: `website/src/app/pricing/page.tsx`
- Modify: `website/src/components/Navbar.tsx`
- Modify: `website/src/app/page.tsx`
- Modify: `website/src/app/sitemap.ts`

- [x] **Step 1:** Create `/pricing` with metadata, hero copy, four tier cards (no dollar amounts), founder promise, feature matrix, waitlist section, FAQ, and comparison links.
- [x] **Step 2:** Add Pricing links to desktop/mobile Navbar and the home footer.
- [x] **Step 3:** Add `/pricing` to the sitemap.

### Task 3: Verify, update plan status, and commit

- [x] **Step 1:** Run `npm --prefix website exec -- tsc --noEmit`.
- [x] **Step 2:** Run `npm run check:web`.
- [x] **Step 3:** Run `npm --prefix website run build` and confirm `/pricing` is generated.
- [x] **Step 4:** Run the website copy gate (`checkWebsiteCopy`) and confirm no dollar amounts appear in `website/src/app/pricing` or `website/src/lib/pricing.ts`.
- [x] **Step 5:** Update Task 5.3 status/checkboxes and top status line in `docs/superpowers/plans/2026-12-15-closed-source-growth.md`.
- [x] **Step 6:** Commit the new/modified files.
