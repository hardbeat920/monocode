import { useSyncExternalStore } from "react";
import { BundleType, getBundleType, getVersion } from "@tauri-apps/api/app";
import { message } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";
import { appendAuditEvent } from "../../features/settings/model/audit";
import { readFlag, writeFlag } from "../../features/settings/model/storageFlags";
import { announceUpdateAvailable } from "../../features/settings/model/sounds";
import { rememberInstalledUpdate } from "./updateNotice";

export type UpdaterPhase =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "ready"
  | "error";

export type AndroidUpdateMetadata = {
  version: string;
  url: string;
};

/**
 * Linux `.deb` and `.rpm` installs belong to apt/dnf. The release feed only
 * publishes an AppImage target, so the plugin reports no matching platform
 * for them; surface that as "update through your package manager" instead of
 * a raw error, and never self-install.
 */
export type PackageManagedInstall = "deb" | "rpm";

export type UpdaterSnapshot = {
  phase: UpdaterPhase;
  currentVersion: string;
  availableVersion?: string;
  progress?: number;
  error?: string;
  /** Set on Linux .deb/.rpm installs, which update through apt/dnf. */
  packageManaged?: PackageManagedInstall;
  notes?: string;
  pubDate?: string;
  android?: AndroidUpdateMetadata;
  /** The package for `availableVersion` finished downloading and can install. */
  staged?: boolean;
};

export const PULSECODE_DOWNLOADS_URL = "https://pulsecode-one.vercel.app/#download";
export const PULSECODE_ANDROID_DOWNLOAD_URL =
  "https://pulsecode-one.vercel.app/api/download?platform=android";
const PRIVATE_REPO_PATTERN =
  /https?:\/\/(?:[^\s"'`)]*\.)?(?:github\.com|githubusercontent\.com)\/[^\s"'`)]*/gi;
const AUTO_DOWNLOAD_KEY = "pulsecode.autoDownloadUpdates";
const STARTUP_CHECK_DELAY_MS = 3_000;
const BACKGROUND_POLL_INTERVAL_MS = 30 * 60_000;
const FOCUS_COOLDOWN_MS = 15 * 60_000;

let snapshot: UpdaterSnapshot = {
  phase: "idle",
  currentVersion: "…",
};
const listeners = new Set<() => void>();
const dialogOpenListeners = new Set<() => void>();

let pendingUpdate: Update | null = null;
let stagedVersion: string | null = null;
let announcedVersion: string | null = null;
let checkInFlight: Promise<Update | null> | null = null;
let downloadInFlight: Promise<UpdaterSnapshot> | null = null;
let installInFlight = false;
let lastCheckAttemptAt = 0;

let beforeInstallHooks: {
  prepare?: () => Promise<void>;
  onInstallError?: () => void;
} = {};

function emitSnapshot(next: UpdaterSnapshot, onProgress?: (s: UpdaterSnapshot) => void) {
  snapshot = next;
  for (const listener of listeners) listener();
  onProgress?.(next);
}

function buildSnapshot(
  phase: UpdaterPhase,
  currentVersion: string,
  extra?: Partial<Omit<UpdaterSnapshot, "phase" | "currentVersion">>,
): UpdaterSnapshot {
  const next: UpdaterSnapshot = { phase, currentVersion };
  if (extra?.availableVersion !== undefined) {
    next.availableVersion = extra.availableVersion;
  }
  if (extra?.progress !== undefined) {
    next.progress = extra.progress;
  }
  if (extra?.error !== undefined) {
    next.error = extra.error;
  }
  if (extra?.packageManaged !== undefined) {
    next.packageManaged = extra.packageManaged;
  }
  if (extra?.notes !== undefined) {
    next.notes = extra.notes;
  }
  if (extra?.pubDate !== undefined) {
    next.pubDate = extra.pubDate;
  }
  if (extra?.android !== undefined) {
    next.android = extra.android;
  }
  if (extra?.staged !== undefined) {
    next.staged = extra.staged;
  }
  return next;
}

function metadataFromUpdate(update: Update): Partial<UpdaterSnapshot> {
  const meta: Partial<UpdaterSnapshot> = {
    availableVersion: update.version,
  };
  const notes = update.body?.trim();
  if (notes) meta.notes = notes;
  const pubDate = update.date?.trim();
  if (pubDate) meta.pubDate = pubDate;
  const android = parseAndroidUpdateMetadata(update.rawJson, update.version);
  if (android) meta.android = android;
  return meta;
}

export function sanitizePublicAndroidUrl(
  rawUrl: string | null | undefined,
): string {
  const trimmed = rawUrl?.trim() ?? "";
  if (!trimmed) return "";
  if (/github\.com|githubusercontent\.com|xenonesis|monocode/i.test(trimmed)) {
    return PULSECODE_ANDROID_DOWNLOAD_URL;
  }
  return trimmed;
}

export function sanitizeUpdaterError(message: string): string {
  return message
    .replace(PRIVATE_REPO_PATTERN, "PulseCode update server")
    .replace(/xenonesis\/monocode/gi, "PulseCode")
    .replace(/xenonesis/gi, "PulseCode");
}

export function parseAndroidUpdateMetadata(
  rawJson: unknown,
  fallbackVersion?: string,
): AndroidUpdateMetadata | null {
  if (!rawJson || typeof rawJson !== "object") return null;
  const android = (rawJson as Record<string, unknown>).android;
  if (!android || typeof android !== "object") return null;
  const record = android as Record<string, unknown>;
  const rawUrl = typeof record.url === "string" ? record.url.trim() : "";
  if (!/^https?:\/\//i.test(rawUrl)) return null;

  const rawVersion =
    typeof record.version === "string" && record.version.trim()
      ? record.version.trim()
      : fallbackVersion?.trim() ?? "";
  if (!rawVersion) return null;

  return { version: rawVersion, url: sanitizePublicAndroidUrl(rawUrl) };
}

export function getUpdaterSnapshot(): UpdaterSnapshot {
  return snapshot;
}

export function subscribeUpdater(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUpdaterSnapshot(): UpdaterSnapshot {
  return useSyncExternalStore(
    subscribeUpdater,
    getUpdaterSnapshot,
    getUpdaterSnapshot,
  );
}

export function subscribeUpdateDialogOpen(listener: () => void): () => void {
  dialogOpenListeners.add(listener);
  return () => {
    dialogOpenListeners.delete(listener);
  };
}

export function requestOpenUpdateDialog(): void {
  for (const listener of dialogOpenListeners) listener();
}

export function loadAutoDownloadUpdates(): boolean {
  return readFlag(AUTO_DOWNLOAD_KEY) ?? true;
}

export function saveAutoDownloadUpdates(enabled: boolean): void {
  writeFlag(AUTO_DOWNLOAD_KEY, enabled);
}

export function registerBeforeUpdateInstall(hooks: {
  prepare?: () => Promise<void>;
  onInstallError?: () => void;
}): () => void {
  beforeInstallHooks = hooks;
  return () => {
    if (beforeInstallHooks === hooks) beforeInstallHooks = {};
  };
}

export async function packageManagedInstall(): Promise<PackageManagedInstall | null> {
  let type: string | null;
  try {
    type = await getBundleType();
  } catch {
    return null;
  }
  if (type === BundleType.Deb) return "deb";
  if (type === BundleType.Rpm) return "rpm";
  return null;
}

export function packageManagerHint(kind: PackageManagedInstall): string {
  return kind === "deb"
    ? `Download one .deb from ${PULSECODE_DOWNLOADS_URL} and run: sudo apt install ./PulseCode_X.Y.Z_amd64.deb\nReplace the file name with the one you downloaded.`
    : `Download one .rpm from ${PULSECODE_DOWNLOADS_URL} and run: sudo dnf install ./PulseCode-X.Y.Z-1.x86_64.rpm\nReplace the file name with the one you downloaded.`;
}

function isTargetMissingError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  // tauri-plugin-updater Error::TargetsNotFound / Error::TargetNotFound.
  return /none of the fallback platforms|the platform `[^`]*` was not found/i.test(text);
}

function isUpdaterNotConfiguredError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /updater does not have any endpoints set/i.test(text);
}

export async function readAppVersion(): Promise<string> {
  try {
    return await getVersion();
  } catch {
    return "0.0.0";
  }
}

function closeUpdateResource(update: Update | null | undefined): void {
  if (!update) return;
  try {
    const closeFn = (update as { close?: () => Promise<void> }).close;
    if (typeof closeFn === "function") {
      void closeFn.call(update).catch(() => undefined);
    }
  } catch {
    // ignore cleanup failures
  }
}

function announceOnce(version: string): void {
  if (announcedVersion === version) return;
  announcedVersion = version;
  announceUpdateAvailable(version);
}

async function runSingleFlightCheck(): Promise<Update | null> {
  if (checkInFlight) return checkInFlight;
  lastCheckAttemptAt = Date.now();
  checkInFlight = (async () => {
    if (await packageManagedInstall()) {
      closeUpdateResource(pendingUpdate);
      pendingUpdate = null;
      stagedVersion = null;
      return null;
    }

    const update = await check();
    if (!update) {
      closeUpdateResource(pendingUpdate);
      pendingUpdate = null;
      stagedVersion = null;
      return null;
    }

    // Preserve already-downloaded staged package when feed reports the same version.
    if (stagedVersion === update.version && pendingUpdate) {
      if (pendingUpdate !== update) {
        closeUpdateResource(update);
      }
      return pendingUpdate;
    }

    if (pendingUpdate && pendingUpdate !== update) {
      closeUpdateResource(pendingUpdate);
    }
    pendingUpdate = update;
    stagedVersion = null;
    announceOnce(update.version);
    return update;
  })().finally(() => {
    checkInFlight = null;
  });

  return checkInFlight;
}

export async function probeForUpdate(): Promise<Update | null> {
  return runSingleFlightCheck();
}

export async function stagePendingUpdate(
  options: {
    silentErrors?: boolean;
    onProgress?: (snapshot: UpdaterSnapshot) => void;
  } = {},
): Promise<UpdaterSnapshot> {
  if (downloadInFlight) return downloadInFlight;

  const currentVersion =
    snapshot.currentVersion !== "…" ? snapshot.currentVersion : await readAppVersion();
  const update = pendingUpdate;
  if (!update) {
    const idle = buildSnapshot("idle", currentVersion);
    emitSnapshot(idle, options.onProgress);
    return idle;
  }

  if (stagedVersion === update.version && snapshot.phase === "ready") {
    options.onProgress?.(snapshot);
    return snapshot;
  }

  const downloadFn = (update as { download?: Update["download"] }).download;
  if (typeof downloadFn !== "function") {
    const available = buildSnapshot(
      "available",
      currentVersion,
      metadataFromUpdate(update),
    );
    emitSnapshot(available, options.onProgress);
    return available;
  }

  const meta = metadataFromUpdate(update);
  let downloaded = 0;
  let contentLength = 0;

  downloadInFlight = (async () => {
    const initial = buildSnapshot("downloading", currentVersion, {
      ...meta,
      progress: 0,
    });
    emitSnapshot(initial, options.onProgress);

    try {
      await downloadFn.call(update, (event: DownloadEvent) => {
        if (event.event === "Started") {
          contentLength = event.data.contentLength ?? 0;
          downloaded = 0;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
        }

        const progress =
          contentLength > 0
            ? Math.min(100, Math.round((downloaded / contentLength) * 100))
            : undefined;

        emitSnapshot(
          buildSnapshot("downloading", currentVersion, {
            ...meta,
            progress,
          }),
          options.onProgress,
        );
      });

      stagedVersion = update.version;
      const ready = buildSnapshot("ready", currentVersion, {
        ...meta,
        staged: true,
      });
      emitSnapshot(ready, options.onProgress);
      return ready;
    } catch (err) {
      stagedVersion = null;
      if (options.silentErrors) {
        const available = buildSnapshot("available", currentVersion, meta);
        emitSnapshot(available, options.onProgress);
        return available;
      }
      const error = sanitizeUpdaterError(
        err instanceof Error ? err.message : String(err),
      );
      const failed = buildSnapshot("error", currentVersion, {
        ...meta,
        error,
        staged: false,
      });
      emitSnapshot(failed, options.onProgress);
      return failed;
    } finally {
      downloadInFlight = null;
    }
  })();

  return downloadInFlight;
}

export async function runUpdateFlow(
  manual: boolean,
  onProgress?: (snapshot: UpdaterSnapshot) => void,
): Promise<UpdaterSnapshot> {
  const currentVersion = await readAppVersion();

  if (stagedVersion && pendingUpdate && snapshot.phase === "ready") {
    if (manual) requestOpenUpdateDialog();
    onProgress?.(snapshot);
    return snapshot;
  }

  if (downloadInFlight && snapshot.phase === "downloading") {
    if (manual) requestOpenUpdateDialog();
    return downloadInFlight;
  }

  const base = buildSnapshot("checking", currentVersion);
  emitSnapshot(base, onProgress);

  const managed = await packageManagedInstall();
  if (managed) {
    closeUpdateResource(pendingUpdate);
    pendingUpdate = null;
    stagedVersion = null;
    const idle = buildSnapshot("idle", currentVersion, {
      packageManaged: managed,
    });
    emitSnapshot(idle, onProgress);
    if (manual && dialogOpenListeners.size === 0) {
      await message(packageManagerHint(managed), {
        title: "PulseCode",
      });
    }
    return idle;
  }

  try {
    const update = await runSingleFlightCheck();
    if (!update) {
      const current = buildSnapshot("current", currentVersion);
      emitSnapshot(current, onProgress);
      if (manual) {
        if (dialogOpenListeners.size > 0) {
          requestOpenUpdateDialog();
        } else {
          await message("You're on the latest version.", { title: "PulseCode" });
        }
      }
      return current;
    }

    const meta = metadataFromUpdate(update);
    if (stagedVersion === update.version) {
      const ready = buildSnapshot("ready", currentVersion, meta);
      emitSnapshot(ready, onProgress);
      if (manual) requestOpenUpdateDialog();
      return ready;
    }

    const available = buildSnapshot("available", currentVersion, meta);
    emitSnapshot(available, onProgress);

    if (manual) {
      requestOpenUpdateDialog();
    }

    if (loadAutoDownloadUpdates() && typeof update.download === "function") {
      return await stagePendingUpdate({
        silentErrors: !manual,
        onProgress,
      });
    }

    return available;
  } catch (err) {
    if (isUpdaterNotConfiguredError(err)) {
      closeUpdateResource(pendingUpdate);
      pendingUpdate = null;
      stagedVersion = null;
      const idle = buildSnapshot("idle", currentVersion);
      emitSnapshot(idle, onProgress);
      if (manual && dialogOpenListeners.size === 0) {
        await message(
          `Automatic updates aren't configured for this build.\n\nDownload releases at ${PULSECODE_DOWNLOADS_URL}`,
          { title: "PulseCode" },
        );
      }
      return idle;
    }

    if (isTargetMissingError(err)) {
      // The feed has no build for this platform/installer yet.
      closeUpdateResource(pendingUpdate);
      pendingUpdate = null;
      stagedVersion = null;
      const idle = buildSnapshot("idle", currentVersion);
      emitSnapshot(idle, onProgress);
      if (manual && dialogOpenListeners.size === 0) {
        await message(
          `Automatic updates aren't available for this install yet.\n\nDownload releases at ${PULSECODE_DOWNLOADS_URL}`,
          { title: "PulseCode" },
        );
      }
      return idle;
    }

    const error = sanitizeUpdaterError(
      err instanceof Error ? err.message : String(err),
    );
    const failed = buildSnapshot("error", currentVersion, { error });
    emitSnapshot(failed, onProgress);
    if (manual) {
      if (dialogOpenListeners.size > 0) {
        requestOpenUpdateDialog();
      } else {
        await message(`Couldn't check for updates.\n\n${error}`, {
          title: "PulseCode",
        });
      }
    }
    return failed;
  }
}

export async function installPendingUpdate(
  onProgress?: (snapshot: UpdaterSnapshot) => void,
): Promise<UpdaterSnapshot> {
  if (installInFlight) return snapshot;
  installInFlight = true;

  try {
    const currentVersion = await readAppVersion();
    const update = pendingUpdate;
    if (!update) {
      const idle = buildSnapshot("idle", currentVersion);
      emitSnapshot(idle, onProgress);
      return idle;
    }

    const meta = metadataFromUpdate(update);
    const hasSplitApi =
      typeof update.download === "function" &&
      typeof update.install === "function";

    if (hasSplitApi) {
      if (stagedVersion !== update.version) {
        const staged = await stagePendingUpdate({
          silentErrors: false,
          onProgress,
        });
        if (staged.phase !== "ready") {
          return staged;
        }
      }

      try {
        await beforeInstallHooks.prepare?.();
        rememberInstalledUpdate(update.version, {
          previousVersion: currentVersion,
          notes: meta.notes,
        });
        pendingUpdate = null;
        stagedVersion = null;
        await update.install();
        await appendAuditEvent({
          actor: "user",
          event: "update.installed",
          payload: { from: currentVersion, to: update.version },
        });
        await relaunch();
        const finished = buildSnapshot("current", update.version);
        emitSnapshot(finished, onProgress);
        return finished;
      } catch (err) {
        beforeInstallHooks.onInstallError?.();
        pendingUpdate = update;
        stagedVersion = update.version;
        const error = sanitizeUpdaterError(
          err instanceof Error ? err.message : String(err),
        );
        const failed = buildSnapshot("error", currentVersion, {
          ...meta,
          error,
          staged: true,
        });
        emitSnapshot(failed, onProgress);
        if (dialogOpenListeners.size === 0) {
          await message(`Couldn't install the update.\n\n${error}`, {
            title: "PulseCode",
          });
        }
        return failed;
      }
    }

    // Compatibility fallback for mocks or wrappers implementing downloadAndInstall only.
    let downloaded = 0;
    let contentLength = 0;

    emitSnapshot(
      buildSnapshot("downloading", currentVersion, { ...meta, progress: 0 }),
      onProgress,
    );

    try {
      await update.downloadAndInstall((event: DownloadEvent) => {
        if (event.event === "Started") {
          contentLength = event.data.contentLength ?? 0;
          downloaded = 0;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
        }

        const progress =
          contentLength > 0
            ? Math.min(100, Math.round((downloaded / contentLength) * 100))
            : undefined;

        emitSnapshot(
          buildSnapshot("downloading", currentVersion, { ...meta, progress }),
          onProgress,
        );
      });

      await beforeInstallHooks.prepare?.();
      rememberInstalledUpdate(update.version, {
        previousVersion: currentVersion,
        notes: meta.notes,
      });
      pendingUpdate = null;
      stagedVersion = null;
      await appendAuditEvent({
        actor: "user",
        event: "update.installed",
        payload: { from: currentVersion, to: update.version },
      });
      await relaunch();
      const finished = buildSnapshot("current", update.version);
      emitSnapshot(finished, onProgress);
      return finished;
    } catch (err) {
      beforeInstallHooks.onInstallError?.();
      const error = sanitizeUpdaterError(
        err instanceof Error ? err.message : String(err),
      );
      const failed = buildSnapshot("error", currentVersion, {
        ...meta,
        error,
        staged: true,
      });
      emitSnapshot(failed, onProgress);
      if (dialogOpenListeners.size === 0) {
        await message(`Couldn't install the update.\n\n${error}`, {
          title: "PulseCode",
        });
      }
      return failed;
    }
  } finally {
    installInFlight = false;
  }
}

export function startUpdaterMonitor(): () => void {
  let disposed = false;

  const runBackgroundCheck = () => {
    if (disposed || document.hidden) return;
    void runUpdateFlow(false);
  };

  // Hydrate version immediately on startup without flashing stale ellipsis.
  void readAppVersion().then((currentVersion) => {
    if (disposed) return;
    if (snapshot.currentVersion === "…") {
      emitSnapshot({ ...snapshot, currentVersion });
    }
  });

  const startupTimer = window.setTimeout(runBackgroundCheck, STARTUP_CHECK_DELAY_MS);
  const pollTimer = window.setInterval(runBackgroundCheck, BACKGROUND_POLL_INTERVAL_MS);

  const onFocusOrVisible = () => {
    if (disposed || document.hidden) return;
    if (Date.now() - lastCheckAttemptAt < FOCUS_COOLDOWN_MS) return;
    runBackgroundCheck();
  };

  window.addEventListener("focus", onFocusOrVisible);
  document.addEventListener("visibilitychange", onFocusOrVisible);

  return () => {
    disposed = true;
    window.clearTimeout(startupTimer);
    window.clearInterval(pollTimer);
    window.removeEventListener("focus", onFocusOrVisible);
    document.removeEventListener("visibilitychange", onFocusOrVisible);
  };
}
