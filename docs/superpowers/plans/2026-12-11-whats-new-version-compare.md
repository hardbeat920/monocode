# Post-Update What's New Auto-Popup & Version Comparison Plan

> **For agentic workers:** Implement file-by-file below, keeping existing public exports backward-compatible, maintaining strict `CHANGELOG.md` top-down ordering stopping at the first `0.1.1`, and verifying with `tsc --noEmit` + targeted Vitest suites.

**Goal:** Automatically open `WhatsNewDialog` once on launch after any PulseCode update (in-app updater or new `.exe`), comparing `previousVersion → currentVersion` across PulseCode `0.1.1+` releases split into Major and Minor changes.

**Spec:** `docs/superpowers/specs/2026-12-11-whats-new-version-compare-design.md`

---

### Task 1: Structured `0.1.1+` Changelog & Major/Minor Comparison (`src/app/model/releaseNotes.ts`)
- Preserve `releaseNotesTitle`, `releaseNotesForVersion`, `releaseNotesMarkdown`, `presentReleaseNotes`, `formatReleaseDate`.
- Add types & functions:
  - `ReleaseHistoryEntry = { version: string; date: string | null; markdown: string }`
  - `ChangelogChangeKind = "major" | "minor"`
  - `ChangelogChangeItem = { version: string; date: string | null; section: string; kind: ChangelogChangeKind; markdown: string }`
  - `ReleaseComparison = { currentVersion: string; previousVersion: string | null; date: string | null; includedVersions: string[]; availableBaselines: Array<{ version: string; date: string | null }>; majorItems: ChangelogChangeItem[]; minorItems: ChangelogChangeItem[]; unparsedFallbackMarkdown: string | null }`
  - `releaseHistorySince(sinceVersion = "0.1.1", changelog = bundledChangelog): ReleaseHistoryEntry[]` — scans `## [x.y.z]` top-down (skipping `Unreleased`), stops immediately after pushing the **first** entry matching `sinceVersion` (so duplicate bottom entries below `0.16.0` never leak).
  - `parseReleaseSections(entry): ChangelogChangeItem[]` — splits by `### Heading`, classifies `added|new|features?|highlights|breaking(?: changes)?|major` as `"major"`, others (`changed|fixed|fixes|improved|improvements|performance|security|deprecated|removed|minor|...`) as `"minor"`, and extracts top-level markdown bullets preserving multi-line continuations / nested sub-bullets.
  - `classifyVersionTransition(previousVersion, currentVersion, changelog = bundledChangelog): "upgrade" | "same" | "downgrade" | "unknown"` — uses top-down index in `releaseHistorySince("0.1.1", changelog)` with safe fallback for pre-`0.1.1` baselines (`0.16.0` -> `0.1.1+` = `"upgrade"`) and unreleased builds (`currentVersion` absent from `0.1.1+` list with older semver baseline or matched consumed marker).
  - `compareReleaseNotes({ currentVersion, previousVersion, changelog, minVersion = "0.1.1", fallbackNotes }): ReleaseComparison` — aggregates `majorItems` and `minorItems` strictly between `previousVersion` (exclusive) and `currentVersion` (inclusive), handles pre-`0.1.1` / unreleased / invalid-order guards gracefully, exposes `availableBaselines` (`0.1.1+` releases older than `currentVersion`).
- Add unit tests in `src/app/model/releaseNotes.test.ts`.

### Task 2: Boot Version Transition & Updater Metadata (`src/app/model/updateNotice.ts`, `src/app/model/updater.ts`, `src/main.tsx`)
- Update `InstalledUpdate = { version: string; previousVersion?: string; notes?: string }`.
- Overload `rememberInstalledUpdate(version, optionsOrStore?, maybeStore?)` so both `rememberInstalledUpdate("0.1.23", store)` and `rememberInstalledUpdate("0.1.4", { previousVersion: "0.1.3", notes: "..." })` work cleanly.
- Update `consumeInstalledUpdate` / `parseInstalledUpdate` to preserve optional `previousVersion` and `notes`.
- Add `LAST_SEEN_VERSION_KEY = "pulsecode.lastSeenVersion"` (non-ephemeral so `kvPreferences.ts` mirrors it to SQLite across NSIS WebView rebuilds) and `reconcileAppVersionOnBoot(currentVersion, { windowTransfer?, store?, changelog? }): InstalledUpdate | null`:
  - If `windowTransfer` is true, return `null` without mutating markers.
  - Consume pending `pulsecode.installedUpdate`; discard if `consumed.version !== currentVersion` (cancelled/aborted UAC/NSIS install guard).
  - Read `pulsecode.lastSeenVersion`; persist `lastSeenVersion = currentVersion` when valid (`!== "0.0.0"`).
  - Return `{ version: currentVersion, previousVersion, notes }` only on a verified forward upgrade (`matchedConsumed` or `classifyVersionTransition(lastSeen, currentVersion) === "upgrade"`), never on fresh install, same-version restart, aborted install, or downgrade.
- Update `src/app/model/updater.ts` at lines 533 & 590:
  - Keep compatibility with `updater.test.ts` mock assertion or pass `{ previousVersion: currentVersion, notes: meta.notes }` and update `updater.test.ts` expectation accordingly (only lines 63 & 219 in `updater.test.ts` assert exact call args). Let's check exact lines 55-75 and 205-235 in `updater.test.ts` first before modifying!
- Update `src/main.tsx`:
  - Import `readAppVersion` from `./app/model/updater` and `reconcileAppVersionOnBoot` from `./app/model/updateNotice`.
  - Include `readAppVersion()` in startup `Promise.all` and resolve `const installedUpdate = reconcileAppVersionOnBoot(appVersion, { windowTransfer });` (after `preferencesPrimed` resolves).
- Expand `src/app/model/updateNotice.test.ts` for all transition cases (fresh install, same-version restart, auto-updater match, cancelled installer mismatch, direct `.exe` multi-hop upgrade, legacy `0.16.0 -> 0.1.2` upgrade, `0.1.3 -> 0.1.2` downgrade suppression, `windowTransfer`).

### Task 3: UI/UX Pro Max Comparison `WhatsNewDialog` & Auto-Open Wiring (`src/app/shell/WhatsNewDialog.tsx`, `src/app/App.tsx`)
- Enhance `WhatsNewDialog` & `WhatsNewBody` props:
  - `version: string`
  - `previousVersion?: string | null`
  - `notes?: string | null`
  - `onClose?: () => void` (`WhatsNewDialog` keeps `onClose: () => void`).
- Inside `WhatsNewBody`:
  - Preserve `<article aria-label={title}>` and legacy `whats-new-md` rendering when `version` is pre-`0.1.1` (`WhatsNewDialog.test.ts` passing `"0.1.25"` keeps passing 100%).
  - For PulseCode `0.1.1+` releases (or builds with structured comparison / fallback notes):
    - Compute comparison state with selectable `"Compare from"` baseline (`previousVersion` initially, or immediately preceding `0.1.1+` release when `previousVersion` isn't specified, unless at `0.1.1`).
    - Render top comparison summary bar: `<GitCompare />` icon + `whitespace-nowrap shrink-0` range chip (`v{from} → v{version}` or `v{version}`), `"Across N releases"` status pill, and right-aligned `"Compare from"` `<select>` with `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent`.
    - Render grouped sections:
      1. **Major changes** (`<Sparkles />` + count badge + subtle accent tint)
      2. **Minor changes & fixes** (`<Wrench />` + count badge + muted surface)
      - Each item renders via `AgentMarkdown` with compact `whitespace-nowrap shrink-0` version pill when range covers >1 release.
    - Respect `scroll-pb-4`, balanced heading wrap, zero emojis, zero wrapping inside chips/badges.
  - Add clean modal footer strip (`PulseCode 0.1.1+ changelog` + `"Got it"` dismiss button).
- Wire `src/app/App.tsx`:
  - Replace `whatsNewVersion: string | null` with `whatsNew: { version: string; previousVersion?: string | null; notes?: string | null } | null`, initialized from `installedUpdate` when non-null so `WhatsNewDialog` opens automatically once after an upgrade!
  - Update `whatsNewVersionRef` / overlay checks seamlessly (`Boolean(whatsNewRef.current)`).
  - Update `onOpenWhatsNew(version)` to populate `previousVersion` / `notes` from `updateNotice` when matching `updateNotice.version === version` (keeping existing `(version: string) => void` signature compatible across `Sidebar`, `ProjectRail`, `SidebarUpdate`, `SettingsView`).
- Update `src/app/shell/WhatsNewDialog.test.ts` to verify both `"0.1.25"` compatibility and `0.1.1+` Major/Minor comparison rendering.

### Task 4: Verification
- Run `.\node_modules\.bin\tsc.cmd --noEmit`.
- Run Vitest on `updateNotice.test.ts`, `releaseNotes.test.ts`, `WhatsNewDialog.test.ts`, `updater.test.ts`, `UpdateRailCard.test.ts`, `SidebarUpdate.test.ts`.
