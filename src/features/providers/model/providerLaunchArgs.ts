import type { HarnessId } from "../../sessions/model/session";

const STORAGE_KEY = "monocode.providerLaunchArgs.v1";

type StoredLaunchArgs = Partial<Record<HarnessId, string>>;

function readProviderLaunchArgs(): StoredLaunchArgs {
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

export function loadProviderLaunchArgs(provider: HarnessId): string {
  return readProviderLaunchArgs()[provider]?.trim() ?? "";
}

export function saveProviderLaunchArgs(
  provider: HarnessId,
  args: string,
): boolean {
  try {
    const stored = readProviderLaunchArgs();
    const value = args.trim();
    if (value) stored[provider] = value;
    else delete stored[provider];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

/** Whitespace-separated argv; "double" or 'single' quotes keep spaces together. No shell expansion. */
export function parseLaunchArgs(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: string | null = null;
  let started = false;
  for (const char of input) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) args.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) args.push(current);
  // macOS smart dashes turn a typed "--chrome" into "—chrome"; undo that.
  return args.map((arg) => arg.replace(/^[—–]/, "--"));
}

export function providerLaunchArgs(provider: HarnessId): string[] {
  return parseLaunchArgs(loadProviderLaunchArgs(provider));
}
