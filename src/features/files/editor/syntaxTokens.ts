import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { highlightCode } from "@lezer/highlight";
import type { ToolPreviewLine } from "../../sessions/model/session";
import type {
  UnifiedBlock,
  UnifiedLine,
} from "../../source-control/model/unifiedDiff";
import { languageForPath, syntaxTagHighlighter } from "./editorLanguage";

type DiffFile = {
  path: string;
  binary?: boolean;
  tooLarge?: boolean;
  blocks: readonly UnifiedBlock[];
};

type TokenizableLine = {
  kind: string;
  text: string;
};

export type SyntaxToken = {
  text: string;
  color?: string;
};

const MAX_DIFF_HIGHLIGHT_CHARS = 250_000;
const SYNTAX_TREE_BUDGET_MS = 100;

export function highlightSource(
  text: string,
  language: Extension | null,
): SyntaxToken[][] {
  if (!text) return [[]];
  if (!language) return unstyledLines(text);

  const state = EditorState.create({
    doc: text,
    extensions: [language],
  });
  const code = state.doc.toString();
  const tree =
    ensureSyntaxTree(state, state.doc.length, SYNTAX_TREE_BUDGET_MS) ??
    syntaxTree(state);
  const lines: SyntaxToken[][] = [[]];
  highlightCode(
    code,
    tree,
    syntaxTagHighlighter,
    (piece, color) => {
      if (!piece) return;
      lines[lines.length - 1]?.push({
        text: piece,
        ...(color ? { color } : {}),
      });
    },
    () => {
      lines.push([]);
    },
  );
  return lines;
}

export async function highlightDiffFile(
  file: DiffFile,
): Promise<Map<UnifiedLine, SyntaxToken[]>> {
  const map = new Map<UnifiedLine, SyntaxToken[]>();
  if (file.binary || file.tooLarge) return map;

  const lines: UnifiedLine[] = [];
  let originalChars = 0;
  let currentChars = 0;
  for (const block of file.blocks) {
    for (const line of block.lines) {
      if (line.kind === "hunk") continue;
      if (line.kind !== "add") originalChars += line.text.length + 1;
      if (line.kind !== "del") currentChars += line.text.length + 1;
      // Rendering remains complete; only decorative parsing is skipped.
      if (
        originalChars > MAX_DIFF_HIGHLIGHT_CHARS ||
        currentChars > MAX_DIFF_HIGHLIGHT_CHARS
      ) {
        return map;
      }
      lines.push(line);
    }
  }

  const language = await languageForPath(file.path);
  return highlightSplitLines(lines, language);
}

/** Highlights tool preview lines using an already-loaded CodeMirror language. */
export function highlightPreviewLinesWithLanguage(
  language: Extension | null,
  lines: readonly ToolPreviewLine[],
): Map<ToolPreviewLine, SyntaxToken[]> {
  if (!language || !lines.length) return new Map();
  let chars = 0;
  for (const line of lines) {
    chars += line.text.length + 1;
    if (chars > MAX_DIFF_HIGHLIGHT_CHARS) return new Map();
  }
  return highlightSplitLines(lines, language);
}

/** Highlights tool preview lines for any language supported by the editor. */
export async function highlightPreviewLines(
  path: string,
  lines: readonly ToolPreviewLine[],
): Promise<Map<ToolPreviewLine, SyntaxToken[]>> {
  if (!path || !lines.length) return new Map();
  const language = await languageForPath(path);
  return highlightPreviewLinesWithLanguage(language, lines);
}

function highlightSplitLines<T extends TokenizableLine>(
  lines: readonly T[],
  language: Extension | null,
): Map<T, SyntaxToken[]> {
  const map = new Map<T, SyntaxToken[]>();
  const original: T[] = [];
  const current: T[] = [];
  let hasDel = false;
  let hasCurrent = false;
  for (const line of lines) {
    if (line.kind !== "add") {
      original.push(line);
      if (line.kind === "del") hasDel = true;
    }
    if (line.kind !== "del") {
      current.push(line);
      hasCurrent = true;
    }
  }

  if (hasDel) {
    const originalTokens = highlightSource(
      original.map((line) => line.text).join("\n"),
      language,
    );
    assignLineTokens(
      map,
      original,
      originalTokens,
      (line) => line.kind === "del",
    );
  }
  if (hasCurrent) {
    const currentTokens = highlightSource(
      current.map((line) => line.text).join("\n"),
      language,
    );
    assignLineTokens(map, current, currentTokens, (line) => line.kind !== "del");
  }
  return map;
}

function assignLineTokens<T extends TokenizableLine>(
  map: Map<T, SyntaxToken[]>,
  lines: readonly T[],
  tokens: readonly SyntaxToken[][],
  take: (line: T) => boolean,
) {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!take(line)) continue;
    const pieces = tokens[index];
    map.set(
      line,
      pieces && joinText(pieces) === line.text ? pieces : [{ text: line.text }],
    );
  }
}

function unstyledLines(text: string): SyntaxToken[][] {
  return text.split("\n").map((line) => (line ? [{ text: line }] : []));
}

function joinText(tokens: readonly SyntaxToken[]): string {
  return tokens.map((token) => token.text).join("");
}
