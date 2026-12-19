import { describe, expect, it } from "vitest";
import {
  LAST_SEEN_VERSION_KEY,
  consumeInstalledUpdate,
  reconcileAppVersionOnBoot,
  rememberInstalledUpdate,
  type UpdateNoticeStore,
} from "./updateNotice";

function memoryStore(): UpdateNoticeStore {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

describe("installed update marker", () => {
  it("is consumed once", () => {
    const store = memoryStore();
    rememberInstalledUpdate("0.1.23", store);
    expect(consumeInstalledUpdate(store)).toEqual({ version: "0.1.23" });
    expect(consumeInstalledUpdate(store)).toBeNull();
  });

  it.each(["", "   "])("does not store blank version %j", (version) => {
    const store = memoryStore();
    rememberInstalledUpdate(version, store);
    expect(consumeInstalledUpdate(store)).toBeNull();
  });

  it.each(["not json", "{}", '{"version":3}', '{"version":""}'])(
    "removes malformed marker %j",
    (value) => {
      const store = memoryStore();
      store.setItem("pulsecode.installedUpdate", value);
      expect(consumeInstalledUpdate(store)).toBeNull();
      expect(store.getItem("pulsecode.installedUpdate")).toBeNull();
    },
  );

  it("treats missing storage as no marker", () => {
    expect(consumeInstalledUpdate(memoryStore())).toBeNull();
  });

  it.each(["getItem", "setItem", "removeItem"] as const)(
    "contains %s storage errors",
    (method) => {
      const store = memoryStore();
      store[method] = () => {
        throw new Error("storage unavailable");
      };
      expect(() => rememberInstalledUpdate("0.1.23", store)).not.toThrow();
      expect(() => consumeInstalledUpdate(store)).not.toThrow();
    },
  );

  it("preserves optional previousVersion and notes", () => {
    const store = memoryStore();
    rememberInstalledUpdate(
      "0.1.4",
      { previousVersion: "0.1.2", notes: "### Added\n- Great feature" },
      store,
    );
    expect(consumeInstalledUpdate(store)).toEqual({
      version: "0.1.4",
      previousVersion: "0.1.2",
      notes: "### Added\n- Great feature",
    });
  });
});

const changelogFixture = [
  "## [0.1.4] - 2026-12-12",
  "### Added",
  "- Auto popup comparison",
  "",
  "## [0.1.3] - 2026-12-11",
  "### Added",
  "- In-app updater",
  "",
  "## [0.1.2] - 2026-12-10",
  "### Fixed",
  "- Updater fix",
  "",
  "## [0.1.1] - 2026-12-09",
  "### Added",
  "- PulseCode launch",
  "",
  "## [0.16.0] - 2026-10-19",
  "### Added",
  "- Legacy release",
].join("\n");

describe("reconcileAppVersionOnBoot", () => {
  it("records version silently on fresh install without triggering dialog", () => {
    const store = memoryStore();
    const result = reconcileAppVersionOnBoot("0.1.3", {
      store,
      changelog: changelogFixture,
    });
    expect(result).toBeNull();
    expect(store.getItem(LAST_SEEN_VERSION_KEY)).toBe("0.1.3");
  });

  it("returns consumed marker when installed version matches current binary", () => {
    const store = memoryStore();
    store.setItem(LAST_SEEN_VERSION_KEY, "0.1.1");
    rememberInstalledUpdate(
      "0.1.3",
      { previousVersion: "0.1.1", notes: "Custom release notes" },
      store,
    );

    const result = reconcileAppVersionOnBoot("0.1.3", {
      store,
      changelog: changelogFixture,
    });

    expect(result).toEqual({
      version: "0.1.3",
      previousVersion: "0.1.1",
      notes: "Custom release notes",
    });
    expect(store.getItem(LAST_SEEN_VERSION_KEY)).toBe("0.1.3");
    expect(
      reconcileAppVersionOnBoot("0.1.3", { store, changelog: changelogFixture }),
    ).toBeNull();
  });

  it("discards stale consumed marker when installer was cancelled or aborted", () => {
    const store = memoryStore();
    store.setItem(LAST_SEEN_VERSION_KEY, "0.1.2");
    rememberInstalledUpdate(
      "0.1.3",
      { previousVersion: "0.1.2", notes: "Newer 0.1.3 notes" },
      store,
    );

    const result = reconcileAppVersionOnBoot("0.1.2", {
      store,
      changelog: changelogFixture,
    });

    expect(result).toBeNull();
    expect(consumeInstalledUpdate(store)).toBeNull();
    expect(store.getItem(LAST_SEEN_VERSION_KEY)).toBe("0.1.2");
  });

  it("detects direct .exe upgrades via lastSeenVersion even without updater marker", () => {
    const store = memoryStore();
    store.setItem(LAST_SEEN_VERSION_KEY, "0.1.1");

    const result = reconcileAppVersionOnBoot("0.1.4", {
      store,
      changelog: changelogFixture,
    });

    expect(result).toEqual({
      version: "0.1.4",
      previousVersion: "0.1.1",
    });
    expect(store.getItem(LAST_SEEN_VERSION_KEY)).toBe("0.1.4");
  });

  it("treats legacy 0.16.0 -> 0.1.2 upgrade as forward transition", () => {
    const store = memoryStore();
    store.setItem(LAST_SEEN_VERSION_KEY, "0.16.0");

    expect(
      reconcileAppVersionOnBoot("0.1.2", { store, changelog: changelogFixture }),
    ).toEqual({
      version: "0.1.2",
      previousVersion: "0.16.0",
    });
  });

  it("suppresses auto-popup on downgrades while updating lastSeenVersion", () => {
    const store = memoryStore();
    store.setItem(LAST_SEEN_VERSION_KEY, "0.1.4");

    expect(
      reconcileAppVersionOnBoot("0.1.2", { store, changelog: changelogFixture }),
    ).toBeNull();
    expect(store.getItem(LAST_SEEN_VERSION_KEY)).toBe("0.1.2");
  });

  it("skips reconciliation on transferred windows without clearing stored markers", () => {
    const store = memoryStore();
    store.setItem(LAST_SEEN_VERSION_KEY, "0.1.2");
    rememberInstalledUpdate("0.1.3", { previousVersion: "0.1.2" }, store);

    expect(
      reconcileAppVersionOnBoot("0.1.3", {
        windowTransfer: true,
        store,
        changelog: changelogFixture,
      }),
    ).toBeNull();
    expect(consumeInstalledUpdate(store)).toEqual({
      version: "0.1.3",
      previousVersion: "0.1.2",
    });
  });
});
