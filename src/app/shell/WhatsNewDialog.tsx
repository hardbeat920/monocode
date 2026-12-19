import { useEffect, useId, useMemo, useState } from "react";
import {
  DEFAULT_CHANGELOG_FLOOR,
  compareReleaseNotes,
  formatReleaseDate,
  presentReleaseNotes,
  releaseHistorySince,
  releaseNotesTitle,
  sanitizeReleaseNoteMarkdown,
  type ChangelogChangeItem,
} from "../model/releaseNotes";
import { AgentMarkdown } from "../../features/sessions/ui/AgentMarkdown";
import { Modal } from "../../shared/ui/Modal";
import { GitCompare, Sparkles, Wrench } from "../../shared/ui/icons";

type Props = {
  version: string;
  previousVersion?: string | null;
  notes?: string | null;
  onClose: () => void;
};

type BodyProps = {
  version: string;
  previousVersion?: string | null;
  notes?: string | null;
  changelog?: string;
};

function ChangeGroup({
  heading,
  icon,
  items,
  showVersionBadges,
  accent,
}: {
  heading: string;
  icon: "major" | "minor";
  items: ChangelogChangeItem[];
  showVersionBadges: boolean;
  accent?: boolean;
}) {
  if (items.length === 0) return null;

  return (
    <section aria-label={heading} className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <h3 className="flex min-w-0 items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-content/75">
          <span
            className={`grid size-5 shrink-0 place-items-center rounded-md ${
              accent
                ? "bg-accent/15 text-accent ring-1 ring-inset ring-accent/25"
                : "bg-content/10 text-content/65"
            }`}
            aria-hidden="true"
          >
            {icon === "major" ? (
              <Sparkles className="size-3" />
            ) : (
              <Wrench className="size-3" />
            )}
          </span>
          <span className="truncate">{heading}</span>
        </h3>
        <span
          className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums whitespace-nowrap ${
            accent
              ? "bg-accent/15 text-accent"
              : "bg-content/10 text-content/70"
          }`}
          aria-label={`${items.length} ${heading.toLowerCase()}`}
        >
          {items.length}
        </span>
      </div>
      <ul className="flex flex-col gap-2">
        {items.map((item, idx) => (
          <li
            key={`${item.version}-${item.section}-${idx}`}
            className={`flex items-start gap-3 rounded-xl border px-3.5 py-3 transition-colors duration-150 ${
              accent
                ? "border-accent/20 bg-accent/[0.045] hover:border-accent/35 hover:bg-accent/[0.07]"
                : "border-content/10 bg-content/[0.025] hover:border-content/18 hover:bg-content/[0.045]"
            }`}
          >
            <span
              className={`mt-2 size-1.5 shrink-0 rounded-full ${
                accent ? "bg-accent" : "bg-content/40"
              }`}
              aria-hidden="true"
            />
            <div className="min-w-0 max-w-prose flex-1">
              <AgentMarkdown
                className="whats-new-md text-[13px] leading-[1.6]"
                text={sanitizeReleaseNoteMarkdown(item.markdown)}
                streaming={false}
                disableFileChips
              />
            </div>
            {showVersionBadges ? (
              <span className="mt-0.5 inline-flex shrink-0 items-center rounded-md border border-content/12 bg-background-base px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-content/70 whitespace-nowrap">
                v{item.version}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WhatsNewBody({
  version,
  previousVersion,
  notes,
  changelog,
}: BodyProps) {
  const selectId = useId();
  const normalizedVersion = version.trim().replace(/^v(?=\d)/i, "");
  const title = releaseNotesTitle(version);

  const history = useMemo(
    () => releaseHistorySince(DEFAULT_CHANGELOG_FLOOR, changelog),
    [changelog],
  );
  const inPulseHistory = history.some(
    (entry) => entry.version === normalizedVersion,
  );
  const legacyNotes = useMemo(
    () =>
      !inPulseHistory && !notes?.trim()
        ? presentReleaseNotes(version, changelog)
        : null,
    [inPulseHistory, notes, version, changelog],
  );

  const initialComparison = useMemo(
    () =>
      compareReleaseNotes({
        currentVersion: version,
        previousVersion,
        changelog,
        fallbackNotes: notes,
      }),
    [version, previousVersion, changelog, notes],
  );

  const defaultBaseline = useMemo(() => {
    const explicit = previousVersion?.trim().replace(/^v(?=\d)/i, "");
    if (explicit && explicit !== normalizedVersion) return explicit;
    return initialComparison.availableBaselines[0]?.version ?? "";
  }, [previousVersion, normalizedVersion, initialComparison.availableBaselines]);

  const [compareFrom, setCompareFrom] = useState<string>(defaultBaseline);

  useEffect(() => {
    setCompareFrom(defaultBaseline);
  }, [defaultBaseline]);

  const comparison = useMemo(
    () =>
      compareReleaseNotes({
        currentVersion: version,
        previousVersion: compareFrom || null,
        changelog,
        fallbackNotes: notes,
      }),
    [version, compareFrom, changelog, notes],
  );

  if (legacyNotes) {
    return (
      <article aria-label={title} className="px-5 py-4 scroll-pb-4">
        <AgentMarkdown
          className="whats-new-md"
          text={sanitizeReleaseNoteMarkdown(legacyNotes.markdown)}
          streaming={false}
          disableFileChips
        />
      </article>
    );
  }

  const hasStructuredItems =
    comparison.majorItems.length > 0 || comparison.minorItems.length > 0;
  const showVersionBadges = comparison.includedVersions.length > 1;
  const customBaselineMissing =
    Boolean(compareFrom) &&
    !comparison.availableBaselines.some((b) => b.version === compareFrom);
  const sanitizedFallback = comparison.unparsedFallbackMarkdown
    ? sanitizeReleaseNoteMarkdown(comparison.unparsedFallbackMarkdown)
    : null;

  return (
    <article
      aria-label={title}
      className="flex flex-col gap-5 px-5 py-4 scroll-pb-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-content/12 bg-content/[0.04] px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent ring-1 ring-inset ring-accent/25"
            aria-hidden="true"
          >
            <GitCompare className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {comparison.previousVersion ? (
                <>
                  <span
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-content/14 bg-background-base px-2 py-0.5 font-mono text-[12px] font-medium tabular-nums text-content whitespace-nowrap"
                    aria-label={`Comparing changes from version ${comparison.previousVersion} to ${comparison.currentVersion}`}
                  >
                    <span>v{comparison.previousVersion}</span>
                    <span className="text-content/40" aria-hidden>
                      →
                    </span>
                    <span className="font-semibold text-accent">
                      v{comparison.currentVersion}
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center rounded-full bg-accent/12 px-2 py-0.5 text-[11px] font-medium tabular-nums text-accent whitespace-nowrap">
                    Across {comparison.includedVersions.length}{" "}
                    {comparison.includedVersions.length === 1
                      ? "release"
                      : "releases"}
                  </span>
                </>
              ) : (
                <span className="inline-flex shrink-0 items-center rounded-md border border-content/14 bg-background-base px-2 py-0.5 font-mono text-[12px] font-semibold tabular-nums text-content whitespace-nowrap">
                  v{comparison.currentVersion}
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] text-content/55">
              {comparison.previousVersion
                ? "Highlights added since your previous installed version"
                : "Highlights included in this release"}
            </p>
          </div>
        </div>

        {comparison.availableBaselines.length > 0 || customBaselineMissing ? (
          <div className="flex shrink-0 items-center gap-2">
            <label
              htmlFor={selectId}
              className="text-[11px] font-medium text-content/60 whitespace-nowrap"
            >
              Compare from
            </label>
            <select
              id={selectId}
              aria-label="Compare from previous version"
              value={compareFrom}
              onChange={(event) => setCompareFrom(event.target.value)}
              className="h-8 rounded-lg border border-content/16 bg-background-base px-2.5 text-[12px] font-medium text-content transition-colors hover:border-content/28 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <option value="">Only v{comparison.currentVersion}</option>
              {customBaselineMissing ? (
                <option value={compareFrom}>
                  v{compareFrom} (prior install)
                </option>
              ) : null}
              {comparison.availableBaselines.map((baseline) => (
                <option key={baseline.version} value={baseline.version}>
                  v{baseline.version}
                  {baseline.date
                    ? ` (${formatReleaseDate(baseline.date)})`
                    : ""}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      {hasStructuredItems ? (
        <div className="flex flex-col gap-5">
          <ChangeGroup
            heading="Major changes"
            icon="major"
            items={comparison.majorItems}
            showVersionBadges={showVersionBadges}
            accent
          />
          <ChangeGroup
            heading="Minor changes & fixes"
            icon="minor"
            items={comparison.minorItems}
            showVersionBadges={showVersionBadges}
          />
        </div>
      ) : null}

      {sanitizedFallback ? (
        <div className="rounded-xl border border-content/10 bg-content/[0.025] px-4 py-3">
          <AgentMarkdown
            className="whats-new-md"
            text={sanitizedFallback}
            streaming={false}
            disableFileChips
          />
        </div>
      ) : !hasStructuredItems ? (
        <p className="text-[13px] text-content/65">
          Release notes for this version are not available in this build.
        </p>
      ) : null}
    </article>
  );
}

export function WhatsNewDialog({
  version,
  previousVersion,
  notes,
  onClose,
}: Props) {
  const releaseInfo = presentReleaseNotes(version);
  const date = releaseInfo?.date ? formatReleaseDate(releaseInfo.date) : null;

  return (
    <Modal
      onClose={onClose}
      title="What's new"
      description={`PulseCode ${version}${date ? ` · ${date}` : ""}`}
      size="md"
      solidSurface
      className="h-[min(78vh,700px)] border-content/14"
    >
      <div className="flex min-h-full flex-col justify-between">
        <WhatsNewBody
          version={version}
          previousVersion={previousVersion}
          notes={notes}
        />
        <footer className="sticky bottom-0 z-[1] flex items-center justify-between gap-3 border-t border-content/10 bg-background-base px-5 py-3.5">
          <span className="text-[11px] text-content/55">
            PulseCode changelog 0.1.1+
          </span>
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-lg bg-accent px-4 text-[12px] font-medium text-white shadow-sm transition hover:opacity-90 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background-base"
          >
            Got it
          </button>
        </footer>
      </div>
    </Modal>
  );
}
