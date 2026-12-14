// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  migrateLegacyStorageKeys,
  readMigratedStorage,
  readStorageWithLegacy,
} from "./storageMigration";

describe("readMigratedStorage", () => {
  beforeEach(() => localStorage.clear());

  it("reads the new key first", () => {
    localStorage.setItem("pulsecode.x", "new");
    localStorage.setItem("monocode.x", "old");
    expect(readMigratedStorage("pulsecode.x", "monocode.x")).toBe("new");
  });

  it("falls back to the legacy key and copies it forward once", () => {
    localStorage.setItem("monocode.x", "old");
    expect(readMigratedStorage("pulsecode.x", "monocode.x")).toBe("old");
    expect(localStorage.getItem("pulsecode.x")).toBe("old");
    expect(localStorage.getItem("monocode.x")).toBe("old");
  });

  it("returns null when neither exists", () => {
    expect(readMigratedStorage("pulsecode.x", "monocode.x")).toBeNull();
  });
});

describe("migrateLegacyStorageKeys", () => {
  beforeEach(() => localStorage.clear());

  it("copies brand-prefixed and renamed keys forward without deleting them", () => {
    localStorage.setItem("monocode.lastModel", "old-model");
    localStorage.setItem("monocode:project-chat-backgrounds", '{"p":"a.png"}');
    localStorage.setItem("monocode:mono-roster", "[]");
    localStorage.setItem("pulsecode.monosEnabled", "1");

    expect(migrateLegacyStorageKeys()).toBeGreaterThanOrEqual(4);

    expect(localStorage.getItem("pulsecode.lastModel")).toBe("old-model");
    expect(localStorage.getItem("pulsecode:project-chat-backgrounds")).toBe(
      '{"p":"a.png"}',
    );
    expect(localStorage.getItem("pulsecode:pulse-roster")).toBe("[]");
    expect(localStorage.getItem("pulsecode.pulseAgentsEnabled")).toBe("1");
    // The old entries stay readable for an older build in this profile.
    expect(localStorage.getItem("monocode.lastModel")).toBe("old-model");
    expect(localStorage.getItem("pulsecode.monosEnabled")).toBe("1");
  });

  it("does not overwrite a value already stored under the new key", () => {
    localStorage.setItem("monocode.lastModel", "old-model");
    localStorage.setItem("pulsecode.lastModel", "new-model");

    migrateLegacyStorageKeys();

    expect(localStorage.getItem("pulsecode.lastModel")).toBe("new-model");
  });
});

describe("readStorageWithLegacy", () => {
  beforeEach(() => localStorage.clear());

  it("falls back to the old brand prefix for unchanged keys", () => {
    localStorage.setItem("monocode.notesEnabled", "1");
    expect(readStorageWithLegacy("pulsecode.notesEnabled")).toBe("1");
  });

  it("falls back to the previous mono-named key", () => {
    localStorage.setItem("pulsecode.railMonosPinned", "1");
    expect(readStorageWithLegacy("pulsecode.railPulseAgentsPinned")).toBe("1");
  });
});
