import { invoke } from "@tauri-apps/api/core";

export type SandboxNetworkMode = "bridge" | "none" | "host";
export type SandboxMountMode = "rw" | "ro";

export type SandboxConfig = {
  enabled: boolean;
  image: string;
  networkMode: SandboxNetworkMode;
  mountMode: SandboxMountMode;
  memoryMb: number | null;
  cpus: number | null;
  extraEnvKeys: string[];
};

export type SandboxContainer = {
  id: string;
  name: string;
  image: string;
  status: string;
  sessionId?: string | null;
};

export type DockerStatus = {
  available: boolean;
  daemonRunning: boolean;
  version?: string | null;
  error?: string | null;
  containers: SandboxContainer[];
};

export const RECOMMENDED_SANDBOX_IMAGES = [
  "node:22-bookworm-slim",
  "node:22-bookworm",
  "ubuntu:24.04",
  "python:3.12-slim",
] as const;

export const DEFAULT_SANDBOX_CONFIG: SandboxConfig = {
  enabled: false,
  image: "node:22-bookworm-slim",
  networkMode: "bridge",
  mountMode: "rw",
  memoryMb: 4096,
  cpus: 2,
  extraEnvKeys: [],
};

const CONFIG_STORAGE_KEY = "pulsecode.sandbox.config.v1";
const SESSION_OVERRIDES_KEY = "pulsecode.sandbox.sessions.v1";

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function normalizeSandboxConfig(
  raw: Partial<SandboxConfig> | null | undefined,
): SandboxConfig {
  const image =
    typeof raw?.image === "string" && raw.image.trim().length > 0
      ? raw.image.trim()
      : DEFAULT_SANDBOX_CONFIG.image;
  const networkMode: SandboxNetworkMode =
    raw?.networkMode === "none" ||
    raw?.networkMode === "host" ||
    raw?.networkMode === "bridge"
      ? raw.networkMode
      : DEFAULT_SANDBOX_CONFIG.networkMode;
  const mountMode: SandboxMountMode =
    raw?.mountMode === "ro" || raw?.mountMode === "rw"
      ? raw.mountMode
      : DEFAULT_SANDBOX_CONFIG.mountMode;
  const memoryMb =
    raw?.memoryMb === null
      ? null
      : typeof raw?.memoryMb === "number" &&
          Number.isFinite(raw.memoryMb) &&
          raw.memoryMb >= 128
        ? Math.round(raw.memoryMb)
        : DEFAULT_SANDBOX_CONFIG.memoryMb;
  const cpus =
    raw?.cpus === null
      ? null
      : typeof raw?.cpus === "number" &&
          Number.isFinite(raw.cpus) &&
          raw.cpus > 0
        ? raw.cpus
        : DEFAULT_SANDBOX_CONFIG.cpus;
  const extraEnvKeys = Array.isArray(raw?.extraEnvKeys)
    ? Array.from(
        new Set(
          raw.extraEnvKeys
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter(
              (item) =>
                item.length > 0 && !item.includes("=") && !/\s/.test(item),
            ),
        ),
      )
    : [];

  return {
    enabled: Boolean(raw?.enabled),
    image,
    networkMode,
    mountMode,
    memoryMb,
    cpus,
    extraEnvKeys,
  };
}

export function loadSandboxConfig(): SandboxConfig {
  const storage = safeStorage();
  if (!storage) return { ...DEFAULT_SANDBOX_CONFIG };
  try {
    const raw = storage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SANDBOX_CONFIG };
    return normalizeSandboxConfig(JSON.parse(raw) as Partial<SandboxConfig>);
  } catch {
    return { ...DEFAULT_SANDBOX_CONFIG };
  }
}

export function saveSandboxConfig(
  next: Partial<SandboxConfig>,
): SandboxConfig {
  const normalized = normalizeSandboxConfig(next);
  const storage = safeStorage();
  if (storage) {
    try {
      storage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // ignore storage quota failures
    }
  }
  return normalized;
}

function loadSessionOverrides(): Record<string, boolean> {
  const storage = safeStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(SESSION_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Record<string, boolean>;
  } catch {
    return {};
  }
}

export function isSessionSandboxEnabled(sessionId?: string): boolean {
  const config = loadSandboxConfig();
  if (!sessionId) return config.enabled;
  const overrides = loadSessionOverrides();
  if (typeof overrides[sessionId] === "boolean") {
    return overrides[sessionId];
  }
  return config.enabled;
}

export function setSessionSandboxEnabled(
  sessionId: string,
  enabled: boolean,
): void {
  const storage = safeStorage();
  if (!storage || !sessionId) return;
  const overrides = loadSessionOverrides();
  overrides[sessionId] = enabled;
  try {
    storage.setItem(SESSION_OVERRIDES_KEY, JSON.stringify(overrides));
  } catch {
    // ignore storage quota failures
  }
}

function isInternalProbeSession(sessionId: string): boolean {
  const lower = sessionId.toLowerCase();
  return (
    lower.startsWith("probe") ||
    lower.startsWith("auth") ||
    lower.includes("catalog") ||
    lower.includes("-skills-") ||
    lower.endsWith("-text")
  );
}

/**
 * Resolve the sandbox configuration to pass to `harness_spawn` for a given
 * child/session ID, or `undefined` if host execution should be used.
 */
export function resolveSandboxForSpawn(
  sessionId: string,
): SandboxConfig | undefined {
  if (isInternalProbeSession(sessionId)) return undefined;
  const config = loadSandboxConfig();
  const enabled = isSessionSandboxEnabled(sessionId);
  if (!enabled) return undefined;
  return { ...config, enabled: true };
}

export function fetchDockerStatus(): Promise<DockerStatus> {
  return invoke<DockerStatus>("sandbox_status");
}

export function testSandboxImage(image: string): Promise<string> {
  return invoke<string>("sandbox_test_image", { image });
}

export function killSandboxContainer(containerId: string): Promise<void> {
  return invoke<void>("sandbox_kill_container", { containerId });
}
