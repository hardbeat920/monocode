import { lazySurface } from "../../../shared/ui/lazySurface";
import type { PointerEvent as ReactPointerEvent } from "react";
import { memo, useMemo, useSyncExternalStore } from "react";
import { useHibernatedIds } from "../model/paneHibernation";
import {
  MarkdownViewShell,
  useMarkdownMode,
} from "../../sessions/ui/MarkdownModeToggle";
import { SurfaceTabs } from "../../workspace/ui/SurfaceTabs";
import {
  isAgentTab,
  isAppPreviewTab,
  isChangesTab,
  isCommitTab,
  isPlanTab,
  isReleaseNotesTab,
  isReviewTab,
  isSessionChangesTab,
  isSubagentTab,
  isTerminalTab,
  type EditorPane,
  type FilePaneTab,
} from "../../workspace/model/layout";
import { isImagePath, isVideoPath } from "../model/filePreview";
import type { TerminalMetaPatch } from "../../terminal/model/terminalTab";
import type { EditorNavigationTarget } from "../../search/model/search";
import { editorPathsEqual } from "../../search/model/search";
import type { PlanBuildTarget, Session } from "../../sessions/model/session";
import { Play } from "../../../shared/ui/icons";
import { BuildTargetButton } from "../../sessions/ui/SecondOpinionButton";
import {
  loadDiffViewer,
  subscribeDiffViewer,
} from "../../settings/model/settings";
import { AgentTabView } from "../../sessions/ui/AgentTabView";
import { SubagentTabView } from "../../sessions/ui/SubagentTabView";
import { MarkdownPreview } from "../../sessions/ui/AgentMarkdown";
import { BinaryFileView } from "./BinaryFileView";
import { ReleaseNotesSurface } from "../../../app/ui/ReleaseNotesSurface";
import { WorkingTreeDiffSurface as WorkingTreeDiff } from "../../source-control/ui/workingTreeDiffSurface";
import { isRemoteProjectPath } from "../../projects/model/recents";

const CommitDiff = lazySurface(async () => {
  const module = await import("../../source-control/ui/CommitDiff");
  return { default: module.CommitDiff };
});
const FileEditor = lazySurface(async () => {
  const module = await import("./FileEditor");
  return { default: module.FileEditor };
});
const SessionChangesDiff = lazySurface(async () => {
  const module = await import("../../source-control/ui/SessionChangesDiff");
  return { default: module.SessionChangesDiff };
});
const TerminalView = lazySurface(async () => {
  const module = await import("../../terminal/ui/TerminalView");
  return { default: module.TerminalView };
});
const PreviewPane = lazySurface(async () => {
  const module = await import("../../preview/ui/PreviewPane");
  return { default: module.PreviewPane };
});

type Props = {
  pane: EditorPane;
  focused: boolean;
  /** The containing workspace tab can stay mounted while hidden. */
  visible?: boolean;
  /** The title bar already names a standalone file, so avoid repeating it. */
  showTabs?: boolean;
  /** Shows the tabs but holds off mounting the files, as a pane slides in. */
  deferBody?: boolean;
  dirtyFileIds: Set<string>;
  fileErrorCounts: Map<string, number>;
  sessions: Session[];
  onFocus: (paneId: string) => void;
  onSelectFile: (paneId: string, fileId: string) => void;
  onCloseFile: (paneId: string, fileId: string) => void;
  onCloseOtherFiles: (paneId: string, fileId: string) => void;
  onPinFile?: (fileId: string) => void;
  onDirtyChange: (fileId: string, dirty: boolean) => void;
  onErrorCountChange: (fileId: string, count: number) => void;
  onReorderFiles: (paneId: string, ids: string[]) => void;
  onOpenFile: (path: string) => void;
  onUpdatePlan: (sessionId: string, blockId: string, text: string) => void;
  onBuildPlan: (
    sessionId: string,
    blockId: string,
    target?: PlanBuildTarget,
  ) => void;
  editorNavigation?: EditorNavigationTarget | null;
  onPaneDragStart?: (event: ReactPointerEvent<HTMLElement>) => void;
  onTerminalMetaChange?: (fileId: string, patch: TerminalMetaPatch) => void;
  onUpdateAppPreviewUrl?: (previewId: string, url: string) => void;
  onUpdateAppPreviewAutoQa?: (previewId: string, enabled: boolean) => void;
};

function FilePaneComponent({
  pane,
  focused,
  visible = true,
  showTabs = true,
  deferBody = false,
  dirtyFileIds,
  fileErrorCounts,
  sessions,
  onFocus,
  onSelectFile,
  onCloseFile,
  onCloseOtherFiles,
  onPinFile,
  onDirtyChange,
  onErrorCountChange,
  onReorderFiles,
  onOpenFile,
  onUpdatePlan,
  onBuildPlan,
  editorNavigation,
  onPaneDragStart,
  onTerminalMetaChange,
  onUpdateAppPreviewUrl,
  onUpdateAppPreviewAutoQa,
}: Props) {
  const diffViewer = useSyncExternalStore(
    subscribeDiffViewer,
    loadDiffViewer,
    loadDiffViewer,
  );
  const visibleFiles = deferBody ? [] : pane.files;
  const hibernationCandidates = useMemo(
    () =>
      visibleFiles.map((file) => {
        const active = visible && file.id === pane.activeFileId;
        const dirty = dirtyFileIds.has(file.id);
        const supportsHibernation =
          isTerminalTab(file) ||
          isSessionChangesTab(file) ||
          isCommitTab(file) ||
          isChangesTab(file) ||
          (diffViewer === "unified" && isReviewTab(file)) ||
          (!isAgentTab(file) &&
            !isPlanTab(file) &&
            !isReleaseNotesTab(file) &&
            !isAppPreviewTab(file));
        return {
          id: file.id,
          active,
          eligible: !dirty && supportsHibernation,
        };
      }),
    [dirtyFileIds, diffViewer, pane.activeFileId, visible, visibleFiles],
  );
  const hibernatedIds = useHibernatedIds(hibernationCandidates);
  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
      onMouseDown={() => onFocus(pane.id)}
    >
      {showTabs ? (
        <SurfaceTabs
          files={pane.files}
          activeFileId={pane.activeFileId}
          dirtyFileIds={dirtyFileIds}
          fileErrorCounts={fileErrorCounts}
          onSelectFile={(fileId) => onSelectFile(pane.id, fileId)}
          onCloseFile={(fileId) => onCloseFile(pane.id, fileId)}
          onCloseOtherFiles={(fileId) => onCloseOtherFiles(pane.id, fileId)}
          onPinFile={onPinFile}
          onReorder={(ids) => onReorderFiles(pane.id, ids)}
          onPaneDragStart={onPaneDragStart}
        />
      ) : null}
      <div data-pane-body="" className="relative min-h-0 flex-1">
        {visibleFiles.map((file) => {
          // Keep review state alive just like an editor; visibility suspends
          // its rendering and background work until the tab is active again.
          const active = visible && file.id === pane.activeFileId;
          const hibernated = hibernatedIds.has(file.id);
          const unifiedReview =
            isChangesTab(file) ||
            (diffViewer === "unified" && isReviewTab(file));
          return (
            <div
              key={file.id}
              aria-hidden={file.id !== pane.activeFileId}
              className={
                file.id === pane.activeFileId
                  ? "absolute inset-0 h-full"
                  : "hidden"
              }
            >
              {isSessionChangesTab(file) ? (
                hibernated ? null : (
                  <SessionChangesDiff
                    visible={active}
                    cwd={file.cwd}
                    sessionId={file.sessionChanges.sessionId}
                    focusPath={file.path}
                  />
                )
              ) : isCommitTab(file) ? (
                hibernated ? null : (
                  <CommitDiff
                    cwd={file.cwd}
                    sha={file.commit.sha}
                    visible={active}
                  />
                )
              ) : unifiedReview ? (
                hibernated ? null : (
                  <WorkingTreeDiff
                    visible={active}
                    cwd={file.cwd}
                    focusPath={file.path}
                    focusKind={file.changeKind}
                  />
                )
              ) : isAgentTab(file) ? (
                <AgentTabView
                  title={file.path}
                  session={sessions.find(
                    (entry) => entry.id === file.agent.sessionId,
                  )}
                  visible={visible && file.id === pane.activeFileId}
                  focused={focused && file.id === pane.activeFileId}
                  onOpenFile={onOpenFile}
                />
              ) : isSubagentTab(file) ? (
                <SubagentTabView
                  blockId={file.subagent.blockId}
                  session={sessions.find(
                    (entry) => entry.id === file.subagent.sessionId,
                  )}
                  visible={visible && file.id === pane.activeFileId}
                  focused={focused && file.id === pane.activeFileId}
                  onOpenFile={onOpenFile}
                />
              ) : isPlanTab(file) ? (
                <PlanSurface
                  file={file}
                  sessions={sessions}
                  onOpenFile={onOpenFile}
                  onUpdatePlan={onUpdatePlan}
                  onBuildPlan={onBuildPlan}
                />
              ) : isReleaseNotesTab(file) ? (
                <ReleaseNotesSurface source={file.releaseNotes} />
              ) : isAppPreviewTab(file) ? (
                <PreviewPane
                  source={file.appPreview}
                  visible={active}
                  onUpdateUrl={
                    onUpdateAppPreviewUrl
                      ? (url) => onUpdateAppPreviewUrl(file.appPreview.id, url)
                      : undefined
                  }
                  onUpdateAutoQa={
                    onUpdateAppPreviewAutoQa
                      ? (enabled) =>
                          onUpdateAppPreviewAutoQa(file.appPreview.id, enabled)
                      : undefined
                  }
                />
              ) : isTerminalTab(file) ? (
                <TerminalView
                  id={file.id}
                  cwd={file.cwd}
                  active={focused && file.id === pane.activeFileId}
                  hibernated={hibernated}
                  onMetaChange={(patch) =>
                    onTerminalMetaChange?.(file.id, patch)
                  }
                />
              ) : isImagePath(file.path) || isVideoPath(file.path) ? (
                hibernated ? null : (
                  <BinaryFileView
                    path={file.path}
                    cwd={file.cwd}
                    visible={visible && file.id === pane.activeFileId}
                  />
                )
              ) : (
                <FileEditor
                  path={file.path}
                  cwd={file.cwd}
                  showDiff={!!file.review}
                  active={focused && file.id === pane.activeFileId}
                  hibernated={hibernated}
                  navigation={
                    editorNavigation &&
                    editorPathsEqual(file.path, editorNavigation.path)
                      ? editorNavigation
                      : null
                  }
                  onDirtyChange={(_path, dirty) =>
                    onDirtyChange(file.id, dirty)
                  }
                  onErrorCountChange={(_path, count) =>
                    onErrorCountChange(file.id, count)
                  }
                  onOpenFile={onOpenFile}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const FilePane = memo(FilePaneComponent, (previous, next) => {
  if (
    previous.pane !== next.pane ||
    previous.focused !== next.focused ||
    previous.visible !== next.visible ||
    previous.showTabs !== next.showTabs ||
    previous.deferBody !== next.deferBody ||
    previous.dirtyFileIds !== next.dirtyFileIds ||
    previous.fileErrorCounts !== next.fileErrorCounts ||
    previous.onFocus !== next.onFocus ||
    previous.onSelectFile !== next.onSelectFile ||
    previous.onCloseFile !== next.onCloseFile ||
    previous.onCloseOtherFiles !== next.onCloseOtherFiles ||
    previous.onPinFile !== next.onPinFile ||
    previous.onDirtyChange !== next.onDirtyChange ||
    previous.onErrorCountChange !== next.onErrorCountChange ||
    previous.onReorderFiles !== next.onReorderFiles ||
    previous.onOpenFile !== next.onOpenFile ||
    previous.onUpdatePlan !== next.onUpdatePlan ||
    previous.onBuildPlan !== next.onBuildPlan ||
    previous.editorNavigation !== next.editorNavigation ||
    Boolean(previous.onPaneDragStart) !== Boolean(next.onPaneDragStart) ||
    previous.onTerminalMetaChange !== next.onTerminalMetaChange ||
    previous.onUpdateAppPreviewUrl !== next.onUpdateAppPreviewUrl ||
    previous.onUpdateAppPreviewAutoQa !== next.onUpdateAppPreviewAutoQa
  ) {
    return false;
  }

  for (const file of next.pane.files) {
    // Plans, agent tabs, and subagent tabs read a live session object.
    const sessionId =
      file.plan?.sessionId ?? file.agent?.sessionId ?? file.subagent?.sessionId;
    if (!sessionId) continue;
    const before = previous.sessions.find(
      (session) => session.id === sessionId,
    );
    const after = next.sessions.find((session) => session.id === sessionId);
    if (before !== after) return false;
  }
  return true;
});

function PlanSurface({
  file,
  sessions,
  onOpenFile,
  onUpdatePlan,
  onBuildPlan,
}: {
  file: FilePaneTab;
  sessions: Session[];
  onOpenFile: (path: string) => void;
  onUpdatePlan: (sessionId: string, blockId: string, text: string) => void;
  onBuildPlan: (
    sessionId: string,
    blockId: string,
    target?: PlanBuildTarget,
  ) => void;
}) {
  const plan = file.plan;
  const [mode, setMode] = useMarkdownMode(file.path);
  const session = plan
    ? sessions.find((entry) => entry.id === plan.sessionId)
    : undefined;
  const block = plan
    ? session?.blocks.find((entry) => entry.id === plan.blockId)
    : undefined;
  const remote = !!session && isRemoteProjectPath(session.cwd);

  if (!block || !plan) {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <p className="text-[13px] text-content/70">
          This plan is no longer in the session.
        </p>
      </div>
    );
  }

  const buildDisabled =
    !!session?.busy ||
    !block.text.trim() ||
    block.plan?.status === "streaming" ||
    block.plan?.status === "building" ||
    block.plan?.status === "built";
  const buildLabel =
    block.plan?.status === "building"
      ? "Building…"
      : block.plan?.status === "built"
        ? "Built"
        : "Build";

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <MarkdownViewShell
        mode={mode}
        onModeChange={setMode}
        preview={
          <MarkdownPreview
            text={block.text}
            streaming={block.streaming}
            cwd={file.cwd}
            onOpenFile={onOpenFile}
          />
        }
        actions={
          <div className="flex items-center font-sans">
            <button
              type="button"
              disabled={buildDisabled}
              onClick={() => onBuildPlan(plan.sessionId, block.id)}
              className={`flex h-6 items-center gap-1.5 bg-content px-2.5 font-sans text-[11px] font-medium text-background-base hover:bg-content/90 disabled:cursor-not-allowed disabled:opacity-40 ${
                session ? "rounded-l-md" : "rounded-md"
              }`}
            >
              <Play className="size-3" />
              {buildLabel}
            </button>
            {session && !remote ? (
              <BuildTargetButton
                from={session.harness}
                model={session.model}
                settings={session.modelSettings}
                disabled={buildDisabled}
                onPick={(target) =>
                  onBuildPlan(plan.sessionId, block.id, target)
                }
              />
            ) : null}
          </div>
        }
        source={
          <textarea
            aria-label="Plan markdown"
            spellCheck={false}
            value={block.text}
            disabled={
              remote ||
              block.plan?.status === "streaming" ||
              block.plan?.status === "building" ||
              block.plan?.status === "built"
            }
            onChange={(event) =>
              onUpdatePlan(plan.sessionId, block.id, event.currentTarget.value)
            }
            className="h-full w-full resize-none overflow-auto bg-transparent px-5 pb-5 pt-14 font-mono text-[13px] leading-6 text-content outline-none disabled:opacity-70"
          />
        }
      />
    </div>
  );
}
