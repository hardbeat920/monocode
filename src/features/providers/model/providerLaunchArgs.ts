import type { HarnessId } from "../../sessions/model/session";
import { schedulePreferencesMirror } from "../../settings/model/kvPreferences";

const STORAGE_KEY = "pulsecode.providerLaunchArgs.v1";

type StoredLaunchArgs = Partial<Record<HarnessId, string>>;

function readStoredLaunchArgs(): StoredLaunchArgs {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(value).filter(([, args]) => typeof args === "string"),
    ) as StoredLaunchArgs;
  } catch {
    return {};
  }
}

export interface ParsedLaunchArgs {
  args: string[];
  error?: string;
}

/**
 * Splits a shell-style argument string into argv tokens.
 * Supports single quotes, double quotes, and backslash escapes.
 * Returns an error if a quote is left unclosed.
 */
export function parseLaunchArgs(raw: string): ParsedLaunchArgs {
  const args: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\" && i + 1 < raw.length) {
        const next = raw[i + 1];
        if (next === '"' || next === "\\") {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (ch === "\\" && i + 1 < raw.length) {
      current += raw[i + 1];
      inToken = true;
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        args.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    return {
      args: [],
      error: `Unclosed ${quote === "'" ? "single" : "double"} quote in launch arguments.`,
    };
  }

  if (inToken) {
    args.push(current);
  }

  return { args };
}

export function loadProviderLaunchArgs(provider: HarnessId): string {
  const value = readStoredLaunchArgs()[provider];
  return typeof value === "string" ? value.trim() : "";
}

export function saveProviderLaunchArgs(
  provider: HarnessId,
  raw: string,
): boolean {
  try {
    const stored = readStoredLaunchArgs();
    const trimmed = raw.trim();
    if (trimmed) stored[provider] = trimmed;
    else delete stored[provider];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    schedulePreferencesMirror();
    return true;
  } catch {
    return false;
  }
}

export function resolveProviderLaunchArgs(provider: HarnessId): string[] {
  const raw = loadProviderLaunchArgs(provider);
  if (!raw) return [];
  const parsed = parseLaunchArgs(raw);
  return parsed.error ? [] : parsed.args;
}
