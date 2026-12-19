import { classifyVersionTransition } from "./releaseNotes";

const INSTALLED_UPDATE_KEY = "pulsecode.installedUpdate";
export const LAST_SEEN_VERSION_KEY = "pulsecode.lastSeenVersion";

export type UpdateNoticeStore = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

export type InstalledUpdate = {
  version: string;
  previousVersion?: string;
  notes?: string;
};

export type RememberInstalledUpdateOptions = {
  previousVersion?: string;
  notes?: string;
};

function isStoreLike(value: unknown): value is UpdateNoticeStore {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as UpdateNoticeStore).getItem === "function" &&
    typeof (value as UpdateNoticeStore).setItem === "function" &&
    typeof (value as UpdateNoticeStore).removeItem === "function"
  );
}

export function rememberInstalledUpdate(
  version: string,
  optionsOrStore?: RememberInstalledUpdateOptions | UpdateNoticeStore,
  maybeStore?: UpdateNoticeStore,
): void {
  const store = isStoreLike(optionsOrStore) ? optionsOrStore : maybeStore;
  const options = isStoreLike(optionsOrStore) ? undefined : optionsOrStore;
  const normalized = version.trim();
  if (!normalized) return;

  const previousVersion = options?.previousVersion?.trim() || undefined;
  const notes = options?.notes?.trim() || undefined;
  const payload: InstalledUpdate = { version: normalized };
  if (previousVersion) payload.previousVersion = previousVersion;
  if (notes) payload.notes = notes;

  try {
    const target = store ?? window.localStorage;
    target.setItem(INSTALLED_UPDATE_KEY, JSON.stringify(payload));
  } catch {
    return;
  }
}

export function consumeInstalledUpdate(
  store?: UpdateNoticeStore,
): InstalledUpdate | null {
  try {
    const target = store ?? window.localStorage;
    const stored = target.getItem(INSTALLED_UPDATE_KEY);
    if (stored == null) return null;
    target.removeItem(INSTALLED_UPDATE_KEY);
    return parseInstalledUpdate(JSON.parse(stored));
  } catch {
    return null;
  }
}

export function readLastSeenVersion(
  store?: UpdateNoticeStore,
): string | null {
  try {
    const target = store ?? window.localStorage;
    const stored = target.getItem(LAST_SEEN_VERSION_KEY);
    const trimmed = stored?.trim();
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

export function writeLastSeenVersion(
  version: string,
  store?: UpdateNoticeStore,
): void {
  const normalized = version.trim();
  if (!normalized || normalized === "0.0.0") return;
  try {
    const target = store ?? window.localStorage;
    target.setItem(LAST_SEEN_VERSION_KEY, normalized);
  } catch {
    return;
  }
}

/**
 * Reconciles the current binary version against any pending updater marker and
 * persistent `pulsecode.lastSeenVersion`. Returns an `InstalledUpdate` only for
 * a verified forward upgrade (never on fresh installs, same-version restarts,
 * cancelled installer relaunches, window transfers, or rollbacks).
 */
export function reconcileAppVersionOnBoot(
  currentVersion: string,
  options?: {
    windowTransfer?: boolean;
    store?: UpdateNoticeStore;
    changelog?: string;
  },
): InstalledUpdate | null {
  const curr = currentVersion.trim();
  if (!curr || curr === "0.0.0") return null;
  if (options?.windowTransfer) return null;

  const store = options?.store;
  const consumed = consumeInstalledUpdate(store);
  const matchedConsumed =
    consumed && consumed.version === curr ? consumed : null;
  const lastSeen = readLastSeenVersion(store);

  writeLastSeenVersion(curr, store);

  if (matchedConsumed) {
    const previousVersion =
      matchedConsumed.previousVersion ??
      (lastSeen && lastSeen !== curr ? lastSeen : undefined);
    if (
      previousVersion &&
      classifyVersionTransition(previousVersion, curr, options?.changelog) ===
        "downgrade"
    ) {
      return null;
    }
    const result: InstalledUpdate = { version: curr };
    if (previousVersion && previousVersion !== curr) {
      result.previousVersion = previousVersion;
    }
    if (matchedConsumed.notes) result.notes = matchedConsumed.notes;
    return result;
  }

  if (lastSeen && lastSeen !== curr) {
    if (
      classifyVersionTransition(lastSeen, curr, options?.changelog) ===
      "upgrade"
    ) {
      return {
        version: curr,
        previousVersion: lastSeen,
      };
    }
  }

  return null;
}

function parseInstalledUpdate(raw: unknown): InstalledUpdate | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const version = record.version;
  if (typeof version !== "string" || !version.trim()) return null;
  const parsed: InstalledUpdate = { version: version.trim() };
  if (
    typeof record.previousVersion === "string" &&
    record.previousVersion.trim()
  ) {
    parsed.previousVersion = record.previousVersion.trim();
  }
  if (typeof record.notes === "string" && record.notes.trim()) {
    parsed.notes = record.notes.trim();
  }
  return parsed;
}
