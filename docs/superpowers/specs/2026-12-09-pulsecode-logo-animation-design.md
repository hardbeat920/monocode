# PulseCode Logo Animation Design

**Date:** 2026-12-09
**Size:** Small change (CSS keyframes + `PulseCodeLogo` variant wiring in `website/`)

## Intent & Why
The current `1.8s` continuous `360°` rotation on `PulseCodeLogo` feels like a generic loading spinner rather than a calm, intentional AI mark like Claude's starburst. Furthermore, running that constant spin on the small `24px` Navbar and `18px` Footer badges adds unnecessary visual noise.

## Goals, Non-Goals & Anti-Goals
- **Goals:**
  - Give the `SiteLoader` splash a calm, alive, Claude-like **Organic Starburst** (radial ray elongation/retraction from the spark center + staggered clockwise ripple + slow graceful drift + subtle outer `P` prism settle).
  - Keep `Navbar` and Footer marks **calm when idle** (ultra-subtle core glow or static rest) with a **crisp starburst reaction on hover**.
- **Non-Goals:**
  - Changing the T1 SVG paths, colors, or squircle badge styling.
  - Adding JS animation runtimes (Framer Motion / GSAP) — keep pure CSS + SVG.
- **Anti-Goals:**
  - Fast continuous "ceiling fan" spinning.
  - Backward overshoot or stuttery stepped pauses.
  - Constant distracting motion on persistent 18–24px chrome icons.

## Constraints
- Pure CSS `@keyframes` using `transform-box: view-box; transform-origin: 132.5px 108.51px` so radial scaling and rotation stay locked to the spark center.
- `useId()` gradient IDs in `PulseCodeLogo.tsx` to avoid SVG ID collisions across instances.
- Zero ESLint / TypeScript / Next.js build regressions.

## Approaches Considered
1. **Organic Starburst + Subtle Prism Settle (Selected):**
   Blades breathe radially outward/inward from `(132.5, 108.51)` in a staggered clockwise wave while the spark drifts slowly (`~5.5s`) and the aura breathes softly; `SiteLoader` adds a gentle entrance settle on the outer `P`; `Navbar`/Footer stay calm idle and trigger a starburst pulse on hover. *Chosen* because it directly replaces the "spinner" feel with organic, high-craft restraint.
2. **Stepped Precision Dial:**
   Eased 45° turns with micro-holds. *Rejected* because fixed holds read more mechanical/watch-like than organic.
3. **Full Multi-Part Reveal Everywhere:**
   *Rejected* because outer-frame reveals are imperceptible at `18px–24px` in the Navbar and Footer.

## Implementation Scope
- Update `website/src/components/PulseCodeLogo.tsx` to support `variant?: "loader" | "mark"` (default `"mark"`).
- Update `website/src/app/globals.css` with radial ray-breathe, slow-drift, subtle prism-settle, and hover-starburst keyframes.
- Pass `variant="loader"` in `website/src/components/SiteLoader.tsx`, and use `variant="mark"` in `website/src/components/Navbar.tsx` and `website/src/app/page.tsx` footer.
