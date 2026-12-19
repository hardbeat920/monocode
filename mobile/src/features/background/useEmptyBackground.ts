import { File } from "expo-file-system";
import { launchImageLibraryAsync } from "expo-image-picker";
import Storage from "expo-sqlite/kv-store";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ImageSourcePropType } from "react-native";

import {
  DEFAULT_FRAMING,
  framingKey,
  normalizeFraming,
  type BackgroundFraming,
} from "./framing";
import { BACKGROUNDS, forgetRenders, prepareImage, renderDither } from "./render";

/** A project's empty-session background, as set on this phone. */
export type BackgroundSettings = {
  /** The picked photo's file name in BACKGROUNDS; none until one is picked. */
  image: string | null;
  /** 0.05–0.65, the desktop's range. */
  opacity: number;
  /** Horizontal pan position in 0..=1 (0.5 = centered). */
  positionX: number;
  /** Vertical pan position in 0..=1 (0.5 = centered). */
  positionY: number;
  /** Zoom factor in 1..=3 (1 = cover). */
  zoom: number;
};

export const OPACITY_RANGE = { min: 0.05, max: 0.65 } as const;

const DEFAULTS: BackgroundSettings = {
  image: null,
  opacity: 0.45,
  positionX: DEFAULT_FRAMING.positionX,
  positionY: DEFAULT_FRAMING.positionY,
  zoom: DEFAULT_FRAMING.zoom,
};

/** How the empty session shows it. */
export type EmptyBackground = {
  source: ImageSourcePropType;
  opacity: number;
};

const storageKey = (projectId: string) => `background:${projectId}`;

/** Every screen showing a project's background, told when it is changed
 *  elsewhere: in settings, say, for the empty session under it. */
const watchers = new Map<string, Set<() => void>>();
/** Names a photo's render, so a new photo never reuses an old one's. */
const renderKey = (projectId: string, image: string) => `${encodeURIComponent(projectId)}.${image}`;

function load(projectId: string): BackgroundSettings {
  try {
    const raw = Storage.getItemSync(storageKey(projectId));
    if (!raw) return DEFAULTS;
    const parsed = { ...DEFAULTS, ...JSON.parse(raw) };
    const framing = normalizeFraming(parsed);
    const opacity =
      typeof parsed.opacity === "number" && Number.isFinite(parsed.opacity)
        ? Math.min(OPACITY_RANGE.max, Math.max(OPACITY_RANGE.min, parsed.opacity))
        : DEFAULTS.opacity;
    return {
      image: typeof parsed.image === "string" ? parsed.image : null,
      opacity,
      positionX: framing.positionX,
      positionY: framing.positionY,
      zoom: framing.zoom,
    };
  } catch {
    return DEFAULTS;
  }
}

/**
 * A project's empty-session background: its settings, which persist on this
 * phone, the photo to show, dithered as the desktop's effect draws it, and
 * the controls the background sheet changes them with.
 */
export function useEmptyBackground(projectId: string) {
  const [settings, setSettings] = useState(() => load(projectId));
  // The last photo+framing drawn; a new one replaces it once ready.
  // Faded out to clear, so the one render suits every scheme and theme.
  const [drawn, setDrawn] = useState<{
    image: string;
    framingTag: string;
    uri: string | null;
  } | null>(null);
  // Another project's screen, without remounting: its own settings.
  const [shownProject, setShownProject] = useState(projectId);
  if (shownProject !== projectId) {
    setShownProject(projectId);
    setSettings(load(projectId));
  }
  // This screen's ear for changes made on another.
  const listener = useRef<(() => void) | null>(null);
  useEffect(() => {
    const reload = () => setSettings(load(projectId));
    listener.current = reload;
    const set = watchers.get(projectId) ?? new Set<() => void>();
    watchers.set(projectId, set.add(reload));
    return () => {
      set.delete(reload);
    };
  }, [projectId]);
  const [picking, setPicking] = useState(false);

  const update = useCallback(
    (patch: Partial<BackgroundSettings>) => {
      setSettings((current) => {
        const merged = { ...current, ...patch };
        const framing = normalizeFraming(merged);
        const next: BackgroundSettings = {
          ...merged,
          positionX: framing.positionX,
          positionY: framing.positionY,
          zoom: framing.zoom,
        };
        void Storage.setItem(storageKey(projectId), JSON.stringify(next)).then(() =>
          watchers.get(projectId)?.forEach(
            (reload) => reload !== listener.current && reload(),
          ),
        );
        return next;
      });
    },
    [projectId],
  );

  const { image, opacity, positionX, positionY, zoom } = settings;
  const framingTag = framingKey({ positionX, positionY, zoom });
  const sourceUri = image ? new File(BACKGROUNDS, image).uri : null;
  const lastRenderedImage = useRef<string | null>(null);

  useEffect(() => {
    if (!image || !sourceUri) return;
    let cancelled = false;
    const key = renderKey(projectId, image);
    const sameImage = lastRenderedImage.current === image;
    // Debounce framing tweaks so dragging/sliding stays 60fps; draw new photos immediately.
    const delay = sameImage ? 180 : 16;
    const timer = setTimeout(() => {
      void renderDither(sourceUri, key, { positionX, positionY, zoom }).then(
        (uri) => {
          if (cancelled) return;
          lastRenderedImage.current = image;
          setDrawn({ image, framingTag, uri });
        },
        () => {
          if (!cancelled) setDrawn({ image, framingTag, uri: null });
        },
      );
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, image, sourceUri, positionX, positionY, zoom, framingTag]);

  /** Lets the user pick a photo, then uses it. False if they cancelled. */
  const pickImage = useCallback(async () => {
    const result = await launchImageLibraryAsync({ mediaTypes: "images", quality: 1 });
    const picked = result.assets?.[0];
    if (result.canceled || !picked) return false;
    setPicking(true);
    try {
      const name = `${encodeURIComponent(projectId)}-${Date.now()}.jpg`;
      await prepareImage(picked.uri, new File(BACKGROUNDS, name));
      removeImageFile(projectId, image);
      update({
        image: name,
        positionX: DEFAULT_FRAMING.positionX,
        positionY: DEFAULT_FRAMING.positionY,
        zoom: DEFAULT_FRAMING.zoom,
      });
      return true;
    } finally {
      setPicking(false);
    }
  }, [projectId, image, update]);

  const removeImage = useCallback(() => {
    removeImageFile(projectId, image);
    update({
      image: null,
      positionX: DEFAULT_FRAMING.positionX,
      positionY: DEFAULT_FRAMING.positionY,
      zoom: DEFAULT_FRAMING.zoom,
    });
  }, [projectId, image, update]);

  const setFraming = useCallback(
    (next: BackgroundFraming) => {
      const normalized = normalizeFraming(next);
      update({
        positionX: normalized.positionX,
        positionY: normalized.positionY,
        zoom: normalized.zoom,
      });
    },
    [update],
  );

  const resetFraming = useCallback(() => {
    setFraming(DEFAULT_FRAMING);
  }, [setFraming]);

  // The last render for this photo stays up while a new framing renders in the background.
  const shown = !!image && drawn?.image === image;
  const framingReady = shown && drawn?.framingTag === framingTag;
  const uri = shown ? drawn.uri : null;
  return {
    settings,
    sourceUri,
    background: uri ? { source: { uri }, opacity } : null,
    /** Whether the cached dithered render matches the current framing. */
    framingReady,
    /** While a photo is prepared or its initial dither is running. */
    busy: picking || (!!image && !shown),
    pickImage,
    removeImage,
    setOpacity: (next: number) => update({ opacity: next }),
    setFraming,
    resetFraming,
  };
}

function removeImageFile(projectId: string, image: string | null) {
  if (!image) return;
  forgetRenders(renderKey(projectId, image));
  const file = new File(BACKGROUNDS, image);
  if (file.exists) file.delete();
}
