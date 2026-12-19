// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
  invoke: vi.fn().mockResolvedValue(undefined),
}));
import {
  ACCENT_COLOR_DEFAULT,
  CHAT_BACKGROUND_OPACITY_DEFAULT,
  CHAT_BACKGROUND_SCOPE_DEFAULT,
  loadChatBackgroundOpacity,
  loadAccentColor,
  loadChatBackgroundPath,
  loadChatBackgroundScope,
  loadNewThreadBackgroundEffect,
  loadTranscriptLayout,
  saveChatBackgroundOpacity,
  saveAccentColor,
  saveChatBackgroundPath,
  saveChatBackgroundScope,
  saveNewThreadBackgroundEffect,
  saveTranscriptLayout,
  TRANSCRIPT_LAYOUT_DEFAULT,
  loadTranscriptAnchor,
  saveTranscriptAnchor,
  TRANSCRIPT_ANCHOR_DEFAULT,
  loadShowExcludedFiles,
  saveShowExcludedFiles,
  SHOW_EXCLUDED_FILES_DEFAULT,
  loadThemePreference,
  loadThemeDarkLightness,
  saveThemeDarkLightness,
  saveThemePreference,
  resolveColorScheme,
  THEME_PREFERENCE_DEFAULT,
  THEME_DARK_LIGHTNESS_DEFAULT,
  NEW_THREAD_BACKGROUND_EFFECT_DEFAULT,
  DIFF_PALETTE_DEFAULT,
  applyDiffPalette,
  loadDiffPalette,
  saveDiffPalette,
  initAppearance,
  isLightScheme,
  loadRightPanelTab,
  saveRightPanelTab,
  loadRightPanelTabOrder,
  saveRightPanelTabOrder,
  loadSidebarTabOrder,
} from "./appearance";

const KEY = "pulsecode.transcriptLayout";
const ACCENT_COLOR_KEY = "pulsecode.accentColor";
const SCHEME_KEY = "pulsecode.colorScheme";
const ANCHOR_KEY = "pulsecode.transcriptAnchor";
const SHOW_EXCLUDED_FILES_KEY = "pulsecode.showExcludedFiles";
const CHAT_BACKGROUND_PATH_KEY = "pulsecode.chatBackgroundPath";
const CHAT_BACKGROUND_OPACITY_KEY = "pulsecode.chatBackgroundOpacity";
const CHAT_BACKGROUND_SCOPE_KEY = "pulsecode.chatBackgroundScope";
const NEW_THREAD_BACKGROUND_EFFECT_KEY = "pulsecode.newThreadBackgroundEffect";
const THEME_DARK_LIGHTNESS_KEY = "pulsecode.themeDarkLightness";
const DIFF_PALETTE_KEY = "pulsecode.diffPalette";

function mockLocalStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
}

describe("right panel tabs", () => {
  beforeEach(mockLocalStorage);

  it("remembers Graph as the selected tab and falls back for unknown tabs", () => {
    expect(loadRightPanelTab()).toBe("files");
    saveRightPanelTab("graph");
    expect(loadRightPanelTab()).toBe("graph");
    localStorage.setItem("pulsecode.rightPanelTab", "unknown");
    expect(loadRightPanelTab()).toBe("files");
  });

  it("adds Graph after the existing Explorer/Changes order", () => {
    localStorage.setItem(
      "pulsecode.sidebarTabOrder",
      JSON.stringify(["sessions", "changes", "inbox", "files"]),
    );
    expect(loadRightPanelTabOrder()).toEqual(["changes", "files", "graph"]);
  });

  it("persists an independent order without changing the classic sidebar", () => {
    const classic = loadSidebarTabOrder();
    saveRightPanelTabOrder(["graph", "files", "changes"]);
    expect(loadRightPanelTabOrder()).toEqual(["graph", "files", "changes"]);
    expect(loadSidebarTabOrder()).toEqual(classic);
  });

  it("repairs partial, duplicate and invalid saved orders", () => {
    localStorage.setItem(
      "pulsecode.rightPanelTabOrder",
      JSON.stringify(["graph", "unknown", "graph"]),
    );
    expect(loadRightPanelTabOrder()).toEqual(["graph", "files", "changes"]);
    localStorage.setItem("pulsecode.rightPanelTabOrder", "invalid JSON");
    expect(loadRightPanelTabOrder()).toEqual(["files", "changes", "graph"]);
  });
});

describe("accent color setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(ACCENT_COLOR_KEY);
  });

  it("defaults to the original neutral appearance", () => {
    expect(ACCENT_COLOR_DEFAULT).toBeNull();
    expect(loadAccentColor()).toBeNull();
  });

  it("persists normalized hex colors and clears default or invalid values", () => {
    saveAccentColor("#AABBCC");
    expect(localStorage.getItem(ACCENT_COLOR_KEY)).toBe("#aabbcc");
    expect(loadAccentColor()).toBe("#aabbcc");

    saveAccentColor(ACCENT_COLOR_DEFAULT);
    expect(localStorage.getItem(ACCENT_COLOR_KEY)).toBeNull();

    saveAccentColor("tomato");
    expect(localStorage.getItem(ACCENT_COLOR_KEY)).toBeNull();
    expect(loadAccentColor()).toBeNull();
  });
});

describe("transcript layout setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(KEY);
  });

  it("defaults to chat", () => {
    expect(TRANSCRIPT_LAYOUT_DEFAULT).toBe("chat");
    expect(loadTranscriptLayout()).toBe("chat");
  });

  it("persists an explicit full width layout", () => {
    saveTranscriptLayout("full");
    expect(localStorage.getItem(KEY)).toBe("full");
    expect(loadTranscriptLayout()).toBe("full");
    saveTranscriptLayout("chat");
    expect(loadTranscriptLayout()).toBe("chat");
  });

  it("ignores unknown stored values", () => {
    localStorage.setItem(KEY, "bubbles");
    expect(loadTranscriptLayout()).toBe("chat");
  });
});

describe("transcript prompt-to-top setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(ANCHOR_KEY);
  });

  it("defaults to on", () => {
    expect(TRANSCRIPT_ANCHOR_DEFAULT).toBe(true);
    expect(loadTranscriptAnchor()).toBe(true);
  });

  it("persists across loads", () => {
    saveTranscriptAnchor(true);
    expect(loadTranscriptAnchor()).toBe(true);
    saveTranscriptAnchor(false);
    expect(loadTranscriptAnchor()).toBe(false);
  });
});

describe("show excluded files setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(SHOW_EXCLUDED_FILES_KEY);
  });

  it("defaults to off", () => {
    expect(SHOW_EXCLUDED_FILES_DEFAULT).toBe(false);
    expect(loadShowExcludedFiles()).toBe(false);
  });

  it("persists across loads", () => {
    saveShowExcludedFiles(true);
    expect(loadShowExcludedFiles()).toBe(true);
    saveShowExcludedFiles(false);
    expect(loadShowExcludedFiles()).toBe(false);
  });
});

describe("diff palette setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(DIFF_PALETTE_KEY);
  });

  it("defaults, persists, and validates the palette", () => {
    expect(DIFF_PALETTE_DEFAULT).toBe("default");
    expect(loadDiffPalette()).toBe("default");
    saveDiffPalette("colorblind");
    expect(loadDiffPalette()).toBe("colorblind");
    saveDiffPalette("high-contrast");
    expect(loadDiffPalette()).toBe("high-contrast");
    saveDiffPalette("default");
    expect(localStorage.getItem(DIFF_PALETTE_KEY)).toBe("default");
    localStorage.setItem(DIFF_PALETTE_KEY, "rainbow");
    expect(loadDiffPalette()).toBe(DIFF_PALETTE_DEFAULT);
  });
});

describe("diff palette classes", () => {
  const COLORBLIND = "diff-palette-colorblind";
  const HIGH_CONTRAST = "diff-palette-high-contrast";
  const classes = () => document.documentElement.classList;

  beforeEach(() => {
    document.documentElement.className = "";
  });

  it("sets only the colorblind class", () => {
    classes().add(HIGH_CONTRAST);
    applyDiffPalette("colorblind");
    expect(classes().contains(COLORBLIND)).toBe(true);
    expect(classes().contains(HIGH_CONTRAST)).toBe(false);
  });

  it("sets only the high-contrast class", () => {
    classes().add(COLORBLIND);
    applyDiffPalette("high-contrast");
    expect(classes().contains(HIGH_CONTRAST)).toBe(true);
    expect(classes().contains(COLORBLIND)).toBe(false);
  });

  it("clears both classes for the default palette", () => {
    classes().add(COLORBLIND, HIGH_CONTRAST, "theme-light");
    applyDiffPalette("default");
    expect(classes().contains(COLORBLIND)).toBe(false);
    expect(classes().contains(HIGH_CONTRAST)).toBe(false);
    expect(classes().contains("theme-light")).toBe(true);
  });
});

describe("chat background setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(CHAT_BACKGROUND_PATH_KEY);
    localStorage.removeItem(CHAT_BACKGROUND_OPACITY_KEY);
    localStorage.removeItem(CHAT_BACKGROUND_SCOPE_KEY);
    localStorage.removeItem(NEW_THREAD_BACKGROUND_EFFECT_KEY);
  });

  it("stores and clears the app-owned background path", () => {
    expect(loadChatBackgroundPath()).toBeNull();
    saveChatBackgroundPath("/app-data/backgrounds/chat-background.webp");
    expect(loadChatBackgroundPath()).toBe(
      "/app-data/backgrounds/chat-background.webp",
    );
    saveChatBackgroundPath(null);
    expect(loadChatBackgroundPath()).toBeNull();
  });

  it("defaults and clamps background visibility", () => {
    expect(loadChatBackgroundOpacity()).toBe(CHAT_BACKGROUND_OPACITY_DEFAULT);
    saveChatBackgroundOpacity(1);
    expect(loadChatBackgroundOpacity()).toBe(0.65);
    saveChatBackgroundOpacity(0);
    expect(loadChatBackgroundOpacity()).toBe(0.05);
  });

  it("persists where the background is shown", () => {
    expect(loadChatBackgroundScope()).toBe(CHAT_BACKGROUND_SCOPE_DEFAULT);
    saveChatBackgroundScope("empty");
    expect(loadChatBackgroundScope()).toBe("empty");
    saveChatBackgroundScope("all");
    expect(loadChatBackgroundScope()).toBe("all");
    localStorage.setItem(CHAT_BACKGROUND_SCOPE_KEY, "transcript");
    expect(loadChatBackgroundScope()).toBe(CHAT_BACKGROUND_SCOPE_DEFAULT);
  });

  it("defaults, persists, and validates the new-thread background effect", () => {
    expect(loadNewThreadBackgroundEffect()).toBe(
      NEW_THREAD_BACKGROUND_EFFECT_DEFAULT,
    );
    for (const effect of [
      "none",
      "dither",
      "ascii",
      "halftone",
      "scanlines",
      "gradient-blur",
    ] as const) {
      saveNewThreadBackgroundEffect(effect);
      expect(loadNewThreadBackgroundEffect()).toBe(effect);
    }
    localStorage.setItem(NEW_THREAD_BACKGROUND_EFFECT_KEY, "blur");
    expect(loadNewThreadBackgroundEffect()).toBe(
      NEW_THREAD_BACKGROUND_EFFECT_DEFAULT,
    );
  });
});

describe("theme changes from another window", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    document.documentElement.removeAttribute("style");
  });

  function changeInOtherWindow(key: string, value: string) {
    localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  }

  it("applies a scheme change saved by another window", () => {
    saveThemePreference("light");
    initAppearance();
    expect(isLightScheme()).toBe(true);

    changeInOtherWindow(SCHEME_KEY, "dark");

    expect(isLightScheme()).toBe(false);
  });

  it("applies an accent change saved by another window", () => {
    initAppearance();

    changeInOtherWindow(ACCENT_COLOR_KEY, "#ff0000");

    expect(
      document.documentElement.style.getPropertyValue("--user-accent-color"),
    ).toBe("#ff0000");
  });
});

function mockSystemScheme(scheme: "dark" | "light") {
  Object.defineProperty(globalThis, "window", {
    value: {
      matchMedia: (query: string) => ({
        matches: query.includes("light") && scheme === "light",
      }),
    },
    configurable: true,
  });
}

describe("theme preference setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(SCHEME_KEY);
    Reflect.deleteProperty(globalThis, "window");
  });

  it("defaults to dark", () => {
    expect(THEME_PREFERENCE_DEFAULT).toBe("dark");
    expect(loadThemePreference()).toBe("dark");
  });

  it("persists each preference", () => {
    for (const value of ["system", "light", "dark"] as const) {
      saveThemePreference(value);
      expect(localStorage.getItem(SCHEME_KEY)).toBe(value);
      expect(loadThemePreference()).toBe(value);
    }
  });

  it("ignores unknown stored values", () => {
    localStorage.setItem(SCHEME_KEY, "solarized");
    expect(loadThemePreference()).toBe(THEME_PREFERENCE_DEFAULT);
  });

  it("resolves system against the OS appearance", () => {
    mockSystemScheme("light");
    expect(resolveColorScheme("system")).toBe("light");
    mockSystemScheme("dark");
    expect(resolveColorScheme("system")).toBe("dark");
  });

  it("keeps explicit picks regardless of the OS appearance", () => {
    mockSystemScheme("light");
    expect(resolveColorScheme("dark")).toBe("dark");
    mockSystemScheme("dark");
    expect(resolveColorScheme("light")).toBe("light");
  });

  it("falls back to dark without matchMedia", () => {
    expect(resolveColorScheme("system")).toBe("dark");
  });
});

describe("dark theme lightness setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(THEME_DARK_LIGHTNESS_KEY);
  });

  it("defaults to the existing dark background lightness", () => {
    expect(THEME_DARK_LIGHTNESS_DEFAULT).toBe(9);
    expect(loadThemeDarkLightness()).toBe(9);
  });

  it("persists true black and clamps overly light values", () => {
    saveThemeDarkLightness(0);
    expect(loadThemeDarkLightness()).toBe(0);
    saveThemeDarkLightness(100);
    expect(loadThemeDarkLightness()).toBe(30);
  });
});
