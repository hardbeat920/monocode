import bundledChangelog from "../../../CHANGELOG.md?raw";

export type ReleaseNotesTabSource = {
  version: string;
};

export type ReleaseNotesDocument = {
  source: ReleaseNotesTabSource;
  markdown: string;
};

export function releaseNotesTitle(version: string): string {
  return `What's new in PulseCode ${version}`;
}

export function releaseNotesForVersion(
  version: string,
  changelog: string = bundledChangelog,
): ReleaseNotesDocument | null {
  const normalized = version.trim();
  if (!normalized || normalized === "Unreleased") return null;

  const escapedVersion = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = new RegExp(
    `^## \\[${escapedVersion}\\](?: - \\d{4}-\\d{2}-\\d{2})?\\r?$`,
    "gm",
  );
  const match = heading.exec(changelog);
  if (!match) return null;

  const nextHeading = /^## /gm;
  nextHeading.lastIndex = match.index + match[0].length;
  const next = nextHeading.exec(changelog);
  const markdown = changelog.slice(match.index, next?.index).trimEnd();

  return {
    source: { version: normalized },
    markdown,
  };
}

export function releaseNotesMarkdown(
  source: ReleaseNotesTabSource,
  changelog: string = bundledChangelog,
): string | null {
  return releaseNotesForVersion(source.version, changelog)?.markdown ?? null;
}

export type ReleaseNotesPresentation = {
  version: string;
  date: string | null;
  markdown: string;
};

/** Changelog body for the What's new modal: version heading lives in the chrome. */
export function presentReleaseNotes(
  version: string,
  changelog: string = bundledChangelog,
): ReleaseNotesPresentation | null {
  const release = releaseNotesForVersion(version, changelog);
  if (!release) return null;

  const escapedVersion = release.source.version.replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&",
  );
  const heading = new RegExp(
    `^## \\[${escapedVersion}\\](?: - (\\d{4}-\\d{2}-\\d{2}))?\\r?\\n*`,
  );
  const match = heading.exec(release.markdown);

  return {
    version: release.source.version,
    date: match?.[1] ?? null,
    markdown: match
      ? release.markdown.slice(match[0].length).trimStart()
      : release.markdown,
  };
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function formatReleaseDate(iso: string): string {
  // Accept a bare changelog date and RFC 3339 timestamps (`2026-12-11T14:00:00Z`).
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(
    iso,
  );
  if (!match) return iso;
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return iso;
  return `${Number(match[3])} ${month} ${match[1]}`;
}

export const DEFAULT_CHANGELOG_FLOOR = "0.1.1";

export type ReleaseHistoryEntry = {
  version: string;
  date: string | null;
  markdown: string;
};

export type ChangelogChangeKind = "major" | "minor";

export type ChangelogChangeItem = {
  version: string;
  date: string | null;
  section: string;
  kind: ChangelogChangeKind;
  markdown: string;
};

export type ReleaseComparison = {
  currentVersion: string;
  previousVersion: string | null;
  date: string | null;
  includedVersions: string[];
  availableBaselines: Array<{ version: string; date: string | null }>;
  majorItems: ChangelogChangeItem[];
  minorItems: ChangelogChangeItem[];
  unparsedFallbackMarkdown: string | null;
};

export type VersionTransitionKind = "upgrade" | "same" | "downgrade" | "unknown";

const MAJOR_SECTIONS = new Set([
  "added",
  "new",
  "feature",
  "features",
  "highlight",
  "highlights",
  "major",
  "major changes",
  "breaking",
  "breaking changes",
]);

function normalizeVersion(value: string): string {
  return value.trim().replace(/^v(?=\d)/i, "");
}

function compareDottedVersions(a: string, b: string): number | null {
  if (!/^\d+(?:\.\d+)+$/.test(a) || !/^\d+(?:\.\d+)+$/.test(b)) {
    return null;
  }
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Slices releases top-down from `CHANGELOG.md` stopping immediately after the first
 * heading matching `sinceVersion` (default `0.1.1`) so legacy pre-0.1.1 history and
 * older duplicate version blocks at the bottom of the file never leak in.
 */
export function releaseHistorySince(
  sinceVersion: string = DEFAULT_CHANGELOG_FLOOR,
  changelog: string = bundledChangelog,
): ReleaseHistoryEntry[] {
  const floor = normalizeVersion(sinceVersion);
  const headingRe = /^## \[([^\]\r\n]+)\](?: - (\d{4}-\d{2}-\d{2}))?\r?$/gm;
  const headings: Array<{
    version: string;
    date: string | null;
    index: number;
    bodyStart: number;
  }> = [];

  for (const match of changelog.matchAll(headingRe)) {
    const version = normalizeVersion(match[1] ?? "");
    if (!version || version.toLowerCase() === "unreleased") continue;
    headings.push({
      version,
      date: match[2] ?? null,
      index: match.index ?? 0,
      bodyStart: (match.index ?? 0) + match[0].length,
    });
  }

  const entries: ReleaseHistoryEntry[] = [];
  const seen = new Set<string>();
  const nextAnyHeadingRe = /^## /gm;

  for (const heading of headings) {
    if (seen.has(heading.version)) continue;
    seen.add(heading.version);

    nextAnyHeadingRe.lastIndex = heading.bodyStart;
    const nextHeading = nextAnyHeadingRe.exec(changelog);
    const markdown = changelog
      .slice(heading.bodyStart, nextHeading?.index)
      .trim();

    entries.push({
      version: heading.version,
      date: heading.date,
      markdown,
    });

    if (floor && heading.version === floor) {
      break;
    }
  }

  return entries;
}

export function classifyChangelogSection(section: string): ChangelogChangeKind {
  return MAJOR_SECTIONS.has(section.trim().toLowerCase()) ? "major" : "minor";
}

export function parseReleaseSections(
  entry: Pick<ReleaseHistoryEntry, "version" | "date" | "markdown">,
): ChangelogChangeItem[] {
  const items: ChangelogChangeItem[] = [];
  const lines = entry.markdown.split(/\r?\n/);
  let currentSection = "Changes";
  let bulletLines: string[] = [];

  const flushBullet = () => {
    const text = bulletLines.join("\n").trim();
    bulletLines = [];
    if (!text) return;
    items.push({
      version: entry.version,
      date: entry.date,
      section: currentSection,
      kind: classifyChangelogSection(currentSection),
      markdown: text,
    });
  };

  for (const line of lines) {
    const headingMatch = /^###\s+(.+?)\s*$/.exec(line);
    if (headingMatch) {
      flushBullet();
      currentSection = headingMatch[1]!.trim();
      continue;
    }

    const bulletMatch = /^[-*]\s+(.*)$/.exec(line);
    if (bulletMatch) {
      flushBullet();
      bulletLines.push(bulletMatch[1] ?? "");
      continue;
    }

    if (bulletLines.length > 0) {
      if (line.trim() === "") {
        bulletLines.push("");
      } else {
        bulletLines.push(line);
      }
    }
  }

  flushBullet();
  return items;
}

export function classifyVersionTransition(
  previousVersion: string | null | undefined,
  currentVersion: string,
  changelog: string = bundledChangelog,
): VersionTransitionKind {
  const prev = previousVersion ? normalizeVersion(previousVersion) : "";
  const curr = normalizeVersion(currentVersion);
  if (!prev || !curr) return "unknown";
  if (prev === curr) return "same";

  const releases = releaseHistorySince(DEFAULT_CHANGELOG_FLOOR, changelog);
  const currIdx = releases.findIndex((entry) => entry.version === curr);
  const prevIdx = releases.findIndex((entry) => entry.version === prev);

  if (currIdx !== -1 && prevIdx !== -1) {
    return currIdx < prevIdx ? "upgrade" : "downgrade";
  }

  if (currIdx !== -1 && prevIdx === -1) {
    if (releaseNotesForVersion(prev, changelog)) {
      return "upgrade";
    }
    const cmp = compareDottedVersions(curr, prev);
    if (cmp !== null) return cmp > 0 ? "upgrade" : "downgrade";
    return "unknown";
  }

  if (currIdx === -1 && prevIdx !== -1) {
    const cmp = compareDottedVersions(curr, prev);
    if (cmp !== null) return cmp > 0 ? "upgrade" : "downgrade";
    return "unknown";
  }

  const cmp = compareDottedVersions(curr, prev);
  if (cmp === null) return "unknown";
  if (cmp === 0) return "same";
  return cmp > 0 ? "upgrade" : "downgrade";
}

const INTERNAL_PATH_EXT_RE =
  /\.(?:[mc]?[jt]sx?|rs|py|json|toml|ya?ml|mjs|cjs|sh|bat|ps1|md|sig|exe|lock|css|html|gradle|cfg|conf)$/i;

const INTERNAL_BASENAME_RE =
  /^(?:AGENTS|CHANGELOG|README|Cargo|package|tauri\.conf)(?:[\w.-]*)?$/i;

/**
 * Strips internal repository file paths and developer filenames from release
 * notes so user-facing changelogs never leak internal structure or render file chips.
 */
export function sanitizeReleaseNoteMarkdown(markdown: string): string {
  return markdown
    .replace(/`([^`\r\n]+)`/g, (match, rawInner: string) => {
      const inner = rawInner.trim();
      if (/^https?:\/\//i.test(inner)) return match;
      if (/^v?\d+(?:\.\d+)+\+?$/i.test(inner)) return match;
      if (
        (inner.includes("/") && !inner.includes(" ") && !inner.startsWith("/")) ||
        inner.startsWith(".") ||
        INTERNAL_PATH_EXT_RE.test(inner) ||
        INTERNAL_BASENAME_RE.test(inner)
      ) {
        return "";
      }
      return match;
    })
    .replace(
      /(?<![\w:/.-])(?:\.githooks|\.github|\.agents|\.pulsecode|src-tauri|website|scripts|crates|mobile)\/[\w./*-]+/gi,
      "",
    )
    .replace(
      /(?<![\w./-])(?:AGENTS\.md|CHANGELOG\.md|latest\.json|package-lock\.json|[\w-]+\.(?:mjs|tsx|jsx|rs|yml|yaml|gradle|sig))(?![\w./])/gi,
      "",
    )
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\(\s*\)/g, "")
    .trim();
}

export function compareReleaseNotes({
  currentVersion,
  previousVersion,
  changelog = bundledChangelog,
  minVersion = DEFAULT_CHANGELOG_FLOOR,
  fallbackNotes,
}: {
  currentVersion: string;
  previousVersion?: string | null;
  changelog?: string;
  minVersion?: string;
  fallbackNotes?: string | null;
}): ReleaseComparison {
  const curr = normalizeVersion(currentVersion);
  const prev = previousVersion ? normalizeVersion(previousVersion) : null;
  const releases = releaseHistorySince(minVersion, changelog);
  const currIdx = releases.findIndex((entry) => entry.version === curr);
  const prevIdx = prev ? releases.findIndex((entry) => entry.version === prev) : -1;
  const trimmedFallback = fallbackNotes?.trim() || null;

  if (currIdx === -1) {
    const legacy = presentReleaseNotes(curr, changelog);
    const availableBaselines = releases.map(({ version, date }) => ({
      version,
      date,
    }));

    if (legacy && (!prev || !releases.some((r) => r.version === prev))) {
      return {
        currentVersion: curr,
        previousVersion: null,
        date: legacy.date,
        includedVersions: [curr],
        availableBaselines: [],
        majorItems: [],
        minorItems: [],
        unparsedFallbackMarkdown: legacy.markdown,
      };
    }

    const intermediateReleases =
      prev && prevIdx > 0 ? releases.slice(0, prevIdx) : [];
    const fallbackItems = trimmedFallback
      ? parseReleaseSections({
          version: curr,
          date: null,
          markdown: trimmedFallback,
        })
      : [];
    const intermediateItems = intermediateReleases.flatMap(parseReleaseSections);
    const combinedItems = [...fallbackItems, ...intermediateItems];
    const majorItems = combinedItems.filter((item) => item.kind === "major");
    const minorItems = combinedItems.filter((item) => item.kind === "minor");

    return {
      currentVersion: curr,
      previousVersion: prev && prev !== curr ? prev : null,
      date: null,
      includedVersions: [
        curr,
        ...intermediateReleases.map((entry) => entry.version),
      ],
      availableBaselines,
      majorItems,
      minorItems,
      unparsedFallbackMarkdown:
        fallbackItems.length === 0 ? trimmedFallback : null,
    };
  }

  const currentEntry = releases[currIdx]!;
  const availableBaselines = releases
    .slice(currIdx + 1)
    .map(({ version, date }) => ({ version, date }));

  let includedEntries: ReleaseHistoryEntry[];
  let effectivePreviousVersion: string | null = null;

  if (prev && prevIdx > currIdx) {
    includedEntries = releases.slice(currIdx, prevIdx);
    effectivePreviousVersion = prev;
  } else if (prev && prevIdx === -1 && prev !== curr) {
    includedEntries = releases.slice(currIdx);
    effectivePreviousVersion = prev;
  } else {
    includedEntries = [currentEntry];
  }

  const items = includedEntries.flatMap(parseReleaseSections);
  const majorItems = items.filter((item) => item.kind === "major");
  const minorItems = items.filter((item) => item.kind === "minor");
  const unparsedFallbackMarkdown =
    includedEntries.length === 1 &&
    majorItems.length === 0 &&
    minorItems.length === 0
      ? currentEntry.markdown || trimmedFallback
      : null;

  return {
    currentVersion: curr,
    previousVersion: effectivePreviousVersion,
    date: currentEntry.date,
    includedVersions: includedEntries.map((entry) => entry.version),
    availableBaselines,
    majorItems,
    minorItems,
    unparsedFallbackMarkdown,
  };
}
