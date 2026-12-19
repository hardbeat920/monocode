import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AppWindow,
  ArrowLeft,
  Camera,
  CheckCircle,
  ChevronRight,
  CircleAlert,
  Crosshair,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Shield,
  SmartPhone,
  Sparkles,
  Tablet,
  X,
} from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { useNativeOverlayOccluded } from "../../../shared/hooks/useNativeOverlayOcclusion";
import type {
  AppPreviewDevice,
  AppPreviewSource,
} from "../../workspace/model/layout";
import {
  requestAddElementToChat,
  requestAddToChat,
} from "../../sessions/model/quoteDraft";
import {
  captureToAttachment,
  normalizePreviewUrl,
  onPreviewConsoleError,
  onPreviewNavigated,
  onPreviewPick,
  previewCapture,
  previewClose,
  previewNavigate,
  previewOpen,
  previewSetInspect,
  previewSyncBounds,
  type PreviewBounds,
  type PreviewConsoleErrorPayload,
} from "../model/preview";
import {
  appendPreviewError,
  countPreviewErrors,
  filterPreviewErrors,
  formatPreviewErrorCountsSummary,
  formatPreviewErrorsPrompt,
  type PreviewErrorEntry,
  type PreviewErrorFilter,
  type PreviewErrorKind,
  type PreviewRecheckPhase,
} from "../model/errorCapture";
import {
  abortAutoQaChecksForPreview,
  completeAutoQaRequest,
  getAutoQaRunStatus,
  publishAutoQaRunStatus,
  requestAbortAutoQaSession,
  subscribeAutoQaRequests,
  subscribeAutoQaRunStatus,
  type AutoQaRequest,
  type AutoQaRunStatus,
} from "../model/autoQa";

type Props = {
  source: AppPreviewSource;
  visible: boolean;
  onUpdateUrl?: (nextUrl: string) => void;
  onUpdateAutoQa?: (enabled: boolean) => void;
};

const ERROR_KIND_META: Record<
  PreviewErrorKind,
  { label: string; shortLabel: string; badgeClass: string; rowClass: string }
> = {
  runtime: {
    label: "Runtime",
    shortLabel: "RUNTIME",
    badgeClass: "bg-red-500/20 text-red-300",
    rowClass: "border-red-500/20 bg-red-500/8 text-red-200",
  },
  console: {
    label: "Console",
    shortLabel: "CONSOLE",
    badgeClass: "bg-amber-500/20 text-amber-300",
    rowClass: "border-amber-500/20 bg-amber-500/8 text-amber-100",
  },
  network: {
    label: "Network",
    shortLabel: "NET",
    badgeClass: "bg-rose-500/25 text-rose-200",
    rowClass: "border-rose-500/25 bg-rose-500/10 text-rose-100",
  },
  resource: {
    label: "Assets",
    shortLabel: "ASSET",
    badgeClass: "bg-orange-500/20 text-orange-300",
    rowClass: "border-orange-500/20 bg-orange-500/8 text-orange-100",
  },
};

const DEVICE_MAX_WIDTH: Record<AppPreviewDevice, number | null> = {
  desktop: null,
  tablet: 768,
  mobile: 390,
};

function computeDeviceBounds(
  containerRect: DOMRect,
  device: AppPreviewDevice,
): PreviewBounds {
  const maxWidth = DEVICE_MAX_WIDTH[device];
  const clampedWidth =
    maxWidth == null
      ? Math.max(1, containerRect.width)
      : Math.max(1, Math.min(containerRect.width, maxWidth));
  const offsetX =
    maxWidth == null
      ? containerRect.left
      : containerRect.left + Math.max(0, (containerRect.width - clampedWidth) / 2);
  return {
    x: offsetX,
    y: containerRect.top,
    width: clampedWidth,
    height: Math.max(1, containerRect.height),
  };
}

export function PreviewPane({
  source,
  visible,
  onUpdateUrl,
  onUpdateAutoQa,
}: Props) {
  const nativeMode = isTauri();
  const occluded = useNativeOverlayOccluded();
  const shouldShowNative = nativeMode && visible && !occluded;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const errorsButtonRef = useRef<HTMLButtonElement | null>(null);

  const [currentUrl, setCurrentUrl] = useState(source.url);
  const [urlInput, setUrlInput] = useState(source.url);
  const [device, setDevice] = useState<AppPreviewDevice>(
    source.device ?? "desktop",
  );
  const [inspecting, setInspecting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [frozenImageUrl, setFrozenImageUrl] = useState<string | null>(null);
  const [consoleErrors, setConsoleErrors] = useState<PreviewErrorEntry[]>([]);
  const [errorFilter, setErrorFilter] = useState<PreviewErrorFilter>("all");
  const [recheckPhase, setRecheckPhase] = useState<PreviewRecheckPhase>("idle");
  const [errorsOpen, setErrorsOpen] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);
  const [autoQaStatus, setAutoQaStatus] = useState<AutoQaRunStatus | null>(() =>
    getAutoQaRunStatus(source.id),
  );
  const previewReadyRef = useRef(false);
  const lastFrozenAtRef = useRef(0);
  const currentUrlRef = useRef(source.url);
  currentUrlRef.current = currentUrl;
  const recheckTokenRef = useRef(0);
  const recheckPhaseRef = useRef<PreviewRecheckPhase>("idle");
  const consoleErrorsRef = useRef<PreviewErrorEntry[]>([]);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reloadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeAutoQaRequestRef = useRef<AutoQaRequest | null>(null);

  const clearRecheckTimers = useCallback(() => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (reloadTimeoutRef.current) {
      clearTimeout(reloadTimeoutRef.current);
      reloadTimeoutRef.current = null;
    }
  }, []);

  const updateRecheckPhase = useCallback((next: PreviewRecheckPhase) => {
    recheckPhaseRef.current = next;
    setRecheckPhase(next);
  }, []);

  const finalizeRecheck = useCallback(
    (token: number) => {
      if (recheckTokenRef.current !== token) return;
      clearRecheckTimers();
      const errs = consoleErrorsRef.current;
      updateRecheckPhase(errs.length === 0 ? "clean" : "issues");
      const pendingReq = activeAutoQaRequestRef.current;
      if (pendingReq) {
        activeAutoQaRequestRef.current = null;
        completeAutoQaRequest({
          requestId: pendingReq.requestId,
          previewId: source.id,
          url: currentUrlRef.current,
          status: errs.length === 0 ? "clean" : "issues",
          errors: [...errs],
        });
      }
    },
    [clearRecheckTimers, source.id, updateRecheckPhase],
  );

  const handlePageLoadSettling = useCallback(() => {
    if (recheckPhaseRef.current === "reloading") {
      const token = recheckTokenRef.current;
      if (reloadTimeoutRef.current) {
        clearTimeout(reloadTimeoutRef.current);
        reloadTimeoutRef.current = null;
      }
      updateRecheckPhase("settling");
      settleTimerRef.current = setTimeout(() => {
        finalizeRecheck(token);
      }, 1200);
    } else if (recheckPhaseRef.current === "clean") {
      updateRecheckPhase("idle");
    }
  }, [finalizeRecheck, updateRecheckPhase]);

  const pushErrorPayload = useCallback(
    (payload: PreviewConsoleErrorPayload) => {
      setConsoleErrors((prev) => {
        const next = appendPreviewError(prev, payload);
        consoleErrorsRef.current = next;
        return next;
      });
      if (recheckPhaseRef.current === "clean") {
        updateRecheckPhase("issues");
      }
    },
    [updateRecheckPhase],
  );

  const clearAllErrors = useCallback(() => {
    consoleErrorsRef.current = [];
    setConsoleErrors([]);
    setErrorFilter("all");
    setErrorsOpen(false);
    if (recheckPhaseRef.current === "issues") {
      updateRecheckPhase("idle");
    }
  }, [updateRecheckPhase]);

  const handleRecheck = useCallback(
    async (autoQaReq?: AutoQaRequest) => {
      clearRecheckTimers();
      const superseded = activeAutoQaRequestRef.current;
      if (superseded) {
        activeAutoQaRequestRef.current = null;
        completeAutoQaRequest({
          requestId: superseded.requestId,
          previewId: source.id,
          url: currentUrlRef.current,
          status: "cancelled",
          errors: [],
          errorMessage: "Superseded by newer preview check.",
        });
      }
      activeAutoQaRequestRef.current = autoQaReq ?? null;

      const token = recheckTokenRef.current + 1;
      recheckTokenRef.current = token;
      consoleErrorsRef.current = [];
      setConsoleErrors([]);
      setErrorFilter("all");
      setStatusError(null);
      updateRecheckPhase("reloading");
      reloadTimeoutRef.current = setTimeout(() => {
        if (recheckTokenRef.current !== token) return;
        updateRecheckPhase("settling");
        settleTimerRef.current = setTimeout(() => {
          finalizeRecheck(token);
        }, 1200);
      }, 5000);
      if (nativeMode) {
        try {
          if (!previewReadyRef.current) {
            const rect = containerRef.current?.getBoundingClientRect();
            const bounds =
              rect && rect.width >= 4 && rect.height >= 4
                ? computeDeviceBounds(rect, device)
                : { x: 0, y: 0, width: 1024, height: 768 };
            previewReadyRef.current = true;
            await previewOpen(
              source.id,
              currentUrlRef.current,
              bounds,
              shouldShowNative,
            );
          } else {
            await previewNavigate(source.id, "reload");
          }
        } catch (err) {
          if (recheckTokenRef.current === token) {
            clearRecheckTimers();
            const message = err instanceof Error ? err.message : String(err);
            setStatusError(message);
            updateRecheckPhase("issues");
            const failedReq = activeAutoQaRequestRef.current;
            if (failedReq) {
              activeAutoQaRequestRef.current = null;
              completeAutoQaRequest({
                requestId: failedReq.requestId,
                previewId: source.id,
                url: currentUrlRef.current,
                status: "error",
                errors: [],
                errorMessage: message,
              });
            }
          }
        }
      } else {
        setIframeKey((k) => k + 1);
      }
    },
    [
      clearRecheckTimers,
      device,
      finalizeRecheck,
      nativeMode,
      shouldShowNative,
      source.id,
      updateRecheckPhase,
    ],
  );

  const handleRecheckRef = useRef(handleRecheck);
  handleRecheckRef.current = handleRecheck;

  useEffect(() => {
    setAutoQaStatus(getAutoQaRunStatus(source.id));
    const unsubStatus = subscribeAutoQaRunStatus(source.id, setAutoQaStatus);
    const unsubReq = subscribeAutoQaRequests(source.id, (req) => {
      void handleRecheckRef.current(req);
    });
    return () => {
      unsubStatus();
      unsubReq();
      activeAutoQaRequestRef.current = null;
      abortAutoQaChecksForPreview(source.id);
    };
  }, [source.id]);

  useEffect(() => {
    consoleErrorsRef.current = [];
    setConsoleErrors([]);
    setErrorFilter("all");
    updateRecheckPhase("idle");
    return () => {
      recheckTokenRef.current += 1;
      clearRecheckTimers();
      recheckPhaseRef.current = "idle";
      consoleErrorsRef.current = [];
      activeAutoQaRequestRef.current = null;
    };
  }, [clearRecheckTimers, source.id, updateRecheckPhase]);

  useEffect(() => {
    setCurrentUrl(source.url);
    setUrlInput(source.url);
  }, [source.url]);

  const syncLayout = useCallback(async () => {
    if (!nativeMode || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (!shouldShowNative) {
      if (previewReadyRef.current) {
        try {
          await previewSyncBounds(
            source.id,
            computeDeviceBounds(rect, device),
            false,
          );
        } catch {
          // Ignore transient sync errors during tear-down.
        }
      }
      return;
    }
    if (rect.width < 4 || rect.height < 4) return;
    const bounds = computeDeviceBounds(rect, device);
    if (!previewReadyRef.current) {
      previewReadyRef.current = true;
      try {
        await previewOpen(source.id, currentUrl, bounds, shouldShowNative);
        setStatusError(null);
      } catch (err) {
        previewReadyRef.current = false;
        setStatusError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    try {
      await previewSyncBounds(source.id, bounds, shouldShowNative);
    } catch {
      // Ignore transient sync errors during tear-down.
    }
  }, [currentUrl, device, nativeMode, shouldShowNative, source.id]);

  // Capture a quick cached snapshot right before hiding on occlusion so dropdowns/modals
  // and split-pane drags show crisp UI underneath instead of a blank box.
  useEffect(() => {
    if (!nativeMode || !previewReadyRef.current) return;
    if (occluded && visible) {
      const now = Date.now();
      if (now - lastFrozenAtRef.current > 350) {
        lastFrozenAtRef.current = now;
        void previewCapture(source.id, {
          saveToTemp: false,
          returnBase64: true,
        })
          .then((res) => {
            if (res.dataUrl) setFrozenImageUrl(res.dataUrl);
          })
          .catch(() => undefined);
      }
    }
    void syncLayout();
  }, [nativeMode, occluded, source.id, syncLayout, visible]);

  useEffect(() => {
    if (!nativeMode || !containerRef.current) return;
    const el = containerRef.current;
    const observer = new ResizeObserver(() => {
      void syncLayout();
    });
    observer.observe(el);
    window.addEventListener("resize", syncLayout);
    window.addEventListener("scroll", syncLayout, true);
    void syncLayout();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncLayout);
      window.removeEventListener("scroll", syncLayout, true);
    };
  }, [nativeMode, syncLayout]);

  useEffect(() => {
    if (!nativeMode) return;
    return () => {
      previewReadyRef.current = false;
      void previewClose(source.id).catch(() => undefined);
    };
  }, [nativeMode, source.id]);

  useEffect(() => {
    if (!nativeMode) return;
    let active = true;
    const unlisteners: Array<() => void> = [];

    void onPreviewNavigated((payload) => {
      if (!active || payload.previewId !== source.id) return;
      setCurrentUrl(payload.url);
      setUrlInput(payload.url);
      onUpdateUrl?.(payload.url);
      handlePageLoadSettling();
    }).then((fn) => {
      if (active) unlisteners.push(fn);
      else fn();
    });

    void onPreviewConsoleError((payload) => {
      if (!active || payload.previewId !== source.id) return;
      pushErrorPayload(payload);
    }).then((fn) => {
      if (active) unlisteners.push(fn);
      else fn();
    });

    void onPreviewPick((payload) => {
      if (!active || payload.previewId !== source.id) return;
      setInspecting(false);
      const attachment = captureToAttachment(
        payload.capture,
        `${payload.tag || "element"}.png`,
      );
      requestAddElementToChat({
        id: crypto.randomUUID(),
        url: payload.url,
        selector: payload.selector,
        tag: payload.tag,
        componentName: payload.componentName,
        outerHtml: payload.outerHtml,
        styles: payload.styles,
        rect: payload.rect,
        ...(attachment ? { screenshot: attachment } : {}),
      });
    }).then((fn) => {
      if (active) unlisteners.push(fn);
      else fn();
    });

    return () => {
      active = false;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [handlePageLoadSettling, nativeMode, onUpdateUrl, pushErrorPayload, source.id]);

  useEffect(() => {
    if (nativeMode) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as
        | { __pulsePreview?: boolean; type?: string; payload?: Record<string, unknown> }
        | null
        | undefined;
      if (!data || !data.__pulsePreview || !data.payload) return;
      if (data.type === "console-error") {
        pushErrorPayload({
          previewId: source.id,
          message: String(data.payload?.message ?? ""),
          source:
            typeof data.payload?.source === "string"
              ? data.payload.source
              : undefined,
          line:
            typeof data.payload?.line === "number"
              ? data.payload.line
              : undefined,
          kind:
            typeof data.payload?.kind === "string"
              ? data.payload.kind
              : undefined,
          method:
            typeof data.payload?.method === "string"
              ? data.payload.method
              : undefined,
          status:
            typeof data.payload?.status === "number"
              ? data.payload.status
              : undefined,
          durationMs:
            typeof data.payload?.durationMs === "number"
              ? data.payload.durationMs
              : undefined,
          requestUrl:
            typeof data.payload?.requestUrl === "string"
              ? data.payload.requestUrl
              : undefined,
        });
      } else if (data.type === "pick") {
        setInspecting(false);
        requestAddElementToChat({
          id: crypto.randomUUID(),
          url: String(data.payload?.url ?? currentUrl),
          selector: String(data.payload?.selector ?? ""),
          tag: String(data.payload?.tag ?? "element"),
          componentName:
            typeof data.payload?.componentName === "string"
              ? data.payload.componentName
              : undefined,
          outerHtml: String(data.payload?.outerHtml ?? ""),
          styles:
            data.payload?.styles && typeof data.payload.styles === "object"
              ? (data.payload.styles as Record<string, string>)
              : {},
          rect: (data.payload?.rect as { x: number; y: number; width: number; height: number }) ?? {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
          },
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [currentUrl, nativeMode, source.id]);

  const handleSubmitUrl = (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizePreviewUrl(urlInput);
    if (!normalized) {
      setStatusError("Enter a valid http:// or https:// URL.");
      return;
    }
    setStatusError(null);
    setCurrentUrl(normalized);
    setUrlInput(normalized);
    onUpdateUrl?.(normalized);
    if (nativeMode) {
      if (previewReadyRef.current) {
        void previewNavigate(source.id, "url", normalized).catch((err) =>
          setStatusError(err instanceof Error ? err.message : String(err)),
        );
      }
    } else {
      setIframeKey((k) => k + 1);
    }
  };

  const toggleInspect = () => {
    const next = !inspecting;
    setInspecting(next);
    if (nativeMode) {
      void previewSetInspect(source.id, next).catch((err) => {
        setInspecting(false);
        setStatusError(err instanceof Error ? err.message : String(err));
      });
    }
  };

  const handleCaptureToChat = async () => {
    if (!nativeMode) return;
    try {
      const cap = await previewCapture(source.id, {
        saveToTemp: true,
        returnBase64: false,
      });
      if (cap.path) {
        const attachment = captureToAttachment(cap, "preview-snapshot.png");
        requestAddElementToChat({
          id: crypto.randomUUID(),
          url: currentUrl,
          selector: "body",
          tag: "body",
          outerHtml: "",
          styles: {},
          rect: { x: 0, y: 0, width: cap.width, height: cap.height },
          ...(attachment ? { screenshot: attachment } : {}),
        });
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenExternal = () => {
    if (nativeMode) {
      void openUrl(currentUrl).catch(() => undefined);
    } else {
      window.open(currentUrl, "_blank", "noopener,noreferrer");
    }
  };

  const errorCounts = useMemo(
    () => countPreviewErrors(consoleErrors),
    [consoleErrors],
  );
  const activeErrorFilter: PreviewErrorFilter =
    errorFilter !== "all" && errorCounts[errorFilter] === 0 ? "all" : errorFilter;
  const visibleErrors = useMemo(
    () => filterPreviewErrors(consoleErrors, activeErrorFilter),
    [activeErrorFilter, consoleErrors],
  );
  const errorSummaryTooltip = useMemo(
    () => formatPreviewErrorCountsSummary(errorCounts) || "Errors captured",
    [errorCounts],
  );
  const isRechecking = recheckPhase === "reloading" || recheckPhase === "settling";

  const handleFixErrorsInChat = () => {
    setErrorsOpen(false);
    const targetErrors =
      visibleErrors.length > 0 ? visibleErrors : consoleErrors;
    if (targetErrors.length === 0) return;
    requestAddToChat(
      formatPreviewErrorsPrompt(currentUrl, targetErrors),
      "plain",
    );
  };

  const iframeMaxWidth = useMemo(() => DEVICE_MAX_WIDTH[device], [device]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background-base text-content">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-stroke px-2">
        {nativeMode ? (
          <>
            <button
              type="button"
              title="Back"
              aria-label="Back"
              onClick={() =>
                void previewNavigate(source.id, "back").catch((err) =>
                  setStatusError(err instanceof Error ? err.message : String(err)),
                )
              }
              className="grid size-6.5 shrink-0 place-items-center rounded text-content/60 hover:bg-content/8 hover:text-content"
            >
              <ArrowLeft className="size-3.5" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              title="Forward"
              aria-label="Forward"
              onClick={() =>
                void previewNavigate(source.id, "forward").catch((err) =>
                  setStatusError(err instanceof Error ? err.message : String(err)),
                )
              }
              className="grid size-6.5 shrink-0 place-items-center rounded text-content/60 hover:bg-content/8 hover:text-content"
            >
              <ChevronRight className="size-3.5" strokeWidth={1.75} />
            </button>
          </>
        ) : null}
        <button
          type="button"
          title="Reload"
          aria-label="Reload"
          onClick={() => {
            if (nativeMode) {
              void previewNavigate(source.id, "reload").catch((err) =>
                setStatusError(err instanceof Error ? err.message : String(err)),
              );
            } else {
              setIframeKey((k) => k + 1);
            }
          }}
          className="grid size-6.5 shrink-0 place-items-center rounded text-content/60 hover:bg-content/8 hover:text-content"
        >
          <RefreshCw className="size-3.5" strokeWidth={1.75} />
        </button>

        <form onSubmit={handleSubmitUrl} className="min-w-0 flex-1">
          <input
            type="text"
            value={urlInput}
            onChange={(event) => setUrlInput(event.target.value)}
            aria-label="Preview URL"
            placeholder="http://localhost:4100"
            className="h-6.5 w-full rounded-md border border-stroke bg-background px-2 font-mono text-[12px] text-content/85 outline-none focus:border-accent"
          />
        </form>

        <div className="flex items-center gap-0.5 rounded-md border border-stroke bg-background px-0.5 py-0.5">
          <button
            type="button"
            title="Desktop"
            aria-label="Desktop viewport"
            onClick={() => setDevice("desktop")}
            className={`grid size-5.5 place-items-center rounded ${
              device === "desktop"
                ? "bg-selection text-content"
                : "text-content/50 hover:text-content"
            }`}
          >
            <AppWindow className="size-3" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            title="Tablet (768px)"
            aria-label="Tablet viewport"
            onClick={() => setDevice("tablet")}
            className={`grid size-5.5 place-items-center rounded ${
              device === "tablet"
                ? "bg-selection text-content"
                : "text-content/50 hover:text-content"
            }`}
          >
            <Tablet className="size-3" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            title="Mobile (390px)"
            aria-label="Mobile viewport"
            onClick={() => setDevice("mobile")}
            className={`grid size-5.5 place-items-center rounded ${
              device === "mobile"
                ? "bg-selection text-content"
                : "text-content/50 hover:text-content"
            }`}
          >
            <SmartPhone className="size-3" strokeWidth={1.75} />
          </button>
        </div>

        {nativeMode ? (
          <>
            <button
              type="button"
              title="Design Mode — pick UI element to send to chat"
              aria-label="Design Mode pick element"
              aria-pressed={inspecting}
              onClick={toggleInspect}
              className={`flex h-6.5 items-center gap-1 rounded-md border px-2 text-[12px] font-medium transition-colors ${
                inspecting
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-stroke bg-background text-content/75 hover:bg-content/8 hover:text-content"
              }`}
            >
              <Crosshair className="size-3.5" strokeWidth={1.75} />
              <span>Pick</span>
            </button>
            <button
              type="button"
              title="Snapshot to active chat"
              aria-label="Capture preview snapshot"
              onClick={() => void handleCaptureToChat()}
              className="grid size-6.5 shrink-0 place-items-center rounded text-content/60 hover:bg-content/8 hover:text-content"
            >
              <Camera className="size-3.5" strokeWidth={1.75} />
            </button>
          </>
        ) : null}

        <button
          type="button"
          disabled={isRechecking}
          title="Reload and verify no runtime or network errors"
          aria-label="Re-check page for errors"
          onClick={() => void handleRecheck()}
          className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-stroke px-1.5 text-[11px] font-medium text-content/75 hover:bg-content/8 hover:text-content disabled:cursor-wait disabled:opacity-60"
        >
          <RotateCcw
            className={`size-3 ${isRechecking ? "animate-spin" : ""}`}
            strokeWidth={1.75}
          />
          <span>{isRechecking ? "Checking..." : "Re-check"}</span>
        </button>

        {onUpdateAutoQa ? (
          <button
            type="button"
            aria-pressed={!!source.autoQa}
            title="Automatically re-check preview and fix runtime or network errors after agent edits"
            onClick={() => {
              const next = !source.autoQa;
              if (!next && autoQaStatus?.active) {
                requestAbortAutoQaSession(autoQaStatus.sessionId);
              }
              onUpdateAutoQa(next);
            }}
            className={`flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium transition-colors ${
              source.autoQa
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/22"
                : "border-stroke text-content/65 hover:bg-content/8 hover:text-content"
            }`}
          >
            <Shield className="size-3" strokeWidth={1.75} />
            <span>Auto-QA</span>
          </button>
        ) : null}

        {autoQaStatus?.active ? (
          <div className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-accent/40 bg-accent/15 pl-1.5 pr-1 text-[11px] font-medium text-accent">
            <RotateCcw className="size-3 animate-spin" strokeWidth={1.75} />
            <span>
              {autoQaStatus.phase === "fixing"
                ? `Fixing ${autoQaStatus.attempt}/${autoQaStatus.maxRetries}`
                : autoQaStatus.attempt >= autoQaStatus.maxRetries
                  ? "Verifying..."
                  : `Checking...`}
            </span>
            <button
              type="button"
              onClick={() => requestAbortAutoQaSession(autoQaStatus.sessionId)}
              className="rounded px-1 py-0.2 text-[10px] font-semibold hover:bg-accent/25"
              title="Stop Auto-QA loop"
            >
              Stop
            </button>
          </div>
        ) : autoQaStatus && autoQaStatus.message ? (
          <div
            className={`flex h-6 shrink-0 items-center gap-1 rounded-md border pl-1.5 pr-1 text-[11px] font-medium ${
              autoQaStatus.phase === "clean"
                ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-300"
                : "border-amber-500/35 bg-amber-500/12 text-amber-200"
            }`}
          >
            <span className="max-w-36 truncate">{autoQaStatus.message}</span>
            <button
              type="button"
              onClick={() => publishAutoQaRunStatus(source.id, null)}
              className="rounded p-0.5 opacity-75 hover:bg-content/10 hover:opacity-100"
              aria-label="Dismiss Auto-QA status"
            >
              <X className="size-2.5" strokeWidth={1.75} />
            </button>
          </div>
        ) : null}

        {recheckPhase === "clean" && consoleErrors.length === 0 ? (
          <div
            title="Verified Clean after reload"
            className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/12 pl-1.5 pr-1 text-[11px] font-medium text-emerald-300"
          >
            <CheckCircle className="size-3" strokeWidth={1.75} />
            <span>Clean</span>
            <button
              type="button"
              onClick={() => updateRecheckPhase("idle")}
              className="rounded p-0.5 text-emerald-300/75 hover:bg-emerald-500/20 hover:text-emerald-200"
              aria-label="Dismiss clean status"
            >
              <X className="size-2.5" strokeWidth={1.75} />
            </button>
          </div>
        ) : null}

        {consoleErrors.length > 0 ? (
          <button
            ref={errorsButtonRef}
            type="button"
            title={errorSummaryTooltip}
            onClick={() => setErrorsOpen((open) => !open)}
            className="flex h-6 items-center gap-1 rounded-md border border-red-500/35 bg-red-500/12 px-1.5 text-[11px] font-medium text-red-400 hover:bg-red-500/20"
          >
            <CircleAlert className="size-3" strokeWidth={1.75} />
            <span>{errorCounts.total}</span>
          </button>
        ) : null}

        <button
          type="button"
          title="Open in default browser"
          aria-label="Open in default browser"
          onClick={handleOpenExternal}
          className="grid size-6.5 shrink-0 place-items-center rounded text-content/60 hover:bg-content/8 hover:text-content"
        >
          <ExternalLink className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>

      {statusError ? (
        <div className="flex items-center justify-between border-b border-red-500/30 bg-red-500/10 px-3 py-1.5 text-[12px] text-red-300">
          <span className="truncate">{statusError}</span>
          <button
            type="button"
            onClick={() => setStatusError(null)}
            className="ml-2 text-red-300/80 hover:text-red-200"
            aria-label="Dismiss error"
          >
            <X className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      ) : null}

      <div
        ref={containerRef}
        className="relative flex min-h-0 flex-1 items-stretch justify-center overflow-hidden bg-neutral-950/60"
      >
        {nativeMode ? (
          occluded && frozenImageUrl ? (
            <img
              src={frozenImageUrl}
              alt="Paused preview snapshot"
              style={
                iframeMaxWidth != null ? { maxWidth: iframeMaxWidth } : undefined
              }
              className="h-full w-full object-contain select-none"
            />
          ) : null
        ) : (
          <iframe
            key={`${source.id}:${iframeKey}:${currentUrl}`}
            src={currentUrl}
            title={source.title || currentUrl}
            sandbox="allow-scripts allow-forms allow-popups allow-modals"
            onLoad={handlePageLoadSettling}
            style={
              iframeMaxWidth != null ? { width: iframeMaxWidth } : undefined
            }
            className="h-full w-full border-0 bg-white"
          />
        )}
      </div>

      {errorsOpen && consoleErrors.length > 0 ? (
        <Popover
          anchor={errorsButtonRef}
          align="end"
          width={400}
          onDismiss={() => setErrorsOpen(false)}
          className="p-2"
        >
          <div className="flex items-center justify-between border-b border-stroke pb-1.5">
            <span className="text-[12px] font-semibold text-content">
              Errors ({errorCounts.total})
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleFixErrorsInChat}
                className="flex items-center gap-1 rounded bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25"
              >
                <Sparkles className="size-3" strokeWidth={1.75} />
                <span>Fix in Chat</span>
              </button>
              <button
                type="button"
                disabled={isRechecking}
                onClick={() => void handleRecheck()}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-content/70 hover:bg-content/8 hover:text-content disabled:opacity-50"
              >
                <RotateCcw
                  className={`size-3 ${isRechecking ? "animate-spin" : ""}`}
                  strokeWidth={1.75}
                />
                <span>Re-check</span>
              </button>
              <button
                type="button"
                onClick={clearAllErrors}
                className="rounded px-1.5 py-0.5 text-[11px] text-content/55 hover:bg-content/8 hover:text-content"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-1 border-b border-stroke/60 pb-1.5">
            <button
              type="button"
              onClick={() => setErrorFilter("all")}
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                activeErrorFilter === "all"
                  ? "bg-content/15 text-content"
                  : "text-content/60 hover:bg-content/8 hover:text-content"
              }`}
            >
              All ({errorCounts.total})
            </button>
            {(["runtime", "console", "network", "resource"] as PreviewErrorKind[]).map(
              (kind) =>
                errorCounts[kind] > 0 ? (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => setErrorFilter(kind)}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      activeErrorFilter === kind
                        ? "bg-content/15 text-content"
                        : "text-content/60 hover:bg-content/8 hover:text-content"
                    }`}
                  >
                    {ERROR_KIND_META[kind].label} ({errorCounts[kind]})
                  </button>
                ) : null,
            )}
          </div>

          <div className="mt-1.5 flex max-h-60 flex-col gap-1 overflow-y-auto font-mono text-[11px]">
            {visibleErrors.map((err) => {
              const meta = ERROR_KIND_META[err.kind];
              const subtitle = err.requestUrl
                ? err.requestUrl
                : err.source
                  ? `${err.source}${err.line != null ? `:${err.line}` : ""}`
                  : undefined;
              return (
                <div
                  key={err.id}
                  className={`rounded border px-2 py-1 ${meta.rowClass}`}
                >
                  <div className="mb-0.5 flex flex-wrap items-center gap-1 text-[10px]">
                    <span
                      className={`rounded px-1 py-0.2 font-semibold ${meta.badgeClass}`}
                    >
                      {meta.shortLabel}
                    </span>
                    {err.method || err.status !== undefined ? (
                      <span className="rounded bg-content/10 px-1 py-0.2 text-content/85">
                        {[err.method, err.status].filter((v) => v !== undefined).join(" ")}
                      </span>
                    ) : null}
                    {err.durationMs !== undefined ? (
                      <span className="text-content/55">{err.durationMs}ms</span>
                    ) : null}
                    {err.count > 1 ? (
                      <span className="ml-auto rounded bg-content/12 px-1 py-0.2 font-semibold text-content/80">
                        x{err.count}
                      </span>
                    ) : null}
                  </div>
                  <div className="break-words">{err.message}</div>
                  {subtitle ? (
                    <div className="mt-0.5 truncate text-[10px] text-content/55">
                      {subtitle}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Popover>
      ) : null}
    </div>
  );
}
