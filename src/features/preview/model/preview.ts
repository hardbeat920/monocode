import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Attachment } from "../../sessions/model/session";

export type PreviewBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type PreviewViewport = {
  width: number;
  height: number;
  dpr: number;
};

export type PreviewCaptureResult = {
  path?: string;
  width: number;
  height: number;
  byteSize: number;
  dataUrl?: string;
};

export type PreviewPickPayload = {
  previewId: string;
  url: string;
  selector: string;
  tag: string;
  componentName?: string;
  outerHtml: string;
  styles: Record<string, string>;
  rect: PreviewBounds;
  viewport: PreviewViewport;
  capture?: PreviewCaptureResult;
};

export type PreviewErrorKind = "runtime" | "console" | "network" | "resource";

export type PreviewConsoleErrorPayload = {
  previewId: string;
  message: string;
  source?: string;
  line?: number;
  kind?: PreviewErrorKind | string;
  method?: string;
  status?: number;
  durationMs?: number;
  requestUrl?: string;
};

export type PreviewNavigatedPayload = {
  previewId: string;
  url: string;
};

export type PreviewTitlePayload = {
  previewId: string;
  title: string;
};

export function normalizePreviewUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate =
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(trimmed)
      ? `http://${trimmed}`
      : /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
        ? trimmed
        : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function previewOpen(
  id: string,
  url: string,
  bounds: PreviewBounds,
  visible = true,
): Promise<string> {
  if (!isTauri()) return id;
  return invoke<string>("preview_open", { id, url, bounds, visible });
}

export async function previewSyncBounds(
  id: string,
  bounds: PreviewBounds,
  visible: boolean,
): Promise<void> {
  if (!isTauri()) return;
  await invoke("preview_sync_bounds", { id, bounds, visible });
}

export async function previewNavigate(
  id: string,
  action: "url" | "reload" | "back" | "forward",
  url?: string,
): Promise<void> {
  if (!isTauri()) return;
  await invoke("preview_navigate", { id, action, url });
}

export async function previewSetInspect(
  id: string,
  enabled: boolean,
): Promise<void> {
  if (!isTauri()) return;
  await invoke("preview_set_inspect", { id, enabled });
}

export async function previewCapture(
  id: string,
  options?: {
    rect?: PreviewBounds;
    viewport?: PreviewViewport;
    selector?: string;
    saveToTemp?: boolean;
    returnBase64?: boolean;
  },
): Promise<PreviewCaptureResult> {
  return invoke<PreviewCaptureResult>("preview_capture", {
    id,
    rect: options?.rect,
    viewport: options?.viewport,
    selector: options?.selector,
    saveToTemp: options?.saveToTemp,
    returnBase64: options?.returnBase64,
  });
}

export async function previewClose(id: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("preview_close", { id });
}

export function captureToAttachment(
  capture: PreviewCaptureResult | undefined,
  label = "preview-element.png",
): Attachment | undefined {
  if (!capture?.path && !capture?.dataUrl) return undefined;
  return {
    id: crypto.randomUUID(),
    name: label,
    mimeType: "image/png",
    kind: "image",
    size: capture.byteSize,
    ...(capture.path ? { path: capture.path } : {}),
    ...(capture.dataUrl
      ? {
          data: capture.dataUrl.replace(/^data:image\/png;base64,/, ""),
          previewUrl: capture.dataUrl,
        }
      : {}),
  };
}

export async function onPreviewPick(
  handler: (event: PreviewPickPayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<PreviewPickPayload>("preview:pick", (event) =>
    handler(event.payload),
  );
}

export async function onPreviewConsoleError(
  handler: (event: PreviewConsoleErrorPayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<PreviewConsoleErrorPayload>("preview:console-error", (event) =>
    handler(event.payload),
  );
}

export async function onPreviewNavigated(
  handler: (event: PreviewNavigatedPayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<PreviewNavigatedPayload>("preview:navigated", (event) =>
    handler(event.payload),
  );
}

export async function onPreviewTitleChanged(
  handler: (event: PreviewTitlePayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<PreviewTitlePayload>("preview:title-changed", (event) =>
    handler(event.payload),
  );
}
