import React, { useLayoutEffect } from "react";
import ReactDOM from "react-dom/client";
// TEMPORARY: remove with src/debugMonoScroll.ts.
if (import.meta.env.DEV) void import("./debugMonoScroll");
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  activateWindowAppearance,
  initAppearance,
} from "./features/settings/model/appearance";
import { initSounds } from "./features/settings/model/sounds";
import {
  installPreferencesMirrorLifecycle,
  syncPreferencesWithSqlite,
} from "./features/settings/model/kvPreferences";
import {
  abortQuit,
  askQuitConfirmation,
  commitQuit,
  loadBootWorkspace,
  reportQuitPoll,
} from "./app/model/appLifecycle";
import { homeDir } from "./platform/tauri/fs";
import { setHomeDir } from "./shared/lib/paths";
import { installNativeContextMenuGuard } from "./shared/lib/nativeContextMenu";
import { reconcileAppVersionOnBoot } from "./app/model/updateNotice";
import { readAppVersion } from "./app/model/updater";
import { initializeProviderBinaryPaths } from "./features/providers/model/providerBinaryPaths";
import { migrateLegacyStorageKeys } from "./shared/lib/storageMigration";
import { installDiagnosticsLogging } from "./features/settings/model/diagnostics";
// Lets file commands reach a connected machine for `remote://` paths.
import "./features/connections/model/remoteCommands";
import "./styles/index.css";

performance.mark("pulsecode:bootstrap");
// Let local boot IPC overlap loading/evaluating the workspace UI.
const appLoaded = import("./app/App");

// Renamed preferences keep their old entries; copy them before anything reads.
migrateLegacyStorageKeys();
initAppearance();
initSounds();
installPreferencesMirrorLifecycle();
installNativeContextMenuGuard();
installDiagnosticsLogging();
// Prime the real home directory before the first render so every `~/` file
// reference resolves consistently. The IPC call is local and failures remain
// best-effort, falling back to inference from a session's cwd.
const homeDirPrimed = homeDir()
  .then(setHomeDir)
  .catch(() => {});
const providerBinaryPathsPrimed = initializeProviderBinaryPaths().catch(
  () => undefined,
);
const preferencesPrimed = syncPreferencesWithSqlite()
  .then(({ restoredKeys }) => {
    if (restoredKeys.length > 0) {
      initAppearance();
      initSounds();
    }
  })
  .catch(() => undefined);

function dismissBootSplash() {
  const splash = document.getElementById("boot-splash");
  if (!splash || splash.dataset.dismissed === "1") return;
  splash.dataset.dismissed = "1";
  const fade = () => {
    activateWindowAppearance();
    splash.classList.add("boot-splash-out");
    window.setTimeout(() => {
      splash.remove();
      performance.mark("pulsecode:ui-ready");
      performance.measure("pulsecode:navigation-to-ui", {
        start: 0,
        end: "pulsecode:ui-ready",
      });
    }, 180);
  };
  // useLayoutEffect runs before paint. Two frames later the app is on
  // screen, so the fade reveals UI instead of the desktop blur.
  requestAnimationFrame(() => {
    requestAnimationFrame(fade);
  });
}

function BootGate({ children }: { children: React.ReactNode }) {
  useLayoutEffect(() => {
    dismissBootSplash();
  }, []);
  return children;
}

function markComposerReady() {
  if (performance.getEntriesByName("pulsecode:composer-ready").length > 0) {
    return;
  }
  let observer: MutationObserver | null = null;
  const check = () => {
    const splash = document.getElementById("boot-splash");
    if (splash && splash.dataset.dismissed !== "1") return;
    const composer = document.querySelector<HTMLTextAreaElement>(
      "[data-composer] textarea:not([disabled])",
    );
    if (!composer || composer.getClientRects().length === 0) return;
    performance.mark("pulsecode:composer-ready");
    observer?.disconnect();
  };
  observer = new MutationObserver(check);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled", "data-dismissed", "class", "style"],
  });
  check();
}

void listen<number>("quit_poll", (event) => {
  void reportQuitPoll(event.payload);
});
// Scoped to this window on purpose: a global `listen` is registered as `Any`,
// which Tauri matches for every event regardless of the emitter's target, so
// one dialog would become one per window.
void getCurrentWebviewWindow().listen<{ id: number; inFlight: number }>(
  "quit_confirm",
  (event) => {
    void askQuitConfirmation(event.payload.id, event.payload.inFlight);
  },
);
void listen<number>("quit_commit", (event) => {
  void commitQuit(event.payload);
});
void listen("quit_aborted", () => {
  abortQuit();
});

void Promise.all([
  homeDirPrimed,
  providerBinaryPathsPrimed,
  preferencesPrimed,
  loadBootWorkspace(),
  readAppVersion(),
  appLoaded,
]).then(
  ([
    ,
    ,
    ,
    { windowTransfer, resumed, history, historyCwd },
    appVersion,
    { default: App },
  ]) => {
    performance.mark("pulsecode:workspace-ready");
    const installedUpdate = reconcileAppVersionOnBoot(appVersion, {
      windowTransfer: Boolean(windowTransfer),
    });
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        <BootGate>
          <App
            windowTransfer={windowTransfer}
            resumed={resumed}
            installedUpdate={installedUpdate}
            history={history}
            historyCwd={historyCwd}
          />
        </BootGate>
      </React.StrictMode>,
    );
    markComposerReady();
  },
);
