import type { HarnessId } from "../../../features/sessions/model/session";

/**
 * The probed installer state for every harness. Kept free of the binary
 * resolvers so the model layer can consult it without loading the whole
 * harness integration graph.
 */
export type HarnessAvailability = Record<HarnessId, boolean>;

const AVAILABILITY_CACHE_KEY = "pulsecode.harnessAvailability.v1";

const DEFAULT_AVAILABILITY: HarnessAvailability = {
  claude: false,
  codex: false,
  cursor: false,
  grok: false,
  opencode: false,
  pi: false,
  omp: false,
  fx: false,
  hermes: false,
  antigravity: false,
  devin: false,
  gemini: false,
  copilot: false,
  aider: false,
  goose: false,
  qwen: false,
  amp: false,
  cline: false,
  kiro: false,
  roo: false,
  crush: false,
  vibe: false,
  kimi: false,
  junie: false,
  auggie: false,
  qoder: false,
  custom: false,
};

function loadCachedAvailability(): HarnessAvailability {
  try {
    const raw =
      typeof localStorage !== "undefined"
        ? localStorage.getItem(AVAILABILITY_CACHE_KEY)
        : null;
    if (!raw) return { ...DEFAULT_AVAILABILITY };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...DEFAULT_AVAILABILITY };
    }
    const next = { ...DEFAULT_AVAILABILITY };
    for (const key of Object.keys(DEFAULT_AVAILABILITY) as HarnessId[]) {
      if (typeof parsed[key] === "boolean") {
        next[key] = parsed[key];
      }
    }
    return next;
  } catch {
    return { ...DEFAULT_AVAILABILITY };
  }
}

function persistAvailability(next: HarnessAvailability): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(AVAILABILITY_CACHE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

let availability: HarnessAvailability = loadCachedAvailability();
let version = 0;
let probedAt =
  typeof localStorage !== "undefined" &&
  localStorage.getItem(AVAILABILITY_CACHE_KEY)
    ? 1
    : 0;
const listeners = new Set<() => void>();

export function emitHarnessAvailability() {
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeHarnessAvailability(
  onStoreChange: () => void,
): () => void {
  listeners.add(onStoreChange);
  return () => {
    listeners.delete(onStoreChange);
  };
}

export function getHarnessAvailabilitySnapshot(): number {
  return version;
}

export function hasProbedHarnessAvailability(): boolean {
  return probedAt > 0;
}

export function isHarnessAvailable(id: HarnessId): boolean {
  return availability[id];
}

export function setHarnessAvailability(next: HarnessAvailability): void {
  availability = next;
  persistAvailability(next);
}

export function setHarnessAvailable(id: HarnessId, ok: boolean): void {
  availability = { ...availability, [id]: ok };
  persistAvailability(availability);
}

/** When the probe last finished, or `0` before the first probe. */
export function harnessAvailabilityProbedAt(): number {
  return probedAt;
}

export function markHarnessAvailabilityProbed(): void {
  probedAt = Date.now();
}
