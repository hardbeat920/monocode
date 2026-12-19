import { invoke } from "@tauri-apps/api/core";

export type KvPreferenceEntry = {
  key: string;
  valueJson: string;
  updatedAt: number;
};

export type KvPreferenceWrite = {
  key: string;
  valueJson: string;
};

const EPHEMERAL_KEYS = new Set([
  "pulsecode.measureNavigation",
  "pulsecode.installedUpdate",
  "pulsecode.soundsEnabledAt",
]);

const MIRROR_DEBOUNCE_MS = 400;
const MIRROR_MAX_BATCH = 512;

let lastSynced = new Map<string, string>();
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let flushInFlight: Promise<void> | null = null;
let lifecycleInstalled = false;

export function isTauriPreferenceRuntime(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(
    (window as unknown as { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__,
  );
}

export function isMirroredPreferenceKey(key: string): boolean {
  return (
    key.startsWith("pulsecode.") &&
    key.length <= 256 &&
    !EPHEMERAL_KEYS.has(key)
  );
}

function encodeRawPreference(raw: string): string {
  return JSON.stringify(raw);
}

function decodeRawPreference(valueJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(valueJson);
    return typeof parsed === "string" ? parsed : JSON.stringify(parsed);
  } catch {
    return null;
  }
}

function readMirroredLocalEntries(): Map<string, string> {
  const entries = new Map<string, string>();
  if (typeof localStorage === "undefined") return entries;
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !isMirroredPreferenceKey(key)) continue;
      const raw = localStorage.getItem(key);
      if (raw != null) entries.set(key, raw);
    }
  } catch {
    // ignore storage access failures in restricted frames
  }
  return entries;
}

/**
 * Hydrate missing `localStorage` keys from SQLite `kv_preferences` and push
 * existing local keys up to SQLite on startup without clobbering synchronous
 * WebView settings.
 */
export async function syncPreferencesWithSqlite(): Promise<{
  restoredKeys: string[];
  pushedCount: number;
}> {
  if (!isTauriPreferenceRuntime()) {
    return { restoredKeys: [], pushedCount: 0 };
  }

  const remoteRows = await invoke<KvPreferenceEntry[]>("preferences_get_all");
  const remoteMap = new Map<string, string>();
  for (const row of remoteRows) {
    if (!isMirroredPreferenceKey(row.key)) continue;
    const raw = decodeRawPreference(row.valueJson);
    if (raw != null) remoteMap.set(row.key, raw);
  }

  const localMap = readMirroredLocalEntries();
  const restoredKeys: string[] = [];
  for (const [key, value] of remoteMap) {
    if (localMap.has(key)) continue;
    try {
      localStorage.setItem(key, value);
      localMap.set(key, value);
      restoredKeys.push(key);
    } catch {
      // quota / private storage
    }
  }

  const toPush: KvPreferenceWrite[] = [];
  for (const [key, raw] of localMap) {
    if (remoteMap.get(key) === raw) continue;
    toPush.push({ key, valueJson: encodeRawPreference(raw) });
  }

  for (let i = 0; i < toPush.length; i += MIRROR_MAX_BATCH) {
    await invoke("preferences_set_batch", {
      entries: toPush.slice(i, i + MIRROR_MAX_BATCH),
    });
  }

  lastSynced = new Map(localMap);
  return { restoredKeys, pushedCount: toPush.length };
}

/** Persist any changed or removed mirrored `localStorage` keys into SQLite. */
export async function flushPreferencesMirror(): Promise<void> {
  if (!isTauriPreferenceRuntime()) return;
  if (debounceTimer !== undefined) {
    clearTimeout(debounceTimer);
    debounceTimer = undefined;
  }
  if (flushInFlight) return flushInFlight;

  const work = (async () => {
    const current = readMirroredLocalEntries();
    const writes: KvPreferenceWrite[] = [];
    const deletes: string[] = [];

    for (const [key, raw] of current) {
      if (lastSynced.get(key) !== raw) {
        writes.push({ key, valueJson: encodeRawPreference(raw) });
      }
    }
    for (const key of lastSynced.keys()) {
      if (!current.has(key)) deletes.push(key);
    }

    for (let i = 0; i < writes.length; i += MIRROR_MAX_BATCH) {
      await invoke("preferences_set_batch", {
        entries: writes.slice(i, i + MIRROR_MAX_BATCH),
      });
    }
    for (const key of deletes) {
      await invoke("preferences_delete", { key });
    }
    lastSynced = new Map(current);
  })();

  flushInFlight = work.finally(() => {
    flushInFlight = null;
  });
  return flushInFlight;
}

/** Queue a debounced differential sync to SQLite `kv_preferences`. */
export function schedulePreferencesMirror(): void {
  if (!isTauriPreferenceRuntime()) return;
  if (debounceTimer !== undefined) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined;
    void flushPreferencesMirror().catch(() => undefined);
  }, MIRROR_DEBOUNCE_MS);
}

/** Flush mirrored preferences whenever the desktop window hides or unloads. */
export function installPreferencesMirrorLifecycle(): () => void {
  if (typeof window === "undefined" || lifecycleInstalled) return () => {};
  lifecycleInstalled = true;
  const onHidden = () => {
    if (document.visibilityState === "hidden") {
      void flushPreferencesMirror().catch(() => undefined);
    }
  };
  const onUnload = () => {
    void flushPreferencesMirror().catch(() => undefined);
  };
  document.addEventListener("visibilitychange", onHidden);
  window.addEventListener("pagehide", onUnload);
  window.addEventListener("beforeunload", onUnload);
  return () => {
    lifecycleInstalled = false;
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", onUnload);
    window.removeEventListener("beforeunload", onUnload);
  };
}

export function resetPreferencesMirrorForTest(): void {
  if (debounceTimer !== undefined) {
    clearTimeout(debounceTimer);
    debounceTimer = undefined;
  }
  lastSynced = new Map();
  flushInFlight = null;
}
