import { Storage } from "@/platform/storage";
import { useAppearancePreference } from "@/features/settings/appearance";
import { createContext, use, useSyncExternalStore } from "react";
import { ImageStyle, StyleSheet, TextStyle, ViewStyle, useColorScheme } from "react-native";

export type Scheme = "light" | "dark";

// The desktop dark theme in src/styles/index.css (neutral hue, blue accent), on a
// darker base for mobile: hsl(0 0% 7.5%) rather than desktop's 9%. The drawer shares
// the base, and the scene lightens as it slides aside to set itself apart; bottom
// sheets sit a step above, like raised iOS sheets.
const dark = {
  background: "#131313",
  drawer: "#131313",
  sheet: "#181818",
  surface: "#202020",
  surfaceRaised: "#2a2a2a",
  stroke: "rgba(235, 235, 235, 0.08)",
  selection: "rgba(235, 235, 235, 0.10)",
  content: "#ebebeb",
  muted: "#8c8c8c",
  faint: "#5c5c5c",
  accent: "#4c9ef5",
  additions: "#6ee7b7",
  deletions: "#f87171",
  /** Amber, for warnings and full access. */
  caution: "#fbbf24",
  /** A file named in a transcript, apart from prose, code and links. */
  fileRef: "#c4b5fd",
  inverse: "#0c0c0c",
  inverseSurface: "#f2f2f2",
  /** Round buttons and pills over glass, as the composer's. */
  fill: "rgba(255, 255, 255, 0.08)",
  /** A segmented switch's thumb, inside the glass. */
  thumb: "rgba(255, 255, 255, 0.14)",
  /** Laid over the Monocode mark, which is drawn white. */
  mark: "#ffffff",
  /** A transcript's fold rails and connectors. */
  rail: "#323232",
  /** The user's message bubble. */
  bubble: "#292929",
  /** The file list's card, and the lines between its rows. */
  listCard: "#1e1e1e",
  listDivider: "#2f2f2f",
};

export type Palette = typeof dark;

// The desktop's `html.theme-light`: an hsl(0 0% 97%) base under 18% ink, with
// gentler fills and darker diff and accent hues to hold their contrast. Sheets
// and raised surfaces go white, as iOS lifts them in light mode.
const light: Palette = {
  background: "#f7f7f7",
  drawer: "#f7f7f7",
  sheet: "#ffffff",
  surface: "#ededed",
  surfaceRaised: "#e3e3e3",
  stroke: "rgba(46, 46, 46, 0.10)",
  selection: "rgba(46, 46, 46, 0.06)",
  content: "#2e2e2e",
  muted: "#737373",
  faint: "#a6a6a6",
  accent: "#1f7ae0",
  additions: "#047857",
  deletions: "#be123c",
  caution: "#b45309",
  fileRef: "#6d28d9",
  inverse: "#fafafa",
  inverseSurface: "#262626",
  // Light glass washes faint ink out, so these are heavier than dark's.
  fill: "rgba(46, 46, 46, 0.09)",
  thumb: "rgba(46, 46, 46, 0.10)",
  mark: "#2e2e2e",
  rail: "#dadada",
  bubble: "#e9e9e9",
  listCard: "#ffffff",
  listDivider: "#e6e6e6",
};

export const palettes: Record<Scheme, Palette> = { dark, light };

/** `hsl()` as `#rrggbb`, so tinted colours still take `withAlpha`. */
function hsl(hue: number, saturation: number, lightness: number) {
  const s = saturation / 100;
  const l = lightness / 100;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) =>
    Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** The neutral palette's surfaces, washed in a hue: dark's barely, so text
 *  keeps its contrast, and light's fainter still. */
function tinted(hue: number, accent: Record<Scheme, string>): Record<Scheme, Palette> {
  return {
    dark: {
      ...dark,
      background: hsl(hue, 22, 7),
      drawer: hsl(hue, 22, 7),
      sheet: hsl(hue, 20, 9),
      surface: hsl(hue, 16, 12.5),
      surfaceRaised: hsl(hue, 14, 16.5),
      rail: hsl(hue, 12, 19),
      bubble: hsl(hue, 16, 16),
      listCard: hsl(hue, 18, 11),
      listDivider: hsl(hue, 14, 18),
      accent: accent.dark,
    },
    light: {
      ...light,
      background: hsl(hue, 30, 96.5),
      drawer: hsl(hue, 30, 96.5),
      surface: hsl(hue, 22, 92.5),
      surfaceRaised: hsl(hue, 18, 88.5),
      rail: hsl(hue, 16, 85),
      bubble: hsl(hue, 22, 91),
      listDivider: hsl(hue, 16, 89.5),
      accent: accent.light,
    },
  };
}

/**
 * The themes the app can be drawn in, each in both schemes: Classic, the
 * desktop's neutral greys, and the rest washing its surfaces in a hue with an
 * accent to match. `orb` gives each scheme's swatch in the picker, its
 * highlight and its body.
 */
export const THEMES = {
  mono: {
    label: "Classic",
    palettes,
    orb: { light: ["#ffffff", "#b9c6f5"], dark: ["#3a3d4f", "#0c0c0c"] },
  },
  ocean: {
    label: "Cobalt",
    palettes: tinted(212, { dark: "#5aa9f7", light: "#1f6fc4" }),
    orb: { light: ["#ffffff", "#5c9be0"], dark: ["#6fb4ee", "#14283a"] },
  },
  grove: {
    label: "Jade",
    palettes: tinted(150, { dark: "#4cc38a", light: "#13804f" }),
    orb: { light: ["#f6f1e2", "#4f9d6e"], dark: ["#7ad9a0", "#1a2b20"] },
  },
  ember: {
    label: "Copper",
    palettes: tinted(22, { dark: "#f0884a", light: "#c2531a" }),
    orb: { light: ["#fbefe8", "#cf7a45"], dark: ["#e79a62", "#2e1a12"] },
  },
  iris: {
    label: "Violet",
    palettes: tinted(262, { dark: "#9d87f5", light: "#6a4fd6" }),
    orb: { light: ["#f6effc", "#9a7ee0"], dark: ["#9b7cf0", "#1d1730"] },
  },
  rose: {
    label: "Blush",
    palettes: tinted(338, { dark: "#ec6fa3", light: "#c42a6c" }),
    orb: { light: ["#fdf0f5", "#de6b9a"], dark: ["#c94b7e", "#2b1220"] },
  },
} satisfies Record<
  string,
  { label: string; palettes: Record<Scheme, Palette>; orb: Record<Scheme, [string, string]> }
>;

export type ThemeName = keyof typeof THEMES;

const THEME_KEY = "theme";

function loadTheme(): ThemeName {
  try {
    const stored = Storage.getItemSync(THEME_KEY);
    return stored && stored in THEMES ? (stored as ThemeName) : "mono";
  } catch {
    return "mono";
  }
}

// The theme in use, held here so every screen redraws in it together.
let theme = loadTheme();
const themeListeners = new Set<() => void>();
const subscribeTheme = (listener: () => void) => {
  themeListeners.add(listener);
  return () => {
    themeListeners.delete(listener);
  };
};

/** Draws the app in `next`, and remembers it on this phone. */
export function setTheme(next: ThemeName) {
  if (next === theme) return;
  theme = next;
  void Storage.setItem(THEME_KEY, next);
  themeListeners.forEach((listener) => listener());
}

/** The theme the app is drawn in. */
export function useTheme(): ThemeName {
  return useSyncExternalStore(subscribeTheme, () => theme);
}

/**
 * Accents the app can be drawn in over any theme, each in both schemes:
 * light's deeper, so it holds its contrast on a pale background. "theme"
 * keeps the theme's own.
 */
export const ACCENTS = {
  blue: { label: "Blue", dark: "#4c9ef5", light: "#1f7ae0" },
  teal: { label: "Teal", dark: "#3cc4c4", light: "#0f7f86" },
  green: { label: "Green", dark: "#4cc38a", light: "#13804f" },
  orange: { label: "Orange", dark: "#f0884a", light: "#c2531a" },
  red: { label: "Red", dark: "#f06a6a", light: "#c9302c" },
  pink: { label: "Pink", dark: "#ec6fa3", light: "#c42a6c" },
  violet: { label: "Violet", dark: "#9d87f5", light: "#6a4fd6" },
} satisfies Record<string, { label: string } & Record<Scheme, string>>;

export type AccentName = keyof typeof ACCENTS | "theme";

const ACCENT_KEY = "accent";

function loadAccent(): AccentName {
  try {
    const stored = Storage.getItemSync(ACCENT_KEY);
    return stored && stored in ACCENTS ? (stored as AccentName) : "theme";
  } catch {
    return "theme";
  }
}

let accent = loadAccent();

/** Draws the app's accent in `next` whatever the theme, and remembers it. */
export function setAccent(next: AccentName) {
  if (next === accent) return;
  accent = next;
  void Storage.setItem(ACCENT_KEY, next);
  themeListeners.forEach((listener) => listener());
}

/** The accent picked over the theme's, or "theme" for its own. */
export function useAccent(): AccentName {
  return useSyncExternalStore(subscribeTheme, () => accent);
}

// One object per scheme, theme and accent, so memos keyed on a palette hold.
const accented = new Map<string, Palette>();

/** A theme's palette in a scheme, with the accent picked over its own. */
export function paletteFor(
  scheme: Scheme,
  name: ThemeName = theme,
  over: AccentName = accent,
): Palette {
  const base = THEMES[name].palettes[scheme];
  if (over === "theme") return base;
  const key = `${name}.${scheme}.${over}`;
  let palette = accented.get(key);
  if (!palette) {
    palette = { ...base, accent: ACCENTS[over][scheme] };
    accented.set(key, palette);
  }
  return palette;
}

export const radii = {
  pill: 999,
  card: 22,
  row: 12,
} as const;

/** The scheme the app is drawn in: the phone's, unless overridden in settings. */
export function useScheme(): Scheme {
  const system: Scheme = useColorScheme() === "light" ? "light" : "dark";
  // Native reports the override through useColorScheme; the browser has no
  // such override, so the saved preference is read here.
  const [preference] = useAppearancePreference();
  return preference === "system" ? system : preference;
}

/** The palette of the scheme, theme and accent the app is drawn in. */
export function useColors() {
  const palette = paletteFor(useScheme(), useTheme(), useAccent());
  const over = use(AccentOverride);
  if (!over || over === palette.accent) return palette;
  // One object per palette and accent, so memos keyed on it hold.
  let byAccent = overridden.get(palette);
  if (!byAccent) overridden.set(palette, (byAccent = new Map()));
  let shown = byAccent.get(over);
  if (!shown) byAccent.set(over, (shown = { ...palette, accent: over }));
  return shown;
}

/**
 * An accent for everything inside, over the app's: a Mono's chat drawn in
 * the colour picked for it. `#rrggbb`, or null for the app's own.
 */
export const AccentOverride = createContext<string | null>(null);
const overridden = new WeakMap<Palette, Map<string, Palette>>();

type NamedStyles = { [key: string]: ViewStyle | TextStyle | ImageStyle };

/**
 * A style sheet for each scheme and theme, built from its palette, as a hook
 * returning the one in use. Each is built the first time it is drawn and
 * kept, so switching back costs nothing.
 */
export function themedStyles<T extends NamedStyles>(
  build: (colors: Palette) => T,
) {
  const sheets = new Map<string, T>();
  return function useStyles() {
    const scheme = useScheme();
    const name = useTheme();
    const over = useAccent();
    const key = `${name}.${scheme}.${over}`;
    let sheet = sheets.get(key);
    if (!sheet) {
      sheet = StyleSheet.create(build(paletteFor(scheme, name, over)));
      sheets.set(key, sheet);
    }
    return sheet;
  };
}

/** `#rrggbb` blended `amount` of the way towards `to`, as `#rrggbb`. */
export function mix(hex: string, to: string, amount: number) {
  const a = parseInt(hex.slice(1), 16);
  const b = parseInt(to.slice(1), 16);
  const channel = (shift: number) => {
    const from = (a >> shift) & 255;
    return Math.round(from + (((b >> shift) & 255) - from) * amount)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(16)}${channel(8)}${channel(0)}`;
}

/** `#rrggbb` to `rgba()` at the given alpha. */
export function withAlpha(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
