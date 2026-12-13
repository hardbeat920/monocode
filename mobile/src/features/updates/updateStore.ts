import { Storage } from "@/platform/storage";
import { useSyncExternalStore } from "react";
import { Linking, Platform } from "react-native";

import {
  canInstallUnknownApps,
  cleanupCachedApks,
  hasNativeApkInstaller,
  openUnknownSourcesSettings,
  startApkDownload,
  triggerApkInstall,
  type ActiveApkDownload,
} from "./installer";
import {
  ANDROID_DOWNLOAD_URL,
  CHANGELOG_URL,
  getInstalledAppVersion,
  isNewerVersion,
  LATEST_RELEASE_API_URL,
  WEBSITE_ORIGIN,
} from "./version";

export type RemoteAndroidRelease = {
  version: string;
  publishedAt: string | null;
  notes: string[];
  downloadUrl: string;
  changelogUrl: string;
  size: number | null;
};

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "ready"
  | "needs-permission"
  | "installing"
  | "error";

export type UpdateState = {
  status: UpdateStatus;
  currentVersion: string;
  release: RemoteAndroidRelease | null;
  progress: number;
  bytesWritten: number;
  totalBytes: number;
  downloadedFileUri: string | null;
  error: string | null;
  modalVisible: boolean;
  lastCheckedAt: number | null;
};

const DISMISSED_VERSION_KEY = "updates.dismissedVersion";
const LAST_CHECK_AT_KEY = "updates.lastAutoCheckAt";
const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours
const FETCH_TIMEOUT_MS = 12_000;

let state: UpdateState = {
  status: "idle",
  currentVersion: getInstalledAppVersion(),
  release: null,
  progress: 0,
  bytesWritten: 0,
  totalBytes: 0,
  downloadedFileUri: null,
  error: null,
  modalVisible: false,
  lastCheckedAt: null,
};

let activeDownload: ActiveApkDownload | null = null;
let inFlightCheck: Promise<CheckOutcome> | null = null;

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function setState(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readDismissedVersion(): string | null {
  try {
    return Storage.getItemSync(DISMISSED_VERSION_KEY);
  } catch {
    return null;
  }
}

function readLastAutoCheckAt(): number {
  try {
    const raw = Storage.getItemSync(LAST_CHECK_AT_KEY);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

function safePublicUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== "string" || !raw.startsWith(`${WEBSITE_ORIGIN}/`)) {
    return fallback;
  }
  return raw;
}

type LatestApiResponse = {
  version?: unknown;
  publishedAt?: unknown;
  notes?: unknown;
  changelogUrl?: unknown;
  android?: {
    available?: unknown;
    version?: unknown;
    downloadUrl?: unknown;
    size?: unknown;
  };
};

export type CheckOutcome =
  | { kind: "available"; release: RemoteAndroidRelease }
  | { kind: "up-to-date"; currentVersion: string }
  | { kind: "skipped" }
  | { kind: "error"; message: string };

export function useAppUpdate(): UpdateState {
  return useSyncExternalStore(subscribe, () => state);
}

export function getAppUpdateState(): UpdateState {
  return state;
}

export function openUpdateModal() {
  setState({ modalVisible: true });
}

export function dismissUpdateModal() {
  if (state.status === "downloading") {
    // Allow hiding the modal while download continues, or user can tap Cancel.
    setState({ modalVisible: false });
    return;
  }
  if (state.release?.version && state.status === "available") {
    void Storage.setItem(DISMISSED_VERSION_KEY, state.release.version);
  }
  setState({ modalVisible: false });
}

export async function checkForUpdates(options?: {
  manual?: boolean;
}): Promise<CheckOutcome> {
  if (Platform.OS !== "android") {
    return { kind: "skipped" };
  }

  const manual = Boolean(options?.manual);

  // Don't interrupt an active download or pending install.
  if (
    state.status === "downloading" ||
    state.status === "needs-permission" ||
    state.status === "installing"
  ) {
    if (manual) {
      setState({ modalVisible: true });
    }
    return state.release
      ? { kind: "available", release: state.release }
      : { kind: "skipped" };
  }

  if (!manual) {
    const lastCheck = readLastAutoCheckAt();
    if (lastCheck > 0 && Date.now() - lastCheck < AUTO_CHECK_INTERVAL_MS) {
      return { kind: "skipped" };
    }
  }

  if (inFlightCheck) {
    return inFlightCheck;
  }

  const currentVersion = getInstalledAppVersion();
  const prevStatus = state.status;
  setState({
    status: "checking",
    currentVersion,
    error: null,
  });

  const run = (async (): Promise<CheckOutcome> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const url = manual
        ? `${LATEST_RELEASE_API_URL}?fresh=1`
        : LATEST_RELEASE_API_URL;
      const response = await fetch(url, {
        headers: {
          Accept: "application/json",
          "Cache-Control": manual ? "no-cache" : "no-store",
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Update server returned HTTP ${response.status}.`);
      }

      const data = (await response.json()) as LatestApiResponse;
      const version =
        typeof data.android?.version === "string" && data.android.version.trim()
          ? data.android.version.trim().replace(/^v/i, "")
          : typeof data.version === "string"
            ? data.version.trim().replace(/^v/i, "")
            : "";

      if (!version) {
        throw new Error("Could not read the latest PulseCode version.");
      }

      const now = Date.now();
      void Storage.setItem(LAST_CHECK_AT_KEY, String(now));

      const androidAvailable = data.android?.available !== false;
      if (!androidAvailable || !isNewerVersion(version, currentVersion)) {
        cleanupCachedApks();
        setState({
          status: "up-to-date",
          currentVersion,
          release: null,
          downloadedFileUri: null,
          error: null,
          lastCheckedAt: now,
        });
        return { kind: "up-to-date", currentVersion };
      }

      const notes = Array.isArray(data.notes)
        ? data.notes
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean)
        : [];

      const release: RemoteAndroidRelease = {
        version,
        publishedAt:
          typeof data.publishedAt === "string" ? data.publishedAt : null,
        notes,
        downloadUrl: safePublicUrl(
          data.android?.downloadUrl,
          ANDROID_DOWNLOAD_URL,
        ),
        changelogUrl: safePublicUrl(data.changelogUrl, CHANGELOG_URL),
        size:
          typeof data.android?.size === "number" &&
          Number.isFinite(data.android.size)
            ? data.android.size
            : null,
      };

      const dismissed = readDismissedVersion();
      const shouldShowModal = manual || dismissed !== release.version;
      const keepDownloadedUri =
        state.release?.version === release.version
          ? state.downloadedFileUri
          : null;

      setState({
        status: keepDownloadedUri ? "ready" : "available",
        currentVersion,
        release,
        downloadedFileUri: keepDownloadedUri,
        error: null,
        lastCheckedAt: now,
        modalVisible: shouldShowModal ? true : state.modalVisible,
      });
      return { kind: "available", release };
    } catch (err) {
      const message =
        err instanceof Error && err.name === "AbortError"
          ? "Update check timed out. Check your internet connection."
          : err instanceof Error && err.message
            ? err.message
            : "Could not check for updates right now.";
      setState({
        status: manual ? "error" : prevStatus === "checking" ? "idle" : prevStatus,
        error: manual ? message : null,
      });
      return { kind: "error", message };
    } finally {
      clearTimeout(timer);
      inFlightCheck = null;
    }
  })();

  inFlightCheck = run;
  return run;
}

export async function installDownloadedUpdate(): Promise<void> {
  const fileUri = state.downloadedFileUri;
  const release = state.release;
  if (!fileUri || !release) {
    await downloadAndInstallUpdate();
    return;
  }

  try {
    const outcome = await triggerApkInstall(fileUri);
    if (outcome === "needs_permission") {
      setState({
        status: "needs-permission",
        error: null,
        modalVisible: true,
      });
      return;
    }
    if (outcome === "unavailable") {
      await Linking.openURL(release.downloadUrl);
      setState({
        status: "available",
        error: null,
      });
      return;
    }
    setState({
      status: "installing",
      error: null,
    });
  } catch (err) {
    setState({
      status: "error",
      error:
        err instanceof Error && err.message
          ? err.message
          : "Could not open the Android installer.",
      modalVisible: true,
    });
  }
}

export async function downloadAndInstallUpdate(): Promise<void> {
  if (Platform.OS !== "android") return;
  const release = state.release;
  if (!release) return;

  if (!hasNativeApkInstaller()) {
    try {
      await Linking.openURL(release.downloadUrl);
    } catch {
      setState({
        status: "error",
        error: "Could not open the download link.",
        modalVisible: true,
      });
    }
    return;
  }

  if (state.status === "downloading") return;

  if (state.downloadedFileUri && state.status === "ready") {
    await installDownloadedUpdate();
    return;
  }

  setState({
    status: "downloading",
    progress: 0,
    bytesWritten: 0,
    totalBytes: release.size ?? -1,
    error: null,
    modalVisible: true,
  });

  const download = startApkDownload(
    release.version,
    release.downloadUrl,
    ({ bytesWritten, totalBytes, progress }) => {
      setState({
        bytesWritten,
        totalBytes,
        progress,
      });
    },
    release.size,
  );
  activeDownload = download;

  try {
    const fileUri = await download.promise;
    activeDownload = null;
    setState({
      status: "ready",
      progress: 1,
      downloadedFileUri: fileUri,
      error: null,
    });
    await installDownloadedUpdate();
  } catch (err) {
    const wasCancelled = activeDownload === null;
    activeDownload = null;
    if (wasCancelled) {
      setState({
        status: "available",
        progress: 0,
        bytesWritten: 0,
        error: null,
      });
      return;
    }
    const message =
      err instanceof Error && err.message
        ? err.message
        : "Update download failed. Please try again.";
    setState({
      status: "error",
      error: message,
      modalVisible: true,
    });
  }
}

export function cancelActiveDownload() {
  const current = activeDownload;
  activeDownload = null;
  if (current) {
    current.cancel();
  }
  setState({
    status: state.release ? "available" : "idle",
    progress: 0,
    bytesWritten: 0,
    error: null,
  });
}

export async function openInstallPermissionSettings() {
  const opened = await openUnknownSourcesSettings();
  if (!opened) {
    await Linking.openSettings();
  }
}

export async function openBrowserDownload() {
  const url = state.release?.downloadUrl ?? ANDROID_DOWNLOAD_URL;
  try {
    await Linking.openURL(url);
  } catch {
    setState({
      status: "error",
      error: "Could not open the download link.",
      modalVisible: true,
    });
  }
}

/**
 * Called when the app returns to the foreground on Android.
 * Automatically resumes installing if the user just granted unknown-sources permission,
 * or performs a throttled background update check.
 */
export async function handleAppForeground() {
  if (Platform.OS !== "android") return;

  if (state.status === "needs-permission" && state.downloadedFileUri) {
    const allowed = await canInstallUnknownApps();
    if (allowed) {
      await installDownloadedUpdate();
    }
    return;
  }

  if (state.status === "installing" && state.downloadedFileUri) {
    // User backed out of Android's system package installer without finishing.
    setState({ status: "ready" });
    return;
  }

  if (state.status === "idle" || state.status === "up-to-date") {
    void checkForUpdates({ manual: false });
  }
}
