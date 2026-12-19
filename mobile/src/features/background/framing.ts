export type BackgroundFraming = {
  positionX: number;
  positionY: number;
  zoom: number;
};

export const ZOOM_RANGE = { min: 1, max: 3 } as const;

export const DEFAULT_FRAMING: BackgroundFraming = {
  positionX: 0.5,
  positionY: 0.5,
  zoom: 1,
};

export function clampPosition(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_FRAMING.positionX;
  return Math.min(1, Math.max(0, value));
}

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_FRAMING.zoom;
  return Math.min(ZOOM_RANGE.max, Math.max(ZOOM_RANGE.min, value));
}

export function normalizeFraming(
  input?: Partial<BackgroundFraming> | null,
): BackgroundFraming {
  return {
    positionX:
      typeof input?.positionX === "number"
        ? clampPosition(input.positionX)
        : DEFAULT_FRAMING.positionX,
    positionY:
      typeof input?.positionY === "number"
        ? clampPosition(input.positionY)
        : DEFAULT_FRAMING.positionY,
    zoom:
      typeof input?.zoom === "number"
        ? clampZoom(input.zoom)
        : DEFAULT_FRAMING.zoom,
  };
}

export function isDefaultFraming(framing: BackgroundFraming): boolean {
  return (
    Math.abs(framing.positionX - DEFAULT_FRAMING.positionX) < 1e-3 &&
    Math.abs(framing.positionY - DEFAULT_FRAMING.positionY) < 1e-3 &&
    Math.abs(framing.zoom - DEFAULT_FRAMING.zoom) < 1e-3
  );
}

/** Stable cache suffix for quantized framing values. */
export function framingKey(framing: BackgroundFraming): string {
  const n = normalizeFraming(framing);
  const x = Math.round(n.positionX * 1000);
  const y = Math.round(n.positionY * 1000);
  const z = Math.round(n.zoom * 100);
  return `x${x}y${y}z${z}`;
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
 * Computes the covered + zoomed image rectangle inside a viewport. Matches
 * desktop GPUI (`framed_image_bounds`) and Web/Tauri (`framedImageRect`).
 */
export function framedImageRect(
  viewportWidth: number,
  viewportHeight: number,
  imageWidth: number,
  imageHeight: number,
  framing: BackgroundFraming,
): FramedImageRect {
  const n = normalizeFraming(framing);
  if (
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return {
      left: 0,
      top: 0,
      width: Math.max(0, viewportWidth),
      height: Math.max(0, viewportHeight),
      excessX: 0,
      excessY: 0,
    };
  }
  const coverScale = Math.max(
    viewportWidth / imageWidth,
    viewportHeight / imageHeight,
  );
  const scale = coverScale * n.zoom;
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  const excessX = Math.max(0, width - viewportWidth);
  const excessY = Math.max(0, height - viewportHeight);
  return {
    left: -excessX * n.positionX,
    top: -excessY * n.positionY,
    width,
    height,
    excessX,
    excessY,
  };
}

/** Applies a 1:1 drag delta in viewport coordinates to framing positions. */
export function panFraming(
  viewportWidth: number,
  viewportHeight: number,
  imageWidth: number,
  imageHeight: number,
  framing: BackgroundFraming,
  deltaX: number,
  deltaY: number,
): BackgroundFraming {
  const n = normalizeFraming(framing);
  const rect = framedImageRect(
    viewportWidth,
    viewportHeight,
    imageWidth,
    imageHeight,
    n,
  );
  return {
    positionX:
      rect.excessX > 0.5
        ? clampPosition(n.positionX - deltaX / rect.excessX)
        : n.positionX,
    positionY:
      rect.excessY > 0.5
        ? clampPosition(n.positionY - deltaY / rect.excessY)
        : n.positionY,
    zoom: n.zoom,
  };
}

/** Zooms around an anchor point in viewport coordinates. */
export function zoomFraming(
  viewportWidth: number,
  viewportHeight: number,
  imageWidth: number,
  imageHeight: number,
  framing: BackgroundFraming,
  nextZoom: number,
  anchorX: number,
  anchorY: number,
): BackgroundFraming {
  const current = normalizeFraming(framing);
  const zoom = clampZoom(nextZoom);
  const before = framedImageRect(
    viewportWidth,
    viewportHeight,
    imageWidth,
    imageHeight,
    current,
  );
  const after = framedImageRect(
    viewportWidth,
    viewportHeight,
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
        ? clampPosition(-targetLeft / after.excessX)
        : current.positionX,
    positionY:
      after.excessY > 0.5
        ? clampPosition(-targetTop / after.excessY)
        : current.positionY,
    zoom,
  };
}

/**
 * Computes the exact integer source crop rectangle matching `framedImageRect`
 * for baking the screen-shaped dithered PNG.
 */
export function sourceCropRect(
  imageWidth: number,
  imageHeight: number,
  targetAspect: number,
  framing: BackgroundFraming,
): { originX: number; originY: number; width: number; height: number } {
  const n = normalizeFraming(framing);
  const aspect = targetAspect > 0 ? targetAspect : 9 / 19.5;
  const baseW = Math.min(imageWidth, imageHeight * aspect);
  const baseH = Math.min(imageHeight, imageWidth / aspect);
  const width = Math.max(1, Math.min(imageWidth, Math.round(baseW / n.zoom)));
  const height = Math.max(1, Math.min(imageHeight, Math.round(baseH / n.zoom)));
  const maxX = Math.max(0, imageWidth - width);
  const maxY = Math.max(0, imageHeight - height);
  return {
    originX: Math.round(maxX * n.positionX),
    originY: Math.round(maxY * n.positionY),
    width,
    height,
  };
}
