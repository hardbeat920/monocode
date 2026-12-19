# Post-Update What's New Auto-Popup & Version Comparison Design

Date: 2026-12-11
Status: Ready for Approval (builder-checked)

## Intent & Why

When PulseCode updates to a new version (either via the in-app updater or by running a new `.exe` installer), users currently only see a small passive sidebar card (`Updated to X.Y.Z · What's new`) and must click it manually—and when opened, `WhatsNewDialog` only displays raw markdown for a single version.

Users want two things immediately on first launch after an update:
1. **`WhatsNewDialog` opens automatically** once upon startup after a version upgrade (unless skipped on tear-off/transferred windows), while still leaving the dismissible sidebar card reachable if closed.
2. **Clear `Previous Version → Current Version` comparison** scoped strictly to PulseCode releases **starting from `0.1.1` onwards** in `CHANGELOG.md` order, split cleanly into **Major Changes** (new features/capabilities) and **Minor Changes & Fixes** (improvements/bug fixes), rather than dumping raw changelog blocks or legacy pre-`0.1.1` upstream history.

## Goals, Non-Goals, Anti-Goals

### Goals
- Detect version transitions on desktop startup across **both** in-app auto-updater installs (`pulsecode.installedUpdate`) and direct/manual `.exe` upgrades (`pulsecode.lastSeenVersion` persisted in `localStorage` and mirrored to SQLite via `kvPreferences`).
- Slice `CHANGELOG.md` from top-down order stopping at the **first** `## [0.1.1]` heading so only PulseCode `0.1.1+` releases appear (ignoring legacy `0.16.0`–`0.1.0` entries and the duplicate bottom `0.1.1`–`0.1.3` entries).
- Compare `previousVersion → currentVersion` cumulatively across any intermediate skipped releases (e.g., `0.1.1 → 0.1.3` includes both `0.1.2` and `0.1.3`), while letting the user switch the baseline `"Compare from"` version among `0.1.1+` releases inside the modal.
- Classify changelog subsections deterministically into **Major Changes** (`Added`, `Features`, `Highlights`, `Breaking Changes`) and **Minor Changes & Fixes** (`Changed`, `Fixed`, `Removed`, `Security`, `Deprecated`, and any other subsection).
- Follow UI/UX Pro Max standards: `whitespace-nowrap shrink-0` version pills inside `min-w-0` flex rows, semantic icons from `src/shared/ui/icons.tsx` (`GitCompare`, `Sparkles`, `Wrench`, `ChevronRight`) with zero emojis, accessible status labels on counts, balanced heading wrap, and full keyboard focus visibility inside `Modal`.

### Non-Goals
- Generating release notes dynamically from `git log` or GitHub API commit diffs at runtime.
- Comparing arbitrary legacy pre-`0.1.1` upstream versions side by side.
- Replacing `UpdateDialog` (which handles pre-install download/restart/Android QR); `WhatsNewDialog` focuses exclusively on post-update discovery and version comparison.

### Anti-Goals
- Showing `WhatsNewDialog` on a brand-new fresh install (where no prior `lastSeenVersion` or `installedUpdate` exists), on same-version restarts, or on torn-off secondary transferred windows (`windowTransfer`).
- Showing empty raw markdown fallback whenever `CHANGELOG.md` contains remote updater notes or structured version range matches.
- Allowing legacy duplicate `## [0.1.1]`–`## [0.1.3]` entries below `## [0.16.0]` to leak into the `0.1.1+` history.

## Constraints
- `CHANGELOG.md` currently resets numbering (`0.1.3`, `0.1.2`, `0.1.1` above `0.16.0`, and older `0.1.3`–`0.1.0` repeated at the bottom), so release ordering MUST use **top-down document order stopping at the first `0.1.1`**, never semver comparison against `0.16.0`.
- Existing exports and behavior of `releaseNotesForVersion`, `presentReleaseNotes`, `releaseNotesMarkdown`, `releaseNotesTitle`, and `formatReleaseDate` in `src/app/model/releaseNotes.ts`, plus `WhatsNewBody({ version: "0.1.25" })` test compatibility, MUST remain intact.
- `kvPreferences.ts` automatically mirrors `pulsecode.*` keys to SQLite except `EPHEMERAL_KEYS`; keeping `pulsecode.installedUpdate` ephemeral and introducing `pulsecode.lastSeenVersion` (non-ephemeral) survives WebView rebuilds across NSIS upgrades without bespoke Rust migrations.
- UI controls must use existing `PulseCode` Tailwind semantic tokens (`bg-surface`, `text-content`, `border-edge`, `bg-accent`), `Modal` (`src/shared/ui/Modal.tsx`), and `AgentMarkdown` (`src/features/sessions/ui/AgentMarkdown.tsx`) for inline markdown formatting inside each bullet item.

## Approaches Considered

### Approach A — Version-Transition Tracking + Cumulative Range Comparison (`0.1.1+` Major/Minor Parser) inside `WhatsNewDialog` *(Picked)*
- **How it works:** Track `{ version, previousVersion? }` in `pulsecode.installedUpdate` (written by `updater.ts` before install) AND track `pulsecode.lastSeenVersion` across launches (`main.tsx` startup). When a newer app version boots, resolve `InstalledUpdate` with `{ version, previousVersion }`, seed `updateNotice` (sidebar card), and auto-open `WhatsNewDialog` once per upgrade. Parse `CHANGELOG.md` top-down through the first `## [0.1.1]`, aggregate all releases between `previousVersion` (exclusive) and `currentVersion` (inclusive) into **Major Changes** and **Minor Changes & Fixes**, and allow switching the `"Compare from"` baseline dropdown across `0.1.1+` entries.
- **Trade-offs:** Relies on `CHANGELOG.md` entries keeping standard `### Added` / `### Changed` / `### Fixed` headings (with clean fallback to raw markdown / remote release notes if uncategorized or unreleased). Handles multi-version jumps cleanly in one uncramped list.

### Approach B — Side-by-Side Two-Column Diff (`Previous` Left vs `Current` Right)
- **How it works:** Same startup tracking and `0.1.1+` slice, rendered as two parallel columns inside `WhatsNewDialog`.
- **Trade-offs:** `Modal` (`md` width ~560px) becomes visually cramped across 2 columns, and skipping multiple versions (`0.1.1 → 0.1.4`) forces awkward horizontal scrolling or omission of intermediate releases. Rejected.

### Approach C — Build-Time Git Commit Diff Generator
- **How it works:** Generate Major/Minor JSON at Vite build time using `git log tagA..tagB`.
- **Trade-offs:** Raw git commit logs are noisy for end users and break in shallow/untagged local `.exe` builds. Rejected.

## Architecture & Component Design

### 1. Version Transition Persistence (`src/app/model/updateNotice.ts`, `src/app/model/updater.ts`, `src/main.tsx`)
- Extend `InstalledUpdate`:
  ```ts
  export type InstalledUpdate = {
    version: string;
    previousVersion?: string;
    notes?: string;
  };
  ```
- Update `rememberInstalledUpdate(version, options?: { previousVersion?: string; notes?: string }, store?: UpdateNoticeStore)` (while keeping backward compatibility if a string `previousVersion` or no extra arg is passed, and preserving `UpdateNoticeStore` parameter signature cleanly for existing tests!).
  - Specifically, keep positional/overloaded compatibility for `rememberInstalledUpdate(version, store?)` OR `(version, metaOrStore?, store?)` so all existing calls in `updateNotice.test.ts` (`rememberInstalledUpdate("0.1.23", store)`) pass unchanged!
- In `src/app/model/updater.ts`, before `rememberInstalledUpdate` is called during `update.install()` / `update.downloadAndInstall()`, capture `currentSnapshot.currentVersion` and `update.body` (trimmed) and pass `{ previousVersion: currentSnapshot.currentVersion, notes: update.body ?? undefined }`.
- Add `reconcileAppVersionOnBoot(currentVersion: string, options?: { windowTransfer?: boolean; store?: UpdateNoticeStore; changelog?: string }): InstalledUpdate | null` in `updateNotice.ts`:
  - Reads and consumes any `pulsecode.installedUpdate` marker via `consumeInstalledUpdate(store)` (unless `windowTransfer` is true, in which case leave storage untouched and return `null`).
  - Reads `pulsecode.lastSeenVersion` from `store` (`localStorage`).
  - **Matched consumed marker (`Builder Check Call #1 — Fixed Bug`):** Only treat `consumed` as a verified install transition when `consumed.version === currentVersion`. If `consumed.version !== currentVersion` (e.g., Windows NSIS installer cancelled/failed at UAC and the user relaunched the older app), discard the stale `consumed` marker and ignore `consumed.notes` so the wrong release notes never open for the old binary.
  - **Upgrade vs Downgrade Classification (`Builder Check Call #2`):**
    - Determine whether transitioning `lastSeen → currentVersion` is a forward update (and NOT a rollback/downgrade) using PulseCode `CHANGELOG.md` `0.1.1+` order:
      - If both `lastSeen` and `currentVersion` appear in `releaseHistorySince("0.1.1")`: upgrade only when `currentIdx < prevIdx` (newer top-down position). Downgrades (`currentIdx > prevIdx`) update `lastSeenVersion = currentVersion` silently and suppress the auto-popup.
      - If `currentVersion` is not yet in `CHANGELOG.md` (unreleased/new build) while `lastSeen` is an older `0.1.1+` entry or `matchedConsumed` is true (or semver within `0.1.x` shows `currentVersion > lastSeen`): treat as an upgrade.
      - If `lastSeen` is legacy pre-`0.1.1` (e.g., `0.16.0` from old MonoCode) and `currentVersion` is in `0.1.1+`: treat as an upgrade (`0.16.0` → PulseCode `0.1.1+`).
    - Always persist `pulsecode.lastSeenVersion = currentVersion` whenever `currentVersion` is non-empty and not `"0.0.0"`.
    - Return `InstalledUpdate` (`{ version: currentVersion, previousVersion?, notes? }`) only when a verified forward upgrade occurred; return `null` on fresh install (`!lastSeen && !matchedConsumed`), same-version restart, aborted update, or downgrade.
- In `src/main.tsx`:
  - Include `readAppVersion()` in the parallel boot `Promise.all([...])` after `preferencesPrimed` has hydrated SQLite keys, then compute `installedUpdate = reconcileAppVersionOnBoot(appVersion, { windowTransfer })`.
  - Pass `installedUpdate` to `<App installedUpdate={installedUpdate} ... />`.

### 2. PulseCode `0.1.1+` Changelog Parser & Major/Minor Comparison (`src/app/model/releaseNotes.ts`)
Add structured changelog parsing while keeping all existing exported functions intact:
- **Slicing rule (`releaseHistorySince("0.1.1", changelog)`):**
  - Scan `## [version]` headings sequentially from the top of `changelog` (skipping `Unreleased`).
  - Parse each release's `version`, optional `date`, and `markdown` body.
  - Stop **immediately after** encountering the **first** release whose version equals `sinceVersion` (`"0.1.1"` by default). Because PulseCode's releases sit at the top (`0.1.3`, `0.1.2`, `0.1.1`) above legacy `0.16.0`..`0.1.0`, stopping at the first `0.1.1` guarantees clean PulseCode-only ordering with zero leakage from the duplicate bottom `0.1.1`–`0.1.3` headings.
- **Change classification (`parseReleaseSections(bodyMarkdown)`):**
  - Parse `### Heading` blocks and extract top-level markdown bullet items (preserving multi-line continuations / nested sub-bullets as part of each item).
  - Heading bucket rules (case-insensitive):
    - **Major (`major`):** `added`, `new`, `features`, `feature`, `highlights`, `breaking`, `breaking changes`, `major`
    - **Minor (`minor`):** `changed`, `fixed`, `fixes`, `improved`, `improvements`, `performance`, `security`, `deprecated`, `removed`, `minor` (and any other non-major `###` subsection)
  - Each extracted item records `{ version: string; date: string | null; section: string; kind: "major" | "minor"; markdown: string }`.
- **Version Comparison helper (`compareReleaseNotes({ currentVersion, previousVersion, changelog, minVersion = "0.1.1", fallbackNotes })`):**
  - Looks up `releases = releaseHistorySince(minVersion, changelog)` (ordered newest → oldest, matching `CHANGELOG.md`).
  - Resolves valid baseline choices (`availableBaselines`) = releases strictly older (later in the `0.1.1+` list) than `currentVersion`, plus `"pre-0.1.1"` / baseline label only if `previousVersion` isn't in `releases` (or `"0.1.1"` as earliest default).
  - Range selection:
    - Locate `currentIdx` (index of `currentVersion` in `releases`; if missing, e.g. unreleased local build, start at `0` or render `fallbackNotes` as current release entry).
    - Locate `prevIdx` (index of `previousVersion` in `releases`):
      - If found and `prevIdx > currentIdx`: included releases are `releases.slice(currentIdx, prevIdx)` (everything **after** `previousVersion` up to and including `currentVersion`).
      - If `previousVersion` is omitted, same as `currentVersion`, or `prevIdx <= currentIdx` (downgrade/invalid range guard): fall back safely to `[releases[currentIdx]]` (showing `currentVersion`'s own Major/Minor changes) rather than returning an empty/inverted slice, while keeping older `0.1.1+` baselines selectable in `"Compare from"`.
      - If `previousVersion` is before `0.1.1` (e.g. `0.1.0` or `0.16.0`): include `releases.slice(currentIdx)` through `0.1.1`.
  - Produces:
    - `currentVersion`, `previousVersion` (resolved/effective), `includedVersions: string[]`, `availablePreviousVersions: Array<{ version: string; date: string | null }>`
    - `majorItems: ChangelogChangeItem[]`
    - `minorItems: ChangelogChangeItem[]`
    - `unparsedFallbackMarkdown: string | null` (for legacy pre-`0.1.1` versions like `"0.1.25"` or custom remote `fallbackNotes` without `###` bullets).

### 3. Startup Auto-Open & Post-Update UX (`src/app/App.tsx`, `src/app/shell/UpdateRailCard.tsx`, `src/app/shell/WhatsNewDialog.tsx`)
- **Auto-open in `src/app/App.tsx`:**
  - Store `installedUpdate` state (`updateNotice`). Keep `whatsNewState` as `{ version: string; previousVersion?: string | null; notes?: string | null } | null`.
  - When `installedUpdate` is passed on initial boot (post-update launch):
    - Initialize `whatsNewState` directly to `{ version: installedUpdate.version, previousVersion: installedUpdate.previousVersion ?? null, notes: installedUpdate.notes ?? null }` so `WhatsNewDialog` opens immediately on first mount!
    - Also keep `updateNotice` populated in the sidebar/rail card (`Updated to X.Y.Z · What's new`) so if the user closes the modal quickly, they can re-open the same comparison (`onOpenWhatsNew(version, updateNotice?.previousVersion)`) before dismissing the card.
- **Comparison UI inside `WhatsNewDialog`:**
  - Header chrome via `Modal` (`size="md"`, `title="What's new"`, `description`): e.g. `PulseCode 0.1.4 · 11 Dec 2026`.
  - Top comparison bar inside modal body (sticky/pinned subtle bar or clean top card):
    - Comparison pill: `<GitCompare />` icon + `v0.1.2 → v0.1.4` (`whitespace-nowrap shrink-0`, `aria-label` describing the range) + release count status (`"Across 2 releases"`).
    - Right-aligned `"Compare from"` `<select>` (with visible label / `aria-label="Compare from previous version"`, styled with `focus-visible:ring-2 focus-visible:ring-accent`, only shown when at least one older `0.1.1+` baseline exists).
  - Body sections (rendered with `AgentMarkdown` per bullet item so bold titles/code spans render cleanly):
    1. **Major changes** (`<Sparkles />` icon + accessible count pill, e.g., `"Major changes (3)"`): lists all `major` items across the compared range; when multiple releases are in range, each item shows a compact `whitespace-nowrap shrink-0` version tag pill (`v0.1.4`).
    2. **Minor changes & fixes** (`<Wrench />` icon + accessible count pill): lists all `minor` items across the compared range with compact version pills.
    3. If a single pre-`0.1.1` version is passed (backward compatibility for tests/older lookups like `0.1.25`), render `AgentMarkdown` cleanly with `whats-new-md` and `article[aria-label="What's new in PulseCode ..."]` unchanged.
    4. If `currentVersion` isn't in `CHANGELOG.md` yet (e.g., future or dev build) and `fallbackNotes` exists, display those notes cleanly; otherwise display an honest empty-state summary noting only known releases in range.
  - Footer row: subtle hint showing changelog scope (`PulseCode changelog 0.1.1+`) + primary **"Got it"** button to dismiss cleanly (also closes on Escape / backdrop click via `Modal`).

## Left to the Builder (Minor Engineering Decisions)
- Exact CSS spacing, scroll-padding (`scroll-pb-4`), subtle border/tint tokens for the Major vs Minor cards, and whether the `"Compare from"` `<select>` uses PulseCode's native `<select>` styling or custom `Popover` menu (plain styled `<select>` is keyboard-accessible out of the box and avoids popover nesting complexities inside `Modal`).
- Exact formatting of bold prefixes inside `CHANGELOG.md` bullets when rendered via `AgentMarkdown`.
- Helper function naming and internal modular decomposition within `releaseNotes.ts`, `updateNotice.ts`, and `WhatsNewDialog.tsx`.
