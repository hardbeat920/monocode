# PulseCode Logo — Prism Sheen & Phase-Synced Stem Design

**Date:** 2026-12-09
**Size:** Small change (`website/src/components/PulseCodeLogo.tsx`, `website/src/app/globals.css`)
**Status:** Draft — awaiting user approval

## Intent & Why
The inner 8-blade starburst and core aura already animate like a Claude-style organic starburst, but the outer white `P` prism and lower-left green parallelogram stem remain static after the initial `650ms` load settle. Separating and choreographing these two elements turns the whole mark into a connected "Pulse" system with a calm, always-on ambient heartbeat in Navbar/Footer and full energy on splash load and hover.

## Goals, Non-Goals & Anti-Goals
- **Goals:**
  - Connect the starburst core to the green parallelogram stem via a phase-offset (`+0.35s`) emerald glow and subtle micro-breath.
  - Add a directional diagonal specular sheen across the white `P` prism facets using an SVG `<linearGradient>` overlay.
  - Maintain a subtle, continuous ambient pulse (`~4.5s` cycle) in `mark` mode (Navbar/Footer) without distracting from surrounding UI, escalating cleanly on hover and in `loader` mode.
- **Non-Goals:**
  - Changing the `T1` SVG path geometry, brand colors (`#22C55E`, `#4DA3F5`, `currentColor`), or `#0F172A` squircle container.
  - Adding JS animation libraries or modifying desktop app assets.
- **Anti-Goals:**
  - Constant 360° spinning or frantic blade motion in the `24x24` Navbar idle state.
  - Washed-out CSS `filter: brightness()` flashes that obscure `P` facets in Light mode.

## Constraints
- Pure CSS + SVG keyframes only.
- Must use React `useId()` for any new `<linearGradient>` IDs so multiple `<PulseCodeLogo />` instances (`SiteLoader`, `Navbar`, `Footer`) never collide.
- Must work cleanly across both Light mode (`#0d0d0d` foreground in `SiteLoader`) and Dark/Squircle mode (`#F8FAFC` foreground on `#0F172A`).
- Preserve existing `prefers-reduced-motion: reduce` exemptions for `.pulsecode-*` classes.

## Approaches Considered
1. **Approach 1 — Unified SVG Sheen + Phase-Synced Stem (Selected):**
   - Separate the green stem `<path>` into `.pulsecode-prism-stem` and overlay a `<linearGradient>` sheen `<path>` (clipped/matching the outer `P`) inside `PulseCodeLogo.tsx`.
   - Drive ambient `4.5s` core -> stem ripple + soft prism sheen in `mark` mode; crisper sheen + starburst spin on hover and in `loader` mode.
   - *Trade-off:* Slightly more SVG `<defs>` markup, but vector-sharp at all DPIs and theme-safe.
2. **Approach 2 — CSS Filter Pulse + Stem Glow:**
   - Animate CSS `brightness`/`opacity` on the whole white `P` path + `drop-shadow` on stem.
   - *Trade-off:* Simpler SVG, but produces a flat full-shape flash instead of a directional prism facet sheen.
3. **Approach 3 — Full Continuous Ambient (Starburst Breathe + Sheen + Stem):**
   - Keep inner starburst blades continuously breathing/drifting even at `24x24` idle.
   - *Trade-off:* Maximum motion, but visually busy next to navbar typography.

## Decided Design Details
- **Component Split (`PulseCodeLogo.tsx`):**
  - `.pulsecode-prism-frame`: outer `P` base path + `.pulsecode-prism-sheen` duplicate overlay path filled with `url(#${sheenId})`.
  - `.pulsecode-prism-stem`: green `#22C55E` parallelogram separated from `.pulsecode-prism-frame` so it can breathe/glow independently.
- **Choreography (`globals.css`):**
  - **Ambient (`mark` idle):** Core aura (`4.5s` gentle pulse) -> Green stem (`4.5s` pulse with `0.35s` phase delay: subtle `opacity: 0.88 -> 1` + soft `drop-shadow` + `scale(1 -> 1.025)`) + Prism sheen (`5.2s` slow diagonal sweep). Starburst blades stay calm until hover.
  - **Hover (`mark:hover` / `.group:hover`):** Existing starburst `rotate(45deg)` + `pulsecode-ray-breathe`, plus faster/brighter stem glow and prism sheen pass.
  - **Splash (`loader`):** `650ms` prism settle, synced `2.2s` core -> stem energy pulse (`+0.35s` offset), and crisp diagonal prism sheen sweep.

## Left to Implementation
- Exact CSS stop opacities/colors for the SVG `<linearGradient>` sheen so it reads subtly on both `#0d0d0d` (Light `SiteLoader`) and `#F8FAFC` (`#0F172A` squircle).
- Fine-tuning `transform-origin` for `.pulsecode-prism-stem` (`96px 183px`) so micro-breathing stays anchored cleanly.
