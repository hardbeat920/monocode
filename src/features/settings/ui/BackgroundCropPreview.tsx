import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ImagePlus, Loader, Minus, Plus } from "../../../shared/ui/icons";
import type {
  ChatBackgroundScope,
  NewThreadBackgroundEffect,
} from "../model/appearance";
import {
  backgroundFramingCssVars,
  canPanBackground,
  CHAT_BACKGROUND_ZOOM_MAX,
  CHAT_BACKGROUND_ZOOM_MIN,
  clampBackgroundZoom,
  DEFAULT_BACKGROUND_FRAMING,
  isDefaultBackgroundFraming,
  normalizeBackgroundFraming,
  panBackgroundFraming,
  zoomBackgroundFraming,
  type BackgroundFraming,
} from "../model/backgroundFraming";
import { GradientBlurBackground } from "./GradientBlurBackground";

export type BackgroundPreviewMode = "empty" | "session";

const ZOOM_BUTTON_STEP = 0.1;

type Props = {
  /** Image URL for direct preview (or truthy sentinel when `useRootImageVar` is true). */
  src: string | null;
  /** Read `--chat-background-image` from `:root` (for global Settings effects). */
  useRootImageVar?: boolean;
  /** Optional raw image URL for measuring natural aspect ratio. */
  measureSrc?: string | null;
  effect: NewThreadBackgroundEffect;
  emptyOpacity: number;
  sessionOpacity: number;
  scope: ChatBackgroundScope;
  framing: BackgroundFraming;
  /** Allow dragging to pan, wheel-zooming, and showing the zoom/reset bar. */
  interactive: boolean;
  previewMode: BackgroundPreviewMode;
  onPreviewModeChange: (mode: BackgroundPreviewMode) => void;
  onFramingChange: (next: BackgroundFraming) => void;
  onEmptyClick?: () => void;
  emptyLabel?: string;
  busy?: boolean;
  heightClassName?: string;
  showModeToggle?: boolean;
};

type NaturalSize = {
  width: number;
  height: number;
};

export function BackgroundCropPreview({
  src,
  useRootImageVar = false,
  measureSrc,
  effect,
  emptyOpacity,
  sessionOpacity,
  scope,
  framing,
  interactive,
  previewMode,
  onPreviewModeChange,
  onFramingChange,
  onEmptyClick,
  emptyLabel = "No background selected",
  busy = false,
  heightClassName = "h-52",
  showModeToggle = true,
}: Props) {
  const normalized = normalizeBackgroundFraming(framing);
  const stageRef = useRef<HTMLDivElement>(null);
  const framingRef = useRef(normalized);
  framingRef.current = normalized;
  const onFramingChangeRef = useRef(onFramingChange);
  onFramingChangeRef.current = onFramingChange;

  const [naturalSize, setNaturalSize] = useState<NaturalSize | null>(null);
  const naturalSizeRef = useRef<NaturalSize | null>(null);
  naturalSizeRef.current = naturalSize;

  const [stageSize, setStageSize] = useState<NaturalSize>({
    width: 384,
    height: 208,
  });
  const [dragging, setDragging] = useState(false);
  const [wheelActive, setWheelActive] = useState(false);
  const wheelTimerRef = useRef<number | undefined>(undefined);
  const dragStateRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
  } | null>(null);

  const probeSrc = measureSrc ?? src;
  useEffect(() => {
    setNaturalSize(null);
    if (!probeSrc || typeof Image === "undefined") return;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        setNaturalSize({
          width: image.naturalWidth,
          height: image.naturalHeight,
        });
      }
    };
    image.src = probeSrc;
    return () => {
      cancelled = true;
    };
  }, [probeSrc]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const sync = () => {
      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [src]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !interactive || !src) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const width = rect.width || stageSize.width;
      const height = rect.height || stageSize.height;
      const img = naturalSizeRef.current ?? { width, height };
      const factor = Math.exp(-event.deltaY * 0.004);
      const nextZoom = clampBackgroundZoom(framingRef.current.zoom * factor);
      const anchorX = event.clientX - rect.left;
      const anchorY = event.clientY - rect.top;
      const next = zoomBackgroundFraming(
        width,
        height,
        img.width,
        img.height,
        framingRef.current,
        nextZoom,
        anchorX,
        anchorY,
      );
      onFramingChangeRef.current(next);
      setWheelActive(true);
      window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = window.setTimeout(
        () => setWheelActive(false),
        360,
      );
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      stage.removeEventListener("wheel", onWheel);
      window.clearTimeout(wheelTimerRef.current);
    };
  }, [interactive, src, stageSize.height, stageSize.width]);

  const hiddenInSession = previewMode === "session" && scope === "empty";
  const activeOpacity = hiddenInSession
    ? 0
    : previewMode === "session"
      ? sessionOpacity
      : emptyOpacity;
  const activePercent = Math.round(activeOpacity * 100);
  const measuredImage = naturalSize ?? stageSize;
  const pannable =
    Boolean(src) &&
    interactive &&
    !hiddenInSession &&
    canPanBackground(
      stageSize.width,
      stageSize.height,
      measuredImage.width,
      measuredImage.height,
      normalized,
    );
  const showGrid = dragging || wheelActive;
  const isDefault = isDefaultBackgroundFraming(normalized);
  const framingVars = backgroundFramingCssVars(normalized);
  const imageVarStyle = useRootImageVar
    ? {}
    : {
        "--chat-background-image": src ? `url(${JSON.stringify(src)})` : "none",
      };

  const applyCenterZoom = (nextZoom: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    const width = rect?.width || stageSize.width;
    const height = rect?.height || stageSize.height;
    const img = naturalSizeRef.current ?? { width, height };
    onFramingChange(
      zoomBackgroundFraming(
        width,
        height,
        img.width,
        img.height,
        normalized,
        nextZoom,
        width / 2,
        height / 2,
      ),
    );
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!interactive || !src || hiddenInSession || event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest("[data-cropper-ui]")) {
      return;
    }
    dragStateRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // synthetic events in tests may not have an active pointerId
    }
    setDragging(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.lastX;
    const deltaY = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (deltaX === 0 && deltaY === 0) return;
    const rect = stageRef.current?.getBoundingClientRect();
    const width = rect?.width || stageSize.width;
    const height = rect?.height || stageSize.height;
    const img = naturalSizeRef.current ?? { width, height };
    const next = panBackgroundFraming(
      width,
      height,
      img.width,
      img.height,
      framingRef.current,
      deltaX,
      deltaY,
    );
    onFramingChange(next);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragStateRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // ignore synthetic events
    }
    setDragging(false);
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!interactive || !src) return;
    if ((event.target as HTMLElement | null)?.closest("[data-cropper-ui]")) {
      return;
    }
    onFramingChange(DEFAULT_BACKGROUND_FRAMING);
  };

  return (
    <div>
      <div
        ref={stageRef}
        data-background-preview-stage=""
        data-preview-mode={previewMode}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={handleDoubleClick}
        className={`relative overflow-hidden rounded-xl border border-content/10 select-none ${
          effect === "gradient-blur" || src ? "bg-background-base" : "bg-content/5"
        } ${
          dragging
            ? "cursor-grabbing"
            : pannable
              ? "cursor-grab"
              : "cursor-default"
        }`}
      >
        {src ? (
          <div className={`relative w-full ${heightClassName}`}>
            {effect === "gradient-blur" ? (
              <GradientBlurBackground
                className="gradient-blur-preview absolute inset-0"
                previewMode={previewMode}
                style={
                  {
                    ...imageVarStyle,
                    ...framingVars,
                    opacity: activeOpacity,
                  } as CSSProperties
                }
              />
            ) : (
              <div
                aria-hidden
                className={`${
                  previewMode === "session"
                    ? "chat-background-fade-session"
                    : "chat-background-fade"
                } pointer-events-none absolute inset-0 overflow-hidden`}
                style={{ opacity: activeOpacity }}
              >
                <div
                  className="chat-background-framed-image"
                  style={
                    {
                      ...imageVarStyle,
                      ...framingVars,
                    } as CSSProperties
                  }
                />
              </div>
            )}

            {/* Rule-of-thirds overlay while dragging or wheel-zooming */}
            {showGrid ? (
              <div aria-hidden className="pointer-events-none absolute inset-0">
                <div className="absolute inset-y-0 left-1/3 w-px bg-white/25" />
                <div className="absolute inset-y-0 left-2/3 w-px bg-white/25" />
                <div className="absolute inset-x-0 top-1/3 h-px bg-white/25" />
                <div className="absolute inset-x-0 top-2/3 h-px bg-white/25" />
              </div>
            ) : null}

            {/* Subtle chat wireframe silhouette */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 flex flex-col justify-end p-3.5"
            >
              {hiddenInSession ? (
                <div className="mb-auto mt-auto flex justify-center">
                  <span className="rounded-md border border-content/10 bg-background-base/80 px-2.5 py-1 text-[11px] text-content/55 backdrop-blur-xs">
                    Hidden during active sessions
                  </span>
                </div>
              ) : previewMode === "empty" ? (
                <div className="mx-auto mb-5 flex w-[70%] max-w-[230px] flex-col items-center gap-2">
                  <div className="h-2 w-20 rounded-full bg-content/15" />
                  <div className="flex h-8 w-full items-center justify-between rounded-lg border border-content/12 bg-background-base/75 px-2.5">
                    <div className="h-1.5 w-20 rounded-full bg-content/15" />
                    <div className="size-3.5 rounded-full bg-content/20" />
                  </div>
                </div>
              ) : (
                <div className="mx-auto flex w-[80%] max-w-[260px] flex-col gap-2">
                  <div className="ml-auto h-4 w-24 rounded-md bg-content/15" />
                  <div className="flex flex-col gap-1">
                    <div className="h-1.5 w-40 rounded-full bg-content/15" />
                    <div className="h-1.5 w-28 rounded-full bg-content/10" />
                  </div>
                  <div className="mt-1 flex h-6 w-full items-center justify-between rounded-md border border-content/12 bg-background-base/75 px-2">
                    <div className="h-1.5 w-16 rounded-full bg-content/15" />
                    <div className="size-2.5 rounded-full bg-content/20" />
                  </div>
                </div>
              )}
            </div>

            {/* Top-right Empty | Session preview mode toggle */}
            {showModeToggle ? (
              <div
                data-cropper-ui=""
                className="absolute top-2 right-2 flex items-center gap-0.5 rounded-md border border-content/12 bg-background-base/80 p-0.5 text-[11px] backdrop-blur-xs"
              >
                {(
                  [
                    { value: "empty", label: "Empty" },
                    { value: "session", label: "Session" },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={previewMode === option.value}
                    onClick={() => onPreviewModeChange(option.value)}
                    className={`rounded-[4px] px-2 py-0.5 transition-colors ${
                      previewMode === option.value
                        ? "bg-selection text-content"
                        : "text-content/55 hover:text-content"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            ) : null}

            {/* Bottom-left status / drag hint */}
            <div className="pointer-events-none absolute bottom-2 left-2 flex items-center gap-2 text-[11px] text-content/50">
              <span>
                {hiddenInSession
                  ? "Session · hidden"
                  : `${previewMode === "session" ? "Session" : "Empty chat"} · ${activePercent}%`}
              </span>
              {interactive && !hiddenInSession ? (
                <span className="text-content/35">
                  {pannable ? "Drag to frame" : "Zoom to pan"}
                </span>
              ) : null}
            </div>
          </div>
        ) : onEmptyClick ? (
          <button
            type="button"
            onClick={onEmptyClick}
            disabled={busy}
            className={`flex ${heightClassName} w-full flex-col items-center justify-center gap-2 text-content/40 hover:bg-content/5 hover:text-content/70 disabled:cursor-default disabled:opacity-40`}
          >
            {busy ? (
              <Loader className="size-5 animate-spin" aria-hidden />
            ) : (
              <ImagePlus className="size-5" aria-hidden />
            )}
            <span className="text-[12px]">{emptyLabel}</span>
          </button>
        ) : (
          <div
            className={`grid ${heightClassName} place-items-center text-[12px] text-content/40`}
          >
            {emptyLabel}
          </div>
        )}
      </div>

      {/* Compact framing bar directly below the preview */}
      {src && interactive ? (
        <div
          data-background-framing-bar=""
          className="mt-2.5 flex items-center gap-2"
        >
          <span className="shrink-0 text-[12px] text-content/60">Zoom</span>
          <button
            type="button"
            aria-label="Zoom out"
            disabled={normalized.zoom <= CHAT_BACKGROUND_ZOOM_MIN + 1e-3}
            onClick={() =>
              applyCenterZoom(normalized.zoom - ZOOM_BUTTON_STEP)
            }
            className="grid size-6 shrink-0 place-items-center rounded-md border border-content/10 text-content/65 hover:bg-content/10 hover:text-content disabled:cursor-default disabled:opacity-35"
          >
            <Minus className="size-3" aria-hidden />
          </button>
          <input
            type="range"
            min={Math.round(CHAT_BACKGROUND_ZOOM_MIN * 100)}
            max={Math.round(CHAT_BACKGROUND_ZOOM_MAX * 100)}
            step={1}
            value={Math.round(normalized.zoom * 100)}
            aria-label="Background zoom"
            className="sidebar-opacity-slider min-w-0 flex-1"
            onChange={(event) =>
              applyCenterZoom(Number(event.target.value) / 100)
            }
          />
          <button
            type="button"
            aria-label="Zoom in"
            disabled={normalized.zoom >= CHAT_BACKGROUND_ZOOM_MAX - 1e-3}
            onClick={() =>
              applyCenterZoom(normalized.zoom + ZOOM_BUTTON_STEP)
            }
            className="grid size-6 shrink-0 place-items-center rounded-md border border-content/10 text-content/65 hover:bg-content/10 hover:text-content disabled:cursor-default disabled:opacity-35"
          >
            <Plus className="size-3" aria-hidden />
          </button>
          <span className="w-10 shrink-0 text-right text-[12px] tabular-nums text-content/75">
            {Math.round(normalized.zoom * 100)}%
          </span>
          <button
            type="button"
            disabled={isDefault}
            onClick={() => onFramingChange(DEFAULT_BACKGROUND_FRAMING)}
            className="shrink-0 rounded-md border border-content/10 px-2 py-1 text-[11px] text-content/70 hover:bg-content/10 hover:text-content disabled:cursor-default disabled:opacity-35"
          >
            Reset
          </button>
        </div>
      ) : null}
    </div>
  );
}
