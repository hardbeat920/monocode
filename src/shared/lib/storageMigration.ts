/**
 * Rebrand-safe access to browser preferences.
 *
 * Keys moved from the `monocode.*`/`monocode:` prefixes to `pulsecode.*`/
 * `pulsecode:`, and a few keys that named the old agent were renamed again.
 * Reads fall back to the legacy entry and copy it forward; nothing is deleted,
 * so an older build in the same profile still finds its data.
 */

/** Canonical key → the intermediate key it replaced. */
const PRIOR_KEYS: Readonly<Record<string, string>> = {
  "pulsecode.pulseAgentsEnabled": "pulsecode.monosEnabled",
  "pulsecode.railPulseAgentsPinned": "pulsecode.railMonosPinned",
  "pulsecode.pulseAgentMenuBarIcon": "pulsecode.monoMenuBarIcon",
  "pulsecode:pulse-roster": "monocode:mono-roster",
  "pulsecode:pulse-handed": "monocode:mono-handed",
  "pulsecode:pulse-rotations": "monocode:mono-rotations",
  "pulsecode:pulse-declined-habits": "monocode:mono-declined-habits",
  "pulsecode:open-pulse-agent": "monocode:open-mono",
};

const CURRENT_COLON_PREFIX = "pulsecode:";
const CURRENT_DOT_PREFIX = "pulsecode.";
const LEGACY_COLON_PREFIX = "monocode:";
const LEGACY_DOT_PREFIX = "monocode.";

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function copyIfMissing(key: string, legacyKey: string): number {
  if (safeGet(key) !== null) return 0;
  const legacy = safeGet(legacyKey);
  if (legacy === null) return 0;
  try {
    localStorage.setItem(key, legacy);
    return 1;
  } catch {
    // Private mode/quota: the value still reads from its legacy entry.
    return 0;
  }
}

/** Reads `key`, falling back to `legacyKey` and copying it forward once. */
export function readMigratedStorage(
  key: string,
  legacyKey: string,
): string | null {
  if (typeof localStorage === "undefined") return null;
  const current = safeGet(key);
  if (current !== null) return current;
  const legacy = safeGet(legacyKey);
  if (legacy === null) return null;
  try {
    localStorage.setItem(key, legacy);
  } catch {
    // Private mode/quota: still return the value for this session.
  }
  return legacy;
}

/** Every legacy key that may hold the value for `key`, newest first. */
export function legacyStorageKeys(key: string): string[] {
  const keys: string[] = [];
  const prior = PRIOR_KEYS[key];
  if (prior) keys.push(prior);
  if (key.startsWith(CURRENT_COLON_PREFIX)) {
    keys.push(
      `${LEGACY_COLON_PREFIX}${key.slice(CURRENT_COLON_PREFIX.length)}`,
    );
  } else if (key.startsWith(CURRENT_DOT_PREFIX)) {
    keys.push(`${LEGACY_DOT_PREFIX}${key.slice(CURRENT_DOT_PREFIX.length)}`);
  }
  return keys;
}

/** Reads `key`, falling back through every legacy spelling it ever had. */
export function readStorageWithLegacy(key: string): string | null {
  if (typeof localStorage === "undefined") return null;
  const current = safeGet(key);
  if (current !== null) return current;
  for (const legacyKey of legacyStorageKeys(key)) {
    const value = readMigratedStorage(key, legacyKey);
    if (value !== null) return value;
  }
  return null;
}

const PRIOR_KEY_PAIRS: ReadonlyArray<readonly [string, string]> =
  Object.entries(PRIOR_KEYS);

/**
 * Copies every legacy browser preference forward to its canonical key.
 *
 * Run once before the workspace reads settings. Legacy entries stay in place;
 * a legacy key that was only a migration source (for example
 * `monocode:project-agents`) is left to the owner that consumes it.
 */
export function migrateLegacyStorageKeys(): number {
  if (typeof localStorage === "undefined") return 0;
  let copied = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key) keys.push(key);
    }
    for (const key of keys) {
      if (key.startsWith(LEGACY_COLON_PREFIX)) {
        copied += copyIfMissing(
          `${CURRENT_COLON_PREFIX}${key.slice(LEGACY_COLON_PREFIX.length)}`,
          key,
        );
      } else if (key.startsWith(LEGACY_DOT_PREFIX)) {
        copied += copyIfMissing(
          `${CURRENT_DOT_PREFIX}${key.slice(LEGACY_DOT_PREFIX.length)}`,
          key,
        );
      }
    }
  } catch {
    // Storage unavailable: later reads fall back on their own.
  }
  for (const [current, previous] of PRIOR_KEY_PAIRS) {
    copied += copyIfMissing(current, previous);
    // The intermediate key may itself have carried the old brand prefix.
    if (previous.startsWith(CURRENT_DOT_PREFIX)) {
      copied += copyIfMissing(
        current,
        `${LEGACY_DOT_PREFIX}${previous.slice(CURRENT_DOT_PREFIX.length)}`,
      );
    }
  }
  return copied;
}
