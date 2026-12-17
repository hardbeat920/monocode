import { invoke } from "@tauri-apps/api/core";

export type DiagnosticsFrontendContext = {
  userAgent?: string;
  platform?: string;
  gpu?: string;
  webview?: string;
  language?: string;
};

export type DiagnosticsSummary = {
  appVersion: string;
  generatedAt: number;
  os: string;
  arch: string;
  cpuCount: number;
  gpu?: string;
  webview?: string;
  userAgent?: string;
  language?: string;
  sessionCount: number;
  projectCount: number;
  logLineCount: number;
  crashMarkerCount: number;
};

export type DiagnosticsExport = {
  path: string;
  bytes: number;
  summary: DiagnosticsSummary;
};

function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

function readGpu(): string | undefined {
  try {
    if (typeof document === "undefined") return undefined;
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    if (!gl) return undefined;
    const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = debugInfo
      ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    return typeof renderer === "string" && renderer.trim()
      ? renderer.trim().slice(0, 200)
      : undefined;
  } catch {
    return undefined;
  }
}

export function collectFrontendContext(): DiagnosticsFrontendContext {
  if (typeof navigator === "undefined") return {};
  const userAgent = navigator.userAgent || undefined;
  const webview = userAgent?.includes("Edg/")
    ? "WebView2"
    : userAgent?.includes("AppleWebKit")
      ? "WebKit"
      : undefined;
  return {
    userAgent,
    platform: navigator.platform || undefined,
    gpu: readGpu(),
    webview,
    language: navigator.language || undefined,
  };
}

export function getDiagnosticsSummary(
  frontend: DiagnosticsFrontendContext = collectFrontendContext(),
): Promise<DiagnosticsSummary> {
  return invoke<DiagnosticsSummary>("diagnostics_summary", { frontend });
}

export function exportDiagnostics(
  out: string,
  frontend: DiagnosticsFrontendContext = collectFrontendContext(),
): Promise<DiagnosticsExport> {
  return invoke<DiagnosticsExport>("diagnostics_export", { out, frontend });
}

export function logDiagnostics(level: string, message: string): void {
  if (!isTauriRuntime()) return;
  const trimmed = message.slice(0, 4000);
  void invoke("diagnostics_log", { level, message: trimmed }).catch(() => {});
}

function formatLogArg(value: unknown): string {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function installDiagnosticsLogging(): void {
  if (typeof window === "undefined" || !isTauriRuntime()) return;
  const loggingWindow = window as Window & {
    __pulsecodeDiagnosticsLogging?: boolean;
  };
  if (loggingWindow.__pulsecodeDiagnosticsLogging) return;
  loggingWindow.__pulsecodeDiagnosticsLogging = true;

  const originalError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    originalError(...args);
    logDiagnostics("error", `console.error: ${args.map(formatLogArg).join(" ")}`);
  };
  window.addEventListener("error", (event) => {
    logDiagnostics(
      "error",
      `window.error: ${event.message} at ${event.filename}:${event.lineno}:${event.colno}`,
    );
  });
  window.addEventListener("unhandledrejection", (event) => {
    logDiagnostics(
      "error",
      `unhandledrejection: ${formatLogArg(event.reason)}`,
    );
  });
}

export function formatDiagnosticsSummary(summary: DiagnosticsSummary): string {
  const lines = [
    "PulseCode diagnostics summary",
    `App version: ${summary.appVersion}`,
    `Generated: ${new Date(summary.generatedAt).toISOString()}`,
    `OS: ${summary.os} (${summary.arch})`,
    `CPU threads: ${summary.cpuCount}`,
    `GPU: ${summary.gpu ?? "not reported"}`,
    `WebView: ${summary.webview ?? "not reported"}`,
    `Sessions: ${summary.sessionCount}`,
    `Projects: ${summary.projectCount}`,
    `Log lines kept: ${summary.logLineCount}`,
    `Crash markers: ${summary.crashMarkerCount}`,
    "No automatic upload. Review the ZIP before sharing it.",
  ];
  return lines.join("\n");
}
