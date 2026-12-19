import { useCallback } from "react";
import { ArrowDownCircle, CheckCircle, Loader } from "../../shared/ui/icons";
import {
  requestOpenUpdateDialog,
  useUpdaterSnapshot,
  type UpdaterSnapshot,
} from "../model/updater";
import type { InstalledUpdate } from "../model/updateNotice";
import { UpdateRailCard } from "./UpdateRailCard";

// The sidebar row only earns its space when there is something to act on: an
// update available, downloading in the background, or staged and ready to apply.
export function isSidebarUpdateActionable(snapshot: UpdaterSnapshot): boolean {
  return (
    snapshot.phase === "available" ||
    snapshot.phase === "downloading" ||
    snapshot.phase === "ready"
  );
}

export function SidebarUpdateFooter({
  update,
  onOpenWhatsNew,
  onDismissUpdate,
}: {
  update?: InstalledUpdate | null;
  onOpenWhatsNew?: (version: string) => void;
  onDismissUpdate?: () => void;
}) {
  const snapshot = useUpdaterSnapshot();

  const card =
    update && onOpenWhatsNew && onDismissUpdate ? (
      <UpdateRailCard
        update={update}
        onOpen={onOpenWhatsNew}
        onDismiss={onDismissUpdate}
      />
    ) : null;
  const actionable = isSidebarUpdateActionable(snapshot);

  if (!card && !actionable) return null;

  return (
    <div className="flex flex-col gap-1.5 p-2 pb-0">
      {card}
      {actionable ? <SidebarUpdate snapshot={snapshot} /> : null}
    </div>
  );
}

export function SidebarUpdate({
  snapshot,
  onOpenDialog = requestOpenUpdateDialog,
}: {
  snapshot: UpdaterSnapshot;
  onOpenDialog?: () => void;
}) {
  const downloading = snapshot.phase === "downloading";
  const ready = snapshot.phase === "ready";

  const onClick = useCallback(() => {
    onOpenDialog();
  }, [onOpenDialog]);

  const label = ready
    ? `Restart to update ${snapshot.availableVersion}`
    : downloading
      ? `Downloading${snapshot.progress != null ? ` ${snapshot.progress}%` : "…"}`
      : `Update to ${snapshot.availableVersion}`;

  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors ${
        downloading
          ? "bg-content/5 text-content/75 hover:bg-content/10 hover:text-content"
          : "bg-accent/15 text-content hover:bg-accent/20"
      }`}
    >
      <span className="grid size-[18px] shrink-0 place-items-center">
        {downloading ? (
          <Loader className="size-4 animate-spin opacity-70" aria-hidden />
        ) : ready ? (
          <CheckCircle className="size-4 text-accent" aria-hidden />
        ) : (
          <ArrowDownCircle className="size-4 text-accent" aria-hidden />
        )}
      </span>
      <span className="min-w-0 flex-1 flex items-center gap-1.5">
        <span className="block truncate text-[12px] font-medium leading-tight">
          {label}
        </span>
        <span className="ml-auto shrink-0 block text-[11px] text-content/40">
          v{snapshot.currentVersion}
        </span>
      </span>
    </button>
  );
}
