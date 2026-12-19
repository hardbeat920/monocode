import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  emitHarnessAvailability,
  setHarnessAvailable,
} from "../../../integrations/harness/core/availabilityState";

export type CustomCliProtocol = "acp" | "generic";

export interface CustomCliConfig {
  id: string;
  name: string;
  command: string;
  argsTemplate: string;
  protocol: CustomCliProtocol;
  models: string[];
  enabled: boolean;
}

const STORAGE_KEY = "pulsecode.customClis.v1";
const listeners = new Set<() => void>();

function readStored(): CustomCliConfig[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

let cache: CustomCliConfig[] = readStored();

function emit() {
  for (const listener of listeners) listener();
}

let probeEpoch = 0;

function syncCustomAvailability(items: CustomCliConfig[]) {
  const enabled = items.filter((item) => item.enabled);
  const hasEnabled = enabled.length > 0;
  setHarnessAvailable("custom", hasEnabled);
  emitHarnessAvailability();

  const epoch = ++probeEpoch;
  const inTauri =
    typeof globalThis === "object" &&
    globalThis !== null &&
    "__TAURI_INTERNALS__" in globalThis;
  if (!hasEnabled || !inTauri) return;

  void Promise.all(enabled.map((item) => testCustomCliBinary(item.command)))
    .then((results) => {
      if (epoch !== probeEpoch) return;
      const resolvedAny = results.some((res) => res.ok);
      setHarnessAvailable("custom", resolvedAny);
      emitHarnessAvailability();
    })
    .catch(() => undefined);
}

export async function probeCustomClisAvailability(): Promise<boolean> {
  const enabled = cache.filter((item) => item.enabled);
  if (enabled.length === 0) {
    setHarnessAvailable("custom", false);
    emitHarnessAvailability();
    return false;
  }
  const results = await Promise.all(
    enabled.map((item) => testCustomCliBinary(item.command)),
  );
  const resolvedAny = results.some((res) => res.ok);
  setHarnessAvailable("custom", resolvedAny);
  emitHarnessAvailability();
  return resolvedAny;
}

export function subscribeCustomClis(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCustomClis(): CustomCliConfig[] {
  return cache;
}

export function saveCustomClis(next: CustomCliConfig[]): void {
  cache = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  syncCustomAvailability(next);
  emit();
}

syncCustomAvailability(cache);

export function addCustomCli(
  input: Omit<CustomCliConfig, "id">,
): CustomCliConfig {
  const id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const entry: CustomCliConfig = { ...input, id };
  saveCustomClis([...cache, entry]);
  return entry;
}

export function updateCustomCli(
  id: string,
  patch: Partial<Omit<CustomCliConfig, "id">>,
): void {
  saveCustomClis(
    cache.map((item) => (item.id === id ? { ...item, ...patch } : item)),
  );
}

export function removeCustomCli(id: string): void {
  saveCustomClis(cache.filter((item) => item.id !== id));
}

export function useCustomClis(): CustomCliConfig[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => cache,
  );
}

export function substituteArgsTemplate(
  template: string,
  vars: { prompt?: string; model?: string; cwd?: string },
): string[] {
  const trimmed = template.trim();
  if (!trimmed) return [];

  const tokens: { text: string; quoted: boolean }[] = [];
  let current = "";
  let inToken = false;
  let quoted = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < trimmed.length) {
        i += 1;
        current += trimmed[i];
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      quoted = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push({ text: current, quoted });
        current = "";
        inToken = false;
        quoted = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }
  if (inToken) {
    tokens.push({ text: current, quoted });
  }

  return tokens
    .map((token) => ({
      quoted: token.quoted,
      value: token.text
        .replace(/\{prompt\}/g, vars.prompt ?? "")
        .replace(/\{model\}/g, vars.model ?? "")
        .replace(/\{cwd\}/g, vars.cwd ?? ""),
    }))
    .filter((token) => token.quoted || token.value.length > 0)
    .map((token) => token.value);
}

export async function testCustomCliBinary(
  command: string,
): Promise<{ ok: boolean; path?: string; error?: string }> {
  const trimmed = command.trim();
  if (!trimmed) return { ok: false, error: "Command cannot be empty" };
  try {
    const res = await invoke<{ path: string }>("harness_resolve_provider", {
      provider: "custom",
      command: trimmed,
    });
    return { ok: true, path: res?.path ?? trimmed };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
