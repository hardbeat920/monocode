// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadComposerAutocorrect,
  loadMaskEmails,
  loadShowRemainingUsage,
  saveComposerAutocorrect,
  saveMaskEmails,
  saveShowRemainingUsage,
  subscribeComposerAutocorrect,
  subscribeMaskEmails,
  subscribeShowRemainingUsage,
} from "./displayPrefs";

const prefs = [
  {
    name: "show remaining usage",
    key: "pulsecode.showRemainingUsage",
    defaultValue: false,
    load: loadShowRemainingUsage,
    save: saveShowRemainingUsage,
    subscribe: subscribeShowRemainingUsage,
  },
  {
    name: "mask emails",
    key: "pulsecode.maskEmails",
    defaultValue: true,
    load: loadMaskEmails,
    save: saveMaskEmails,
    subscribe: subscribeMaskEmails,
  },
  {
    name: "composer autocorrect",
    key: "pulsecode.composerAutocorrect",
    defaultValue: true,
    load: loadComposerAutocorrect,
    save: saveComposerAutocorrect,
    subscribe: subscribeComposerAutocorrect,
  },
];

afterEach(() => {
  vi.restoreAllMocks();
  prefs.forEach((pref) => pref.save(pref.defaultValue));
  localStorage.clear();
});

describe.each(prefs)("$name preference", (pref) => {
  it("uses its default and notifies this window when saved", () => {
    const listener = vi.fn();
    const unsubscribe = pref.subscribe(listener);
    expect(pref.load()).toBe(pref.defaultValue);

    const value = !pref.defaultValue;
    pref.save(value);

    expect(pref.load()).toBe(value);
    expect(localStorage.getItem(pref.key)).toBe(value ? "1" : "0");
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("keeps the saved value in memory when storage rejects the write", () => {
    // happy-dom 21's Storage is a Proxy whose `deleteProperty` trap ignores
    // properties on the target, so `vi.restoreAllMocks()` cannot remove a
    // `vi.spyOn(localStorage, "setItem")` spy. Swap the method explicitly and
    // restore it even if the assertions fail, so the spy cannot leak.
    const setItem = localStorage.setItem;
    Object.defineProperty(localStorage, "setItem", {
      configurable: true,
      writable: true,
      value: () => {
        throw new Error("quota");
      },
    });
    try {
      const listener = vi.fn();
      const unsubscribe = pref.subscribe(listener);
      listener.mockImplementation(() => expect(pref.load()).toBe(true));

      pref.save(true);

      expect(listener).toHaveBeenCalledTimes(1);
      expect(pref.load()).toBe(true);
      unsubscribe();
      pref.save(false);
      expect(pref.load()).toBe(false);
    } finally {
      Object.defineProperty(localStorage, "setItem", {
        configurable: true,
        writable: true,
        value: setItem,
      });
    }
  });

  it("follows a change saved in another window", () => {
    const listener = vi.fn();
    const unsubscribe = pref.subscribe(listener);

    const value = !pref.defaultValue;
    localStorage.setItem(pref.key, value ? "1" : "0");
    window.dispatchEvent(new StorageEvent("storage", { key: pref.key }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(pref.load()).toBe(value);

    window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" }));
    expect(listener).toHaveBeenCalledTimes(1);

    localStorage.removeItem(pref.key);
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(pref.load()).toBe(pref.defaultValue);
    unsubscribe();
  });
});
