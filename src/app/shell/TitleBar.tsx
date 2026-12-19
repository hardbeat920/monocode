import {
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  Code,
  DashboardSquare,
  Inbox,
  PanelLeft,
  GitBranch,
  Globe,
  Plus,
  Search,
  Settings,
  StickyNote,
  Terminal,
  X,
  Zap,
} from "../../shared/ui/icons";
import { requestOpenUpdateDialog, useUpdaterSnapshot } from "../model/updater";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { basename } from "../../platform/tauri/fs";
import { looksLikeProject } from "../../features/projects/model/recents";
import type { HarnessId } from "../../features/sessions/model/session";
import { CwdPicker } from "../../features/projects/ui/CwdPicker";
import { useLockOverscroll } from "../../shared/hooks/useLockOverscroll";
import {
  useAnimatedReorder,
  type ReorderExternalDrop,
} from "../../shared/hooks/useAnimatedReorder";
import { useTabCloseMotion } from "../../features/workspace/hooks/useTabCloseMotion";
import { TabWidthMotion } from "./ClosingTab";
import { FileTypeIcon } from "../../features/files/ui/FileTypeIcon";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { TerminalSpinner } from "../../features/sessions/ui/TerminalSpinner";
import { TabLabel } from "../../shared/ui/TabLabel";
import { WindowControls } from "./WindowControls";
import { AttentionQueueButton } from "../../features/notifications/ui/AttentionQueueModal";
import { PixelMascot } from "../../features/projects/ui/PixelMascot";
import { PulseAgentRailMascot } from "../../features/pulses/ui/MonoRailMascot";
import {
  PULSE_AGENT_STATUS_LABEL,
  type PulseAgentLook,
  type PulseAgentState,
} from "../../features/pulses/model/mono";
import { IS_MAC, IS_WIN, MOD, SHIFT } from "../../platform/tauri/platform";
import { useTrafficLightsVisible } from "../../platform/tauri/useTrafficLightsVisible";
import type { RecentProject } from "../../features/projects/model/recents";
import {
  ExplorerMenu,
  type ExplorerMenuItem,
} from "../../features/files/ui/ExplorerMenu";
import {
  paneDropFromPoint,
  setExternalPaneDrop,
  useExternalTitleTabDrop,
} from "../../features/workspace/model/paneDrop";
import type { PaneEdge } from "../../features/workspace/model/layout";
import {
  APP_VIEW_LABELS,
  type AppView,
} from "../../features/workspace/model/appViewTabs";

const APP_VIEW_ICONS = {
  search: Search,
  inbox: Inbox,
  notes: StickyNote,
  automations: Zap,
};

export type Tab = {
  id: string;
  appView?: AppView;
  /** A Mono open as a tab; its name is the title. */
  pulseAgent?: { mascot: string; color: string; status: PulseAgentState["status"] };
  /** Project folder name, e.g. `agent-terminal`. */
  project: string;
  /** Focused conversation title; empty for a fresh session. */
  title: string;
  /** Other conversation titles in this tab, focused session omitted. */
  more: string[];
  sessionCount: number;
  harnesses: HarnessId[];
  /** Harnesses with an in-flight turn in this tab. */
  busyHarnesses: HarnessId[];
  /** Harnesses with a finished response that has not been focused yet. */
  doneHarnesses?: HarnessId[];
  /** Highest-priority pending human input in this tab, if any. */
  attention?: "approval" | "question";
  /** Open file basenames, active files first. */
  files: string[];
  /** Split layout with more than one pane in this tab. */
  multiPane?: boolean;
  /** Focus is on a file/terminal pane rather than a conversation pane. */
  fileFocused?: boolean;
  /** The sole pane is a fresh conversation with no user turn or open file. */
  blank?: boolean;
  /** Explicit tab group; absent means ungrouped. */
  groupId?: string;
  dirty?: boolean;
  terminal?: boolean;
  /** File id when the whole tab is one preview file; double-click pins it. */
  previewFileId?: string;
};

/** How far below the tab bar a dragged tab must go before it targets a pane. */
const PANE_DROP_PULL = 32;

type Props = {
  tabs: Tab[];
  activeId: string;
  cwd: string;
  /**
   * The Mono filling the main area. It takes the tabs' place, and nothing
   * project-scoped belongs beside it.
   */
  pulseAgent?: { look: PulseAgentLook; state: PulseAgentState };
  /**
   * Takes the tabs' place, as the inset layout's Settings does with its
   * breadcrumb and actions.
   */
  content?: ReactNode;
  /** Shows or hides the Mono's overview panel beside its chat. */
  onTogglePulseAgentOverview?: () => void;
  pulseAgentOverviewOpen?: boolean;
  onOpenPulseAgentSettings?: () => void;
  /** The full-height Mono panel owns these while it is open. */
  hideWindowControls?: boolean;
  projectRailOpen?: boolean;
  sessionSidebarOpen?: boolean;
  compactRail?: boolean;
  /**
   * Spans the inset layout's outer glass, above the rail and the card, and
   * owns the rail toggle and history navigation in both rail states.
   */
  inset?: boolean;
  /** Inset layout: the right sidebar holding the project tools. */
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  /** The working tree has changes; dots the right panel toggle. */
  rightPanelDot?: boolean;
  /** An app view (Search, Inbox, Notes, Automations) is shown, which has no
   * project files beside it. */
  rightPanelUnavailable?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onToggleSidebar: () => void;
  onToggleSessionSidebar?: () => void;
  onSelect: (id: string) => void;
  onNewTerminal?: () => void;
  onOpenPreview?: () => void;
  /** Inset layout: a new session, from the end of the tabs. */
  onNewSession?: () => void;
  onOpenSettings?: () => void;
  onOpenInbox?: () => void;
  onOpenNotes?: () => void;
  onClose: (id: string) => void;
  onCloseMany: (ids: string[], fallbackId: string) => void;
  /** Closes the given tabs, keeping the active one as a blank session. */
  onCloseAll?: (ids: string[]) => void;
  onArchiveTab?: (id: string) => void;
  onDeleteTab?: (id: string) => void;
  onReorder: (ids: string[], movedId?: string) => void;
  onPlaceOnPane?: (tabId: string, targetId: string, edge: PaneEdge) => void;
  onPinFile?: (fileId: string) => void;
  recents?: RecentProject[];
  onSelectProject?: (path: string) => void;
  attentionCount?: number;
  attentionHasUrgent?: boolean;
  onOpenAttentionQueue?: () => void;
};

function sessionMeta(tab: Tab): string {
  if (tab.more.length === 1) return tab.more[0];
  if (tab.sessionCount > 1) return `${tab.sessionCount} sessions`;
  return "";
}

export function tabCopy(tab: Tab): {
  headline: string;
  meta: string;
  tooltip: string;
} {
  if (tab.appView) {
    const headline = APP_VIEW_LABELS[tab.appView];
    return { headline, meta: "", tooltip: headline };
  }
  if (tab.pulseAgent) return { headline: tab.title, meta: "", tooltip: tab.title };
  const project = tab.project.trim() || "~";
  const conversation = tab.title.trim();
  const file = tab.files[0] ?? "";
  const sessions = sessionMeta(tab);
  const untitled = "New session";

  let headline: string;
  const metaParts: string[] = [];

  if (tab.multiPane) {
    if (tab.fileFocused && file) {
      headline = file;
      if (conversation) metaParts.push(conversation);
      else if (sessions) metaParts.push(sessions);
    } else if (conversation) {
      headline = conversation;
      if (file) metaParts.push(file);
      else if (sessions) metaParts.push(sessions);
    } else if (file) {
      headline = file;
      if (sessions) metaParts.push(sessions);
    } else {
      headline = untitled;
      if (sessions) metaParts.push(sessions);
    }
  } else {
    headline = conversation || file || untitled;
    if (sessions) metaParts.push(sessions);
  }

  const meta = metaParts.join(" · ");

  const tooltipParts = [project];
  if (conversation) tooltipParts.push(conversation);
  tooltipParts.push(...tab.more);
  if (tab.files.length > 0) tooltipParts.push(tab.files.join(", "));
  if (tab.dirty) tooltipParts.push("Unsaved changes");

  return { headline, meta, tooltip: tooltipParts.join(" · ") };
}

/** Which tab-strip edges still have overflow to scroll toward. */
export function tabStripOverflow(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
): { left: boolean; right: boolean } {
  const maxScroll = scrollWidth - clientWidth;
  if (maxScroll <= 1) return { left: false, right: false };
  return {
    left: scrollLeft > 1,
    right: scrollLeft < maxScroll - 1,
  };
}

export function titleTabClosable(tab: Tab, tabCount: number): boolean {
  return tabCount > 1 || !tab.blank;
}

/** Close All has work unless the only tab left is already blank. */
export function titleTabsCanCloseAll(tabs: readonly Tab[]): boolean {
  return tabs.some((tab) => titleTabClosable(tab, tabs.length));
}

export type TitleTabContextAction = "others" | "right" | "left";

/** Tab ids affected by a context-menu action relative to its clicked tab. */
export function titleTabContextCloseIds(
  tabs: readonly Tab[],
  targetId: string,
  action: TitleTabContextAction,
): string[] {
  const targetIndex = tabs.findIndex((tab) => tab.id === targetId);
  if (targetIndex < 0) return [];
  if (action === "left") {
    return tabs.slice(0, targetIndex).map((tab) => tab.id);
  }
  if (action === "right") {
    return tabs.slice(targetIndex + 1).map((tab) => tab.id);
  }
  return tabs.filter((tab) => tab.id !== targetId).map((tab) => tab.id);
}

function TabHarnesses({
  harnesses,
  busyHarnesses,
  doneHarnesses,
  dimmed,
}: {
  harnesses: HarnessId[];
  busyHarnesses: HarnessId[];
  doneHarnesses: HarnessId[];
  dimmed: boolean;
}) {
  const shown = harnesses.slice(0, 3);
  const extra = harnesses.length - shown.length;
  const opacity = dimmed ? "opacity-55" : "opacity-100";
  const busy = new Set(busyHarnesses);
  const done = new Set(doneHarnesses);

  return (
    <span className="flex shrink-0 items-center">
      {shown.map((harness, i) => {
        const status = busy.has(harness)
          ? "busy"
          : done.has(harness)
            ? "done"
            : "idle";
        return (
          <span
            key={harness}
            data-harness-status={status}
            className={`grid size-3.5 shrink-0 place-items-center ${
              status === "done" ? "opacity-100" : opacity
            } ${i > 0 ? "-ml-0.5" : ""}`}
          >
            {status === "busy" ? (
              <TerminalSpinner className="inline-block w-3.5 select-none text-center text-[11px] leading-none text-accent" />
            ) : status === "done" ? (
              <CheckCircle
                className="size-3.5 shrink-0 text-teal-400"
                strokeWidth={2}
              />
            ) : (
              <HarnessIcon harness={harness} className="size-3.5 shrink-0" />
            )}
          </span>
        );
      })}
      {extra > 0 ? (
        <span
          className={`pl-0.5 text-[10px] leading-none ${dimmed ? "text-content/50" : "text-content"}`}
        >
          +{extra}
        </span>
      ) : null}
    </span>
  );
}

type SortableApi = ReturnType<typeof useAnimatedReorder>;

function TitleTabItem({
  tab,
  active,
  closable,
  canDrag,
  sortable,
  onSelect,
  onClose,
  onPinFile,
  onContextMenu,
  itemRef,
}: {
  tab: Tab;
  active: boolean;
  closable: boolean;
  canDrag: boolean;
  sortable: SortableApi;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onPinFile?: (fileId: string) => void;
  onContextMenu: (id: string, event: ReactMouseEvent<HTMLDivElement>) => void;
  itemRef?: (el: HTMLDivElement | null) => void;
}) {
  const { headline, meta, tooltip } = tabCopy(tab);
  const fileIcon = tab.files[0];
  const AppViewIcon = tab.appView ? APP_VIEW_ICONS[tab.appView] : null;
  const accessibleTooltip =
    tab.attention === "approval"
      ? `${tooltip} · Awaiting approval`
      : tab.attention === "question"
        ? `${tooltip} · Question waiting`
        : (tab.doneHarnesses?.length ?? 0) > 0
          ? `${tooltip} · Response complete`
          : tooltip;
  const attentionRingClass =
    tab.attention === "approval"
      ? "ring-1 ring-amber-400/65"
      : tab.attention === "question"
        ? "ring-1 ring-accent/65"
        : "";

  return (
    <div
      ref={(el) => {
        sortable.setItemRef(tab.id, el);
        itemRef?.(el);
      }}
      className="reorder-item tab-motion group @container relative flex h-full cursor-default touch-none items-center self-stretch min-w-0 w-full"
      data-tauri-drag-region="false"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onContextMenu(tab.id, event);
      }}
      onMouseDownCapture={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button !== 1 || !closable) return;
        event.preventDefault();
        event.stopPropagation();
        onClose(tab.id);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        if ((event.target as HTMLElement | null)?.closest("[data-no-drag]")) {
          return;
        }
        if (canDrag) sortable.onItemPointerDown(tab.id, event);
      }}
    >
      <button
        type="button"
        title={accessibleTooltip}
        aria-label={accessibleTooltip}
        data-tauri-drag-region="false"
        data-title-tab
        data-title-tab-active={active || undefined}
        onClick={() => {
          if (sortable.consumeClick()) return;
          onSelect(tab.id);
        }}
        onDoubleClick={() => {
          if (tab.previewFileId) onPinFile?.(tab.previewFileId);
        }}
        className={`relative flex h-7.5 min-w-0 flex-1 cursor-default items-center gap-1.5 self-center rounded-md px-2 text-left ${
          closable ? "pr-7" : "pr-2.5"
        } ${
          active
            ? "bg-selection text-content"
            : "text-content/50 hover:bg-content/5 hover:text-content"
        } ${attentionRingClass}`}
      >
        {AppViewIcon ? (
          <AppViewIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
        ) : tab.pulseAgent ? (
          <PulseAgentRailMascot
            name={tab.pulseAgent.mascot}
            color={tab.pulseAgent.color}
            status={tab.pulseAgent.status}
            className="size-3.5 shrink-0"
          />
        ) : tab.harnesses.length > 0 ? (
          <TabHarnesses
            harnesses={tab.harnesses}
            busyHarnesses={tab.busyHarnesses}
            doneHarnesses={tab.doneHarnesses ?? []}
            dimmed={!active}
          />
        ) : tab.terminal || !fileIcon ? (
          <Terminal
            className={`size-3.5 shrink-0 ${
              active ? "text-content" : "text-content/55"
            }`}
            strokeWidth={1.75}
          />
        ) : (
          <span className={!active ? "opacity-55" : undefined}>
            <FileTypeIcon name={fileIcon} isDir={false} size={14} />
          </span>
        )}
        {/* Keep two-line tabs compact while leaving room for descenders. */}
        <span className="flex min-w-0 flex-1 flex-col justify-center">
          <span className="flex min-w-0 items-center gap-1">
            <TabLabel
              className={`leading-tight ${tab.previewFileId ? "italic" : ""} ${
                meta
                  ? "text-[13px] @min-[11rem]:text-[10px] @min-[11rem]:font-medium"
                  : "text-[13px]"
              }`}
            >
              {headline}
            </TabLabel>
            {tab.dirty ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-content/70"
                title="Unsaved changes"
                aria-label="Unsaved changes"
              />
            ) : null}
          </span>
          {meta ? (
            <TabLabel className="hidden text-[10px] leading-tight text-content/45 @min-[11rem]:block">
              {meta}
            </TabLabel>
          ) : null}
        </span>
      </button>
      {closable ? (
        <button
          type="button"
          title="Close Tab"
          aria-label={`Close ${headline}`}
          data-no-drag
          data-tauri-drag-region="false"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onClose(tab.id);
          }}
          className="absolute right-1 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded text-content/50 opacity-0 hover:bg-content/10 hover:text-content group-hover:opacity-100"
        >
          <X className="size-3" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}

function TabStripChevron({
  side,
  onClick,
}: {
  side: "left" | "right";
  onClick: () => void;
}) {
  const label = side === "left" ? "Scroll tabs left" : "Scroll tabs right";
  const Icon = side === "left" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-tauri-drag-region="false"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
      className={`absolute top-1/2 z-40 grid size-6.5 -translate-y-1/2 place-items-center rounded-md bg-content/10 backdrop-blur-xl text-content/70 hover:bg-content/15 hover:text-content ${
        side === "left" ? "left-1" : "right-1"
      }`}
    >
      <Icon className="size-3.5" strokeWidth={1.75} />
    </button>
  );
}

export function IconButton({
  label,
  active,
  accent,
  disabled,
  onClick,
  onOpenContextMenu,
  children,
}: {
  label: string;
  active?: boolean;
  accent?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  onOpenContextMenu?: (x: number, y: number) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active || accent}
      aria-disabled={disabled}
      data-tauri-drag-region="false"
      onClick={() => {
        if (disabled) return;
        onClick?.();
      }}
      onContextMenu={
        onOpenContextMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              if (disabled) return;
              event.currentTarget.focus();
              onOpenContextMenu(event.clientX, event.clientY);
            }
          : undefined
      }
      onKeyDown={
        onOpenContextMenu
          ? (event) => {
              if (
                event.key !== "ContextMenu" &&
                !(event.shiftKey && event.key === "F10")
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (disabled) return;
              event.currentTarget.focus();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenContextMenu(rect.left, rect.bottom);
            }
          : undefined
      }
      className={`grid size-6 place-items-center rounded-md ${
        disabled
          ? "text-content/25"
          : accent
            ? "text-accent hover:bg-content/10"
            : active
              ? "text-content hover:bg-content/10"
              : "text-content/50 hover:bg-content/10 hover:text-content"
      }`}
    >
      {children}
    </button>
  );
}

export function DevModeLabel() {
  if (!import.meta.env.DEV) return null;
  return (
    <span
      title="Development build"
      className="mr-1 min-w-0 truncate rounded-md bg-skill/15 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-skill"
    >
      Development
    </span>
  );
}

/** The Development badge as an icon, for the inset title bar. */
export function DevModeIcon() {
  if (!import.meta.env.DEV) return null;
  return (
    <span
      title="Development build"
      aria-label="Development build"
      role="img"
      className="grid size-6 shrink-0 place-items-center text-skill"
    >
      <Code className="size-3.5" strokeWidth={1.75} />
    </span>
  );
}

/** Flex spacer that keeps the Development badge next to the visit arrows. */
export function DevModeSlot() {
  return (
    <div className="flex min-w-0 flex-1 items-center justify-end">
      <DevModeLabel />
    </div>
  );
}

export function TabVisitNav({
  canGoBack = false,
  canGoForward = false,
  onGoBack,
  onGoForward,
  onTogglePanel,
  panelActive = false,
  panelLabel = "Toggle Projects",
}: {
  canGoBack?: boolean;
  canGoForward?: boolean;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onTogglePanel?: () => void;
  panelActive?: boolean;
  panelLabel?: string;
}) {
  return (
    <div className="flex shrink-0 items-center">
      <IconButton
        label={`Back (${MOD}[)`}
        disabled={!canGoBack}
        onClick={onGoBack}
      >
        <ChevronLeft className="size-3.5" strokeWidth={1.75} />
      </IconButton>
      <IconButton
        label={`Forward (${MOD}])`}
        disabled={!canGoForward}
        onClick={onGoForward}
      >
        <ChevronRight className="size-3.5" strokeWidth={1.75} />
      </IconButton>
      {onTogglePanel ? (
        <IconButton
          label={panelLabel}
          active={panelActive}
          onClick={onTogglePanel}
        >
          <PanelLeft className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
    </div>
  );
}

/** A Mono's overview toggle and settings, beside its conversation. */
export function PulseAgentViewActions({
  name,
  overviewOpen,
  onToggleOverview,
  onOpenSettings,
  className = "",
}: {
  name: string;
  overviewOpen: boolean;
  onToggleOverview?: () => void;
  onOpenSettings?: () => void;
  className?: string;
}) {
  return (
    <div className={`flex items-center gap-1 ${className}`}>
      {onToggleOverview ? (
        <button
          type="button"
          aria-pressed={overviewOpen}
          title={overviewOpen ? "Hide overview" : "Show overview"}
          data-tauri-drag-region="false"
          onClick={onToggleOverview}
          className={`flex h-6 items-center gap-1.5 rounded-md px-2 text-[12px] ${
            overviewOpen
              ? "bg-content/10 text-content"
              : "bg-content/5 text-content/70 hover:bg-content/8 hover:text-content"
          }`}
        >
          <DashboardSquare className="size-3.5" strokeWidth={1.75} />
          Overview
        </button>
      ) : null}
      {onOpenSettings ? (
        <IconButton label={`${name} settings`} onClick={onOpenSettings}>
          <Settings className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
    </div>
  );
}

/** Back + rail toggle for overlay surfaces when the project rail is closed. */
export function OverlayNav({
  onBack,
  onToggleSidebar,
}: {
  onBack?: () => void;
  onToggleSidebar?: () => void;
}) {
  if (!onBack && !onToggleSidebar) return null;
  return (
    <div className="flex shrink-0 items-center px-1.5">
      {onBack ? (
        <IconButton label={`Back (${MOD}[)`} onClick={onBack}>
          <ChevronLeft className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
      {onToggleSidebar ? (
        <IconButton
          label={`Toggle Sidebar (${MOD}B)`}
          onClick={onToggleSidebar}
        >
          <PanelLeft className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
    </div>
  );
}

function TitleBarComponent({
  tabs,
  activeId,
  cwd,
  pulseAgent,
  content,
  onTogglePulseAgentOverview,
  pulseAgentOverviewOpen = false,
  onOpenPulseAgentSettings,
  hideWindowControls = false,
  projectRailOpen = true,
  sessionSidebarOpen = true,
  compactRail = false,
  inset = false,
  rightPanelOpen = false,
  onToggleRightPanel,
  rightPanelDot = false,
  rightPanelUnavailable = false,
  canGoBack = false,
  canGoForward = false,
  onGoBack,
  onGoForward,
  onToggleSidebar,
  onToggleSessionSidebar,
  onSelect,
  onNewTerminal,
  onOpenPreview,
  onNewSession,
  onOpenSettings,
  onOpenInbox,
  onOpenNotes,
  onClose,
  onCloseMany,
  onCloseAll,
  onArchiveTab,
  onDeleteTab,
  onReorder,
  onPlaceOnPane,
  onPinFile,
  recents = [],
  onSelectProject,
  attentionCount = 0,
  attentionHasUrgent = false,
  onOpenAttentionQueue,
}: Props) {
  const trafficLightsVisible = useTrafficLightsVisible();
  const tabIds = tabs.map((tab) => tab.id);
  const { displayed, tabNodeRef, finishMotion } = useTabCloseMotion(tabs);
  const tabStripRef = useRef<HTMLDivElement | null>(null);
  const paneDropArmed = useRef(false);
  const appTabIds = useRef(new Set<string>());
  appTabIds.current = new Set(
    tabs.filter((tab) => tab.appView || tab.pulseAgent).map((tab) => tab.id),
  );
  const externalTabDrop = useMemo<
    ReorderExternalDrop<string> | undefined
  >(() => {
    // A sideways drag sags, so only a deliberate pull below the tab bar
    // targets a pane. Once armed it stays armed until the pointer is back
    // over the tabs.
    const pulledBelowTabs = (event: PointerEvent) => {
      const bottom = tabStripRef.current?.getBoundingClientRect().bottom ?? 0;
      if (event.clientY <= bottom) paneDropArmed.current = false;
      else if (event.clientY >= bottom + PANE_DROP_PULL)
        paneDropArmed.current = true;
      return paneDropArmed.current;
    };
    return onPlaceOnPane
      ? {
          onMove: (tabId, event) => {
            if (appTabIds.current.has(tabId)) return false;
            if (tabId === activeId || !pulledBelowTabs(event)) {
              setExternalPaneDrop(null);
              return false;
            }
            const over = paneDropFromPoint(event.clientX, event.clientY);
            setExternalPaneDrop({
              fromId: tabId,
              overId: over?.id ?? null,
              edge: over?.edge ?? "left",
            });
            return over != null;
          },
          onDrop: (tabId, event) => {
            if (appTabIds.current.has(tabId)) return false;
            if (tabId === activeId || !pulledBelowTabs(event)) return false;
            const over = paneDropFromPoint(event.clientX, event.clientY);
            if (!over) return false;
            onPlaceOnPane(tabId, over.id, over.edge);
            return true;
          },
          onEnd: () => {
            paneDropArmed.current = false;
            setExternalPaneDrop(null);
          },
        }
      : undefined;
  }, [activeId, onPlaceOnPane]);
  const sortable = useAnimatedReorder(tabIds, onReorder, "x", externalTabDrop);
  const paneToTabDrop = useExternalTitleTabDrop();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const setTabStripRef = useCallback(
    (el: HTMLDivElement | null) => {
      tabStripRef.current = el;
      lockOverscroll(el);
    },
    [lockOverscroll],
  );
  const [tabOverflow, setTabOverflow] = useState({ left: false, right: false });
  const [tabMenu, setTabMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);
  const syncTabOverflow = useCallback(() => {
    const el = tabStripRef.current;
    const next = el
      ? tabStripOverflow(el.scrollLeft, el.clientWidth, el.scrollWidth)
      : { left: false, right: false };
    setTabOverflow((prev) =>
      prev.left === next.left && prev.right === next.right ? prev : next,
    );
  }, []);
  const scrollTabsBy = useCallback((direction: -1 | 1) => {
    const el = tabStripRef.current;
    if (!el) return;
    const amount = Math.max(el.clientWidth * 0.6, 112);
    el.scrollBy({ left: direction * amount, behavior: "smooth" });
  }, []);
  const activeTabRef = useRef<HTMLDivElement | null>(null);
  const canDrag = tabs.length > 1;

  useEffect(() => {
    if (sortable.draggingId) return;
    activeTabRef.current?.scrollIntoView({
      inline: "nearest",
      block: "nearest",
    });
  }, [activeId, sortable.draggingId]);

  useLayoutEffect(() => {
    const el = tabStripRef.current;
    if (!el) return;
    syncTabOverflow();
    el.addEventListener("scroll", syncTabOverflow, { passive: true });
    const ro = new ResizeObserver(syncTabOverflow);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", syncTabOverflow);
      ro.disconnect();
    };
  }, [syncTabOverflow]);

  useLayoutEffect(() => {
    syncTabOverflow();
  }, [activeId, syncTabOverflow, tabs]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeId),
    [activeId, tabs],
  );
  const systemTitle = useMemo(() => {
    const activeName = activeTab
      ? activeTab.appView
        ? APP_VIEW_LABELS[activeTab.appView]
        : activeTab.pulseAgent
          ? activeTab.title
          : activeTab.files[0]
            ? basename(activeTab.files[0])
            : activeTab.project
      : "";
    const project = cwd ? basename(cwd) : "";
    if (activeName && project && activeName !== project) {
      return `${activeName} — ${project} — PulseCode`;
    }
    if (project) {
      return `${project} — PulseCode`;
    }
    return "PulseCode";
  }, [activeTab, cwd]);

  useEffect(() => {
    document.title = systemTitle;
    try {
      void getCurrentWindow().setTitle(systemTitle);
    } catch {}
  }, [systemTitle]);

  const contextTab = tabMenu
    ? tabs.find((tab) => tab.id === tabMenu.tabId)
    : undefined;
  const contextCloseIds = contextTab
    ? {
        others: titleTabContextCloseIds(tabs, contextTab.id, "others"),
        right: titleTabContextCloseIds(tabs, contextTab.id, "right"),
        left: titleTabContextCloseIds(tabs, contextTab.id, "left"),
      }
    : null;
  const contextMenuItems: ExplorerMenuItem[] = contextTab
    ? [
        {
          kind: "item",
          id: "close",
          label: "Close Tab",
          shortcut: `${MOD}W`,
          disabled: !titleTabClosable(contextTab, tabs.length),
        },
        { kind: "sep" },
        {
          kind: "item",
          id: "others",
          label: "Close Other Tabs",
          disabled: contextCloseIds?.others.length === 0,
        },
        {
          kind: "item",
          id: "right",
          label: "Close Tabs to the Right",
          disabled: contextCloseIds?.right.length === 0,
        },
        {
          kind: "item",
          id: "left",
          label: "Close Tabs to the Left",
          disabled: contextCloseIds?.left.length === 0,
        },
        ...(onCloseAll
          ? [
              {
                kind: "item" as const,
                id: "all",
                label: "Close All Tabs",
                shortcut: `${MOD}${SHIFT}W`,
                disabled: !titleTabsCanCloseAll(tabs),
              },
            ]
          : []),
        ...(contextTab.sessionCount > 0 && (onArchiveTab || onDeleteTab)
          ? [
              { kind: "sep" as const },
              ...(onArchiveTab
                ? [
                    {
                      kind: "item" as const,
                      id: "archive",
                      label: "Archive",
                      description:
                        contextTab.sessionCount > 1
                          ? `All ${contextTab.sessionCount} conversations in this tab`
                          : undefined,
                    },
                  ]
                : []),
              ...(onDeleteTab
                ? [
                    {
                      kind: "item" as const,
                      id: "delete",
                      label: "Delete",
                      description:
                        contextTab.sessionCount > 1
                          ? `Permanently delete all ${contextTab.sessionCount} conversations in this tab`
                          : undefined,
                      danger: true,
                    },
                  ]
                : []),
            ]
          : []),
      ]
    : [];

  const onPickTabMenu = (id: string) => {
    if (!contextTab || !contextCloseIds) return;
    setTabMenu(null);
    if (id === "close") {
      onClose(contextTab.id);
      return;
    }
    if (id === "archive") {
      onArchiveTab?.(contextTab.id);
      return;
    }
    if (id === "delete") {
      onDeleteTab?.(contextTab.id);
      return;
    }
    if (id === "all") {
      onCloseAll?.(tabIds);
      return;
    }
    if (id === "others" || id === "right" || id === "left") {
      onCloseMany(contextCloseIds[id], contextTab.id);
    }
  };

  const railClosed = !projectRailOpen;
  const showCurrentProject = looksLikeProject(cwd);
  // Until a project is picked, the rail and the sidebar hide, so nothing
  // project-scoped is actionable and the window controls need room.
  const projectless = !showCurrentProject;
  // An open project is labeled in the sidebar, above Sessions / Explorer /
  // Changes. Without a project that sidebar is gone, so the picker stays here.
  // The inset sidebar's header menu switches projects.
  const showProjectButton =
    !inset && railClosed && Boolean(onSelectProject) && !showCurrentProject;
  const showTrailingActions =
    !inset &&
    !pulseAgent &&
    projectless &&
    railClosed &&
    Boolean(onOpenInbox || onOpenNotes || onOpenSettings);
  const showRightPanelToggle = inset && Boolean(onToggleRightPanel);
  // A Mono's own overview holds its changes; app views have none beside them.
  const rightPanelOff = !!pulseAgent || rightPanelUnavailable;
  const changesDot = rightPanelDot && !rightPanelOff;
  const showAttentionPill =
    Boolean(onOpenAttentionQueue) && attentionCount > 0;
  const updater = useUpdaterSnapshot();
  const hasPendingUpdate =
    updater.phase === "available" ||
    updater.phase === "downloading" ||
    updater.phase === "ready";
  const updateLabel =
    updater.phase === "downloading"
      ? `Downloading PulseCode ${updater.availableVersion ?? "update"}...`
      : updater.phase === "ready"
        ? `PulseCode ${updater.availableVersion ?? "update"} ready — Click to install`
        : `PulseCode ${updater.availableVersion ?? "update"} available — Click to view`;

  const trailingControls =
    hasPendingUpdate ||
    showAttentionPill ||
    Boolean(onOpenPreview) ||
    showTrailingActions ||
    showRightPanelToggle ||
    (pulseAgent && (onTogglePulseAgentOverview || onOpenPulseAgentSettings)) ||
    (!IS_MAC && !hideWindowControls) ? (
      <div className="flex h-full shrink-0 items-stretch">
        {onOpenPreview ? (
          <div className="flex items-center px-1">
            <IconButton label="Open App Preview" onClick={onOpenPreview}>
              <Globe className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          </div>
        ) : null}
        {showAttentionPill && onOpenAttentionQueue ? (
          <div className="flex items-center px-1.5">
            <AttentionQueueButton
              count={attentionCount}
              hasUrgent={attentionHasUrgent}
              onClick={onOpenAttentionQueue}
            />
          </div>
        ) : null}
        {showRightPanelToggle ? (
          // Clear of the window's right edge, like the traffic lights' inset
          // on the left.
          <div className="flex items-center pl-1.5 pr-3">
            <IconButton
              label={
                changesDot
                  ? `Toggle right sidebar (${MOD}${SHIFT}B, uncommitted changes)`
                  : `Toggle right sidebar (${MOD}${SHIFT}B)`
              }
              active={rightPanelOpen && !rightPanelOff}
              disabled={rightPanelOff}
              onClick={onToggleRightPanel}
            >
              <span className="relative grid">
                <GitBranch
                  className={`size-3.5 ${changesDot ? "overview-tab-icon-with-dot" : ""}`}
                  strokeWidth={1.75}
                />
                {changesDot ? (
                  <span
                    aria-hidden
                    className="absolute -top-[2px] -right-[2px] size-1.5 rounded-full bg-accent"
                  />
                ) : null}
              </span>
            </IconButton>
          </div>
        ) : null}
        {pulseAgent && (onTogglePulseAgentOverview || onOpenPulseAgentSettings) ? (
          <PulseAgentViewActions
            name={pulseAgent.look.name}
            overviewOpen={pulseAgentOverviewOpen}
            onToggleOverview={onTogglePulseAgentOverview}
            onOpenSettings={onOpenPulseAgentSettings}
            className="px-3"
          />
        ) : null}
        {hasPendingUpdate ? (
          <div className="flex items-center px-1">
            <IconButton label={updateLabel} onClick={requestOpenUpdateDialog}>
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
                className={`size-3.5 text-sky-400 ${updater.phase === "downloading" ? "animate-pulse" : ""}`}
                aria-hidden="true"
              >
                <path d="M8 2.5v7.5" />
                <path d="M4.75 7.25 8 10.5l3.25-3.25" />
                <path d="M3 13.25h10" />
              </svg>
            </IconButton>
          </div>
        ) : null}
        {showTrailingActions ? (
          <div className="flex items-center gap-0.5 px-2">
            {projectless && railClosed && onOpenInbox ? (
              <IconButton label="Inbox" onClick={onOpenInbox}>
                <Inbox className="size-3.5" strokeWidth={1.75} />
              </IconButton>
            ) : null}
            {projectless && railClosed && onOpenNotes ? (
              <IconButton label="Notes" onClick={onOpenNotes}>
                <StickyNote className="size-3.5" strokeWidth={1.75} />
              </IconButton>
            ) : null}
            {!projectRailOpen && !showCurrentProject && onOpenSettings ? (
              <IconButton label={`Settings (${MOD},)`} onClick={onOpenSettings}>
                <Settings className="size-3.5" strokeWidth={1.75} />
              </IconButton>
            ) : null}
          </div>
        ) : null}
        {!IS_MAC && !hideWindowControls ? <WindowControls /> : null}
      </div>
    ) : null;

  // "deep" drags from anywhere in the subtree. The bare attribute only drags
  // on a direct hit, which left every label and spacer dead. Tauri still
  // exempts buttons, links and inputs on its own.
  return (
    <header
      data-inset-title-bar={inset || undefined}
      className={`flex h-10 shrink-0 select-none items-stretch${
        inset ? "" : " border-b border-stroke"
      }${compactRail && !pulseAgent && !inset ? " body-glass" : ""}`}
      data-tauri-drag-region="deep"
    >
      {inset ? (
        <div
          data-inset-title-nav
          // As wide as the open rail, so the tabs start over the card.
          // Closed, the tab strip's own inset is gap enough after the arrows.
          className={`flex shrink-0 items-center${sessionSidebarOpen ? " pr-1.5" : ""}`}
          style={{ minWidth: "var(--inset-rail-width, 0px)" }}
        >
          <div
            // Center the toggle over the sidebar's project icon.
            className={`shrink-0 ${trafficLightsVisible ? "w-[78px]" : "w-2.5"}`}
          />
          {onToggleSessionSidebar ? (
            // Hovering the toggle peeks a collapsed sidebar out.
            <span data-sidebar-peek-trigger className="flex">
              <IconButton
                label={`Toggle Sidebar (${MOD}B)`}
                onClick={onToggleSessionSidebar}
              >
                <PanelLeft className="size-3.5" strokeWidth={1.75} />
              </IconButton>
            </span>
          ) : null}
          <DevModeIcon />
          {/* History sits at the rail's far edge and follows it as the
              sidebar resizes. */}
          <div className="flex-1" />
          <TabVisitNav
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            onGoBack={onGoBack}
            onGoForward={onGoForward}
          />
        </div>
      ) : compactRail ? (
        <div
          data-compact-title-nav
          // A full Mono's title bar starts beside the 48px compact rail.
          className={`flex shrink-0 items-center ${
            trafficLightsVisible ? (pulseAgent ? "pl-[22px]" : "pl-[70px]") : "pl-1.5"
          }`}
        >
          <TabVisitNav
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            onGoBack={onGoBack}
            onGoForward={onGoForward}
          />
        </div>
      ) : null}
      {/* Both the rail and the sidebar step aside without a project, so the
          title bar takes over the traffic lights and the rail toggle. */}
      {projectless && railClosed && !compactRail && !inset ? (
        <>
          {trafficLightsVisible ? <div className="w-[78px] shrink-0" /> : null}
          <div className="flex shrink-0 items-center px-1.5">
            <IconButton
              label={`Toggle Sidebar (${MOD}B)`}
              onClick={onToggleSidebar}
            >
              <PanelLeft className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          </div>
        </>
      ) : null}
      {!inset &&
      !sessionSidebarOpen &&
      !projectless &&
      onToggleSessionSidebar ? (
        <div className="flex shrink-0 items-center px-1.5">
          {trafficLightsVisible && railClosed && !compactRail && !inset ? (
            <div className="w-[70px] shrink-0" />
          ) : null}
          <IconButton
            label={`Toggle Session Sidebar (${MOD}${SHIFT}B)`}
            onClick={onToggleSessionSidebar}
          >
            <DashboardSquare className="size-3.5" strokeWidth={1.75} />
          </IconButton>
        </div>
      ) : null}
      {showProjectButton && onSelectProject ? (
        <CwdPicker
          cwd={cwd}
          recents={recents}
          placement="below"
          onCwdChange={onSelectProject}
          onNewTerminal={onNewTerminal}
          buttonClassName="flex h-full min-w-0 max-w-64 shrink items-center gap-2 px-6 text-left text-sm font-medium leading-tight"
        >
          <span className="min-w-0 truncate text-content/50">No project</span>
        </CwdPicker>
      ) : null}

      <div
        className={`flex min-w-0 flex-1 items-stretch${
          showProjectButton && !inset ? " border-l border-stroke" : ""
        }`}
      >
        {content ? (
          content
        ) : pulseAgent && !inset ? (
          <PulseAgentTitle look={pulseAgent.look} state={pulseAgent.state} />
        ) : (
          <div
            className="relative h-full min-w-0 flex-1 overflow-hidden"
            onWheel={(event) => {
              const el = tabStripRef.current;
              if (!el || el.scrollWidth <= el.clientWidth) return;
              if (event.deltaX === 0 && event.deltaY !== 0) {
                el.scrollLeft += event.deltaY;
              }
            }}
          >
            {tabOverflow.left ? (
              <TabStripChevron side="left" onClick={() => scrollTabsBy(-1)} />
            ) : null}
            {tabOverflow.right ? (
              <TabStripChevron side="right" onClick={() => scrollTabsBy(1)} />
            ) : null}
            <div
              ref={setTabStripRef}
              data-title-tab-strip
              className="scrollbar-none flex h-full min-w-0 cursor-default items-center gap-0.5 overflow-x-auto overflow-y-hidden overscroll-none pl-1.5 pr-2.5"
            >
              {displayed.map((entry) => {
                const tab = entry.item;
                const shell = (
                  <div
                    ref={entry.closing ? undefined : tabNodeRef(tab.id)}
                    className={
                      entry.closing || entry.opening
                        ? "relative flex h-full w-full min-w-0 overflow-hidden items-center"
                        : "relative flex h-full w-56 min-w-28 shrink cursor-default items-center"
                    }
                    data-title-tab-id={entry.closing ? undefined : tab.id}
                    data-tab-slot-id={entry.closing ? undefined : tab.id}
                    data-tauri-drag-region="false"
                  >
                    {!entry.closing && paneToTabDrop?.targetTabId === tab.id ? (
                      <span
                        data-pane-tab-drop-hint
                        className={`pointer-events-none absolute inset-y-1 z-50 w-0.5 rounded-full bg-accent shadow-[0_0_8px_var(--color-accent)] ${
                          paneToTabDrop.position === "before"
                            ? "left-0"
                            : "right-0"
                        }`}
                      />
                    ) : null}
                    <TitleTabItem
                      tab={tab}
                      active={!entry.closing && tab.id === activeId}
                      closable={
                        !entry.closing && titleTabClosable(tab, tabs.length)
                      }
                      canDrag={!entry.closing && canDrag}
                      sortable={sortable}
                      onSelect={onSelect}
                      onClose={onClose}
                      onPinFile={onPinFile}
                      onContextMenu={(tabId, event) =>
                        setTabMenu({
                          tabId,
                          x: event.clientX,
                          y: event.clientY,
                        })
                      }
                      itemRef={
                        !entry.closing && tab.id === activeId
                          ? (el) => {
                              activeTabRef.current = el;
                            }
                          : undefined
                      }
                    />
                  </div>
                );
                if (entry.closing || entry.opening) {
                  return (
                    <TabWidthMotion
                      key={tab.id}
                      phase={entry.closing ? "closing" : "opening"}
                      width={entry.width}
                      onFinish={() => finishMotion(tab.id)}
                    >
                      {shell}
                    </TabWidthMotion>
                  );
                }
                return (
                  <div key={tab.id} className="contents">
                    {shell}
                  </div>
                );
              })}
              {onNewSession ? (
                // Sized and plated like an inactive tab beside it.
                <button
                  type="button"
                  title={`New session (${MOD}T)`}
                  aria-label={`New session (${MOD}T)`}
                  data-tauri-drag-region="false"
                  onClick={onNewSession}
                  className="ml-0.5 grid size-7.5 shrink-0 cursor-default place-items-center rounded-md bg-content/4 text-content/50 opacity-65 hover:bg-content/7 hover:text-content hover:opacity-100 focus-visible:opacity-100"
                >
                  <Plus className="size-3.5" strokeWidth={1.75} />
                </button>
              ) : null}
            </div>
          </div>
        )}

        {!IS_MAC && !IS_WIN && !content ? (
          <div className="flex min-w-0 flex-1 items-center justify-center px-4">
            <span className="pointer-events-none truncate text-[11.5px] font-medium text-content/40 select-none">
              {systemTitle}
            </span>
          </div>
        ) : null}
        {trailingControls}
      </div>
      {tabMenu && contextTab ? (
        <ExplorerMenu
          x={tabMenu.x}
          y={tabMenu.y}
          width={244}
          items={contextMenuItems}
          ariaLabel={`Tab actions for ${tabCopy(contextTab).headline}`}
          onPick={onPickTabMenu}
          onClose={() => setTabMenu(null)}
        />
      ) : null}
    </header>
  );
}

export const TitleBar = memo(TitleBarComponent);

/** In a Mono's view the title bar names it and shows its status. */
function PulseAgentTitle({ look, state }: { look: PulseAgentLook; state: PulseAgentState }) {
  return (
    <div
      data-pulse-title
      className="flex min-w-0 flex-1 items-center gap-2 px-4"
    >
      <PixelMascot
        name={look.mascot}
        color={look.color}
        status={state.status}
        still={state.status === "idle"}
        className="size-4 shrink-0"
      />
      <span className="min-w-0 truncate text-[13px] font-medium text-content">
        {look.name}
      </span>
      <span
        data-pulse-status={state.status}
        className={`shrink-0 text-[12px] ${
          state.status === "needs-you" ? "text-accent" : "text-content/45"
        }`}
      >
        {PULSE_AGENT_STATUS_LABEL[state.status]}
      </span>
    </div>
  );
}
