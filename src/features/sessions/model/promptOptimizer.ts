import {
  peekProjectFiles,
  rankProjectFiles,
  recentOpenedFiles,
} from "../../files/model/fileIndex";
import {
  fileMentionParts,
  sharedMentionIndex,
} from "../../files/model/fileMentions";
import type { ProjectFile } from "../../../platform/tauri/fs";
import { limitSection } from "../../../shared/lib/jsonText";
import { displayPath, projectName, slash } from "../../../shared/lib/paths";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import {
  canRunHarnessTextPrompt,
  runHarnessTextPrompt,
} from "../../../integrations/harness/core/registry";
import { pickTextHarness } from "../../../integrations/harness/core/textHarness";
import { isEditTool } from "../../../integrations/harness/core/preview";
import { BTW_HARNESSES, consumeBtwCommand } from "./btw";
import { isCompactCommand } from "./compact";
import { isMcpCommand } from "./mcpCommand";
import { mcpTagParts, type McpTag } from "./mcpPicker";
import { isEffortSettingId, nativeModelId, resolveModel } from "./models";
import {
  loadPromptOptimizerCustomTarget,
  loadPromptOptimizerModelMode,
  type PromptOptimizerModelMode,
  type PromptOptimizerTarget,
} from "./promptOptimizerPrefs";
import { isSessionFolderCommand } from "./sessionFolderCommand";
import { leadingModeCommand } from "../ui/modeCommands";
import type { Attachment, Block, HarnessId } from "./session";
import type { UiElementContext } from "../../preview/model/elementContext";

const FAST_DEFAULT_HARNESSES = new Set<HarnessId>([
  "claude",
  "codex",
  "cursor",
  "grok",
]);

const EFFORT_PREFERENCE = ["off", "none", "minimal", "low"] as const;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 20_000;
const MAX_RECENT_FILES = 6;
const MAX_MATCHED_FILES = 15;
const MAX_TURN_CHARS = 1_600;
const MAX_CONTEXT_CHARS = 4_500;

const QUERY_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "have",
  "has",
  "are",
  "was",
  "were",
  "will",
  "can",
  "could",
  "should",
  "would",
  "make",
  "add",
  "fix",
  "update",
  "change",
  "check",
  "please",
  "karo",
  "kro",
  "krna",
  "karna",
  "hai",
  "hain",
  "ho",
  "me",
  "mein",
  "ke",
  "ka",
  "ki",
  "ko",
  "se",
  "aur",
  "bhi",
  "nahi",
  "nhi",
  "isko",
  "usko",
  "jese",
  "jaise",
  "wala",
  "wale",
]);

export type OptimizeTurnSummary = {
  user: string;
  assistant?: string;
  editedFiles?: string[];
};

export type ResolvedOptimizerTarget = {
  harness: HarnessId;
  model?: string;
  modelSettings?: Record<string, string>;
  label: string;
};

export type ResolveOptimizerTargetsInput = {
  sessionHarness: HarnessId;
  sessionModel?: string;
  sessionModelSettings?: Record<string, string>;
  mode?: PromptOptimizerModelMode;
  customTarget?: PromptOptimizerTarget | null;
  isAvailable?: (harness: HarnessId) => boolean;
  canRunTextPrompt?: (harness: HarnessId) => boolean;
  pickFallbackHarness?: (preferred?: HarnessId) => HarnessId;
};

/**
 * Dial reasoning/thinking down to the lowest option advertised by `model` so
 * prompt optimization runs quickly without triggering unsupported-parameter 400s.
 */
export function minimizeThinkingSettings(
  harness: HarnessId,
  modelId?: string,
  currentSettings?: Record<string, string>,
): Record<string, string> {
  const next: Record<string, string> = { ...(currentSettings ?? {}) };
  const resolved = modelId ? resolveModel(harness, modelId) : undefined;
  const settings = resolved?.settings ?? [];

  if (settings.length > 0) {
    for (const setting of settings) {
      if (isEffortSettingId(setting.id)) {
        if (setting.kind === "toggle") {
          next[setting.id] = "false";
          continue;
        }
        const preferred = EFFORT_PREFERENCE.find((candidate) =>
          setting.options.some((option) => option.value === candidate),
        );
        if (preferred) {
          next[setting.id] = preferred;
        } else if (setting.id === "variant") {
          // OpenCode rejects arbitrary variant values when none match.
          delete next[setting.id];
        } else if (setting.id === "thinking" && (harness === "pi" || harness === "omp")) {
          next[setting.id] = "off";
        }
      } else if (setting.id === "fast") {
        if (
          setting.kind === "toggle" ||
          setting.options.some((option) => option.value === "true")
        ) {
          next[setting.id] = "true";
        }
      }
    }
    if (harness === "claude" && !settings.some((s) => s.id === "thinking")) {
      next.thinking = "false";
    }
    return next;
  }

  if (harness === "claude") {
    next.thinking = "false";
    next.fast = "true";
    delete next.effort;
  } else if (harness === "codex") {
    next.reasoningEffort = "low";
  } else if (harness === "grok") {
    next.effort = "low";
  } else if (harness === "pi" || harness === "omp") {
    next.thinking = "off";
  } else if (harness === "opencode") {
    delete next.variant;
  }
  return next;
}

function fastDefaultSettings(harness: HarnessId): Record<string, string> {
  return minimizeThinkingSettings(harness, undefined, undefined);
}

/**
 * Order optimizer execution candidates (primary + fallbacks) for Approaches 3 + B.
 */
export function resolveOptimizerTargets(
  input: ResolveOptimizerTargetsInput,
): ResolvedOptimizerTarget[] {
  const mode = input.mode ?? loadPromptOptimizerModelMode();
  const customTarget =
    input.customTarget === undefined
      ? loadPromptOptimizerCustomTarget()
      : input.customTarget;
  const available = input.isAvailable ?? isHarnessAvailable;
  const capable = input.canRunTextPrompt ?? canRunHarnessTextPrompt;
  const fallbackPicker = input.pickFallbackHarness ?? pickTextHarness;

  const out: ResolvedOptimizerTarget[] = [];
  const seen = new Set<string>();

  const pushTarget = (target: ResolvedOptimizerTarget) => {
    if (!capable(target.harness) || !available(target.harness)) return;
    const key = `${target.harness}::${target.model?.trim() ?? "__fast__"}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(target);
  };

  const sessionModel = input.sessionModel?.trim() || undefined;
  const pushCurrentModel = () => {
    pushTarget({
      harness: input.sessionHarness,
      model: sessionModel,
      modelSettings: minimizeThinkingSettings(
        input.sessionHarness,
        sessionModel,
        input.sessionModelSettings,
      ),
      label: "Current model",
    });
  };

  const pushSmartForSession = () => {
    if (FAST_DEFAULT_HARNESSES.has(input.sessionHarness)) {
      pushTarget({
        harness: input.sessionHarness,
        model: undefined,
        modelSettings: fastDefaultSettings(input.sessionHarness),
        label: "Fast default",
      });
      if (sessionModel) pushCurrentModel();
    } else {
      pushCurrentModel();
    }
  };

  if (mode === "current") {
    pushCurrentModel();
    if (FAST_DEFAULT_HARNESSES.has(input.sessionHarness)) {
      pushTarget({
        harness: input.sessionHarness,
        model: undefined,
        modelSettings: fastDefaultSettings(input.sessionHarness),
        label: "Fast fallback",
      });
    }
  } else if (mode === "custom" && customTarget?.model) {
    pushTarget({
      harness: customTarget.harness,
      model: customTarget.model,
      modelSettings: minimizeThinkingSettings(
        customTarget.harness,
        customTarget.model,
      ),
      label: "Pinned optimizer model",
    });
    pushSmartForSession();
  } else {
    pushSmartForSession();
  }

  const picked = fallbackPicker(input.sessionHarness);
  pushTarget({
    harness: picked,
    model: undefined,
    modelSettings: fastDefaultSettings(picked),
    label: "Fallback provider",
  });

  for (const harness of BTW_HARNESSES) {
    pushTarget({
      harness,
      model: undefined,
      modelSettings: fastDefaultSettings(harness),
      label: "Fallback provider",
    });
  }

  return out;
}

export type ExtractedDraft = {
  leadingCommand: string;
  body: string;
  canOptimize: boolean;
};

/** Separate any leading composer `/mode` prefix from the optimizable body. */
export function extractOptimizableDraft(
  text: string,
  skillNames: ReadonlySet<string>,
): ExtractedDraft {
  if (!text.trim()) {
    return { leadingCommand: "", body: "", canOptimize: false };
  }
  if (
    isCompactCommand(text) ||
    isMcpCommand(text) ||
    isSessionFolderCommand(text)
  ) {
    return { leadingCommand: "", body: "", canOptimize: false };
  }
  const btw = consumeBtwCommand(text);
  if (btw.matched && !btw.text.trim()) {
    return { leadingCommand: "", body: "", canOptimize: false };
  }

  let cursor = 0;
  while (cursor < text.length) {
    const mode = leadingModeCommand(text.slice(cursor), skillNames);
    if (!mode) break;
    cursor += mode.end;
    const ws = text.slice(cursor).match(/^\s+/);
    if (ws) cursor += ws[0].length;
  }
  if (cursor === 0) {
    return {
      leadingCommand: "",
      body: text,
      canOptimize: text.trim().length > 0,
    };
  }
  const leadingCommand = text.slice(0, cursor).trim();
  const body = text.slice(cursor);
  return {
    leadingCommand,
    body,
    canOptimize: body.trim().length > 0,
  };
}

export function collectPreservedTokens(
  body: string,
  files: ProjectFile[],
  extras: ProjectFile[],
  mcpTags: McpTag[],
): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const add = (token: string) => {
    const trimmed = token.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    tokens.push(trimmed);
  };

  const mentionIndex =
    files.length > 0 || extras.length > 0
      ? sharedMentionIndex(files, extras)
      : null;

  for (const part of mcpTagParts(body, mcpTags)) {
    if (part.tag) {
      add(part.tag.token);
      continue;
    }
    if (mentionIndex) {
      for (const filePart of fileMentionParts(part.text, mentionIndex.labels)) {
        if (filePart.file) add(filePart.text);
      }
    }
  }
  return tokens;
}

/** Summarize the last few visible conversation turns without heavy tool dumps. */
export function summarizeRecentTurns(
  blocks: readonly Block[],
  cwd?: string,
  maxTurns = 2,
): OptimizeTurnSummary[] {
  const turns: OptimizeTurnSummary[] = [];
  let current: {
    user: string;
    assistantParts: string[];
    editedFiles: Set<string>;
  } | null = null;

  const flush = () => {
    if (!current) return;
    const user = current.user.trim();
    const assistant = current.assistantParts.join("\n").trim();
    if (user) {
      turns.push({
        user: limitSection(user, 320),
        ...(assistant ? { assistant: limitSection(assistant, 420) } : {}),
        ...(current.editedFiles.size > 0
          ? { editedFiles: [...current.editedFiles].slice(0, 8) }
          : {}),
      });
    }
    current = null;
  };

  for (const block of blocks) {
    if (block.internal || block.orchestration) continue;
    if (block.role === "user") {
      flush();
      current = {
        user: block.text.replace(/\s+/g, " ").trim(),
        assistantParts: [],
        editedFiles: new Set(),
      };
      continue;
    }
    if (!current) continue;
    if (block.role === "assistant" || block.role === "plan") {
      const normalized = block.text.replace(/\r\n?/g, "\n").trim();
      if (normalized) current.assistantParts.push(normalized);
      continue;
    }
    if (block.role === "tool" && block.tool) {
      if (isEditTool(block.tool.kind, block.text || block.tool.title, block.tool.preview)) {
        const preview = block.tool.preview;
        const path = preview?.path
          ? displayPath(preview.path, cwd)
          : preview?.fileName;
        if (path?.trim()) current.editedFiles.add(path.trim());
      }
    }
  }
  flush();

  const recent = turns.slice(-maxTurns);
  const bounded: OptimizeTurnSummary[] = [];
  let usedChars = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const item = recent[i]!;
    const cost =
      item.user.length +
      (item.assistant?.length ?? 0) +
      (item.editedFiles?.join(", ").length ?? 0);
    if (bounded.length > 0 && usedChars + cost > MAX_TURN_CHARS) break;
    bounded.unshift(item);
    usedChars += cost;
  }
  return bounded;
}

export function extractQueryTerms(body: string): string {
  const words = body.match(/[A-Za-z0-9_./-]+/g) ?? [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of words) {
    const lower = raw.toLowerCase();
    if (lower.length < 3 || QUERY_STOPWORDS.has(lower)) continue;
    if (seen.has(lower)) continue;
    seen.add(lower);
    unique.push(raw);
    if (unique.length >= 8) break;
  }
  return unique.join(" ");
}

function relativeRepoPath(filePath: string, cwd: string): string {
  const rel = displayPath(filePath, cwd);
  return slash(rel);
}

export function buildOptimizePrompt(input: {
  body: string;
  leadingCommand?: string;
  cwd: string;
  branch?: string;
  recentTurns?: OptimizeTurnSummary[];
  attachments?: Attachment[];
  elementContexts?: UiElementContext[];
  preservedTokens?: string[];
  projectFiles?: ProjectFile[] | null;
  recentFiles?: string[];
}): string {
  const files = input.projectFiles ?? peekProjectFiles(input.cwd) ?? [];
  const recentRaw = input.recentFiles ?? recentOpenedFiles(input.cwd);
  const recentRelative = recentRaw
    .map((path) => relativeRepoPath(path, input.cwd))
    .filter(Boolean)
    .slice(0, MAX_RECENT_FILES);

  const query = extractQueryTerms(input.body);
  const rankedMatches =
    files.length > 0 && query
      ? rankProjectFiles(files, query, recentRaw, MAX_MATCHED_FILES)
          .map((file) => file.relative)
          .filter((rel) => !recentRelative.includes(rel))
      : [];

  const sections: string[] = [
    "You are an expert prompt editor inside an AI coding workspace.",
    "Rewrite the user's draft prompt so it is clear, minimal, and actionable for a coding agent.",
    "Rules:",
    "- Return ONLY the rewritten prompt text. Do NOT answer the prompt, run tools, add preambles (like 'Optimized prompt:'), markdown code fences, or surrounding quotes.",
    "- Keep it concise and proportional: simple bugs or questions stay 1-3 crisp sentences; multi-part changes use a short summary plus 2-4 brief bullet points.",
    "- Translate casual or mixed-language (e.g. Hinglish) phrasing into clear technical English while preserving code symbols, error messages, and user intent.",
    "- Preserve every listed @mention, /skill, or #/@mcp token verbatim.",
    "- Only mention repository file paths that appear in the context lists or the draft itself. Never invent paths.",
  ];

  const contextLines: string[] = [];
  if (input.cwd && input.cwd !== "~") {
    contextLines.push(`Project: ${projectName(input.cwd)}`);
  }
  if (input.branch?.trim()) {
    contextLines.push(`Git branch: ${input.branch.trim()}`);
  }
  if (input.leadingCommand) {
    contextLines.push(`Active mode prefix (already kept outside this rewrite): ${input.leadingCommand}`);
  }
  if (input.preservedTokens && input.preservedTokens.length > 0) {
    contextLines.push(`Tokens to preserve verbatim: ${input.preservedTokens.join(" ")}`);
  }
  if (input.attachments && input.attachments.length > 0) {
    contextLines.push(
      `Attachments: ${input.attachments.map((item) => item.name).join(", ")}`,
    );
  }
  if (input.elementContexts && input.elementContexts.length > 0) {
    contextLines.push(
      `Selected UI elements: ${input.elementContexts
        .map((el) =>
          el.componentName
            ? `<${el.componentName}>${el.selector ? ` (${el.selector})` : ""}`
            : `${el.tag}${el.selector ? ` (${el.selector})` : ""}`,
        )
        .join(", ")}`,
    );
  }
  if (recentRelative.length > 0) {
    contextLines.push(`Recently opened files:\n${recentRelative.map((p) => `- ${p}`).join("\n")}`);
  }
  if (rankedMatches.length > 0) {
    contextLines.push(
      `Matching workspace paths:\n${rankedMatches.map((p) => `- ${p}`).join("\n")}`,
    );
  }
  if (input.recentTurns && input.recentTurns.length > 0) {
    const turnText = input.recentTurns
      .map((turn, idx) => {
        const lines = [`Turn ${idx + 1} User: ${turn.user}`];
        if (turn.assistant) lines.push(`Turn ${idx + 1} Assistant: ${turn.assistant}`);
        if (turn.editedFiles?.length) {
          lines.push(`Edited: ${turn.editedFiles.join(", ")}`);
        }
        return lines.join("\n");
      })
      .join("\n\n");
    contextLines.push(`Recent conversation context:\n${turnText}`);
  }

  if (contextLines.length > 0) {
    sections.push(
      `## Workspace Context\n${limitSection(contextLines.join("\n\n"), MAX_CONTEXT_CHARS)}`,
    );
  }

  sections.push(`## Draft Input\n${input.body.trim()}`);
  return sections.join("\n\n");
}

export function sanitizeOptimizedPrompt(
  raw: string,
  options?: {
    leadingCommand?: string;
    preservedTokens?: string[];
  },
): string {
  let text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) return "";

  const fenced = text.match(/^```(?:\w+)?\n([\s\S]*?)\n```$/);
  if (fenced) {
    text = fenced[1].trim();
  }

  if (
    (text.startsWith('"') && text.endsWith('"') && text.length > 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length > 2)
  ) {
    text = text.slice(1, -1).trim();
  }

  text = text
    .replace(/^(?:optimized|rewritten|improved)\s+prompt\s*:\s*/i, "")
    .trim();

  if (!text) return "";

  const missing = (options?.preservedTokens ?? []).filter(
    (token) => !text.includes(token),
  );
  if (missing.length > 0) {
    text = `${text}\n\n${missing.join(" ")}`;
  }

  return options?.leadingCommand
    ? `${options.leadingCommand} ${text}`
    : text;
}

export type OptimizeComposerPromptInput = {
  draft: string;
  skillNames: ReadonlySet<string>;
  cwd: string;
  providerAccountId?: string;
  branch?: string;
  recentTurns?: OptimizeTurnSummary[];
  attachments?: Attachment[];
  elementContexts?: UiElementContext[];
  files?: ProjectFile[];
  mentionExtras?: ProjectFile[];
  mcpTags?: McpTag[];
  harness: HarnessId;
  model: string;
  modelSettings?: Record<string, string>;
  modeOverride?: PromptOptimizerModelMode;
  signal?: AbortSignal;
};

export async function optimizeComposerPrompt(
  input: OptimizeComposerPromptInput,
): Promise<{ text: string; target: ResolvedOptimizerTarget }> {
  const extracted = extractOptimizableDraft(input.draft, input.skillNames);
  if (!extracted.canOptimize) {
    throw new Error("Type a prompt to optimize.");
  }

  const targets = resolveOptimizerTargets({
    sessionHarness: input.harness,
    sessionModel: input.model,
    sessionModelSettings: input.modelSettings,
    mode: input.modeOverride,
  });

  if (targets.length === 0) {
    throw new Error("No installed text-capable provider available to optimize prompt.");
  }

  const preservedTokens = collectPreservedTokens(
    extracted.body,
    input.files ?? [],
    input.mentionExtras ?? [],
    input.mcpTags ?? [],
  );

  const prompt = buildOptimizePrompt({
    body: extracted.body,
    leadingCommand: extracted.leadingCommand || undefined,
    cwd: input.cwd,
    branch: input.branch,
    recentTurns: input.recentTurns,
    attachments: input.attachments,
    elementContexts: input.elementContexts,
    preservedTokens,
    projectFiles: input.files,
  });

  let lastError: unknown;
  for (const target of targets) {
    if (input.signal?.aborted) {
      throw new Error("Prompt optimization cancelled");
    }
    try {
      const raw = await runHarnessTextPrompt({
        harness: target.harness,
        cwd: input.cwd,
        providerAccountId:
          target.harness === input.harness ? input.providerAccountId : undefined,
        model: target.model ? nativeModelId(target.model) : undefined,
        modelSettings: target.modelSettings,
        intent: "default",
        prompt,
        timeoutMs: DEFAULT_ATTEMPT_TIMEOUT_MS,
        signal: input.signal,
      });
      const sanitized = sanitizeOptimizedPrompt(raw, {
        leadingCommand: extracted.leadingCommand || undefined,
        preservedTokens,
      });
      if (sanitized) {
        return { text: sanitized, target };
      }
      lastError = new Error("Optimizer returned empty output.");
    } catch (error) {
      if (input.signal?.aborted) throw error;
      lastError = error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Failed to optimize prompt.");
}
