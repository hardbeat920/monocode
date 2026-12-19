import { describe, expect, it, beforeEach } from "vitest";
import {
  buildLspFixPrompt,
  MAX_LSP_AUTO_FIX_RETRIES,
  nextLspAutoFixDecision,
  shouldTriggerLspAutoFixTurn,
} from "./lspAutoFix";
import {
  LSP_AUTO_FIX_DEFAULT,
  loadLspAutoFix,
  saveLspAutoFix,
} from "../../settings/model/settings";

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: { localStorage: storage },
    configurable: true,
    writable: true,
  });
}

describe("lspAutoFix", () => {
  beforeEach(() => {
    installMemoryLocalStorage();
  });

  it("persists lspAutoFix setting with default true", () => {
    expect(LSP_AUTO_FIX_DEFAULT).toBe(true);
    expect(loadLspAutoFix()).toBe(true);
    saveLspAutoFix(false);
    expect(loadLspAutoFix()).toBe(false);
    saveLspAutoFix(true);
    expect(loadLspAutoFix()).toBe(true);
  });

  it("triggers only for completed local non-habit non-child turns with edits or active retries", () => {
    expect(
      shouldTriggerLspAutoFixTurn({
        enabled: true,
        isLocalWorkspace: true,
        status: "completed",
        editedFiles: true,
        isHabit: false,
        isChildWorker: false,
        attempt: 0,
      }),
    ).toBe(true);

    expect(
      shouldTriggerLspAutoFixTurn({
        enabled: false,
        isLocalWorkspace: true,
        status: "completed",
        editedFiles: true,
        isHabit: false,
        isChildWorker: false,
        attempt: 0,
      }),
    ).toBe(false);

    expect(
      shouldTriggerLspAutoFixTurn({
        enabled: true,
        isLocalWorkspace: true,
        status: "completed",
        editedFiles: false,
        isHabit: false,
        isChildWorker: false,
        attempt: 0,
      }),
    ).toBe(false);

    expect(
      shouldTriggerLspAutoFixTurn({
        enabled: true,
        isLocalWorkspace: true,
        status: "completed",
        editedFiles: false,
        isHabit: false,
        isChildWorker: false,
        attempt: 1,
      }),
    ).toBe(true);

    expect(
      shouldTriggerLspAutoFixTurn({
        enabled: true,
        isLocalWorkspace: true,
        status: "stopped",
        editedFiles: true,
        isHabit: false,
        isChildWorker: false,
        attempt: 1,
      }),
    ).toBe(false);
  });

  it("computes next decision with max retries cap", () => {
    expect(nextLspAutoFixDecision({ errorCount: 0, attempt: 0 })).toEqual({
      action: "done_clean",
    });
    expect(nextLspAutoFixDecision({ errorCount: 3, attempt: 0 })).toEqual({
      action: "fix",
      nextAttempt: 1,
    });
    expect(
      nextLspAutoFixDecision({
        errorCount: 2,
        attempt: MAX_LSP_AUTO_FIX_RETRIES,
      }),
    ).toEqual({
      action: "done_exhausted",
    });
  });

  it("formats error diagnostics relative to workspace root and truncates above 25", () => {
    const errors = Array.from({ length: 28 }, (_, i) => ({
      path: `C:/repo/src/file${i}.ts`,
      startLine: i,
      startCol: 4,
      endLine: i,
      endCol: 8,
      severity: "error" as const,
      code: `TS${2300 + i}`,
      message: `Broken symbol ${i}`,
    }));
    const prompt = buildLspFixPrompt("C:\\repo", errors, 1, 2);
    expect(prompt).toContain("reported 28 error(s)");
    expect(prompt).toContain("auto-fix pass 1/2");
    expect(prompt).toContain("- src/file0.ts:1:5 [TS2300] Broken symbol 0");
    expect(prompt).toContain("...and 3 more error(s).");
  });
});
