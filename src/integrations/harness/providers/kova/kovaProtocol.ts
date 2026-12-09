import { promptBlocks, type PromptContentBlock } from "../../../../features/sessions/model/attachments";
import type { AgentModel } from "../../../../features/sessions/model/models";
import type { Attachment, RuntimeMode } from "../../../../features/sessions/model/session";
import { asRecord, stringField } from "../grok/grokProtocol";

function displayName(nativeId: string): string {
  return nativeId
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export const KOVA_AUTH_HELP =
  "Sign in to Kova (the desktop app shares this machine's ~/.kova credentials), or point Settings → Agent CLI binary paths at kova-worker.";

/**
 * Kova's worker logs plain lines to stderr. Only promote explicit
 * authentication failures into the conversation; ordinary log noise stays in
 * the console.
 */
export function kovaStderrAuthError(line: string): string | null {
  const detail = line.trim();
  if (!detail) return null;
  if (
    !/(?:not authenticated|authentication (?:required|failed)|unauthorized|(?:missing|invalid|expired|revoked) (?:api key|credential|token)|no (?:llm )?provider (?:is )?configured)/i.test(
      detail,
    )
  ) {
    return null;
  }
  return `${detail}\n\n${KOVA_AUTH_HELP}`;
}

/** Kova accepts the standard ACP text, image, and resource-link blocks. */
export function kovaPromptBlocks(
  text: string,
  attachments: Attachment[] = [],
): PromptContentBlock[] {
  return promptBlocks(text, attachments);
}

/** Map MonoCode access levels onto Kova's agent/plan session modes. */
export function kovaModeId(
  _runtimeMode: RuntimeMode,
  planning = false,
): "plan" | "agent" {
  return planning ? "plan" : "agent";
}

export function kovaStartupError(error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  if (/auth|credential|api key|provider|configure/i.test(detail)) {
    return new Error(`${detail.trim()}\n\n${KOVA_AUTH_HELP}`);
  }
  if (/timed out/i.test(detail)) {
    return new Error(`Kova worker did not start. ${KOVA_AUTH_HELP}`);
  }
  return new Error(`Kova worker did not start. ${detail}`);
}

export function kovaCurrentModelId(result: unknown): string | undefined {
  const rec = asRecord(result);
  const models = asRecord(rec?.models);
  return stringField(models ?? {}, "currentModelId");
}

export function modelsFromKovaSession(result: unknown): AgentModel[] {
  const rec = asRecord(result);
  const state = asRecord(rec?.models);
  const raw = state?.availableModels;
  if (!Array.isArray(raw)) return [];

  const current = kovaCurrentModelId(result);
  const seen = new Set<string>();
  const models: AgentModel[] = [];
  for (const item of raw) {
    const model = asRecord(item);
    if (!model) continue;
    const nativeId = String(
      model.modelId ?? model.model_id ?? model.id ?? model.value ?? "",
    ).trim();
    if (!nativeId || seen.has(nativeId)) continue;
    seen.add(nativeId);
    const name = String(model.name ?? model.displayName ?? nativeId).trim();
    models.push({
      id: `kova:${nativeId}`,
      harness: "kova",
      name: name || displayName(nativeId),
      nativeId,
    });
  }

  // The model active in Kova is the right default for a newly selected
  // provider. setHarnessModels chooses the first model for generic catalogs.
  if (current) {
    const index = models.findIndex((model) => model.nativeId === current);
    if (index > 0) models.unshift(...models.splice(index, 1));
  }
  return models;
}

export function fallbackKovaModels(): AgentModel[] {
  return [
    {
      id: "kova:default",
      harness: "kova",
      name: "Configured model",
      nativeId: "",
    },
  ];
}
