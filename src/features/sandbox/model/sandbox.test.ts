import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SANDBOX_CONFIG,
  isSessionSandboxEnabled,
  loadSandboxConfig,
  normalizeSandboxConfig,
  resolveSandboxForSpawn,
  saveSandboxConfig,
  setSessionSandboxEnabled,
} from "./sandbox";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("sandbox model", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage());
  });

  it("normalizes invalid sandbox config values back to safe defaults", () => {
    const normalized = normalizeSandboxConfig({
      enabled: true,
      image: "   ",
      networkMode: "invalid" as never,
      mountMode: "rx" as never,
      memoryMb: 16,
      cpus: -2,
      extraEnvKeys: ["FOO=bar", "GOOD_KEY", "BAD KEY", "GOOD_KEY"],
    });

    expect(normalized).toEqual({
      enabled: true,
      image: DEFAULT_SANDBOX_CONFIG.image,
      networkMode: "bridge",
      mountMode: "rw",
      memoryMb: DEFAULT_SANDBOX_CONFIG.memoryMb,
      cpus: DEFAULT_SANDBOX_CONFIG.cpus,
      extraEnvKeys: ["GOOD_KEY"],
    });
  });

  it("persists global config and per-session overrides", () => {
    saveSandboxConfig({
      enabled: false,
      image: "ubuntu:24.04",
      networkMode: "none",
    });
    expect(loadSandboxConfig().image).toBe("ubuntu:24.04");
    expect(isSessionSandboxEnabled("sess-1")).toBe(false);

    setSessionSandboxEnabled("sess-1", true);
    expect(isSessionSandboxEnabled("sess-1")).toBe(true);
    expect(resolveSandboxForSpawn("sess-1")).toMatchObject({
      enabled: true,
      image: "ubuntu:24.04",
      networkMode: "none",
    });
  });

  it("never sandboxes internal probe/catalog/auth child sessions", () => {
    saveSandboxConfig({ enabled: true });
    expect(resolveSandboxForSpawn("probe-codex-1")).toBeUndefined();
    expect(resolveSandboxForSpawn("auth-claude")).toBeUndefined();
    expect(resolveSandboxForSpawn("pi-catalog-models")).toBeUndefined();
    expect(resolveSandboxForSpawn("sess-real-user")).toMatchObject({
      enabled: true,
    });
  });
});
