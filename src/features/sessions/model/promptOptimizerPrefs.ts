import { useSyncExternalStore } from "react";
import { schedulePreferencesMirror } from "../../settings/model/kvPreferences";
import { readFlag, writeFlag } from "../../settings/model/storageFlags";
import { HARNESSES, type HarnessId } from "./session";

export type PromptOptimizerModelMode = "smart" | "current" | "custom";

export type PromptOptimizerTarget = {
  harness: HarnessId;
  model: string;
};

const ENABLED_KEY = "pulsecode.promptOptimizerEnabled";
const MODEL_MODE_KEY = "pulsecode.promptOptimizerModelMode";
const CUSTOM_TARGET_KEY = "pulsecode.promptOptimizerCustomTarget";

export const PROMPT_OPTIMIZER_ENABLED_DEFAULT = true;
export const PROMPT_OPTIMIZER_MODEL_MODE_DEFAULT: PromptOptimizerModelMode =
  "smart";

const ENABLED_EVENT = "pulsecode:promptoptimizerenabledchange";
const MODEL_MODE_EVENT = "pulsecode:promptoptimizermodelmodechange";
const CUSTOM_TARGET_EVENT = "pulsecode:promptoptimizercustomtargetchange";

let unsavedEnabled: boolean | null = null;

export function loadPromptOptimizerEnabled(): boolean {
  return unsavedEnabled ?? readFlag(ENABLED_KEY) ?? PROMPT_OPTIMIZER_ENABLED_DEFAULT;
}

export function savePromptOptimizerEnabled(value: boolean): void {
  writeFlag(ENABLED_KEY, value);
  unsavedEnabled = readFlag(ENABLED_KEY) === value ? null : value;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<boolean>(ENABLED_EVENT, { detail: value }));
  }
}

export function subscribePromptOptimizerEnabled(
  onStoreChange: () => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== ENABLED_KEY && event.key !== null) return;
    unsavedEnabled = null;
    onStoreChange();
  };
  window.addEventListener(ENABLED_EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(ENABLED_EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function usePromptOptimizerEnabled(): boolean {
  return useSyncExternalStore(
    subscribePromptOptimizerEnabled,
    loadPromptOptimizerEnabled,
    () => PROMPT_OPTIMIZER_ENABLED_DEFAULT,
  );
}

let unsavedMode: PromptOptimizerModelMode | null = null;

function isModelMode(value: string | null): value is PromptOptimizerModelMode {
  return value === "smart" || value === "current" || value === "custom";
}

export function loadPromptOptimizerModelMode(): PromptOptimizerModelMode {
  if (unsavedMode) return unsavedMode;
  try {
    const raw = localStorage.getItem(MODEL_MODE_KEY);
    return isModelMode(raw) ? raw : PROMPT_OPTIMIZER_MODEL_MODE_DEFAULT;
  } catch {
    return PROMPT_OPTIMIZER_MODEL_MODE_DEFAULT;
  }
}

export function savePromptOptimizerModelMode(
  mode: PromptOptimizerModelMode,
): void {
  let persisted = false;
  try {
    localStorage.setItem(MODEL_MODE_KEY, mode);
    schedulePreferencesMirror();
    persisted = localStorage.getItem(MODEL_MODE_KEY) === mode;
  } catch {
    persisted = false;
  }
  unsavedMode = persisted ? null : mode;
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<PromptOptimizerModelMode>(MODEL_MODE_EVENT, {
        detail: mode,
      }),
    );
  }
}

export function subscribePromptOptimizerModelMode(
  onStoreChange: () => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== MODEL_MODE_KEY && event.key !== null) return;
    unsavedMode = null;
    onStoreChange();
  };
  window.addEventListener(MODEL_MODE_EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(MODEL_MODE_EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function usePromptOptimizerModelMode(): PromptOptimizerModelMode {
  return useSyncExternalStore(
    subscribePromptOptimizerModelMode,
    loadPromptOptimizerModelMode,
    () => PROMPT_OPTIMIZER_MODEL_MODE_DEFAULT,
  );
}

let cachedCustomStorage: Storage | null = null;
let cachedCustomRaw: string | null = null;
let cachedCustomValue: PromptOptimizerTarget | null = null;
let unsavedCustomValue: PromptOptimizerTarget | null | undefined = undefined;

function parseCustomTarget(raw: string | null): PromptOptimizerTarget | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const harness = (parsed as { harness?: unknown }).harness;
    const model = (parsed as { model?: unknown }).model;
    if (
      typeof harness !== "string" ||
      !HARNESSES.includes(harness as HarnessId) ||
      typeof model !== "string" ||
      !model.trim()
    ) {
      return null;
    }
    return { harness: harness as HarnessId, model: model.trim() };
  } catch {
    return null;
  }
}

export function loadPromptOptimizerCustomTarget(): PromptOptimizerTarget | null {
  if (unsavedCustomValue !== undefined) return unsavedCustomValue;
  try {
    const storage = localStorage;
    const raw = storage.getItem(CUSTOM_TARGET_KEY);
    if (cachedCustomStorage === storage && cachedCustomRaw === raw) {
      return cachedCustomValue;
    }
    const parsed = parseCustomTarget(raw);
    cachedCustomStorage = storage;
    cachedCustomRaw = raw;
    cachedCustomValue = parsed;
    return parsed;
  } catch {
    return null;
  }
}

export function savePromptOptimizerCustomTarget(
  target: PromptOptimizerTarget | null,
): void {
  const normalized =
    target && target.model.trim()
      ? { harness: target.harness, model: target.model.trim() }
      : null;
  let persisted = false;
  try {
    if (normalized) {
      const encoded = JSON.stringify(normalized);
      localStorage.setItem(CUSTOM_TARGET_KEY, encoded);
      cachedCustomStorage = localStorage;
      cachedCustomRaw = encoded;
      cachedCustomValue = normalized;
    } else {
      localStorage.removeItem(CUSTOM_TARGET_KEY);
      cachedCustomStorage = localStorage;
      cachedCustomRaw = null;
      cachedCustomValue = null;
    }
    schedulePreferencesMirror();
    persisted = true;
  } catch {
    persisted = false;
  }
  unsavedCustomValue = persisted ? undefined : normalized;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CUSTOM_TARGET_EVENT));
  }
}

export function subscribePromptOptimizerCustomTarget(
  onStoreChange: () => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== CUSTOM_TARGET_KEY && event.key !== null) return;
    unsavedCustomValue = undefined;
    cachedCustomRaw = null;
    cachedCustomStorage = null;
    onStoreChange();
  };
  window.addEventListener(CUSTOM_TARGET_EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CUSTOM_TARGET_EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function usePromptOptimizerCustomTarget(): PromptOptimizerTarget | null {
  return useSyncExternalStore(
    subscribePromptOptimizerCustomTarget,
    loadPromptOptimizerCustomTarget,
    () => null,
  );
}
