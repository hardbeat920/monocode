import type { ProjectFile } from "../../platform/tauri/fs";
import {
  searchCodebase,
  type CodebaseChunkHit,
} from "../../platform/tauri/codebaseIndex";
import { isMarkdownBlockquotePosition } from "../sessions/model/quoteDraft";

export const CODEBASE_MENTION_PATH = "pulsecode://codebase";
export const CODEBASE_MENTION_LABEL = "codebase";
const MAX_CODEBASE_CONTEXT_CHARS = 8000;
const MAX_CODEBASE_HITS = 8;

const CODEBASE_MENTION_RE = /(^|\s)@codebase(?=\s|$|[.,;:!?)\]}'"])/gi;

export function isCodebaseMentionPath(path: string): boolean {
  return path === CODEBASE_MENTION_PATH;
}

export function codebaseAsProjectFile(): ProjectFile {
  return {
    name: CODEBASE_MENTION_LABEL,
    path: CODEBASE_MENTION_PATH,
    relative: "Semantic & symbol search across project",
    isDir: false,
  };
}

export function hasCodebaseMention(text: string): boolean {
  CODEBASE_MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CODEBASE_MENTION_RE.exec(text))) {
    const start = match.index + (match[1] ?? "").length;
    if (!isMarkdownBlockquotePosition(text, start)) return true;
  }
  return false;
}

/**
 * Extract a search query from user prompt text containing `@codebase` by
 * removing `@codebase` and other `@mention` tokens.
 */
export function extractCodebaseQuery(text: string): string {
  const withoutCodebase = text.replace(CODEBASE_MENTION_RE, "$1");
  const withoutMentions = withoutCodebase.replace(/(^|\s)@\S+/g, "$1");
  return withoutMentions.replace(/\s+/g, " ").trim();
}

export function formatCodebaseContext(hits: CodebaseChunkHit[]): string {
  if (hits.length === 0) return "";
  const sections: string[] = [];
  let usedChars = 0;

  for (const hit of hits) {
    const header = `### ${hit.relative}:${hit.startLine}-${hit.endLine} (${hit.kind} ${hit.symbol})`;
    const block = `${header}\n\`\`\`\n${hit.snippet.trimEnd()}\n\`\`\``;
    if (sections.length > 0 && usedChars + block.length + 2 > MAX_CODEBASE_CONTEXT_CHARS) {
      break;
    }
    const bounded =
      block.length > MAX_CODEBASE_CONTEXT_CHARS
        ? `${block.slice(0, MAX_CODEBASE_CONTEXT_CHARS - 16)}\n... (truncated)\n\`\`\``
        : block;
    sections.push(bounded);
    usedChars += bounded.length + 2;
  }

  return sections.join("\n\n");
}

export async function applyCodebaseIndexToTurn(
  text: string,
  cwd: string,
): Promise<string> {
  if (!cwd.trim() || !hasCodebaseMention(text)) return text;
  const query = extractCodebaseQuery(text);
  if (!query) return text;

  const hits = await searchCodebase(cwd, query, MAX_CODEBASE_HITS).catch(
    () => [],
  );
  const formatted = formatCodebaseContext(hits);
  if (!formatted) return text;

  return [
    text,
    "",
    "---",
    "Relevant codebase context (@codebase):",
    formatted,
  ].join("\n");
}
