import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { hslToRgb, isHexColor, type Rgb } from "../../../shared/lib/colorUtils";
import { IS_LINUX, IS_MAC } from "../../../platform/tauri/platform";
import { readFlag, writeFlag } from "./storageFlags";
import { applyUiScale, loadUiScale } from "./uiScale";
import {
  WORKSPACE_THEME_DEFAULT,
  WORKSPACE_THEME_VARIABLE_NAMES,
  isWorkspaceThemeId,
  workspaceTheme,
  workspaceThemeVariables,
  type WorkspaceThemeId,
} from "./workspaceThemes";
import {
  applyPreparedNewThreadBackground,
  clearPreparedNewThreadBackground,
} from "./newThreadBackgroundEffects";
import {
  backgroundFramingCssVars,
  clampBackgroundPosition,
  clampBackgroundZoom,
  CHAT_BACKGROUND_POSITION_DEFAULT,
  CHAT_BACKGROUND_ZOOM_DEFAULT,
  DEFAULT_BACKGROUND_FRAMING,
  normalizeBackgroundFraming,
  type BackgroundFraming,
} from "./backgroundFraming";

const ACCENT_COLOR_KEY = "monocode.accentColor";
const THEME_HUE_KEY = "monocode.themeHue";
const THEME_SATURATION_KEY = "monocode.themeSaturation";
const THEME_DARK_LIGHTNESS_KEY = "monocode.themeDarkLightness";
const OPACITY_KEY = "monocode.sidebarOpacity";
const BLUR_KEY = "monocode.sidebarBlur";
const PROJECT_RAIL_OPEN_KEY = "monocode.projectRailOpen";
const SESSION_SIDEBAR_OPEN_KEY = "monocode.sessionSidebarOpen";
const RIGHT_PANEL_OPEN_KEY = "monocode.rightPanelOpen";
const RIGHT_PANEL_TAB_KEY = "monocode.rightPanelTab";
const RIGHT_PANEL_TAB_ORDER_KEY = "monocode.rightPanelTabOrder";
const RIGHT_PANEL_WIDTH_KEY = "monocode.rightPanelWidth";
const BODY_KEY = "monocode.bodyGlass";
const INSET_LAYOUT_KEY = "monocode.insetLayout";
const INSET_GLASS_KEY = "monocode.insetGlass";
const SCHEME_KEY = "monocode.colorScheme";
const WORKSPACE_THEME_KEY = "monocode.workspaceTheme";
const SIDEBAR_TAB_ORDER_KEY = "monocode.sidebarTabOrder";
const PROJECT_RAIL_WIDTH_KEY = "monocode.projectRailWidth";
const TRANSCRIPT_LAYOUT_KEY = "monocode.transcriptLayout";
const TRANSCRIPT_ANCHOR_KEY = "monocode.transcriptAnchor";
const CHAT_BACKGROUND_PATH_KEY = "monocode.chatBackgroundPath";
const CHAT_BACKGROUND_OPACITY_KEY = "monocode.chatBackgroundOpacity";
const CHAT_BACKGROUND_EMPTY_OPACITY_KEY = "monocode.chatBackgroundEmptyOpacity";
const CHAT_BACKGROUND_SESSION_OPACITY_KEY =
  "monocode.chatBackgroundSessionOpacity";
const CHAT_BACKGROUND_POSITION_X_KEY = "monocode.chatBackgroundPositionX";
const CHAT_BACKGROUND_POSITION_Y_KEY = "monocode.chatBackgroundPositionY";
const CHAT_BACKGROUND_ZOOM_KEY = "monocode.chatBackgroundZoom";
const CHAT_BACKGROUND_SCOPE_KEY = "monocode.chatBackgroundScope";
const NEW_THREAD_BACKGROUND_EFFECT_KEY = "monocode.newThreadBackgroundEffect";
const CHANGES_VIEW_KEY = "monocode.changesView";
const DIFF_PALETTE_KEY = "monocode.diffPalette";
const SHOW_EXCLUDED_FILES_KEY = "monocode.showExcludedFiles";
let chatBackgroundRevision = Date.now();
let nativeGlassReady = false;
let glassFadeTimer: number | undefined;
let glassSyncGeneration = 0;

export const CHAT_BACKGROUND_PATH_CHANGE_EVENT =
  "monocode:chat-background-path-change";

export type ColorScheme = "dark" | "light";
export type ThemePreference = ColorScheme | "system";
export type TranscriptLayout = "full" | "chat";
export type ChatBackgroundScope = "empty" | "all";
export type NewThreadBackgroundEffect =
  "none" | "dither" | "ascii" | "halftone" | "scanlines" | "gradient-blur";
export type ChangesView = "list" | "tree";
export type DiffPalette = "default" | "colorblind" | "high-contrast";

export const NEW_THREAD_BACKGROUND_EFFECTS: readonly NewThreadBackgroundEffect[] =
  ["none", "dither", "ascii", "halftone", "scanlines", "gradient-blur"];

export const NEW_THREAD_BACKGROUND_EFFECT_DEFAULT: NewThreadBackgroundEffect =
  "none";

export const NEW_THREAD_BACKGROUND_EFFECT_LABELS: Record<
  NewThreadBackgroundEffect,
  string
> = {
  none: "None",
  dither: "Dither",
  ascii: "ASCII",
  halftone: "Halftone",
  scanlines: "Scanlines",
  "gradient-blur": "Haze",
};

export const NEW_THREAD_BACKGROUND_EFFECT_DESCRIPTIONS: Record<
  NewThreadBackgroundEffect,
  string
> = {
  none: "Shows the original artwork.",
  dither: "Rebuilds the artwork with a dithered color palette.",
  ascii: "Recreates the artwork with colored characters on black.",
  halftone: "Recreates the artwork with colored print dots on black.",
  scanlines: "Adds a pronounced horizontal display-line texture.",
  "gradient-blur": "Blurs and fades the artwork into the background below.",
};

export const THEME_PREFERENCE_DEFAULT: ThemePreference = "dark";

export const ACCENT_COLOR_DEFAULT = null;

/** Fired on `window` whenever the color scheme flips (detail: ColorScheme). */
export const SCHEME_CHANGE_EVENT = "monocode:schemechange";

export const TRANSCRIPT_LAYOUT_DEFAULT: TranscriptLayout = "chat";

export const CHANGES_VIEW_DEFAULT: ChangesView = "list";

export const DIFF_PALETTE_DEFAULT: DiffPalette = "default";

export const TRANSCRIPT_ANCHOR_DEFAULT = true;

/** Fired on `window` whenever prompt-to-top anchoring flips (detail: boolean). */
export const TRANSCRIPT_ANCHOR_CHANGE_EVENT = "monocode:transcriptanchorchange";

/** Fired on `window` whenever the transcript layout flips (detail: TranscriptLayout). */
export const TRANSCRIPT_LAYOUT_CHANGE_EVENT = "monocode:transcriptlayoutchange";

export const SHOW_EXCLUDED_FILES_DEFAULT = false;

/** Fired on `window` whenever the explorer excluded-files setting flips (detail: boolean). */
export const SHOW_EXCLUDED_FILES_CHANGE_EVENT =
  "monocode:showexcludedfileschange";

export type SidebarTabId = "files" | "sessions" | "changes" | "inbox";

const DEFAULT_SIDEBAR_TAB_ORDER: SidebarTabId[] = [
  "sessions",
  "inbox",
  "files",
  "changes",
];

export const THEME_HUE_MIN = 0;
export const THEME_HUE_MAX = 360;
export const THEME_HUE_DEFAULT = 240;

export const THEME_SATURATION_MIN = 0;
export const THEME_SATURATION_MAX = 100;
export const THEME_SATURATION_DEFAULT = 0;

export const THEME_DARK_LIGHTNESS_MIN = 0;
export const THEME_DARK_LIGHTNESS_MAX = 30;
export const THEME_DARK_LIGHTNESS_DEFAULT = 9;

export const SIDEBAR_OPACITY_MIN = 0.15;
export const SIDEBAR_OPACITY_MAX = 1;
export const SIDEBAR_OPACITY_DEFAULT = 0.85;

export const SIDEBAR_BLUR_MIN = 1;
export const SIDEBAR_BLUR_MAX = 64;
export const SIDEBAR_BLUR_DEFAULT = 24;

export const PROJECT_RAIL_WIDTH_MIN = 180;
export const PROJECT_RAIL_WIDTH_MAX = 360;
export const PROJECT_RAIL_WIDTH_DEFAULT = 200;

export const RIGHT_PANEL_WIDTH_MIN = 220;
export const RIGHT_PANEL_WIDTH_MAX = 640;
export const RIGHT_PANEL_WIDTH_DEFAULT = 288;

export const BODY_GLASS_DEFAULT = !IS_LINUX;

export const INSET_LAYOUT_DEFAULT = false;
export const INSET_GLASS_DEFAULT = true;

/** Fired on `window` when the inset layout setting flips. */
export const INSET_LAYOUT_CHANGE_EVENT = "monocode:inset-layout-change";

/** The inset layout's fixed glass: the 80% tint over the blur and the blur
 * radius its macOS window sets. The shell grey comes from the
 * workspace theme (`--inset-surface` in the stylesheet). The translucency
 * settings don't apply. */
const INSET_GLASS_OPACITY = 0.8;
const INSET_BLUR_RADIUS = 60;

function insetLayoutActive(): boolean {
  return document.documentElement.classList.contains("layout-inset");
}

export const CHAT_BACKGROUND_OPACITY_MIN = 0.05;
export const CHAT_BACKGROUND_OPACITY_MAX = 0.65;
export const CHAT_BACKGROUND_OPACITY_DEFAULT = 0.24;
export const CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT =
  CHAT_BACKGROUND_OPACITY_DEFAULT;
export const CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT =
  CHAT_BACKGROUND_OPACITY_DEFAULT;
export const CHAT_BACKGROUND_SCOPE_DEFAULT: ChatBackgroundScope = "all";

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function readNumber(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeNumber(key: string, value: number) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // private mode / quota
  }
}

function normalizeAccentColor(value: unknown): string | null {
  return typeof value === "string" && isHexColor(value)
    ? value.toLowerCase()
    : ACCENT_COLOR_DEFAULT;
}

function accentForeground(color: string): "#000000" | "#ffffff" {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045
      ? value / 12.92
      : Math.pow((value + 0.055) / 1.055, 2.4);
  });
  const luminance =
    0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  return luminance > 0.179 ? "#000000" : "#ffffff";
}

export function loadAccentColor(): string | null {
  try {
    return normalizeAccentColor(localStorage.getItem(ACCENT_COLOR_KEY));
  } catch {
    return ACCENT_COLOR_DEFAULT;
  }
}

export function saveAccentColor(value: string | null) {
  try {
    const next = normalizeAccentColor(value);
    if (next == null) localStorage.removeItem(ACCENT_COLOR_KEY);
    else localStorage.setItem(ACCENT_COLOR_KEY, next);
  } catch {
    // private mode / quota
  }
}

export function applyAccentColor(value: string | null) {
  const next = normalizeAccentColor(value);
  document.documentElement.classList.toggle("has-user-accent", next != null);
  if (next == null) {
    document.documentElement.style.removeProperty("--user-accent-color");
    document.documentElement.style.removeProperty("--user-accent-foreground");
    return next;
  }
  document.documentElement.style.setProperty("--user-accent-color", next);
  document.documentElement.style.setProperty(
    "--user-accent-foreground",
    accentForeground(next),
  );
  return next;
}

export function loadThemeHue(): number {
  return Math.round(
    clamp(
      readNumber(THEME_HUE_KEY) ?? THEME_HUE_DEFAULT,
      THEME_HUE_MIN,
      THEME_HUE_MAX,
    ),
  );
}

export function saveThemeHue(value: number) {
  writeNumber(
    THEME_HUE_KEY,
    Math.round(clamp(value, THEME_HUE_MIN, THEME_HUE_MAX)),
  );
}

export function loadThemeSaturation(): number {
  return Math.round(
    clamp(
      readNumber(THEME_SATURATION_KEY) ?? THEME_SATURATION_DEFAULT,
      THEME_SATURATION_MIN,
      THEME_SATURATION_MAX,
    ),
  );
}

export function saveThemeSaturation(value: number) {
  writeNumber(
    THEME_SATURATION_KEY,
    Math.round(clamp(value, THEME_SATURATION_MIN, THEME_SATURATION_MAX)),
  );
}

export function loadThemeDarkLightness(): number {
  return Math.round(
    clamp(
      readNumber(THEME_DARK_LIGHTNESS_KEY) ?? THEME_DARK_LIGHTNESS_DEFAULT,
      THEME_DARK_LIGHTNESS_MIN,
      THEME_DARK_LIGHTNESS_MAX,
    ),
  );
}

export function saveThemeDarkLightness(value: number) {
  writeNumber(
    THEME_DARK_LIGHTNESS_KEY,
    Math.round(
      clamp(value, THEME_DARK_LIGHTNESS_MIN, THEME_DARK_LIGHTNESS_MAX),
    ),
  );
}

/**
 * The inset layout has a fixed, neutral tint and hides the tint controls, so
 * the saved ones wait for the classic layout rather than tinting its menus
 * and dialogs.
 */
function insetLayoutApplied(): boolean {
  return document.documentElement.classList.contains("layout-inset");
}

export function applyThemeDarkLightness(value: number) {
  const next = Math.round(
    clamp(value, THEME_DARK_LIGHTNESS_MIN, THEME_DARK_LIGHTNESS_MAX),
  );
  document.documentElement.style.setProperty(
    "--theme-dark-lightness",
    `${insetLayoutApplied() ? THEME_DARK_LIGHTNESS_DEFAULT : next}%`,
  );
  refreshNativeTint();
  return next;
}

export function applyThemeTint(hue: number, saturation: number) {
  const nextHue = Math.round(clamp(hue, THEME_HUE_MIN, THEME_HUE_MAX));
  const nextSaturation = Math.round(
    clamp(saturation, THEME_SATURATION_MIN, THEME_SATURATION_MAX),
  );
  const inset = insetLayoutApplied();
  document.documentElement.style.setProperty(
    "--theme-hue",
    String(inset ? THEME_HUE_DEFAULT : nextHue),
  );
  document.documentElement.style.setProperty(
    "--theme-saturation",
    `${inset ? THEME_SATURATION_DEFAULT : nextSaturation}%`,
  );
  refreshNativeTint();
  return { hue: nextHue, saturation: nextSaturation };
}

export function loadWorkspaceTheme(): WorkspaceThemeId {
  try {
    const raw = localStorage.getItem(WORKSPACE_THEME_KEY);
    return isWorkspaceThemeId(raw) ? raw : WORKSPACE_THEME_DEFAULT;
  } catch {
    return WORKSPACE_THEME_DEFAULT;
  }
}

export function saveWorkspaceTheme(value: WorkspaceThemeId) {
  try {
    if (value === WORKSPACE_THEME_DEFAULT)
      localStorage.removeItem(WORKSPACE_THEME_KEY);
    else localStorage.setItem(WORKSPACE_THEME_KEY, value);
  } catch {
    // private mode / quota
  }
}

/**
 * The theme on the page. The native tint reads this rather than storage:
 * Settings applies a theme before saving it, and a stored read would tint
 * the window with the previous theme until the next apply.
 */
let appliedWorkspaceTheme: WorkspaceThemeId = WORKSPACE_THEME_DEFAULT;

/** Sets both schemes' palettes at once; the stylesheet picks one by class, so
 * a scheme flip needs no reapply. Only the inset layout reads them. */
export function applyWorkspaceTheme(value: WorkspaceThemeId) {
  const next = isWorkspaceThemeId(value) ? value : WORKSPACE_THEME_DEFAULT;
  appliedWorkspaceTheme = next;
  const root = document.documentElement;
  for (const name of WORKSPACE_THEME_VARIABLE_NAMES)
    root.style.removeProperty(name);
  for (const [name, color] of Object.entries(workspaceThemeVariables(next)))
    root.style.setProperty(name, color);
  root.classList.toggle(
    "has-workspace-theme",
    next !== WORKSPACE_THEME_DEFAULT,
  );
  refreshNativeTint();
  return next;
}

function hexToRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

const THEME_KEYS = new Set([
  ACCENT_COLOR_KEY,
  WORKSPACE_THEME_KEY,
  THEME_HUE_KEY,
  THEME_SATURATION_KEY,
  THEME_DARK_LIGHTNESS_KEY,
  SCHEME_KEY,
]);

function applyStoredTheme() {
  applyAccentColor(loadAccentColor());
  applyThemeTint(loadThemeHue(), loadThemeSaturation());
  applyThemeDarkLightness(loadThemeDarkLightness());
  applyWorkspaceTheme(loadWorkspaceTheme());
  applyThemePreference(loadThemePreference());
}

export function initAppearance() {
  document.documentElement.classList.toggle("is-mac", IS_MAC);
  applyStoredTheme();
  watchSystemColorScheme();
  // Settings applies a theme change only to its own window. Other windows
  // hear about it through the storage event, which never fires in the
  // window that wrote the value.
  window.addEventListener("storage", (event) => {
    if (event.key === null || THEME_KEYS.has(event.key)) applyStoredTheme();
  });
  applySidebarOpacity(loadSidebarOpacity());
  applySidebarBlur(loadSidebarBlur());
  applyBodyGlass(loadBodyGlass());
  applyChatBackground(loadChatBackgroundPath());
  applyChatBackgroundEmptyOpacity(loadChatBackgroundEmptyOpacity());
  applyChatBackgroundSessionOpacity(loadChatBackgroundSessionOpacity());
  applyChatBackgroundFraming(loadChatBackgroundFraming());
  applyChatBackgroundScope(loadChatBackgroundScope());
  applyDiffPalette(loadDiffPalette());
  void applyUiScale(loadUiScale());
}

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "dark" || value === "light" || value === "system";
}

export function loadThemePreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(SCHEME_KEY);
    return isThemePreference(raw) ? raw : THEME_PREFERENCE_DEFAULT;
  } catch {
    return THEME_PREFERENCE_DEFAULT;
  }
}

export function saveThemePreference(value: ThemePreference) {
  try {
    localStorage.setItem(SCHEME_KEY, value);
  } catch {
    // private mode / quota
  }
}

function systemQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || !window.matchMedia) return null;
  return window.matchMedia("(prefers-color-scheme: light)");
}

function systemColorScheme(): ColorScheme {
  return systemQuery()?.matches ? "light" : "dark";
}

export function resolveColorScheme(value: ThemePreference): ColorScheme {
  return value === "system" ? systemColorScheme() : value;
}

export function isLightScheme(): boolean {
  return document.documentElement.classList.contains("theme-light");
}

export function applyThemePreference(value: ThemePreference): ColorScheme {
  const next = resolveColorScheme(value);
  document.documentElement.classList.toggle("theme-light", next === "light");
  if (nativeGlassReady) syncNativeGlass(next);
  window.dispatchEvent(
    new CustomEvent<ColorScheme>(SCHEME_CHANGE_EVENT, { detail: next }),
  );
  const backgroundPath = loadChatBackgroundPath();
  if (
    backgroundPath &&
    document.documentElement.classList.contains("has-chat-background")
  ) {
    renderChatBackground(backgroundPath);
  }
  return next;
}

/** The page colour, also used by the native macOS glass tint. */
function opaqueWindowBackground(): Rgb {
  if (insetLayoutActive()) {
    const theme = workspaceTheme(appliedWorkspaceTheme);
    return hexToRgb((isLightScheme() ? theme.light : theme.dark).surface);
  }
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: number) => {
    const value = Number.parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  };
  const lightness = read(
    "--background-lightness",
    THEME_DARK_LIGHTNESS_DEFAULT,
  );
  return hslToRgb(
    read("--theme-hue", THEME_HUE_DEFAULT),
    read("--theme-saturation", THEME_SATURATION_DEFAULT),
    lightness,
  );
}

/** Compose both shared CSS tints into the native fill, including the shell's
 * base tint, so the steady page and a newly exposed resize edge match. */
function nativeWindowOpacity(): number {
  if (insetLayoutActive()) return INSET_GLASS_OPACITY;
  const style = getComputedStyle(document.documentElement);
  const glass = clamp(
    Number.parseFloat(style.getPropertyValue("--sidebar-opacity")) ||
      SIDEBAR_OPACITY_DEFAULT,
    SIDEBAR_OPACITY_MIN,
    SIDEBAR_OPACITY_MAX,
  );
  const storedBase = Number.parseFloat(
    style.getPropertyValue("--window-background-opacity"),
  );
  const base = Number.isFinite(storedBase) ? clamp(storedBase, 0, 1) : 0.4;
  return base + glass * (1 - base);
}

/** How long the page takes to reach opaque, from the same token the CSS uses. */
function glassFadeMs(): number {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue("--motion-feedback-duration")
    .trim();
  const milliseconds = parseFloat(value) * (value.endsWith("ms") ? 1 : 1000);
  return Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 0;
}

/**
 * `has-native-glass` follows the window, not the platform: Linux can turn glass
 * off in dark mode too. Whichever side moves second has to wait for the other,
 * or one of them shows through the gap - so entering glass settles the window
 * first, and leaving it fades the page first. A call that a newer one has
 * overtaken is dropped rather than left to settle last.
 */
export function syncNativeGlass(scheme: ColorScheme) {
  // The inset layout stays opaque on Linux, where compositor blur is not
  // guaranteed. Honor its saved glass choice before the shell's CSS class
  // arrives too: launch and theme refreshes must not fall back to classic glass.
  const inset = insetLayoutActive() || loadInsetLayout();
  const enabled =
    scheme === "dark" &&
    (inset
      ? !IS_LINUX && loadInsetGlass()
      : !IS_LINUX || loadBodyGlass());
  const root = document.documentElement;
  const generation = ++glassSyncGeneration;
  const setWindow = () =>
    invoke<boolean>("set_window_glass_enabled", {
      enabled,
      background: opaqueWindowBackground(),
      ...(IS_MAC ? { opacity: nativeWindowOpacity() } : {}),
    }).catch(() => {});

  if (glassFadeTimer !== undefined) {
    window.clearTimeout(glassFadeTimer);
    glassFadeTimer = undefined;
  }

  if (enabled) {
    void setWindow().then((nativeTint) => {
      if (generation === glassSyncGeneration) {
        // An older native host or browser preview has no native tint. Keep
        // the CSS tint unless the window confirms it supplied one. If a
        // later update fails, retain the tint already applied by AppKit.
        if (IS_MAC && nativeTint === true) {
          root.classList.add("has-native-glass-tint");
        }
        root.classList.add("has-native-glass");
      }
    });
    return;
  }

  root.classList.remove("has-native-glass", "has-native-glass-tint");
  glassFadeTimer = window.setTimeout(() => {
    glassFadeTimer = undefined;
    void setWindow();
  }, glassFadeMs());
}

/** Settings update the native colour too, once the launch cover has painted. */
function refreshNativeTint() {
  if (nativeGlassReady && IS_MAC) {
    syncNativeGlass(isLightScheme() ? "light" : "dark");
  }
}

/** Applies native transparency once the opaque launch cover can be removed. */
export function activateWindowAppearance() {
  nativeGlassReady = true;
  syncNativeGlass(isLightScheme() ? "light" : "dark");
}

/** Keeps the "system" preference in sync when the OS flips appearance. */
export function watchSystemColorScheme() {
  const query = systemQuery();
  if (!query) return;
  query.addEventListener("change", () => {
    const preference = loadThemePreference();
    if (preference === "system") applyThemePreference(preference);
  });
}

export function loadSidebarOpacity(): number {
  return clamp(
    readNumber(OPACITY_KEY) ?? SIDEBAR_OPACITY_DEFAULT,
    SIDEBAR_OPACITY_MIN,
    SIDEBAR_OPACITY_MAX,
  );
}

export function saveSidebarOpacity(value: number) {
  writeNumber(
    OPACITY_KEY,
    clamp(value, SIDEBAR_OPACITY_MIN, SIDEBAR_OPACITY_MAX),
  );
}

export function applySidebarOpacity(value: number) {
  const next = clamp(value, SIDEBAR_OPACITY_MIN, SIDEBAR_OPACITY_MAX);
  document.documentElement.style.setProperty("--sidebar-opacity", String(next));
  refreshNativeTint();
  return next;
}

export function loadSidebarBlur(): number {
  return Math.round(
    clamp(
      readNumber(BLUR_KEY) ?? SIDEBAR_BLUR_DEFAULT,
      SIDEBAR_BLUR_MIN,
      SIDEBAR_BLUR_MAX,
    ),
  );
}

export function saveSidebarBlur(value: number) {
  writeNumber(
    BLUR_KEY,
    Math.round(clamp(value, SIDEBAR_BLUR_MIN, SIDEBAR_BLUR_MAX)),
  );
}

export function applySidebarBlur(value: number) {
  const next = Math.round(clamp(value, SIDEBAR_BLUR_MIN, SIDEBAR_BLUR_MAX));
  void invoke("set_window_background_blur", {
    radius: insetLayoutActive() ? INSET_BLUR_RADIUS : next,
  });
  return next;
}

export function loadBodyGlass(): boolean {
  return readFlag(BODY_KEY) ?? BODY_GLASS_DEFAULT;
}

export function saveBodyGlass(value: boolean) {
  writeFlag(BODY_KEY, value);
}

export function applyBodyGlass(value: boolean) {
  document.documentElement.classList.toggle("glass-body", value);
  return value;
}

export function loadInsetGlass(): boolean {
  return readFlag(INSET_GLASS_KEY) ?? INSET_GLASS_DEFAULT;
}

export function saveInsetGlass(value: boolean) {
  writeFlag(INSET_GLASS_KEY, value);
}

export function loadInsetLayout(): boolean {
  return readFlag(INSET_LAYOUT_KEY) ?? INSET_LAYOUT_DEFAULT;
}

export function saveInsetLayout(value: boolean) {
  writeFlag(INSET_LAYOUT_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(INSET_LAYOUT_CHANGE_EVENT, { detail: value }),
  );
}

export function subscribeInsetLayout(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(INSET_LAYOUT_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(INSET_LAYOUT_CHANGE_EVENT, onStoreChange);
}

/** Only the main window has the inset shell, so only it applies the class. */
export function applyInsetLayout(value: boolean) {
  document.documentElement.classList.toggle("layout-inset", value);
  // Swaps between the fixed blur and tint and the user's own.
  applySidebarBlur(loadSidebarBlur());
  applyThemeTint(loadThemeHue(), loadThemeSaturation());
  applyThemeDarkLightness(loadThemeDarkLightness());
  if (nativeGlassReady) syncNativeGlass(isLightScheme() ? "light" : "dark");
  return value;
}

export function loadChatBackgroundPath(): string | null {
  try {
    return localStorage.getItem(CHAT_BACKGROUND_PATH_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

export function saveChatBackgroundPath(value: string | null) {
  try {
    if (value) localStorage.setItem(CHAT_BACKGROUND_PATH_KEY, value);
    else localStorage.removeItem(CHAT_BACKGROUND_PATH_KEY);
  } catch {
    // private mode / quota
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CHAT_BACKGROUND_PATH_CHANGE_EVENT));
}

export function subscribeChatBackgroundPath(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(CHAT_BACKGROUND_PATH_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(
      CHAT_BACKGROUND_PATH_CHANGE_EVENT,
      onStoreChange,
    );
}

export function applyChatBackground(path: string | null) {
  const root = document.documentElement;
  root.classList.toggle("has-chat-background", !!path);
  if (!path) {
    clearPreparedNewThreadBackground();
    return null;
  }
  chatBackgroundRevision += 1;
  renderChatBackground(path);
  return path;
}

export function chatBackgroundSrc(path: string | null): string | null {
  return path ? `${convertFileSrc(path)}?v=${chatBackgroundRevision}` : null;
}

function isNewThreadBackgroundEffect(
  value: unknown,
): value is NewThreadBackgroundEffect {
  return NEW_THREAD_BACKGROUND_EFFECTS.includes(
    value as NewThreadBackgroundEffect,
  );
}

export function loadNewThreadBackgroundEffect(): NewThreadBackgroundEffect {
  try {
    const raw = localStorage.getItem(NEW_THREAD_BACKGROUND_EFFECT_KEY);
    return isNewThreadBackgroundEffect(raw)
      ? raw
      : NEW_THREAD_BACKGROUND_EFFECT_DEFAULT;
  } catch {
    return NEW_THREAD_BACKGROUND_EFFECT_DEFAULT;
  }
}

export function saveNewThreadBackgroundEffect(
  effect: NewThreadBackgroundEffect,
) {
  try {
    localStorage.setItem(NEW_THREAD_BACKGROUND_EFFECT_KEY, effect);
  } catch {
    // private mode / quota
  }
}

function renderChatBackground(
  path: string,
  effect = loadNewThreadBackgroundEffect(),
) {
  const src = chatBackgroundSrc(path);
  if (!src) return;
  void applyPreparedNewThreadBackground(
    `${path}?v=${chatBackgroundRevision}`,
    src,
    effect,
    isLightScheme(),
  );
}

export function applyNewThreadBackgroundEffect(
  effect: NewThreadBackgroundEffect,
) {
  const path = loadChatBackgroundPath();
  if (path) renderChatBackground(path, effect);
  return effect;
}

export function setNewThreadBackgroundEffect(
  effect: NewThreadBackgroundEffect,
) {
  saveNewThreadBackgroundEffect(effect);
  applyNewThreadBackgroundEffect(effect);
  window.dispatchEvent(new Event(CHAT_BACKGROUND_PATH_CHANGE_EVENT));
}

export function loadChatBackgroundOpacity(): number {
  return loadChatBackgroundEmptyOpacity();
}

export function saveChatBackgroundOpacity(value: number) {
  const next = clamp(
    value,
    CHAT_BACKGROUND_OPACITY_MIN,
    CHAT_BACKGROUND_OPACITY_MAX,
  );
  saveChatBackgroundEmptyOpacity(next);
  saveChatBackgroundSessionOpacity(next);
  writeNumber(CHAT_BACKGROUND_OPACITY_KEY, next);
}

export function applyChatBackgroundOpacity(value: number) {
  const next = applyChatBackgroundEmptyOpacity(value);
  applyChatBackgroundSessionOpacity(next);
  return next;
}

function loadChatBackgroundOpacityValue(key: string): number {
  const next = clamp(
    readNumber(key) ??
      readNumber(CHAT_BACKGROUND_OPACITY_KEY) ??
      CHAT_BACKGROUND_OPACITY_DEFAULT,
    CHAT_BACKGROUND_OPACITY_MIN,
    CHAT_BACKGROUND_OPACITY_MAX,
  );
  return next;
}

function saveChatBackgroundOpacityValue(key: string, value: number) {
  writeNumber(
    key,
    clamp(value, CHAT_BACKGROUND_OPACITY_MIN, CHAT_BACKGROUND_OPACITY_MAX),
  );
}

function applyChatBackgroundOpacityValue(variable: string, value: number) {
  const next = clamp(
    value,
    CHAT_BACKGROUND_OPACITY_MIN,
    CHAT_BACKGROUND_OPACITY_MAX,
  );
  document.documentElement.style.setProperty(variable, String(next));
  return next;
}

export function loadChatBackgroundEmptyOpacity(): number {
  return loadChatBackgroundOpacityValue(CHAT_BACKGROUND_EMPTY_OPACITY_KEY);
}

export function saveChatBackgroundEmptyOpacity(value: number) {
  saveChatBackgroundOpacityValue(CHAT_BACKGROUND_EMPTY_OPACITY_KEY, value);
}

export function applyChatBackgroundEmptyOpacity(value: number) {
  return applyChatBackgroundOpacityValue(
    "--chat-background-empty-opacity",
    value,
  );
}

export function loadChatBackgroundSessionOpacity(): number {
  return loadChatBackgroundOpacityValue(CHAT_BACKGROUND_SESSION_OPACITY_KEY);
}

export function saveChatBackgroundSessionOpacity(value: number) {
  saveChatBackgroundOpacityValue(CHAT_BACKGROUND_SESSION_OPACITY_KEY, value);
}

export function applyChatBackgroundSessionOpacity(value: number) {
  return applyChatBackgroundOpacityValue(
    "--chat-background-session-opacity",
    value,
  );
}

export function loadChatBackgroundFraming(): BackgroundFraming {
  return {
    positionX: clampBackgroundPosition(
      readNumber(CHAT_BACKGROUND_POSITION_X_KEY) ??
        CHAT_BACKGROUND_POSITION_DEFAULT,
    ),
    positionY: clampBackgroundPosition(
      readNumber(CHAT_BACKGROUND_POSITION_Y_KEY) ??
        CHAT_BACKGROUND_POSITION_DEFAULT,
    ),
    zoom: clampBackgroundZoom(
      readNumber(CHAT_BACKGROUND_ZOOM_KEY) ?? CHAT_BACKGROUND_ZOOM_DEFAULT,
    ),
  };
}

export function saveChatBackgroundFraming(value: BackgroundFraming) {
  const next = normalizeBackgroundFraming(value);
  writeNumber(CHAT_BACKGROUND_POSITION_X_KEY, next.positionX);
  writeNumber(CHAT_BACKGROUND_POSITION_Y_KEY, next.positionY);
  writeNumber(CHAT_BACKGROUND_ZOOM_KEY, next.zoom);
  return next;
}

export function applyChatBackgroundFraming(value: BackgroundFraming) {
  const next = normalizeBackgroundFraming(value);
  const vars = backgroundFramingCssVars(next);
  document.documentElement.style.setProperty(
    "--chat-background-position-x",
    vars["--chat-background-position-x"],
  );
  document.documentElement.style.setProperty(
    "--chat-background-position-y",
    vars["--chat-background-position-y"],
  );
  document.documentElement.style.setProperty(
    "--chat-background-zoom",
    vars["--chat-background-zoom"],
  );
  return next;
}

export function resetChatBackgroundFraming(): BackgroundFraming {
  const next = applyChatBackgroundFraming(DEFAULT_BACKGROUND_FRAMING);
  saveChatBackgroundFraming(next);
  return next;
}

function isChatBackgroundScope(value: unknown): value is ChatBackgroundScope {
  return value === "empty" || value === "all";
}

export function loadChatBackgroundScope(): ChatBackgroundScope {
  try {
    const raw = localStorage.getItem(CHAT_BACKGROUND_SCOPE_KEY);
    return isChatBackgroundScope(raw) ? raw : CHAT_BACKGROUND_SCOPE_DEFAULT;
  } catch {
    return CHAT_BACKGROUND_SCOPE_DEFAULT;
  }
}

export function saveChatBackgroundScope(value: ChatBackgroundScope) {
  try {
    localStorage.setItem(CHAT_BACKGROUND_SCOPE_KEY, value);
  } catch {
    // private mode / quota
  }
}

export function applyChatBackgroundScope(value: ChatBackgroundScope) {
  document.documentElement.classList.toggle(
    "chat-background-empty-only",
    value === "empty",
  );
  return value;
}

function isDiffPalette(value: unknown): value is DiffPalette {
  return (
    value === "default" || value === "colorblind" || value === "high-contrast"
  );
}

export function loadDiffPalette(): DiffPalette {
  try {
    const raw = localStorage.getItem(DIFF_PALETTE_KEY);
    return isDiffPalette(raw) ? raw : DIFF_PALETTE_DEFAULT;
  } catch {
    return DIFF_PALETTE_DEFAULT;
  }
}

export function saveDiffPalette(value: DiffPalette) {
  try {
    localStorage.setItem(DIFF_PALETTE_KEY, value);
  } catch {
    // private mode / quota
  }
}

/** Swaps the diff color tokens in index.css via an html class. */
export function applyDiffPalette(value: DiffPalette) {
  const root = document.documentElement.classList;
  root.toggle("diff-palette-colorblind", value === "colorblind");
  root.toggle("diff-palette-high-contrast", value === "high-contrast");
  return value;
}

function isSidebarTabId(value: unknown): value is SidebarTabId {
  return (
    value === "files" ||
    value === "sessions" ||
    value === "changes" ||
    value === "inbox"
  );
}

export function loadProjectRailOpen(): boolean {
  return readFlag(PROJECT_RAIL_OPEN_KEY) ?? true;
}

export function saveProjectRailOpen(value: boolean) {
  writeFlag(PROJECT_RAIL_OPEN_KEY, value);
}

export function loadSessionSidebarOpen(): boolean {
  return readFlag(SESSION_SIDEBAR_OPEN_KEY) ?? true;
}

export function saveSessionSidebarOpen(value: boolean) {
  writeFlag(SESSION_SIDEBAR_OPEN_KEY, value);
}

/** The inset layout's project tools beside the card. */
export type RightPanelTab = "files" | "changes" | "graph";

function isRightPanelTab(value: unknown): value is RightPanelTab {
  return value === "files" || value === "changes" || value === "graph";
}

export function loadRightPanelOpen(): boolean {
  return readFlag(RIGHT_PANEL_OPEN_KEY) ?? false;
}

export function saveRightPanelOpen(value: boolean) {
  writeFlag(RIGHT_PANEL_OPEN_KEY, value);
}

export function loadRightPanelTab(): RightPanelTab {
  try {
    const value = localStorage.getItem(RIGHT_PANEL_TAB_KEY);
    return isRightPanelTab(value) ? value : "files";
  } catch {
    return "files";
  }
}

export function saveRightPanelTab(value: RightPanelTab) {
  try {
    localStorage.setItem(RIGHT_PANEL_TAB_KEY, value);
  } catch {
    /* storage unavailable */
  }
}

export function loadRightPanelTabOrder(): RightPanelTab[] {
  // Preserve the Explorer/Changes order from before Graph had its own tab.
  const defaults: RightPanelTab[] = [
    ...loadSidebarTabOrder().filter(
      (tab) => tab === "files" || tab === "changes",
    ),
    "graph",
  ];
  try {
    const raw = localStorage.getItem(RIGHT_PANEL_TAB_ORDER_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaults;
    const next = [...new Set(parsed.filter(isRightPanelTab))];
    for (const tab of defaults) {
      if (!next.includes(tab)) next.push(tab);
    }
    return next;
  } catch {
    return defaults;
  }
}

export function saveRightPanelTabOrder(value: RightPanelTab[]) {
  try {
    localStorage.setItem(RIGHT_PANEL_TAB_ORDER_KEY, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

export function loadRightPanelWidth(): number {
  return Math.round(
    clamp(
      readNumber(RIGHT_PANEL_WIDTH_KEY) ?? RIGHT_PANEL_WIDTH_DEFAULT,
      RIGHT_PANEL_WIDTH_MIN,
      RIGHT_PANEL_WIDTH_MAX,
    ),
  );
}

export function saveRightPanelWidth(value: number) {
  writeNumber(
    RIGHT_PANEL_WIDTH_KEY,
    Math.round(clamp(value, RIGHT_PANEL_WIDTH_MIN, RIGHT_PANEL_WIDTH_MAX)),
  );
}

export function loadSidebarTabOrder(): SidebarTabId[] {
  try {
    const raw = localStorage.getItem(SIDEBAR_TAB_ORDER_KEY);
    if (!raw) return [...DEFAULT_SIDEBAR_TAB_ORDER];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_SIDEBAR_TAB_ORDER];
    const next = parsed.filter(isSidebarTabId);
    for (const id of DEFAULT_SIDEBAR_TAB_ORDER) {
      if (!next.includes(id)) next.push(id);
    }
    return next.length === DEFAULT_SIDEBAR_TAB_ORDER.length
      ? next
      : [...DEFAULT_SIDEBAR_TAB_ORDER];
  } catch {
    return [...DEFAULT_SIDEBAR_TAB_ORDER];
  }
}

export function saveSidebarTabOrder(order: SidebarTabId[]) {
  try {
    localStorage.setItem(SIDEBAR_TAB_ORDER_KEY, JSON.stringify(order));
  } catch {
    // private mode / quota
  }
}

export function loadProjectRailWidth(): number {
  return Math.round(
    clamp(
      readNumber(PROJECT_RAIL_WIDTH_KEY) ?? PROJECT_RAIL_WIDTH_DEFAULT,
      PROJECT_RAIL_WIDTH_MIN,
      PROJECT_RAIL_WIDTH_MAX,
    ),
  );
}

export function saveProjectRailWidth(value: number) {
  writeNumber(
    PROJECT_RAIL_WIDTH_KEY,
    Math.round(clamp(value, PROJECT_RAIL_WIDTH_MIN, PROJECT_RAIL_WIDTH_MAX)),
  );
}

function isTranscriptLayout(value: unknown): value is TranscriptLayout {
  return value === "full" || value === "chat";
}

export function loadTranscriptLayout(): TranscriptLayout {
  try {
    const raw = localStorage.getItem(TRANSCRIPT_LAYOUT_KEY);
    return isTranscriptLayout(raw) ? raw : TRANSCRIPT_LAYOUT_DEFAULT;
  } catch {
    return TRANSCRIPT_LAYOUT_DEFAULT;
  }
}

export function saveTranscriptLayout(value: TranscriptLayout) {
  const next = isTranscriptLayout(value) ? value : TRANSCRIPT_LAYOUT_DEFAULT;
  try {
    localStorage.setItem(TRANSCRIPT_LAYOUT_KEY, next);
  } catch {
    // private mode / quota
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<TranscriptLayout>(TRANSCRIPT_LAYOUT_CHANGE_EVENT, {
      detail: next,
    }),
  );
}

function isChangesView(value: unknown): value is ChangesView {
  return value === "list" || value === "tree";
}

export function loadChangesView(): ChangesView {
  try {
    const raw = localStorage.getItem(CHANGES_VIEW_KEY);
    return isChangesView(raw) ? raw : CHANGES_VIEW_DEFAULT;
  } catch {
    return CHANGES_VIEW_DEFAULT;
  }
}

export function saveChangesView(value: ChangesView) {
  try {
    localStorage.setItem(CHANGES_VIEW_KEY, value);
  } catch {
    // private mode / quota
  }
}

export function loadTranscriptAnchor(): boolean {
  return readFlag(TRANSCRIPT_ANCHOR_KEY) ?? TRANSCRIPT_ANCHOR_DEFAULT;
}

export function saveTranscriptAnchor(value: boolean) {
  writeFlag(TRANSCRIPT_ANCHOR_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(TRANSCRIPT_ANCHOR_CHANGE_EVENT, {
      detail: value,
    }),
  );
}

export function loadShowExcludedFiles(): boolean {
  return readFlag(SHOW_EXCLUDED_FILES_KEY) ?? SHOW_EXCLUDED_FILES_DEFAULT;
}

export function saveShowExcludedFiles(value: boolean) {
  writeFlag(SHOW_EXCLUDED_FILES_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(SHOW_EXCLUDED_FILES_CHANGE_EVENT, {
      detail: value,
    }),
  );
}

export function subscribeShowExcludedFiles(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(SHOW_EXCLUDED_FILES_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(SHOW_EXCLUDED_FILES_CHANGE_EVENT, onStoreChange);
}
