import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  announce: vi.fn(),
  check: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  downloadAndInstall: vi.fn(),
  close: vi.fn().mockResolvedValue(undefined),
  getVersion: vi.fn(),
  message: vi.fn(),
  relaunch: vi.fn(),
  remember: vi.fn(),
  flags: new Map<string, boolean>(),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: mocks.getVersion,
  getBundleType: vi.fn().mockResolvedValue("nsis"),
  BundleType: { Nsis: "nsis", Msi: "msi", Deb: "deb", Rpm: "rpm", AppImage: "appimage", App: "app" },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn(),
  message: mocks.message,
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: mocks.relaunch }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: mocks.check }));
vi.mock("../../features/settings/model/sounds", () => ({ announceUpdateAvailable: mocks.announce }));
vi.mock("./updateNotice", () => ({ rememberInstalledUpdate: mocks.remember }));
vi.mock("../../features/settings/model/storageFlags", () => ({
  readFlag: (key: string) => mocks.flags.get(key) ?? null,
  writeFlag: (key: string, value: boolean) => mocks.flags.set(key, value),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  mocks.flags.clear();
  mocks.getVersion.mockResolvedValue("0.1.2");
  mocks.relaunch.mockResolvedValue(undefined);
  mocks.message.mockResolvedValue(undefined);
  mocks.close.mockResolvedValue(undefined);
});

async function updaterWithLegacyPendingUpdate() {
  const update = {
    version: "0.1.3",
    downloadAndInstall: mocks.downloadAndInstall,
  };
  mocks.check.mockResolvedValue(update);
  const updater = await import("./updater");
  await updater.probeForUpdate();
  return updater;
}

describe("installPendingUpdate (legacy downloadAndInstall fallback)", () => {
  it("records a successful installation before relaunching", async () => {
    mocks.downloadAndInstall.mockResolvedValue(undefined);
    const updater = await updaterWithLegacyPendingUpdate();

    await updater.installPendingUpdate();

    expect(mocks.remember).toHaveBeenCalledWith("0.1.3", {
      previousVersion: "0.1.2",
      notes: undefined,
    });
    expect(mocks.relaunch).toHaveBeenCalledOnce();
    expect(mocks.remember.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.relaunch.mock.invocationCallOrder[0]!,
    );
  });

  it("does not record or relaunch after installation fails", async () => {
    mocks.downloadAndInstall.mockRejectedValue(new Error("install failed"));
    const updater = await updaterWithLegacyPendingUpdate();

    const result = await updater.installPendingUpdate();

    expect(result.phase).toBe("error");
    expect(mocks.remember).not.toHaveBeenCalled();
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });

  it("does not record when no update is pending", async () => {
    const updater = await import("./updater");

    expect((await updater.installPendingUpdate()).phase).toBe("idle");
    expect(mocks.remember).not.toHaveBeenCalled();
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });
});

describe("background auto-download, shared store, and Android metadata", () => {
  it("downloads silently into ready state on background check without installing", async () => {
    mocks.download.mockImplementation(async (onEvent) => {
      onEvent({ event: "Started", data: { contentLength: 100 } });
      onEvent({ event: "Progress", data: { chunkLength: 50 } });
      onEvent({ event: "Finished" });
    });
    const update = {
      version: "0.1.4",
      body: "Release highlights",
      date: "2026-12-11T14:00:00Z",
      rawJson: {
        version: "0.1.4",
        android: {
          version: "0.1.4",
          url: "https://github.com/Xenonesis/monocode/releases/download/v0.1.4/PulseCode-0.1.4-android.apk",
        },
      },
      download: mocks.download,
      install: mocks.install,
      close: mocks.close,
    };
    mocks.check.mockResolvedValue(update);

    const updater = await import("./updater");
    const phases: string[] = [];
    const unsubscribe = updater.subscribeUpdater(() => {
      phases.push(updater.getUpdaterSnapshot().phase);
    });

    const result = await updater.runUpdateFlow(false);
    unsubscribe();

    expect(result).toMatchObject({
      phase: "ready",
      currentVersion: "0.1.2",
      availableVersion: "0.1.4",
      notes: "Release highlights",
      pubDate: "2026-12-11T14:00:00Z",
      android: {
        version: "0.1.4",
        url: updater.PULSECODE_ANDROID_DOWNLOAD_URL,
      },
    });
    expect(phases).toContain("checking");
    expect(phases).toContain("downloading");
    expect(phases.at(-1)).toBe("ready");
    expect(mocks.install).not.toHaveBeenCalled();
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });

  it("stops at available when auto-download is turned off", async () => {
    mocks.check.mockResolvedValue({
      version: "0.1.4",
      rawJson: {},
      download: mocks.download,
      install: mocks.install,
    });
    const updater = await import("./updater");
    updater.saveAutoDownloadUpdates(false);

    const result = await updater.runUpdateFlow(false);

    expect(result.phase).toBe("available");
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("falls back silently to available when background download fails", async () => {
    mocks.download.mockRejectedValue(new Error("offline"));
    mocks.check.mockResolvedValue({
      version: "0.1.4",
      rawJson: {},
      download: mocks.download,
      install: mocks.install,
    });
    const updater = await import("./updater");

    const result = await updater.runUpdateFlow(false);

    expect(result.phase).toBe("available");
    expect(mocks.message).not.toHaveBeenCalled();
  });

  it("preserves staged ready update on repeated background checks and closes duplicates", async () => {
    mocks.download.mockResolvedValue(undefined);
    const first = {
      version: "0.1.4",
      rawJson: {},
      download: mocks.download,
      install: mocks.install,
      close: mocks.close,
    };
    const duplicate = {
      version: "0.1.4",
      rawJson: {},
      download: mocks.download,
      install: mocks.install,
      close: mocks.close,
    };
    mocks.check.mockResolvedValueOnce(first).mockResolvedValueOnce(duplicate);

    const updater = await import("./updater");
    await updater.runUpdateFlow(false);
    expect(updater.getUpdaterSnapshot().phase).toBe("ready");

    const secondResult = await updater.runUpdateFlow(false);
    expect(secondResult.phase).toBe("ready");
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(mocks.check).toHaveBeenCalledOnce();
  });

  it("runs pre-install persistence hook before remember and install, and runs onInstallError on failure", async () => {
    mocks.download.mockResolvedValue(undefined);
    mocks.install.mockResolvedValue(undefined);
    mocks.check.mockResolvedValue({
      version: "0.1.4",
      rawJson: {},
      download: mocks.download,
      install: mocks.install,
    });
    const updater = await import("./updater");
    const prepare = vi.fn().mockResolvedValue(undefined);
    const onInstallError = vi.fn();
    updater.registerBeforeUpdateInstall({ prepare, onInstallError });

    await updater.runUpdateFlow(false);
    await updater.installPendingUpdate();

    expect(prepare).toHaveBeenCalledOnce();
    expect(mocks.remember).toHaveBeenCalledWith("0.1.4", {
      previousVersion: "0.1.2",
      notes: undefined,
    });
    expect(mocks.install).toHaveBeenCalledOnce();
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.remember.mock.invocationCallOrder[0]!,
    );
    expect(mocks.remember.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.install.mock.invocationCallOrder[0]!,
    );
    expect(onInstallError).not.toHaveBeenCalled();
  });

  it("invokes onInstallError and stays out of broken relaunch when install throws", async () => {
    mocks.download.mockResolvedValue(undefined);
    mocks.install.mockRejectedValue(new Error("NSIS failed"));
    mocks.check.mockResolvedValue({
      version: "0.1.4",
      rawJson: {},
      download: mocks.download,
      install: mocks.install,
    });
    const updater = await import("./updater");
    const onInstallError = vi.fn();
    updater.registerBeforeUpdateInstall({
      prepare: vi.fn().mockResolvedValue(undefined),
      onInstallError,
    });

    await updater.runUpdateFlow(false);
    const res = await updater.installPendingUpdate();

    expect(res.phase).toBe("error");
    expect(onInstallError).toHaveBeenCalledOnce();
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });

  it("opens UpdateDialog on manual check instead of native ask dialog", async () => {
    mocks.download.mockResolvedValue(undefined);
    mocks.check.mockResolvedValue({
      version: "0.1.4",
      rawJson: {},
      download: mocks.download,
      install: mocks.install,
    });
    const updater = await import("./updater");
    const opened = vi.fn();
    updater.subscribeUpdateDialogOpen(opened);

    await updater.runUpdateFlow(true);

    expect(opened).toHaveBeenCalledOnce();
  });

  it("masks repository APK URLs behind the PulseCode portal and preserves direct CDN URLs", async () => {
    const { PULSECODE_ANDROID_DOWNLOAD_URL, parseAndroidUpdateMetadata } =
      await import("./updater");
    expect(
      parseAndroidUpdateMetadata({
        android: {
          version: "0.1.4",
          url: "https://github.com/Xenonesis/monocode/releases/download/v0.1.4/PulseCode-0.1.4-android.apk",
        },
      }),
    ).toEqual({
      version: "0.1.4",
      url: PULSECODE_ANDROID_DOWNLOAD_URL,
    });
    expect(
      parseAndroidUpdateMetadata(
        { android: { url: "https://example.com/a.apk" } },
        "0.1.5",
      ),
    ).toEqual({ version: "0.1.5", url: "https://example.com/a.apk" });
    expect(
      parseAndroidUpdateMetadata({ android: { url: "javascript:alert(1)" } }, "0.1.5"),
    ).toBeNull();
  });
});

describe("manual update failures", () => {
  it("stays in the dialog instead of opening a native message", async () => {
    mocks.getVersion.mockResolvedValue("0.1.23");
    mocks.check.mockRejectedValue(new Error("offline"));
    const updater = await import("./updater");
    const unsubscribe = updater.subscribeUpdateDialogOpen(() => {});

    try {
      const result = await updater.runUpdateFlow(true);
      expect(result.phase).toBe("error");
      expect(mocks.message).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("marks a failed download as unstaged and a failed install as staged", async () => {
    mocks.download.mockRejectedValueOnce(new Error("offline"));
    mocks.check.mockResolvedValue({
      version: "0.1.4",
      rawJson: {},
      download: mocks.download,
      install: mocks.install,
    });
    const downloaded = await import("./updater");
    const downloadFailure = await downloaded.runUpdateFlow(true);
    expect(downloadFailure).toMatchObject({ phase: "error", staged: false });

    vi.resetModules();
    mocks.download.mockResolvedValue(undefined);
    mocks.install.mockRejectedValue(new Error("NSIS failed"));
    const installed = await import("./updater");
    await installed.runUpdateFlow(false);
    const installFailure = await installed.installPendingUpdate();
    expect(installFailure).toMatchObject({
      phase: "error",
      availableVersion: "0.1.4",
      staged: true,
    });
  });
});
