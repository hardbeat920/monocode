import type { HarnessId } from "../../sessions/model/session";
import { pickTextHarness, runHarnessTextPrompt } from "../../../integrations/harness";
import type { LspDiagnostic } from "../../diagnostics/model/lspDiagnosticsStore";
import { lspLanguageIdForPath } from "./editorLint";

const NEXT_EDIT_CACHE_LIMIT = 16;
const nextEditCache = new Map<string, string>();
let preferredInlineHarness: HarnessId | undefined;

export function setPreferredInlineHarness(harness?: HarnessId): void {
  preferredInlineHarness = harness;
}

export function getInlineHarness(override?: HarnessId): HarnessId {
  return pickTextHarness(override ?? preferredInlineHarness);
}

export function clearNextEditCache(): void {
  nextEditCache.clear();
}

export function extractCodeFromAiResponse(raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";

  const fencedMatch = normalized.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  if (fencedMatch) {
    return fencedMatch[1];
  }

  // Fallback: if response contains a single fenced block with brief prose before/after.
  const firstFence = normalized.indexOf("```");
  if (firstFence >= 0) {
    const afterOpen = normalized.indexOf("\n", firstFence);
    const closeFence = normalized.lastIndexOf("```");
    if (afterOpen >= 0 && closeFence > afterOpen) {
      return normalized.slice(afterOpen + 1, closeFence).replace(/\n$/, "");
    }
  }

  return normalized;
}

function sliceContextLines(
  text: string,
  fromEnd: boolean,
  maxLines: number,
): string {
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  return fromEnd
    ? lines.slice(lines.length - maxLines).join("\n")
    : lines.slice(0, maxLines).join("\n");
}

function formatRelevantDiagnostics(
  diagnostics: readonly LspDiagnostic[] | undefined,
  startLine: number,
  endLine: number,
): string {
  if (!diagnostics || diagnostics.length === 0) return "";
  const nearby = diagnostics
    .filter(
      (diag) =>
        diag.endLine >= Math.max(1, startLine - 5) &&
        diag.startLine <= endLine + 5,
    )
    .slice(0, 8);
  if (nearby.length === 0) return "";
  return nearby
    .map(
      (diag) =>
        `- [${diag.severity}] L${diag.startLine}:${diag.startCol}${diag.code ? ` (${diag.code})` : ""}: ${diag.message}`,
    )
    .join("\n");
}

export type InlineEditPromptInput = {
  path: string;
  instruction: string;
  prefix: string;
  targetText: string;
  suffix: string;
  startLine: number;
  endLine: number;
  diagnostics?: readonly LspDiagnostic[];
  previousProposal?: string;
};

export function buildInlineEditPrompt(input: InlineEditPromptInput): string {
  const languageId = lspLanguageIdForPath(input.path) ?? "text";
  const prefix = sliceContextLines(input.prefix, true, 60);
  const suffix = sliceContextLines(input.suffix, false, 60);
  const diagnosticsText = formatRelevantDiagnostics(
    input.diagnostics,
    input.startLine,
    input.endLine,
  );

  const sections = [
    "You are an inline code editor assistant. Edit ONLY the <target> region according to <instruction>.",
    "Output ONLY the replacement code for <target>. Do NOT include explanations, commentary, or markdown fences unless the target file itself is markdown.",
    `<file path="${input.path}" language="${languageId}" lines="${input.startLine}-${input.endLine}" />`,
  ];

  if (diagnosticsText) {
    sections.push(`<diagnostics>\n${diagnosticsText}\n</diagnostics>`);
  }

  sections.push(
    `<prefix>\n${prefix}\n</prefix>`,
    `<target>\n${input.targetText}\n</target>`,
  );

  if (input.previousProposal !== undefined) {
    sections.push(
      `<previous_proposal>\n${input.previousProposal}\n</previous_proposal>`,
    );
  }

  sections.push(
    `<suffix>\n${suffix}\n</suffix>`,
    `<instruction>\n${input.instruction.trim()}\n</instruction>`,
  );

  return sections.join("\n\n");
}

export type NextEditPromptInput = {
  path: string;
  prefix: string;
  suffix: string;
};

export function buildNextEditPrompt(input: NextEditPromptInput): string {
  const languageId = lspLanguageIdForPath(input.path) ?? "text";
  const prefix = sliceContextLines(input.prefix, true, 50);
  const suffix = sliceContextLines(input.suffix, false, 25);

  return [
    "You are a fast inline code completion engine.",
    "Return ONLY the exact code to insert at <CURSOR> (1 to 8 lines max).",
    "Do NOT repeat text from <prefix> or <suffix>, do NOT include markdown fences, and do NOT explain.",
    `<file path="${input.path}" language="${languageId}" />`,
    `<prefix>\n${prefix}</prefix>`,
    "<CURSOR>",
    `<suffix>${suffix}\n</suffix>`,
  ].join("\n\n");
}

function nextEditCacheKey(path: string, prefix: string, suffix: string): string {
  const prefixTail = prefix.slice(-400);
  const suffixHead = suffix.slice(0, 200);
  return `${path}\0${prefixTail}\0${suffixHead}`;
}

function setCachedNextEdit(key: string, value: string): void {
  if (nextEditCache.has(key)) {
    nextEditCache.delete(key);
  } else if (nextEditCache.size >= NEXT_EDIT_CACHE_LIMIT) {
    const oldest = nextEditCache.keys().next().value;
    if (oldest !== undefined) nextEditCache.delete(oldest);
  }
  nextEditCache.set(key, value);
}

export async function requestInlineEdit(
  input: InlineEditPromptInput & {
    cwd: string;
    harness?: HarnessId;
    signal?: AbortSignal;
  },
): Promise<string> {
  const harness = getInlineHarness(input.harness);
  const prompt = buildInlineEditPrompt(input);
  const raw = await runHarnessTextPrompt({
    harness,
    cwd: input.cwd,
    prompt,
    ephemeral: true,
    signal: input.signal,
    timeoutMs: 45_000,
  });
  return extractCodeFromAiResponse(raw);
}

export async function requestNextEdit(
  input: NextEditPromptInput & {
    cwd: string;
    harness?: HarnessId;
    signal?: AbortSignal;
  },
): Promise<string> {
  const key = nextEditCacheKey(input.path, input.prefix, input.suffix);
  const cached = nextEditCache.get(key);
  if (cached !== undefined) {
    // Refresh LRU order
    nextEditCache.delete(key);
    nextEditCache.set(key, cached);
    return cached;
  }

  const harness = getInlineHarness(input.harness);
  const prompt = buildNextEditPrompt(input);
  const raw = await runHarnessTextPrompt({
    harness,
    cwd: input.cwd,
    prompt,
    ephemeral: true,
    signal: input.signal,
    timeoutMs: 12_000,
  });
  const extracted = extractCodeFromAiResponse(raw);
  if (extracted) {
    setCachedNextEdit(key, extracted);
  }
  return extracted;
}
