import { describe, expect, it, vi } from "vitest";
import { createSingleflight, resolveGitBinary } from "./git-exec";

describe("resolveGitBinary", () => {
  it("prefers direct macOS Command Line Tools git over /usr/bin/git shim", () => {
    const resolved = resolveGitBinary(
      "darwin",
      "/usr/bin:/bin",
      (p) =>
        p === "/usr/bin/git" ||
        p === "/Library/Developer/CommandLineTools/usr/bin/git",
    );
    expect(resolved).toBe("/Library/Developer/CommandLineTools/usr/bin/git");
  });

  it("falls back to bare git when no candidate exists on PATH", () => {
    expect(resolveGitBinary("linux", "/nonexistent", () => false)).toBe("git");
  });
});

describe("createSingleflight", () => {
  it("coalesces concurrent calls for the same key and separates distinct keys", async () => {
    const sf = createSingleflight<string>();
    let releaseA!: (value: string) => void;
    const loaderA = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseA = resolve;
        }),
    );
    const loaderB = vi.fn(async () => "b");

    const p1 = sf.run("/repo-a", loaderA);
    const p2 = sf.run("/repo-a", loaderA);
    const pB = sf.run("/repo-b", loaderB);

    expect(p1).toBe(p2);
    expect(loaderA).toHaveBeenCalledTimes(1);
    expect(loaderB).toHaveBeenCalledTimes(1);

    releaseA("a");
    expect(await Promise.all([p1, p2, pB])).toEqual(["a", "a", "b"]);
  });

  it("starts a fresh load after invalidate", async () => {
    const sf = createSingleflight<number>();
    let releaseFirst!: (value: number) => void;
    const first = sf.run(
      "/repo",
      () =>
        new Promise<number>((resolve) => {
          releaseFirst = resolve;
        }),
    );
    sf.invalidate("/repo");
    const second = sf.run("/repo", async () => 2);
    expect(second).not.toBe(first);
    releaseFirst(1);
    expect(await first).toBe(1);
    expect(await second).toBe(2);
  });
});
