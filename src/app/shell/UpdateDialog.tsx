import { useCallback, useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import QRCode from "qrcode";
import { AgentMarkdown } from "../../features/sessions/ui/AgentMarkdown";
import { Modal } from "../../shared/ui/Modal";
import {
  AlertCircle,
  ArrowDownCircle,
  Check,
  CheckCircle,
  Copy,
  ExternalLink,
  Loader,
  RefreshCw,
  SmartPhone,
} from "../../shared/ui/icons";
import { hasLiveInFlightSessions } from "../model/appLifecycle";
import {
  formatReleaseDate,
  releaseNotesForVersion,
  sanitizeReleaseNoteMarkdown,
} from "../model/releaseNotes";
import {
  installPendingUpdate,
  loadAutoDownloadUpdates,
  runUpdateFlow,
  sanitizePublicAndroidUrl,
  stagePendingUpdate,
  useUpdaterSnapshot,
} from "../model/updater";

export function UpdateDialog({ onClose }: { onClose: () => void }) {
  const snapshot = useUpdaterSnapshot();
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const actionLock = useRef(false);

  const androidUrl = sanitizePublicAndroidUrl(snapshot.android?.url);
  const hasAndroid = Boolean(androidUrl);
  const targetVersion = snapshot.availableVersion ?? snapshot.currentVersion;
  const formattedDate = snapshot.pubDate
    ? formatReleaseDate(snapshot.pubDate)
    : null;
  const releaseNotes =
    snapshot.notes ||
    (snapshot.availableVersion
      ? releaseNotesForVersion(snapshot.availableVersion)?.markdown
      : undefined);

  const busySessions = hasLiveInFlightSessions();
  const isDownloading = snapshot.phase === "downloading";
  const isChecking = snapshot.phase === "checking";
  const isReady = snapshot.phase === "ready";
  const isAvailable = snapshot.phase === "available";
  const isError = snapshot.phase === "error";
  const isCurrent = snapshot.phase === "current" || snapshot.phase === "idle";
  // A check failure has no update to retry; a failed install keeps its staged
  // package, so it retries the install instead of downloading again.
  const retryCheck = isError && !snapshot.availableVersion;
  const retryInstall = isError && !!snapshot.availableVersion && snapshot.staged;
  const autoDownload = loadAutoDownloadUpdates();

  useEffect(() => {
    let disposed = false;
    if (!androidUrl) {
      setQrDataUrl("");
      return;
    }
    void QRCode.toDataURL(androidUrl, {
      width: 512,
      margin: 2,
      errorCorrectionLevel: "M",
    })
      .then((value) => {
        if (!disposed) setQrDataUrl(value);
      })
      .catch(() => {
        if (!disposed) setQrDataUrl("");
      });
    return () => {
      disposed = true;
    };
  }, [androidUrl]);

  useEffect(() => {
    if (!copiedUrl) return;
    const timer = window.setTimeout(() => setCopiedUrl(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedUrl]);

  const onInstallClick = useCallback(async () => {
    if (actionLock.current || isDownloading || isChecking) return;
    actionLock.current = true;
    setActionBusy(true);
    try {
      await installPendingUpdate();
    } finally {
      actionLock.current = false;
      setActionBusy(false);
    }
  }, [isChecking, isDownloading]);

  const onDownloadClick = useCallback(async () => {
    if (actionLock.current || isDownloading || isChecking) return;
    actionLock.current = true;
    setActionBusy(true);
    try {
      await stagePendingUpdate({ silentErrors: false });
    } finally {
      actionLock.current = false;
      setActionBusy(false);
    }
  }, [isChecking, isDownloading]);

  const onRecheckClick = useCallback(async () => {
    if (actionLock.current || isDownloading || isChecking) return;
    actionLock.current = true;
    setActionBusy(true);
    try {
      await runUpdateFlow(true);
    } finally {
      actionLock.current = false;
      setActionBusy(false);
    }
  }, [isChecking, isDownloading]);

  const copyAndroidUrl = useCallback(() => {
    if (!androidUrl) return;
    void navigator.clipboard
      ?.writeText(androidUrl)
      .then(() => setCopiedUrl(true))
      .catch(() => undefined);
  }, [androidUrl]);

  const statusBadge = isReady ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-accent/15 px-2.5 py-0.5 text-[11px] font-medium text-accent">
      <CheckCircle className="size-3.5" aria-hidden />
      Ready to install
    </span>
  ) : isDownloading ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-content/10 px-2.5 py-0.5 text-[11px] font-medium text-content/80">
      <Loader className="size-3.5 animate-spin" aria-hidden />
      Downloading{snapshot.progress != null ? ` ${snapshot.progress}%` : "…"}
    </span>
  ) : isAvailable ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-accent/12 px-2.5 py-0.5 text-[11px] font-medium text-accent">
      <ArrowDownCircle className="size-3.5" aria-hidden />
      Update available
    </span>
  ) : isChecking ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-content/10 px-2.5 py-0.5 text-[11px] font-medium text-content/75">
      <Loader className="size-3.5 animate-spin" aria-hidden />
      Checking…
    </span>
  ) : isError ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-red-500/15 px-2.5 py-0.5 text-[11px] font-medium text-red-400">
      <AlertCircle className="size-3.5" aria-hidden />
      Update issue
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-content/10 px-2.5 py-0.5 text-[11px] font-medium text-content/75">
      <CheckCircle className="size-3.5 text-accent" aria-hidden />
      Up to date
    </span>
  );

  return (
    <Modal
      onClose={onClose}
      title="PulseCode Updates"
      description={
        snapshot.availableVersion
          ? `PulseCode ${targetVersion} · Current v${snapshot.currentVersion}${
              formattedDate ? ` · ${formattedDate}` : ""
            }`
          : `Installed version v${snapshot.currentVersion}`
      }
      size={hasAndroid ? "lg" : "md"}
      fitViewport
      solidSurface
    >
      <div
        className={`grid gap-5 px-5 py-4 ${
          hasAndroid ? "md:grid-cols-[minmax(0,1fr)_240px]" : ""
        }`}
      >
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              {statusBadge}
              {snapshot.availableVersion ? (
                <span className="font-mono text-[12px] text-content/50">
                  v{snapshot.currentVersion} → v{snapshot.availableVersion}
                </span>
              ) : null}
            </div>
          </div>

          {isDownloading ? (
            <div className="flex flex-col gap-1.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-content/10">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-200"
                  style={{
                    width: `${
                      snapshot.progress != null
                        ? Math.max(4, snapshot.progress)
                        : 35
                    }%`,
                  }}
                />
              </div>
              <p className="text-[12px] text-content/55">
                Downloading and verifying update in the background. You can keep
                working while it finishes.
              </p>
            </div>
          ) : null}

          {isReady && busySessions ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-400" aria-hidden />
              <span>
                An active AI session is running. Restarting now will interrupt it
                after saving open workspace state — click Later if you want the
                turn to finish first.
              </span>
            </div>
          ) : null}

          {isError && snapshot.error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-300"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-red-400" aria-hidden />
              <span className="min-w-0 break-words">{snapshot.error}</span>
            </div>
          ) : null}

          <div className="max-h-[280px] overflow-y-auto rounded-xl border border-content/10 bg-content/[0.03] px-4 py-3">
            {releaseNotes ? (
              <AgentMarkdown
                className="whats-new-md"
                text={sanitizeReleaseNoteMarkdown(releaseNotes)}
                streaming={false}
                disableFileChips
              />
            ) : isCurrent ? (
              <p className="text-[13px] text-content/70">
                You&apos;re running the latest release of PulseCode (v
                {snapshot.currentVersion}).{" "}
                {autoDownload
                  ? "New updates download automatically in the background when published."
                  : "New updates appear here when published; download them when you're ready."}
              </p>
            ) : (
              <p className="text-[13px] text-content/65">
                PulseCode {targetVersion} includes stability fixes, performance
                improvements, and the latest desktop &amp; companion updates.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {isChecking ? (
              <button
                type="button"
                disabled
                className="inline-flex items-center gap-1.5 rounded-lg bg-content/10 px-3.5 py-1.5 text-[13px] font-medium text-content/65 disabled:opacity-75"
              >
                <Loader className="size-3.5 animate-spin" aria-hidden />
                Checking…
              </button>
            ) : retryCheck ? (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg px-3 py-1.5 text-[13px] text-content/60 hover:bg-content/8 hover:text-content"
                >
                  Later
                </button>
                <button
                  type="button"
                  onClick={() => void onRecheckClick()}
                  disabled={actionBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  <RefreshCw className="size-3.5" aria-hidden />
                  Retry Check
                </button>
              </>
            ) : isCurrent ? (
              <>
                <button
                  type="button"
                  onClick={() => void onRecheckClick()}
                  disabled={actionBusy || isChecking}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-content/12 px-3 py-1.5 text-[13px] font-medium text-content/80 hover:bg-content/8 disabled:opacity-50"
                >
                  <RefreshCw className="size-3.5" aria-hidden />
                  Check again
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-white hover:opacity-90"
                >
                  Done
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg px-3 py-1.5 text-[13px] text-content/60 hover:bg-content/8 hover:text-content"
                >
                  {isDownloading ? "Hide" : "Later"}
                </button>
                {retryInstall ? (
                  <button
                    type="button"
                    onClick={() => void onInstallClick()}
                    disabled={actionBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    <RefreshCw className="size-3.5" aria-hidden />
                    Retry Install
                  </button>
                ) : isReady ? (
                  <button
                    type="button"
                    onClick={() => void onInstallClick()}
                    disabled={actionBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    <RefreshCw className="size-3.5" aria-hidden />
                    Restart &amp; Update
                  </button>
                ) : isDownloading ? (
                  <button
                    type="button"
                    disabled
                    className="inline-flex items-center gap-1.5 rounded-lg bg-content/10 px-3.5 py-1.5 text-[13px] font-medium text-content/65 disabled:opacity-75"
                  >
                    <Loader className="size-3.5 animate-spin" aria-hidden />
                    Downloading
                    {snapshot.progress != null ? ` ${snapshot.progress}%` : "…"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void onDownloadClick()}
                    disabled={actionBusy || isChecking}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    <ArrowDownCircle className="size-3.5" aria-hidden />
                    {isError ? "Retry Download" : "Download Update"}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {hasAndroid ? (
          <aside className="flex flex-col items-center justify-between gap-3 rounded-xl border border-content/10 bg-content/4 p-4 text-center">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-content">
              <SmartPhone className="size-4 text-accent" aria-hidden />
              <span>Android Companion v{snapshot.android!.version}</span>
            </div>

            <div className="grid size-[164px] place-items-center overflow-hidden rounded-xl bg-white p-2 shadow-sm">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR code to download PulseCode Android v${snapshot.android!.version} APK`}
                  className="size-full object-contain"
                />
              ) : (
                <Loader className="size-5 animate-spin text-black/40" aria-hidden />
              )}
            </div>

            <p className="text-[11px] leading-relaxed text-content/55">
              Scan with your phone camera to download the matching Android APK.
            </p>

            <div className="flex w-full items-center gap-1.5">
              <button
                type="button"
                onClick={copyAndroidUrl}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-content/12 bg-content/5 px-2.5 py-1.5 text-[11px] font-medium text-content/80 hover:bg-content/10"
              >
                {copiedUrl ? (
                  <Check className="size-3 text-accent" aria-hidden />
                ) : (
                  <Copy className="size-3" aria-hidden />
                )}
                {copiedUrl ? "Copied" : "Copy link"}
              </button>
              <button
                type="button"
                onClick={() => void openUrl(androidUrl).catch(() => undefined)}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-content/12 bg-content/5 px-2.5 py-1.5 text-[11px] font-medium text-content/80 hover:bg-content/10"
              >
                <ExternalLink className="size-3" aria-hidden />
                Open
              </button>
            </div>
          </aside>
        ) : null}
      </div>
    </Modal>
  );
}
