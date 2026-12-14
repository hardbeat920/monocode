import { describe, expect, it } from "vitest";
import {
  effectiveRuntimeMode,
  runtimeModesForHarness,
} from "./session";

describe("runtime modes", () => {
  it("offers AI review only where the CLI natively reviews actions", () => {
    expect(runtimeModesForHarness("claude")).toEqual([
      "supervised",
      "auto-accept-edits",
      "auto",
      "full-access",
    ]);
    expect(runtimeModesForHarness("codex")).toContain("auto");
    expect(runtimeModesForHarness("grok")).toContain("auto");
    for (const harness of [
      "devin",
      "cursor",
      "opencode",
      "hermes",
      "antigravity",
      "pi",
      "omp",
      "gemini",
      "copilot",
      "custom",
    ] as const) {
      expect(runtimeModesForHarness(harness)).not.toContain("auto");
    }
  });

  it("shows a saved unsupported auto mode as accepted edits", () => {
    for (const harness of ["devin", "opencode", "pi", "omp"] as const) {
      expect(effectiveRuntimeMode(harness, "auto")).toBe("auto-accept-edits");
      expect(effectiveRuntimeMode(harness, "full-access")).toBe("full-access");
    }
    expect(effectiveRuntimeMode("claude", "auto")).toBe("auto");
  });
});
