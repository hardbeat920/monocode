import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addProjectMemoryEntry,
  applyProjectMemoryToTurn,
  invalidateProjectMemoryCache,
  loadProjectMemory,
  parseProjectMemoryMarkdown,
  removeProjectMemoryEntry,
  serializeProjectMemoryMarkdown,
  setProjectMemoryAutoInject,
} from "./projectMemory";

const files = new Map<string, string>();
const storage = new Map<string, string>();

Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
    clear: () => {
      storage.clear();
    },
  },
  configurable: true,
});

vi.mock("../../../platform/tauri/fs", () => ({
  readTextFile: vi.fn(async (path: string) => {
    const value = files.get(path.replace(/\\/g, "/"));
    if (value === undefined) throw new Error("ENOENT");
    return value;
  }),
  writeTextFile: vi.fn(async (path: string, content: string) => {
    files.set(path.replace(/\\/g, "/"), content);
  }),
}));

describe("projectMemory", () => {
  beforeEach(() => {
    files.clear();
    invalidateProjectMemoryCache();
    localStorage.clear();
  });

  it("parses and serializes markdown bullets with optional topics", () => {
    const entries = parseProjectMemoryMarkdown(
      "# Project Memory\n\n- [Build] Always run cargo fmt\n- Use PowerShell on Windows\n",
    );
    expect(entries).toEqual([
      { id: "mem-0", topic: "Build", fact: "Always run cargo fmt" },
      { id: "mem-1", fact: "Use PowerShell on Windows" },
    ]);
    expect(serializeProjectMemoryMarkdown(entries)).toBe(
      "# Project Memory\n\n- [Build] Always run cargo fmt\n- Use PowerShell on Windows\n",
    );
  });

  it("adds, deduplicates, removes, and auto-injects project memory", async () => {
    await addProjectMemoryEntry("/repo", "Use vitest for unit tests", "Testing");
    await addProjectMemoryEntry("/repo", "Use vitest for unit tests", "Testing");
    await addProjectMemoryEntry("/repo", "Never use --no-verify");

    const loaded = await loadProjectMemory("/repo", true);
    expect(loaded).toHaveLength(2);

    const injected = await applyProjectMemoryToTurn("Fix the build", "/repo");
    expect(injected).toContain("<project_memory>");
    expect(injected).toContain("- [Testing] Use vitest for unit tests");
    expect(injected).toContain("Fix the build");

    // Does not double-inject
    expect(await applyProjectMemoryToTurn(injected, "/repo")).toBe(injected);

    // Respects auto-inject toggle
    setProjectMemoryAutoInject("/repo", false);
    expect(await applyProjectMemoryToTurn("Fix the build", "/repo")).toBe(
      "Fix the build",
    );

    const afterRemove = await removeProjectMemoryEntry("/repo", loaded[0].id);
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0].fact).toBe("Never use --no-verify");
  });
});
