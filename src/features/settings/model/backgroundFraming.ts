export const CHAT_BACKGROUND_POSITION_DEFAULT = 0.5;
export const CHAT_BACKGROUND_ZOOM_MIN = 1;
export const CHAT_BACKGROUND_ZOOM_MAX = 3;
export const CHAT_BACKGROUND_ZOOM_DEFAULT = 1;

export type BackgroundFraming = {
  positionX: number;
  positionY: number;
  zoom: number;
};

export const DEFAULT_BACKGROUND_FRAMING: BackgroundFraming = {
  positionX: CHAT_BACKGROUND_POSITION_DEFAULT,
  positionY: CHAT_BACKGROUND_POSITION_DEFAULT,
  zoom: CHAT_BACKGROUND_ZOOM_DEFAULT,
};

export function clampBackgroundPosition(value: number): number {
  if (!Number.isFinite(value)) return CHAT_BACKGROUND_POSITION_DEFAULT;
  return Math.min(1, Math.max(0, value));
}

export function clampBackgroundZoom(value: number): number {
  if (!Number.isFinite(value)) return CHAT_BACKGROUND_ZOOM_DEFAULT;
  return Math.min(
    CHAT_BACKGROUND_ZOOM_MAX,
    Math.max(CHAT_BACKGROUND_ZOOM_MIN, value),
  );
}

export function normalizeBackgroundFraming(
  input?: Partial<BackgroundFraming> | null,
): BackgroundFraming {
  return {
    positionX:
      typeof input?.positionX === "number"
        ? clampBackgroundPosition(input.positionX)
        : CHAT_BACKGROUND_POSITION_DEFAULT,
    positionY:
      typeof input?.positionY === "number"
        ? clampBackgroundPosition(input.positionY)
        : CHAT_BACKGROUND_POSITION_DEFAULT,
    zoom:
      typeof input?.zoom === "number"
        ? clampBackgroundZoom(input.zoom)
        : CHAT_BACKGROUND_ZOOM_DEFAULT,
  };
}

export function isDefaultBackgroundFraming(
  framing: BackgroundFraming,
): boolean {
  return (
    Math.abs(framing.positionX - CHAT_BACKGROUND_POSITION_DEFAULT) < 1e-3 &&
    Math.abs(framing.positionY - CHAT_BACKGROUND_POSITION_DEFAULT) < 1e-3 &&
    Math.abs(framing.zoom - CHAT_BACKGROUND_ZOOM_DEFAULT) < 1e-3
  );
}

export function backgroundFramingCssVars(framing: BackgroundFraming): {
  "--chat-background-position-x": string;
  "--chat-background-position-y": string;
  "--chat-background-zoom": string;
} {
  const normalized = normalizeBackgroundFraming(framing);
  return {
    "--chat-background-position-x": `${normalized.positionX * 100}%`,
    "--chat-background-position-y": `${normalized.positionY * 100}%`,
    "--chat-background-zoom": String(normalized.zoom),
  };
}

export type FramedImageRect = {
  left: number;
  top: number;
  width: number;
  height: number;
  excessX: number;
  excessY: number;
};

/**
 * Computes the covered + zoomed image rectangle inside a container. Matches
 * CSS `background-size: cover` + `background-position: Px% Py%` +
 * `transform: scale(zoom)` with `transform-origin: Px% Py%`, as well as GPUI's
 * `framed_image_bounds`.
 */
export function framedImageRect(
  containerWidth: number,
  containerHeight: number,
  imageWidth: number,
  imageHeight: number,
  framing: BackgroundFraming,
): FramedImageRect {
  const normalized = normalizeBackgroundFraming(framing);
  if (
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return {
      left: 0,
      top: 0,
      width: Math.max(0, containerWidth),
      height: Math.max(0, containerHeight),
      excessX: 0,
      excessY: 0,
    };
  }
  const coverScale = Math.max(
    containerWidth / imageWidth,
    containerHeight / imageHeight,
  );
  const scale = coverScale * normalized.zoom;
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  const excessX = Math.max(0, width - containerWidth);
  const excessY = Math.max(0, height - containerHeight);
  return {
    left: -excessX * normalized.positionX,
    top: -excessY * normalized.positionY,
    width,
    height,
    excessX,
    excessY,
  };
}

export function canPanBackground(
  containerWidth: number,
  containerHeight: number,
  imageWidth: number,
  imageHeight: number,
  framing: BackgroundFraming,
): boolean {
  const rect = framedImageRect(
    containerWidth,
    containerHeight,
    imageWidth,
    imageHeight,
    framing,
  );
  return rect.excessX > 0.5 || rect.excessY > 0.5;
}

/** Applies a 1:1 pixel drag delta in container space to framing positions. */
export function panBackgroundFraming(
  containerWidth: number,
  containerHeight: number,
  imageWidth: number,
  imageHeight: number,
  framing: BackgroundFraming,
  deltaX: number,
  deltaY: number,
): BackgroundFraming {
  const normalized = normalizeBackgroundFraming(framing);
  const rect = framedImageRect(
    containerWidth,
    containerHeight,
    imageWidth,
    imageHeight,
    normalized,
  );
  return {
    positionX:
      rect.excessX > 0.5
        ? clampBackgroundPosition(normalized.positionX - deltaX / rect.excessX)
        : normalized.positionX,
    positionY:
      rect.excessY > 0.5
        ? clampBackgroundPosition(normalized.positionY - deltaY / rect.excessY)
        : normalized.positionY,
    zoom: normalized.zoom,
  };
}

/**
 * Zooms to `nextZoom` while keeping the image point under `(anchorX, anchorY)`
 * (in container coordinates) stationary whenever excess permits.
 */
export function zoomBackgroundFraming(
  containerWidth: number,
  containerHeight: number,
  imageWidth: number,
  imageHeight: number,
  framing: BackgroundFraming,
  nextZoom: number,
  anchorX: number,
  anchorY: number,
): BackgroundFraming {
  const current = normalizeBackgroundFraming(framing);
  const zoom = clampBackgroundZoom(nextZoom);
  const before = framedImageRect(
    containerWidth,
    containerHeight,
    imageWidth,
    imageHeight,
    current,
  );
  const after = framedImageRect(
    containerWidth,
    containerHeight,
    imageWidth,
    imageHeight,
    { ...current, zoom },
  );
  if (before.width <= 0 || before.height <= 0) {
    return { ...current, zoom };
  }
  const u = (anchorX - before.left) / before.width;
  const v = (anchorY - before.top) / before.height;
  const targetLeft = anchorX - u * after.width;
  const targetTop = anchorY - v * after.height;
  return {
    positionX:
      after.excessX > 0.5
        ? clampBackgroundPosition(-targetLeft / after.excessX)
        : current.positionX,
    positionY:
      after.excessY > 0.5
        ? clampBackgroundPosition(-targetTop / after.excessY)
        : current.positionY,
    zoom,
  };
}
