import { describe, expect, it } from "vitest";
import {
  classifyVersionTransition,
  compareReleaseNotes,
  formatReleaseDate,
  presentReleaseNotes,
  releaseHistorySince,
  releaseNotesForVersion,
  releaseNotesMarkdown,
  releaseNotesTitle,
  sanitizeReleaseNoteMarkdown,
} from "./releaseNotes";

const fixture = `# Changelog

## [Unreleased]

### Added
- Future work.

## [0.1.3] - 2026-09-01

### Fixed
- Newer fix.

## [0.1.2] - 2026-08-31

### Added
- Requested feature.

## [0.1.1]

### Fixed
- Older fix.
`;

describe("releaseNotesForVersion", () => {
  it("extracts only the requested release", () => {
    const release = releaseNotesForVersion("0.1.2", fixture);

    expect(release?.source).toEqual({ version: "0.1.2" });
    expect(releaseNotesTitle(release!.source.version)).toBe(
      "What's new in PulseCode 0.1.2",
    );
    expect(release?.markdown).toContain("## [0.1.2]");
    expect(release?.markdown).not.toContain("## [0.1.3]");
    expect(release?.markdown).not.toContain("## [0.1.1]");
  });

  it.each(["", "   ", "Unreleased", "9.9.9"])(
    "returns null for unavailable version %j",
    (version) => {
      expect(releaseNotesForVersion(version, fixture)).toBeNull();
    },
  );

  it("requires the heading to occupy the complete line", () => {
    const malformed = `## Prefix [0.1.2]\nNo.\n\n## [0.1.2] soon\nStill no.`;
    expect(releaseNotesForVersion("0.1.2", malformed)).toBeNull();
  });

  it.each(["## [0.1.2]\n\nUndated.", "## [0.1.2] - 2026-08-31\n\nDated."])(
    "accepts supported heading %j",
    (changelog) => {
      expect(releaseNotesForVersion("0.1.2", changelog)?.markdown).toBe(
        changelog,
      );
    },
  );

  it("extracts the final release through the end of the changelog", () => {
    const release = releaseNotesForVersion("0.1.1", fixture);
    expect(release?.markdown).toContain("Older fix.");
  });

  it("escapes the requested version before matching", () => {
    expect(
      releaseNotesForVersion("0.1.2+test", "## [0.1.2+test]\n\nExact."),
    ).toEqual({
      source: { version: "0.1.2+test" },
      markdown: "## [0.1.2+test]\n\nExact.",
    });
  });
});

describe("releaseNotesMarkdown", () => {
  it("resolves a stored source against the bundled changelog shape", () => {
    const release = releaseNotesForVersion("0.1.2", fixture);
    expect(releaseNotesMarkdown(release!.source, fixture)).toBe(
      release?.markdown,
    );
  });
});

describe("presentReleaseNotes", () => {
  it("drops the version heading and keeps the dated body", () => {
    expect(presentReleaseNotes("0.1.2", fixture)).toEqual({
      version: "0.1.2",
      date: "2026-08-31",
      markdown: "### Added\n- Requested feature.",
    });
  });

  it("keeps undated releases without a date", () => {
    expect(presentReleaseNotes("0.1.1", fixture)).toEqual({
      version: "0.1.1",
      date: null,
      markdown: "### Fixed\n- Older fix.",
    });
  });

  it("returns null when the version is missing", () => {
    expect(presentReleaseNotes("9.9.9", fixture)).toBeNull();
  });
});

describe("formatReleaseDate", () => {
  it("formats a changelog ISO date", () => {
    expect(formatReleaseDate("2026-09-01")).toBe("1 Sep 2026");
  });

  it("formats RFC 3339 timestamps from the update feed", () => {
    expect(formatReleaseDate("2026-12-11T14:00:00Z")).toBe("11 Dec 2026");
    expect(formatReleaseDate("2026-12-11T14:00:00.500+01:00")).toBe(
      "11 Dec 2026",
    );
  });

  it.each(["soon", "2026-13-01", "2026-09-1"])(
    "leaves invalid date %j alone",
    (value) => {
      expect(formatReleaseDate(value)).toBe(value);
    },
  );
});

const pulseCodeFixture = [
  "# Changelog",
  "",
  "## [Unreleased]",
  "",
  "## [0.1.3] - 2026-12-11",
  "### Added",
  "- In-app background auto-updater with QR pairing",
  "### Fixed",
  "- Stop duplicate toast on relaunch",
  "",
  "## [0.1.2] - 2026-12-10",
  "### Added",
  "- Pulse starburst brand identity",
  "### Changed",
  "- Tightened header padding",
  "",
  "## [0.1.1] - 2026-12-09",
  "### Added",
  "- Initial PulseCode desktop release",
  "",
  "## [0.16.0] - 2026-10-19",
  "### Added",
  "- Legacy pre-0.1.1 upstream release",
  "",
  "## [0.1.2] - 2026-08-31",
  "### Added",
  "- Old duplicate bottom entry that must not leak",
].join("\n");

describe("releaseHistorySince", () => {
  it("slices top-down and stops immediately at the first 0.1.1 entry", () => {
    const history = releaseHistorySince("0.1.1", pulseCodeFixture);
    expect(history.map((entry) => entry.version)).toEqual([
      "0.1.3",
      "0.1.2",
      "0.1.1",
    ]);
    expect(history.some((entry) => entry.markdown.includes("must not leak"))).toBe(
      false,
    );
  });

  it("includes 0.1.1+ PulseCode entries from bundled CHANGELOG.md without 0.16.0", () => {
    const history = releaseHistorySince("0.1.1");
    expect(history.length).toBeGreaterThanOrEqual(3);
    expect(history[history.length - 1]?.version).toBe("0.1.1");
    expect(history.some((entry) => entry.version === "0.16.0")).toBe(false);
  });
});

describe("classifyVersionTransition", () => {
  it("classifies upgrades and downgrades using changelog order above 0.16.0", () => {
    expect(classifyVersionTransition("0.1.1", "0.1.3", pulseCodeFixture)).toBe(
      "upgrade",
    );
    expect(classifyVersionTransition("0.1.3", "0.1.2", pulseCodeFixture)).toBe(
      "downgrade",
    );
    expect(classifyVersionTransition("0.16.0", "0.1.1", pulseCodeFixture)).toBe(
      "upgrade",
    );
    expect(classifyVersionTransition("0.1.3", "0.1.4", pulseCodeFixture)).toBe(
      "upgrade",
    );
    expect(classifyVersionTransition("0.1.2", "0.1.2", pulseCodeFixture)).toBe(
      "same",
    );
  });
});

describe("compareReleaseNotes", () => {
  it("aggregates Major and Minor changes strictly after previousVersion up to currentVersion", () => {
    const comparison = compareReleaseNotes({
      currentVersion: "0.1.3",
      previousVersion: "0.1.1",
      changelog: pulseCodeFixture,
    });

    expect(comparison.includedVersions).toEqual(["0.1.3", "0.1.2"]);
    expect(comparison.previousVersion).toBe("0.1.1");
    expect(comparison.availableBaselines.map((b) => b.version)).toEqual([
      "0.1.2",
      "0.1.1",
    ]);
    expect(comparison.majorItems.map((i) => `${i.version}:${i.markdown}`)).toEqual([
      "0.1.3:In-app background auto-updater with QR pairing",
      "0.1.2:Pulse starburst brand identity",
    ]);
    expect(comparison.minorItems.map((i) => `${i.version}:${i.markdown}`)).toEqual([
      "0.1.3:Stop duplicate toast on relaunch",
      "0.1.2:Tightened header padding",
    ]);
  });

  it("safely falls back to the current release when previousVersion is invalid or newer", () => {
    const comparison = compareReleaseNotes({
      currentVersion: "0.1.2",
      previousVersion: "0.1.3",
      changelog: pulseCodeFixture,
    });

    expect(comparison.includedVersions).toEqual(["0.1.2"]);
    expect(comparison.previousVersion).toBeNull();
    expect(comparison.majorItems.map((i) => i.markdown)).toEqual([
      "Pulse starburst brand identity",
    ]);
  });

  it("bundled PulseCode 0.1.1+ changelog entries contain no internal repo filenames", () => {
    const history = releaseHistorySince("0.1.1");
    for (const entry of history) {
      expect(entry.markdown).not.toMatch(
        /(?:\.githooks|\.github|\.agents|scripts\/|website\/|AGENTS\.md|latest\.json|\.exe\.sig)/i,
      );
    }
  });
});

describe("sanitizeReleaseNoteMarkdown", () => {
  it("strips internal repository paths and filenames while preserving URLs and versions", () => {
    const raw =
      "`scripts/bump-version.mjs` syncs `website/package.json` and `.githooks/pre-push` for `v0.1.6` via https://pulsecode-one.vercel.app and `0.1.1+`.";
    const clean = sanitizeReleaseNoteMarkdown(raw);
    expect(clean).not.toContain("bump-version.mjs");
    expect(clean).not.toContain("website/package.json");
    expect(clean).not.toContain(".githooks/pre-push");
    expect(clean).toContain("v0.1.6");
    expect(clean).toContain("https://pulsecode-one.vercel.app");
    expect(clean).toContain("0.1.1+");
  });

  it("keeps inline API routes instead of treating every slash as a file path", () => {
    const raw = "Call `GET /api/latest` or `/api/download` for the feed.";
    expect(sanitizeReleaseNoteMarkdown(raw)).toBe(raw);
  });
});
