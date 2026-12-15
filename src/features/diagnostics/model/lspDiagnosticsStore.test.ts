import { beforeEach, describe, expect, it } from "vitest";
import {
  applyWorkspaceCheckResult,
  getFileLspDiagnostics,
  getWorkspaceDiagnostics,
  getWorkspaceErrorCountsByPath,
  normalizeDiagnosticPath,
  resetDiagnosticsStoreForTest,
  setFileDiagnostics,
  summarizeDiagnostics,
} from "./lspDiagnosticsStore";

describe("lspDiagnosticsStore", () => {
  beforeEach(() => {
    resetDiagnosticsStoreForTest();
  });

  it("normalizes Windows and POSIX paths consistently", () => {
    expect(normalizeDiagnosticPath("C:\\Users\\Repo\\src\\App.tsx")).toBe(
      "c:/Users/Repo/src/App.tsx",
    );
    expect(normalizeDiagnosticPath("c:/Users/Repo/src/App.tsx/")).toBe(
      "c:/Users/Repo/src/App.tsx",
    );
  });

  it("stores and aggregates diagnostics per workspace and file", () => {
    setFileDiagnostics("C:\\Repo", "C:\\Repo\\src\\a.ts", [
      {
        path: "C:/Repo/src/a.ts",
        startLine: 1,
        startCol: 2,
        endLine: 1,
        endCol: 5,
        severity: "error",
        code: "TS2322",
        source: "typescript",
        message: "Type mismatch",
      },
      {
        path: "C:/Repo/src/a.ts",
        startLine: 3,
        startCol: 0,
        endLine: 3,
        endCol: 4,
        severity: "warning",
        code: "TS6133",
        source: "typescript",
        message: "Unused var",
      },
    ]);

    const fileDiags = getFileLspDiagnostics("c:/Repo", "c:/Repo/src/a.ts");
    expect(fileDiags).toHaveLength(2);

    const wsDiags = getWorkspaceDiagnostics("C:\\Repo");
    expect(wsDiags).toHaveLength(2);
    expect(wsDiags[0].severity).toBe("error");

    const counts = getWorkspaceErrorCountsByPath("C:\\Repo");
    expect(counts.get("c:/Repo/src/a.ts")).toBe(1);

    expect(summarizeDiagnostics(wsDiags)).toEqual({
      errors: 1,
      warnings: 1,
      infos: 0,
      hints: 0,
      total: 2,
    });
  });

  it("replaces workspace diagnostics on check result", () => {
    setFileDiagnostics("C:/Repo", "C:/Repo/src/old.ts", [
      {
        path: "C:/Repo/src/old.ts",
        startLine: 0,
        startCol: 0,
        endLine: 0,
        endCol: 1,
        severity: "error",
        message: "Stale error",
      },
    ]);

    applyWorkspaceCheckResult({
      workspaceRoot: "C:/Repo",
      diagnostics: [
        {
          path: "C:/Repo/src/new.ts",
          startLine: 4,
          startCol: 1,
          endLine: 4,
          endCol: 2,
          severity: "error",
          message: "Fresh error",
        },
      ],
      statuses: [{ kind: "typescript", state: "ready" }],
      checkedSources: ["tsc"],
    });

    expect(getFileLspDiagnostics("C:/Repo", "C:/Repo/src/old.ts")).toHaveLength(
      0,
    );
    expect(getWorkspaceDiagnostics("C:/Repo")).toHaveLength(1);
    expect(getWorkspaceDiagnostics("C:/Repo")[0].message).toBe("Fresh error");
  });
});
