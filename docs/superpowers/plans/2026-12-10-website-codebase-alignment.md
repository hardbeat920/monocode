# Website Codebase Alignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Update the existing marketing site in `website/` so every provider name, feature claim, download path, changelog entry, and screenshot matches the current application codebase — with no redesign and no app-code changes.

**Architecture:** Keep the current Next.js 16 + Tailwind v4 design system, fonts, and layout. Add one small constants module (`website/src/lib/site.ts`) as the single source of truth for version, provider list, and repo URLs, then align homepage, download selector, docs, and changelog copy/screen against `README.md`, `docs/providers.md`, `docs/install.md`, `docs/remote-access.md`, `mobile/README.md`, and `CHANGELOG.md`.

**Tech Stack:** Next.js 16.5.1 (App Router), React 19, Tailwind CSS 4, lucide-react. Site scripts: `bun run lint`, `bun run build` (packageManager `bun@1.4.2` in `website/package.json`).

**Spec:** Short design embedded below (Approaches + Global Constraints). Source-of-truth docs: `README.md`, `CHANGELOG.md`, `docs/providers.md`, `docs/install.md`, `docs/remote-access.md`, `docs/native/README.md`, `mobile/README.md`.

## Approaches considered

1. **Targeted content sync (chosen):** edit existing files, add `site.ts` constants, recapture screenshot, fix verified claims. Smallest diff that closes every known gap. Matches the request: "just current codebase ke according update karo."
2. **Full redesign:** rejected — current design already uses the PulseCode brand system; a redesign adds risk and does not fix factual drift.
3. **Changelog/docs-only refresh:** rejected — homepage provider list, hero screenshot, and download copy are the stalest surfaces.

## Global Constraints

- Scope: `website/` only. No changes to `src/`, `host/`, `crates/`, `mobile/`, `src-tauri/`.
- Production app is React/Tauri (`src-tauri/tauri.conf.json`, version `0.1.2`); Rust/GPUI native is an **experimental preview** (`docs/native/README.md`) — website must say so wherever mentioned.
- Supported providers (11), per `docs/providers.md` + `docs/remote-access.md:3`: Claude Code, Codex, Cursor, Grok Build, OpenCode, Antigravity, Pi, omp, fx, Hermes Agent, Devin.
- Remote sessions are **experimental** and run on the TypeScript headless host (`host/`), not the Rust daemon; terminals, operator mode, `@` mentions, and skills (except `/plan`, `/compact`) are unavailable remotely (`docs/remote-access.md:40`).
- Mobile pairing is direct to desktop over **QUIC + mTLS 1.3** (`mobile/README.md`), not the WebSocket relay. The iPhone companion is an **invite-only TestFlight beta** (`CHANGELOG.md:34`) — never promise a public mobile download.
- Do not claim a prebuilt macOS download unless the latest GitHub release actually contains a `.dmg` asset (verified in Task 3).
- Keep existing tokens/fonts/components; no new dependencies.

---

### Task 1: Single source of truth for version, providers, URLs

**Files:**
- Create: `website/src/lib/site.ts`
- Modify: `website/src/app/page.tsx` (`SUPPORTED_AGENTS`), `website/src/components/Navbar.tsx` (version badge), `website/src/app/layout.tsx` (metadata), `website/src/components/BentoShowcase.tsx` (provider sentence), `website/src/components/DownloadSelector.tsx` (repo URLs, fallback filename)

**Interfaces:**
- Produces: `SITE_VERSION = "0.1.2"`, `PROVIDER_LABELS` (11 labels above, display order as in `docs/providers.md`), `GITHUB_REPO_URL`, `GITHUB_RELEASES_URL`, `GITHUB_ISSUES_URL`, `LATEST_RELEASE_API_URL`.

- [ ] **Step 1: Create `website/src/lib/site.ts`** with the constants above. Repo URLs point to `https://github.com/Xenonesis/monocode` (already used in `page.tsx`, `Navbar.tsx`, `DownloadSelector.tsx`).
- [ ] **Step 2: Replace hardcoded values** in the five modify-files with imports from `@/lib/site`. In `DownloadSelector`, build the fallback Windows URL/filename from `SITE_VERSION` instead of literal `0.1.2` strings (lines 37–53).
- [ ] **Step 3: Verify no drift remains:** `rg "0\.1\.2" website/src` returns matches only inside `site.ts` and intentional archive entries in `changelog/page.tsx`.

### Task 2: Homepage copy alignment

**Files:**
- Modify: `website/src/app/page.tsx`, `website/src/components/BentoShowcase.tsx`, `website/src/components/RecentUpdates.tsx`, `website/src/app/layout.tsx`

- [ ] **Step 1: Provider list.** `page.tsx` chips and `BentoShowcase` first card must list all 11 providers from `site.ts` (today both omit omp, fx, Hermes Agent). Update `layout.tsx` metadata description/keywords the same way (today: 6 names).
- [ ] **Step 2: Hero subcopy.** Replace "SSH remote daemons, and E2EE web pairing" with accurate wording: experimental remote host over SSH; phone pairing over QUIC. Keep VoicePill/EffortSlider/ThoughtLine claims (verified in `CHANGELOG.md:14-15,28`).
- [ ] **Step 3: Feature cards grounded in code.** Verify each headline claim before keeping it: RPC surface/count (`page.tsx` `ARCH_SPECS`) against `crates/monocode-daemon/src/lib.rs:84-86` (surface exceeds "25+" — state the verified count or drop the number); hook phases + SHA-256 trust (`rg "hooks.json|worktree_create" src host crates`); relay crypto HKDF-SHA256 + AES-256-GCM is verified at `crates/monocode-daemon/src/relay_e2ee.rs:12-13` — keep, but "P-256" is unverified, drop unless found; credential stripping verified at `crates/monocode-daemon/src/orchestrator.rs:13,314` — keep. **Delete or narrow:** "zero-copy file operations" (`BentoShowcase.tsx:33-34`, unsubstantiated); universal WAL `.bak` guarantee (`page.tsx:34-35`, `BentoShowcase.tsx:60-63`) — `.bak` is evidenced only for the legacy GPUI SQLite migration (`crates/monocode-core/src/store/kv_board.rs:596,638-649,730`), so scope the wording to migration; "Thin React 19 Web UI parity" (`page.tsx:173`) — no substantiating source/docs found, remove unless found.
- [ ] **Step 4: Status labels.** SSH/host card and GPUI card get "Experimental" framing: remote host is experimental with reduced features (`docs/remote-access.md:1,40`); GPUI card states React/Tauri is production and native is a preview sharing the same database (`docs/native/README.md`). Mobile claim: companion pairs directly with the desktop (QUIC/mTLS); remove wording implying the self-hosted relay powers the mobile app.
- [ ] **Step 5: Pulses card.** `RecentUpdates` third card: add README facts — Pulses keep a memory and can run scheduled tasks (`README.md` "Pulses" paragraph) — and label Pulses **experimental** (`README.md:37`); `/operator` lets an agent open sessions/worktrees/notes (`docs/agent-access.md`). Mobile facts if mentioned: desktop approval required for agent actions, no offline command queue (`mobile/README.md:29-46`).

### Task 3: Download correctness + stale asset removal

**Files:**
- Modify: `website/src/components/DownloadSelector.tsx`
- Remove (if unreferenced): `website/public/downloads/PulseCode_0.1.0_x64-setup.exe`

- [ ] **Step 1: Verify real release assets + canonical owner.** `curl -s https://api.github.com/repos/Xenonesis/monocode/releases/latest` and list asset names. Owner note: site + updater config use `Xenonesis/monocode` (`src-tauri/tauri.conf.json` updater endpoint), while `README.md`/`docs/install.md` link `hardbeat920/monocode` (upstream). PulseCode download URLs stay on Xenonesis (updater proves it); hardbeat920 links only where the Step-1 check proves Xenonesis lacks an asset. Record the decision + evidence in the commit/PR description. This decides macOS/Linux copy — do not guess.
- [ ] **Step 2: Windows** — keep dynamic `.exe` detection; fallback stays the pinned `SITE_VERSION` URL. Notes must match `tauri.conf.json` updater endpoints (signed NSIS + auto-update).
- [ ] **Step 3: Linux** — `docs/install.md:3` documents downloadable `.deb`/`.rpm`/AppImage. If the latest Xenonesis release has those assets, the dynamic branch already offers them: update default subtitle/notes to say so (today's default wrongly says "Build from Source"). If Xenonesis has no Linux assets, link the Linux card to `docs/install.md` on GitHub (packages documented there) — **not** to `/docs`, which contains no install/build instructions today (`docs/page.tsx` covers daemon/hooks/SSH/relay/orchestrator only).
- [ ] **Step 4: macOS** — default stays "build from source" unless Step 1 shows a `.dmg`; the build-guide link must point to `docs/building.md` on GitHub, not `/docs` (same reason as Step 3).
- [ ] **Step 5: Tabs accessibility.** The OS selector uses `role="tablist"` without tab semantics (`DownloadSelector.tsx:158-189`). Either implement the full tabs pattern (tab/tabpanel, arrow-key movement) or drop tab roles and use `aria-pressed` toggle buttons. Raise the copy button from `min-h-[32px]` to `min-h-[44px]`.
- [ ] **Step 6: Stale assets.** `rg "/downloads/" website/src`; if the only hit is the dead `isLocalDownload` branch, remove that branch and delete the 13.9 MB `PulseCode_0.1.0` exe from `website/public/downloads/`. Also `rg "next\\.svg|vercel\\.svg|window\\.svg|globe\\.svg|file\\.svg" website/src` and delete any of `website/public/{next,vercel,window,globe,file}.svg` with no references (create-next-app leftovers).

### Task 4: Docs page accuracy

**Files:**
- Modify: `website/src/app/docs/page.tsx`

- [ ] **Step 1: Daemon section** — keep only commands verified against `crates/monocode-daemon` CLI parsing (`--gui-pid`, `--service --bind`). Remove unverified flags.
- [ ] **Step 2: Hooks section** — phases and SHA-256 trust wording verified in Task 2 Step 3; code sample shape must match `.pulsecode/hooks.json` as read by the app (`HOOK_CONFIG_PATH`, `crates/monocode-core/src/worktree_hooks.rs:9-10`). Note: older copy saying `.monocode/hooks.json` is stale — the app never scans that path (Task 2 review finding).
- [ ] **Step 3: SSH section rewrite** — experimental TypeScript host per `docs/remote-access.md`: Settings → Connections setup, host owns sessions, unavailable features list (`docs/remote-access.md:40`). Remove "512 KB replay rings" and `daemon_remote_attach` pseudo-API unless found in source.
- [ ] **Step 4: Relay section** — keep HKDF-SHA256/AES-256-GCM/Web Crypto interoperability only if verified in daemon relay code; clarify relay pairs web companion, while mobile uses QUIC/mTLS direct (`mobile/README.md`).
- [ ] **Step 5: Orchestrator section** — budget fields verified against `src/features/orchestration` types; keep env-stripping claim only with the exact strip-list symbol in code.
- [ ] **Step 6: Links + code-block a11y** — add links to `docs/providers.md`, `docs/install.md`, `docs/remote-access.md`, `docs/agent-access.md` (GitHub blob URLs). Give each scrollable code block `tabIndex={0}`, `role="region"`, and an `aria-label` naming the section.

### Task 5: Changelog page sync

**Files:**
- Modify: `website/src/app/changelog/page.tsx`

- [ ] **Step 1: v0.1.2 (2026-12-10)** — rewrite highlights from `CHANGELOG.md:10-20` (Whisper/Groq/local fallback + language selector incl. Hinglish; VoicePill + EffortSlider in Quick Composer; signed updater feed fix). Keep "Rust 1.100" only if the executor confirms it in `CHANGELOG.md:20`; otherwise drop that clause.
- [ ] **Step 2: v0.1.1 (2026-12-09)** — rewrite from `CHANGELOG.md:22-28` (Pulses rename, Pi/omp/Antigravity Windows discovery, ThoughtLine).
- [ ] **Step 3: Add 0.16.0 entry** — iPhone companion (invite-only TestFlight beta), sidebar swipe/keyboard menus from `CHANGELOG.md:30-43`. Tag it `Beta`; no download promise.
- [ ] **Step 4: v0.1.0 archive** — keep only highlights the executor verified in Task 2 Step 3; trim the rest.
- [ ] **Step 5: GPUI preview entry** — label experimental, macOS primary target, link `docs/native/parity.md` limitations and the native preview releases; state React/Tauri remains production.

### Task 6: Screenshot, mobile nav, skip link, metadata

**Files:**
- Replace: `website/public/images/monocode-workspace.jpg` (new capture, same path or updated `src` in `page.tsx`)
- Modify: `website/src/components/Navbar.tsx`, `website/src/app/layout.tsx`, `website/src/app/page.tsx`

- [ ] **Step 1: Recapture hero screenshot** — current image shows old "MonoCode" branding. Capture the running PulseCode app (same 1680×1050 framing, sessions side by side in the Tauri app), downscale/compress so the served file is well under the current 3.7 MB, and update the `alt` text in `page.tsx`. Verify by viewing the captured file before committing.
- [ ] **Step 2: Mobile navigation** — `Navbar` hides primary links below `md`. Add a 44px menu button with `aria-expanded` that reveals Features / Architecture / Docs / Changelog / GitHub on small screens (simple conditional render; close on route click).
- [ ] **Step 3: Skip link** — add a visually-hidden-until-focus "Skip to content" link in `layout.tsx` targeting the page `main` (add `id="main"` + `tabIndex={-1}` where `main` is rendered, or wrap children in a labelled `div` — prefer adding the id to each page's existing `main`).
- [ ] **Step 4: Metadata** — `layout.tsx`: description/keywords updated in Task 2 Step 1; add `metadataBase` only if a canonical domain already exists in repo config (search `vercel`/`siteUrl` first — do not invent a domain).

### Task 7: Verification (no new code)

- [ ] **Step 1:** `cd website && bun run lint && bun run build` — both pass. (Fallback: `npm run lint && npm run build`.)
- [ ] **Step 2:** Serve the site (`bun run start`), open `/`, `/docs`, `/changelog` at 1440px and 390px widths. Confirm: no horizontal scroll, mobile menu opens/closes, OS tabs work by keyboard, hero image loads with correct branding, copy buttons report success.
- [ ] **Step 3:** Click through GitHub repo/releases/issues and the four docs links from Task 4 — all resolve.
- [ ] **Step 4:** `rg "MonoCode" website/src` — remaining hits only where factually required (e.g. `.monocode/hooks.json`, upstream doc quotes). `rg "omp|fx|Hermes" website/src/app/page.tsx website/src/app/layout.tsx` — providers present.
- [ ] **Step 5:** `git diff --stat` limited to `website/` (+ this plan/spec). No app-code files touched.

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-12-10-website-codebase-alignment.md`. Two execution options after approval:

**1. Subagent-Driven (recommended)** — fresh subagent per task, review between tasks.

**2. Inline Execution** — tasks executed in this session with checkpoints.

Which approach?