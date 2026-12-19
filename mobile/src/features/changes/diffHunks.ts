import type { ChangedFile, DiffLine } from "@/features/workspace/types";

export type DiffHunkSection = {
  id: string;
  header: string;
  /** Chunk offset matching desktop `buildUnifiedFile` / `stageChunkText`. */
  pos?: number;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  promptSnippet: string;
};

const CONTEXT_RADIUS = 3;

function formatHunkHeader(lines: readonly DiffLine[]): string {
  const firstOld =
    lines.find((line) => line.oldNumber !== null)?.oldNumber ?? 1;
  const firstNew =
    lines.find((line) => line.newNumber !== null)?.newNumber ?? 1;
  const oldCount = lines.filter(
    (line) => line.kind === "context" || line.kind === "del",
  ).length;
  const newCount = lines.filter(
    (line) => line.kind === "context" || line.kind === "add",
  ).length;
  return `@@ -${firstOld},${oldCount} +${firstNew},${newCount} @@`;
}

function buildSnippet(
  relative: string,
  header: string,
  lines: readonly DiffLine[],
): string {
  const rendered = lines
    .slice(0, 40)
    .map((line) => {
      const prefix =
        line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
      return `${prefix}${line.text}`;
    })
    .join("\n");
  const suffix = lines.length > 40 ? "\n..." : "";
  return `Regarding \`${relative}\` (${header}):\n\`\`\`diff\n${header}\n${rendered}${suffix}\n\`\`\`\n\n`;
}

function finalizeSection(
  index: number,
  relative: string,
  header: string,
  pos: number | undefined,
  lines: DiffLine[],
): DiffHunkSection {
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.kind === "add") additions += 1;
    else if (line.kind === "del") deletions += 1;
  }
  return {
    id: `hunk-${index}-${pos ?? "none"}`,
    header,
    pos,
    additions,
    deletions,
    lines,
    promptSnippet: buildSnippet(relative, header, lines),
  };
}

/**
 * Splits a file's unified lines into reviewable hunk sections while preserving
 * each chunk's `pos` anchor for desktop `stageHunk`/`unstageHunk`/`discardHunk`.
 */
export function buildDiffHunks(
  relative: string,
  lines: readonly DiffLine[],
): DiffHunkSection[] {
  if (lines.length === 0) return [];

  if (lines.some((line) => line.kind === "hunk")) {
    const sections: DiffHunkSection[] = [];
    let currentHeader = "@@";
    let currentPos: number | undefined;
    let bucket: DiffLine[] = [];
    const flush = () => {
      if (bucket.length === 0) return;
      const header =
        currentHeader === "@@" ? formatHunkHeader(bucket) : currentHeader;
      sections.push(
        finalizeSection(sections.length, relative, header, currentPos, bucket),
      );
      bucket = [];
      currentPos = undefined;
    };
    for (const line of lines) {
      if (line.kind === "hunk") {
        flush();
        currentHeader = line.text || "@@";
        currentPos = line.pos;
        continue;
      }
      if (currentPos === undefined && line.pos !== undefined) {
        currentPos = line.pos;
      }
      bucket.push(line);
    }
    flush();
    return sections;
  }

  // `buildUnifiedFile` emits flat context/add/del lines with `pos` on changed rows.
  const keep = new Array<boolean>(lines.length).fill(false);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].kind === "context") continue;
    const from = Math.max(0, i - CONTEXT_RADIUS);
    const to = Math.min(lines.length - 1, i + CONTEXT_RADIUS);
    for (let j = from; j <= to; j += 1) keep[j] = true;
  }

  const sections: DiffHunkSection[] = [];
  let cursor = 0;
  while (cursor < lines.length) {
    if (!keep[cursor]) {
      cursor += 1;
      continue;
    }
    const start = cursor;
    let pos: number | undefined;
    while (cursor < lines.length && keep[cursor]) {
      if (pos === undefined && lines[cursor].pos !== undefined) {
        pos = lines[cursor].pos;
      }
      cursor += 1;
    }
    const slice = lines.slice(start, cursor);
    const header = formatHunkHeader(slice);
    sections.push(
      finalizeSection(sections.length, relative, header, pos, slice),
    );
  }

  return sections;
}

export function diffSideLines(
  file: ChangedFile | undefined,
  side: "unstaged" | "staged",
): { lines: DiffLine[]; palette?: string[] } {
  if (!file) return { lines: [] };
  if (side === "staged" && file.staged && file.unstaged && file.stagedLines) {
    return { lines: file.stagedLines, palette: file.stagedPalette };
  }
  return { lines: file.lines, palette: file.palette };
}
