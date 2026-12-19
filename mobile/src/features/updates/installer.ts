import { requireOptionalNativeModule } from "expo";
import { Directory, DownloadTask, File, Paths } from "expo-file-system";
import { Platform } from "react-native";

type AndroidInstallerNative = {
  canInstallPackages?(): Promise<boolean>;
  openInstallPermissionSettings?(): Promise<boolean>;
  installApk?(fileUri: string): Promise<"launched" | "needs_permission">;
};

const nativeModule = requireOptionalNativeModule<AndroidInstallerNative>("MonocodeLink");

const MIN_VALID_APK_BYTES = 1024 * 1024; // 1 MB sanity floor so HTML errors aren't treated as APKs

export type DownloadProgressPayload = {
  bytesWritten: number;
  totalBytes: number;
  progress: number;
};

export type ActiveApkDownload = {
  promise: Promise<string>;
  cancel: () => void;
};

function updatesDirectory(): Directory {
  return new Directory(Paths.cache, "updates");
}

function apkFileName(version: string): string {
  const safe = version.replace(/[^0-9A-Za-z._-]/g, "");
  return `PulseCode-${safe || "latest"}-android.apk`;
}

export function hasNativeApkInstaller(): boolean {
  return Platform.OS === "android" && typeof nativeModule?.installApk === "function";
}

export async function canInstallUnknownApps(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  if (typeof nativeModule?.canInstallPackages !== "function") return false;
  try {
    return await nativeModule.canInstallPackages();
  } catch {
    return false;
  }
}

export async function openUnknownSourcesSettings(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  if (typeof nativeModule?.openInstallPermissionSettings !== "function") return false;
  try {
    return await nativeModule.openInstallPermissionSettings();
  } catch {
    return false;
  }
}

export async function triggerApkInstall(
  fileUri: string,
): Promise<"launched" | "needs_permission" | "unavailable"> {
  if (Platform.OS !== "android" || typeof nativeModule?.installApk !== "function") {
    return "unavailable";
  }
  return nativeModule.installApk(fileUri);
}

/** Removes cached APK files other than `keepVersion` to reclaim cache storage. */
export function cleanupCachedApks(keepVersion?: string): void {
  if (Platform.OS !== "android") return;
  try {
    const dir = updatesDirectory();
    if (!dir.exists) return;
    const keepName = keepVersion ? apkFileName(keepVersion) : null;
    for (const entry of dir.list()) {
      if (entry instanceof File && entry.name.endsWith(".apk") && entry.name !== keepName) {
        try {
          entry.delete();
        } catch {
          // Best-effort cache cleanup.
        }
      }
    }
  } catch {
    // Ignore storage inspection failures.
  }
}

/**
 * Downloads the release APK into `<cache>/updates/`, reporting live progress
 * and reusing a previously downloaded file for the same version when valid.
 */
export function startApkDownload(
  version: string,
  downloadUrl: string,
  onProgress: (payload: DownloadProgressPayload) => void,
  expectedSize?: number | null,
): ActiveApkDownload {
  if (Platform.OS !== "android") {
    return {
      promise: Promise.reject(new Error("In-app APK downloads are only supported on Android.")),
      cancel: () => {},
    };
  }

  let task: DownloadTask | null = null;
  let cancelled = false;

  const promise = (async () => {
    const dir = updatesDirectory();
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    cleanupCachedApks(version);

    const destination = new File(dir, apkFileName(version));

    // Reuse an already-complete APK for this exact version (e.g. after returning from Settings).
    if (destination.exists) {
      const existingSize = destination.size ?? 0;
      const matchesExpected =
        expectedSize && expectedSize > MIN_VALID_APK_BYTES
          ? Math.abs(existingSize - expectedSize) <= 64 * 1024
          : existingSize >= MIN_VALID_APK_BYTES;
      if (matchesExpected) {
        onProgress({
          bytesWritten: existingSize,
          totalBytes: existingSize,
          progress: 1,
        });
        return destination.uri;
      }
      try {
        destination.delete();
      } catch {
        // Ignore stale file deletion error.
      }
    }

    if (cancelled) {
      throw new Error("Download cancelled.");
    }

    const downloadTask = File.createDownloadTask(downloadUrl, destination, {
      onProgress: ({ bytesWritten, totalBytes }) => {
        const resolvedTotal =
          totalBytes > 0 ? totalBytes : expectedSize && expectedSize > 0 ? expectedSize : -1;
        const ratio =
          resolvedTotal > 0 ? Math.min(1, Math.max(0, bytesWritten / resolvedTotal)) : -1;
        onProgress({
          bytesWritten,
          totalBytes: resolvedTotal,
          progress: ratio,
        });
      },
    });
    task = downloadTask;

    try {
      const downloaded = await downloadTask.downloadAsync();
      if (!downloaded || !downloaded.exists) {
        throw new Error("Update download did not complete.");
      }
      const finalSize = downloaded.size ?? 0;
      if (finalSize < MIN_VALID_APK_BYTES) {
        try {
          downloaded.delete();
        } catch {
          // Ignore cleanup failure.
        }
        throw new Error("Downloaded update package appears incomplete. Please try again.");
      }
      onProgress({
        bytesWritten: finalSize,
        totalBytes: finalSize,
        progress: 1,
      });
      return downloaded.uri;
    } catch (error) {
      // A failed or cancelled download never leaves a file behind, whatever
      // part of it arrived: the next attempt starts from nothing.
      try {
        if (destination.exists) destination.delete();
      } catch {
        // Ignore partial cleanup failure.
      }
      throw error;
    } finally {
      downloadTask.release();
      task = null;
    }
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        // Ignore cancel race.
      }
    },
  };
}
