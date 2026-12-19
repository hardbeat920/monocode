import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsEntry } from "../../../platform/tauri/fs";
import {
  forgetDir,
  listCachedDir,
  notifyDirsChanged,
  peekDir,
  refreshCachedDirs,
  refreshDir,
  subscribeDirsChanged,
} from "./fileTree";

const root = "/tmp/empty-project";

function entry(name: string): FsEntry {
  return {
    name,
    path: `${root}/${name}`,
    isDir: false,
    ignored: false,
  };
}

const listDir = vi.fn<(path: string) => Promise<FsEntry[]>>();

vi.mock("../../../platform/tauri/fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/tauri/fs")>();
  return {
    ...actual,
    listDir: (path: string) => listDir(path),
  };
});

describe("fileTree cache", () => {
  beforeEach(() => {
    forgetDir(root);
    listDir.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the first listing until refreshDir", async () => {
    listDir.mockResolvedValueOnce([]);
    await listCachedDir(root);
    expect(peekDir(root)).toEqual([]);

    listDir.mockResolvedValueOnce([entry("hello.ts")]);
    expect(await listCachedDir(root)).toEqual([]);
    expect(listDir).toHaveBeenCalledTimes(1);

    expect(await refreshDir(root)).toEqual([entry("hello.ts")]);
    expect(peekDir(root)).toEqual([entry("hello.ts")]);
  });

  it("refreshCachedDirs re-lists every cached folder", async () => {
    listDir.mockResolvedValueOnce([]);
    await listCachedDir(root);
    listDir.mockResolvedValueOnce([entry("created.ts")]);
    await refreshCachedDirs();
    expect(peekDir(root)).toEqual([entry("created.ts")]);
  });

  it("notifyDirsChanged refreshes the cache and tells listeners", async () => {
    vi.useFakeTimers();
    listDir.mockResolvedValueOnce([]);
    await listCachedDir(root);

    const onChange = vi.fn();
    const stop = subscribeDirsChanged(onChange);
    listDir.mockResolvedValueOnce([entry("from-agent.ts")]);
    notifyDirsChanged();
    expect(peekDir(root)).toEqual([]);

    await vi.runAllTimersAsync();
    expect(peekDir(root)).toEqual([entry("from-agent.ts")]);
    expect(onChange).toHaveBeenCalledTimes(1);
    stop();
  });

  it("scopes refreshCachedDirs and notifyDirsChanged to the affected project subtree", async () => {
    vi.useFakeTimers();
    const projectA = "/tmp/project-a";
    const projectASrc = "/tmp/project-a/src";
    const projectB = "/tmp/project-b";
    forgetDir(projectA);
    forgetDir(projectB);

    listDir.mockResolvedValue([]);
    await listCachedDir(projectA);
    await listCachedDir(projectASrc);
    await listCachedDir(projectB);
    listDir.mockClear();

    const onA = vi.fn();
    const onB = vi.fn();
    const stopA = subscribeDirsChanged(onA, projectA);
    const stopB = subscribeDirsChanged(onB, projectB);

    notifyDirsChanged(projectA);
    await vi.advanceTimersByTimeAsync(499);
    expect(listDir).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(listDir).toHaveBeenCalledTimes(2);
    expect(listDir).toHaveBeenCalledWith(projectA);
    expect(listDir).toHaveBeenCalledWith(projectASrc);
    expect(listDir).not.toHaveBeenCalledWith(projectB);
    expect(onA).toHaveBeenCalledTimes(1);
    expect(onB).not.toHaveBeenCalled();

    // Root scope "/" covers all descendants.
    listDir.mockClear();
    await refreshCachedDirs("/");
    expect(listDir).toHaveBeenCalledTimes(3);

    stopA();
    stopB();
    forgetDir(projectA);
    forgetDir(projectB);
  });
});
