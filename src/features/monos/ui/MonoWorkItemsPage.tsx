import { IconButton } from "../../../app/shell/TitleBar";
import {
  ExternalLink,
  LoaderCircle,
  PanelRightToggle,
} from "../../../shared/ui/icons";
import { lazySurface } from "../../../shared/ui/lazySurface";
import type { PullRequestRepairHandler } from "../../inbox/ui/PullRequestPane";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import {
  isPullRequestTab,
  type FilePaneTab,
  type PullRequestTabSource,
} from "../../workspace/model/layout";
import { SurfaceTabs } from "../../workspace/ui/SurfaceTabs";
import type { MonoWorkItems } from "../model/monoWorkItems";
import { PageHeader } from "./monoPanelParts";

const PullRequestPane = lazySurface(async () => {
  const module = await import("../../inbox/ui/PullRequestPane");
  return { default: module.PullRequestPane };
});

const NO_FILES = new Set<string>();
const NO_ERRORS = new Map<string, number>();

/** The pull requests and issues opened from a Mono's chat, beside that chat. */
export function MonoWorkItemsPage({
  items,
  visible,
  repairSessions,
  onSelect,
  onCloseTab,
  onCloseOtherTabs,
  onReorder,
  onUpdateTab,
  onRepairChecks,
  onOpenSession,
  onOpenInWorkspace,
  onBack,
  onClose,
}: {
  items: MonoWorkItems;
  visible: boolean;
  repairSessions?: readonly SessionSummary[];
  onSelect: (fileId: string) => void;
  onCloseTab: (fileId: string) => void;
  onCloseOtherTabs: (fileId: string) => void;
  onReorder: (ids: string[]) => void;
  onUpdateTab: (fileId: string, patch: Partial<PullRequestTabSource>) => void;
  onRepairChecks?: PullRequestRepairHandler;
  onOpenSession?: (sessionId: string) => void | Promise<void>;
  onOpenInWorkspace: (file: FilePaneTab) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const active = items.files.find((file) => file.id === items.activeFileId);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-mono-work-items="">
      <PageHeader title="Pull requests and issues" onBack={onBack}>
        {active ? (
          <IconButton
            label="Open in workspace"
            onClick={() => onOpenInWorkspace(active)}
          >
            <ExternalLink className="size-3.5" strokeWidth={1.75} />
          </IconButton>
        ) : null}
        <IconButton label="Hide overview" active onClick={onClose}>
          <PanelRightToggle className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      </PageHeader>
      {active ? (
        <>
          <SurfaceTabs
            label="Pull requests and issues"
            files={items.files}
            activeFileId={items.activeFileId}
            dirtyFileIds={NO_FILES}
            fileErrorCounts={NO_ERRORS}
            onSelectFile={onSelect}
            onCloseFile={onCloseTab}
            onCloseOtherFiles={onCloseOtherTabs}
            onReorder={onReorder}
          />
          <div className="relative min-h-0 flex-1">
            {items.files.filter(isPullRequestTab).map((file) => (
              // Tabs stay mounted, keeping a half-written comment or review.
              <div
                key={file.id}
                aria-hidden={file !== active}
                className={file === active ? "absolute inset-0" : "hidden"}
              >
                <PullRequestPane
                  fileId={file.id}
                  cwd={file.cwd}
                  source={file.pullRequest}
                  visible={visible && file === active}
                  repairSessions={repairSessions}
                  onRepairChecks={onRepairChecks}
                  onOpenSession={onOpenSession}
                  onUpdateTab={onUpdateTab}
                />
              </div>
            ))}
          </div>
        </>
      ) : (
        <div
          role="status"
          aria-label="Loading"
          className="grid flex-1 place-items-center text-content/45"
        >
          <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
        </div>
      )}
    </div>
  );
}
