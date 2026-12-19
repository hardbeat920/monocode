import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  ImagePlus,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  Trash2,
} from "../../shared/ui/icons";
import { Popover, type PopoverAnchor } from "../../shared/ui/Popover";
import { Shimmer } from "../../shared/ui/Shimmer";
import { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import { MonoRailMascot } from "../../features/monos/ui/MonoRailMascot";
import { MonoIntroCard } from "../../features/monos/ui/MonoIntro";
import { RailAction } from "./RailAction";
import { saveMonosEnabled } from "../../features/settings/model/settings";
import { ProjectBackgroundDialog } from "../../features/projects/ui/ProjectBackgroundDialog";
import { monoBackgroundKey } from "../../features/monos/model/monoBackground";
import {
  ColorPicker,
  MascotPicker,
} from "../../features/monos/ui/monoPanelParts";
import {
  defaultMonoName,
  findMono,
  listMonos,
  MONO_STATUS_LABEL,
  monoOthersCollapsedSnapshot,
  nextMonoLook,
  monoLook,
  monoProjectsPhrase,
  monosSnapshot,
  monoWorksOn,
  partitionMonos,
  reorderMonos,
  saveMonoMascot,
  saveMonoName,
  saveMonoOthersCollapsed,
  setMonoPinned,
  subscribeMonoOthersCollapsed,
  subscribeMonos,
  updateMono,
  type Mono,
  type MonoState,
} from "../../features/monos/model/mono";

export type MonoRailProps = {
  /** The Mono open in the main area, if any. */
  activeId?: string;
  /** What each Mono is doing, by Mono id; missing reads as idle. */
  states: ReadonlyMap<string, MonoState>;
  /** Replies each Mono has that the user has not looked at yet, by Mono id. */
  unseenCounts?: ReadonlyMap<string, number>;
  onOpen: (monoId: string) => void;
  /** Creates a Mono, given these projects to start with. */
  onCreate: (projects?: readonly string[]) => void;
  onDelete: (monoId: string) => void;
};

const IDLE: MonoState = { status: "idle" };

/** A Mono's unread count as its badge shows it. */
export function unreadBadge(count: number): string {
  return count > 99 ? "99+" : String(count);
}

export function unreadLabel(count: number): string {
  return count === 1 ? "1 new reply" : `${count} new replies`;
}

export function summarizeCollapsedMonos(
  monos: readonly Pick<Mono, "id" | "color">[],
  activeId: string | undefined,
  states: ReadonlyMap<string, MonoState>,
  unseenCounts?: ReadonlyMap<string, number>,
): {
  working: number;
  workingColor?: string;
  needsYou: number;
  unread: number;
  anyActive: boolean;
} {
  let working = 0;
  let workingColor: string | undefined;
  let needsYou = 0;
  let unread = 0;
  let anyActive = false;
  for (const mono of monos) {
    const selected = mono.id === activeId;
    if (selected) anyActive = true;
    const status = states.get(mono.id)?.status ?? "idle";
    if (status === "working") {
      working += 1;
      workingColor ??= mono.color;
    } else if (status === "needs-you") {
      needsYou += 1;
    }
    if (!selected) unread += unseenCounts?.get(mono.id) ?? 0;
  }
  return { working, workingColor, needsYou, unread, anyActive };
}

export function othersToggleLabel(
  count: number,
  collapsed: boolean,
  summary: { working: number; needsYou: number; unread: number },
): string {
  const parts = [`Others, ${count} ${count === 1 ? "mono" : "monos"}`];
  if (collapsed) {
    if (summary.working) parts.push(`${summary.working} working`);
    if (summary.needsYou) parts.push(`${summary.needsYou} needs you`);
    if (summary.unread) parts.push(unreadLabel(summary.unread));
  }
  return parts.join(", ");
}

export function monoHeaderSecondaryLabel(
  pinnedCount: number,
  othersCount: number,
  collapsed: boolean,
): string | undefined {
  if (othersCount === 0) return undefined;
  if (collapsed) {
    return `${othersCount} hidden`;
  }
  return pinnedCount > 0 ? `${pinnedCount} pinned` : undefined;
}

export function monoHeaderToggleLabel(
  pinnedCount: number,
  othersCount: number,
  collapsed: boolean,
  summary: { working: number; needsYou: number; unread: number },
): string {
  const total = pinnedCount + othersCount;
  const parts = [`Monos, ${total} ${total === 1 ? "mono" : "monos"}`];
  if (collapsed) {
    parts.push(`${othersCount} hidden`);
    if (summary.working) parts.push(`${summary.working} working`);
    if (summary.needsYou) parts.push(`${summary.needsYou} needs you`);
    if (summary.unread) parts.push(unreadLabel(summary.unread));
  } else if (pinnedCount > 0) {
    parts.push(`${pinnedCount} pinned`);
  }
  return parts.join(", ");
}

/**
 * The user's Monos, above the projects. Each opens like a project does, but
 * into its conversation; none belongs to a project, so they get a section of
 * their own and the shaded mascot rather than a project's flat one.
 */
export function MonoRailSection({
  activeId,
  states,
  unseenCounts,
  onOpen,
  onCreate,
  onDelete,
  project,
}: MonoRailProps & {
  /**
   * Lists only the Monos working on this project, as the inset sidebar does;
   * a Mono on several projects shows in each of them.
   */
  project?: string;
}) {
  const snapshot = useSyncExternalStore(subscribeMonos, monosSnapshot);
  const othersCollapsed = useSyncExternalStore(
    subscribeMonoOthersCollapsed,
    monoOthersCollapsedSnapshot,
  );
  const monos = useMemo(
    () => listMonos().filter((mono) => !project || monoWorksOn(mono, project)),
    [snapshot, project],
  );
  const { pinned, others } = useMemo(() => partitionMonos(monos), [monos]);
  const pinnedSortable = useAnimatedReorder(
    pinned.map((mono) => mono.id),
    reorderMonos,
    "y",
  );
  const othersSortable = useAnimatedReorder(
    others.map((mono) => mono.id),
    reorderMonos,
    "y",
  );
  const [menu, setMenu] = useState<{ id: string; anchor: PopoverAnchor }>();
  const [background, setBackground] = useState<string>();
  const backgroundMono = background ? findMono(background) : undefined;

  // With no Mono yet, the card stands in for the rail's section. A project
  // with none of its own offers one under the label instead.
  if (monos.length === 0 && !project)
    return (
      <div className="mb-2 shrink-0" data-mono-rail>
        <MonoIntroCard
          look={nextMonoLook(monos)}
          onCreate={() => onCreate()}
          onHide={() => saveMonosEnabled(false)}
        />
      </div>
    );

  const othersSummary = summarizeCollapsedMonos(
    others,
    activeId,
    states,
    unseenCounts,
  );
  const othersHasAttention =
    othersCollapsed &&
    (othersSummary.working > 0 ||
      othersSummary.needsYou > 0 ||
      othersSummary.unread > 0);

  const renderMonoRow = (
    mono: Mono,
    sortable: ReturnType<typeof useAnimatedReorder>,
  ) => {
    const look = monoLook(mono);
    const state = states.get(mono.id) ?? IDLE;
    const selected = mono.id === activeId;
    const unseen = selected ? 0 : (unseenCounts?.get(mono.id) ?? 0);
    const projects = look.projects.length
      ? monoProjectsPhrase(look.projects)
      : "No projects yet";
    const status =
      state.status === "idle"
        ? undefined
        : (state.activity ?? MONO_STATUS_LABEL[state.status]);
    const isPinned = Boolean(mono.pinned);
    return (
      <div
        key={mono.id}
        ref={(el) => sortable.setItemRef(mono.id, el)}
        data-mono-row={mono.id}
        data-mono-pinned={isPinned ? "true" : undefined}
        data-selected={selected || undefined}
        data-mono-status={state.status}
        className={`reorder-item project-reorder-item group relative flex h-8 cursor-default touch-none items-stretch rounded-md px-2 ${
          selected ? "bg-selection-strong text-content" : "opacity-65"
        }`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          if ((event.target as HTMLElement | null)?.closest("[data-no-drag]"))
            return;
          sortable.onItemPointerDown(mono.id, event);
        }}
        onClick={(event) => {
          if ((event.target as HTMLElement | null)?.closest("[data-no-drag]"))
            return;
          if (sortable.consumeClick()) return;
          onOpen(mono.id);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({
            id: mono.id,
            anchor: { x: event.clientX, y: event.clientY },
          });
        }}
      >
        <button
          type="button"
          title={[look.name, projects, status].filter(Boolean).join("\n")}
          aria-label={[
            look.name,
            status ?? "idle",
            unseen ? unreadLabel(unseen) : undefined,
            projects,
          ]
            .filter(Boolean)
            .join(", ")}
          aria-current={selected ? "true" : undefined}
          className="flex min-w-0 flex-1 cursor-default items-center gap-2 text-left transition-[padding] duration-150 motion-reduce:transition-none group-hover:pr-6 group-has-[button:focus-visible]:pr-6"
        >
          <span className="group-hover:invisible group-has-[button:focus-visible]:invisible">
            <MonoRailMascot
              name={look.mascot}
              color={look.color}
              status={state.status}
            />
          </span>
          {state.status === "working" ? (
            <Shimmer
              as="span"
              duration={1.4}
              className="min-w-0 flex-1 truncate text-sm font-medium leading-tight"
            >
              {look.name}
            </Shimmer>
          ) : (
            <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight">
              {look.name}
            </span>
          )}
          {unseen ? (
            <span
              aria-hidden
              data-mono-unread={unseen}
              className="grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-accent px-1 text-[10px] font-medium tabular-nums leading-none text-white group-hover:hidden group-has-[button:focus-visible]:hidden"
            >
              {unreadBadge(unseen)}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          data-no-drag
          data-mono-pin={mono.id}
          title={isPinned ? "Unpin mono" : "Pin mono"}
          aria-label={
            isPinned ? `Unpin ${look.name}` : `Pin ${look.name}`
          }
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setMonoPinned(mono.id, !isPinned);
          }}
          className="absolute left-2 top-1/2 hidden size-4 -translate-y-1/2 place-items-center rounded text-content/55 hover:text-content group-hover:grid group-has-[button:focus-visible]:grid"
        >
          {isPinned ? (
            <PinOff className="size-3.5" strokeWidth={1.75} />
          ) : (
            <Pin className="size-3.5" strokeWidth={1.75} />
          )}
        </button>
        <button
          type="button"
          data-no-drag
          title="Mono options"
          aria-label={`${look.name} options`}
          aria-haspopup="menu"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setMenu({ id: mono.id, anchor: event.currentTarget });
          }}
          className="absolute right-1 top-1/2 hidden size-6 -translate-y-1/2 place-items-center rounded-md text-content/55 hover:bg-content/8 hover:text-content group-hover:grid group-has-[button:focus-visible]:grid"
        >
          <MoreHorizontal className="size-4" strokeWidth={1.75} />
        </button>
      </div>
    );
  };

  const secondaryLabel = monoHeaderSecondaryLabel(
    pinned.length,
    others.length,
    othersCollapsed,
  );

  return (
    <div
      className={`shrink-0 ${project ? "px-2 pb-3" : "mb-2"}`}
      data-mono-rail
      data-mono-project={project}
    >
      <div
        className={
          // The inset sidebar's section labels.
          project
            ? "flex h-7 items-center gap-0.5 px-2 text-[12px] font-medium text-content/50"
            : "flex items-center gap-0.5 px-3 pb-1.5 pt-1"
        }
      >
        {others.length > 0 ? (
          <button
            type="button"
            data-mono-others-toggle
            aria-expanded={!othersCollapsed}
            aria-label={monoHeaderToggleLabel(
              pinned.length,
              others.length,
              othersCollapsed,
              othersSummary,
            )}
            title={
              othersCollapsed
                ? `Show ${others.length} hidden ${others.length === 1 ? "mono" : "monos"}`
                : `Hide ${others.length} unpinned ${others.length === 1 ? "mono" : "monos"}`
            }
            onClick={() => saveMonoOthersCollapsed(!othersCollapsed)}
            className={`flex min-w-0 flex-1 items-center gap-1 rounded-md text-left hover:bg-content/8 ${
              project ? "-ml-1 h-[22px] pl-1" : "h-5 pl-1"
            } ${othersCollapsed && othersSummary.anyActive ? "bg-content/8" : ""}`}
          >
            <span className="flex min-w-0 flex-1 items-center gap-[5px]">
              <span
                className={`shrink-0 ${
                  project ? "text-[12px] font-medium" : "text-xs leading-5"
                } ${othersHasAttention ? "text-content/80" : "text-content/50"}`}
              >
                Monos
              </span>
              <span
                data-mono-rail-count
                className="shrink-0 text-[11px] tabular-nums text-content/35"
              >
                {monos.length}
              </span>
              {secondaryLabel ? (
                <span
                  data-mono-rail-secondary
                  className="min-w-0 truncate text-[11px] tabular-nums text-content/30"
                >
                  · {secondaryLabel}
                </span>
              ) : null}
            </span>
            {othersCollapsed &&
            (othersSummary.working > 0 ||
              othersSummary.needsYou > 0 ||
              othersSummary.unread > 0) ? (
              <span className="flex shrink-0 items-center gap-1">
                {othersSummary.working > 0 ? (
                  <span
                    aria-hidden
                    data-mono-others-working={othersSummary.working}
                    className="size-1.5 rounded-full motion-safe:animate-pulse"
                    style={{ backgroundColor: othersSummary.workingColor }}
                  />
                ) : null}
                {othersSummary.needsYou > 0 ? (
                  <span
                    aria-hidden
                    data-mono-others-needs-you={othersSummary.needsYou}
                    className="size-1.5 rounded-full bg-amber-500"
                  />
                ) : null}
                {othersSummary.unread > 0 ? (
                  <span
                    aria-hidden
                    data-mono-others-unread={othersSummary.unread}
                    className="grid h-[15px] min-w-[15px] place-items-center rounded-full bg-accent px-1 text-[10px] font-medium tabular-nums leading-none text-white"
                  >
                    {unreadBadge(othersSummary.unread)}
                  </span>
                ) : null}
              </span>
            ) : null}
            <span className="grid size-5 shrink-0 place-items-center text-content/50">
              {othersCollapsed ? (
                <ChevronRight className="size-3.5" strokeWidth={1.75} />
              ) : (
                <ChevronDown className="size-3.5" strokeWidth={1.75} />
              )}
            </span>
          </button>
        ) : (
          <span
            className={`flex min-w-0 flex-1 items-center gap-[5px]${
              project ? "" : " px-1"
            }`}
          >
            <span
              className={`shrink-0 truncate${
                project ? "" : " text-xs leading-5 text-content/50"
              }`}
            >
              Monos
            </span>
            {monos.length > 0 ? (
              <span
                data-mono-rail-count
                className="shrink-0 text-[11px] tabular-nums text-content/35"
              >
                {monos.length}
              </span>
            ) : null}
          </span>
        )}
        {monos.length ? (
          <button
            type="button"
            title="New mono"
            aria-label="New mono"
            onClick={() => onCreate(project ? [project] : undefined)}
            className={`grid size-5 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/8 hover:text-content${
              project ? " -mr-0.5" : ""
            }`}
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
      <div className={`flex flex-col gap-px${project ? "" : " px-2"}`}>
        {monos.length === 0 ? (
          <RailAction
            label="New mono"
            icon={Plus}
            onClick={() => onCreate(project ? [project] : undefined)}
          />
        ) : null}
        {pinned.map((mono) => renderMonoRow(mono, pinnedSortable))}
        {!othersCollapsed
          ? others.map((mono) => renderMonoRow(mono, othersSortable))
          : null}
      </div>
      {menu ? (
        <MonoMenu
          key={menu.id}
          monoId={menu.id}
          anchor={menu.anchor}
          onBackground={() => {
            setMenu(undefined);
            setBackground(menu.id);
          }}
          onDelete={() => {
            setMenu(undefined);
            onDelete(menu.id);
          }}
          onClose={() => setMenu(undefined)}
        />
      ) : null}
      {backgroundMono ? (
        <ProjectBackgroundDialog
          project={monoBackgroundKey(backgroundMono.id)}
          name={monoLook(backgroundMono).name}
          locked
          onClose={() => setBackground(undefined)}
        />
      ) : null}
    </div>
  );
}

/**
 * Right-click menu for a Mono, like a project's: its name, mascot and color
 * up top, edited in place, then the actions.
 */
function MonoMenu({
  monoId,
  anchor,
  onBackground,
  onDelete,
  onClose,
}: {
  monoId: string;
  anchor: PopoverAnchor;
  onBackground: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  useSyncExternalStore(subscribeMonos, monosSnapshot);
  const mono = findMono(monoId);
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(mono?.name ?? "");

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  if (!mono) return null;
  const look = monoLook(mono);
  const commitName = () => {
    const next = name.trim().slice(0, 40);
    if (next !== (findMono(monoId)?.name ?? "")) saveMonoName(monoId, next);
  };

  return (
    <Popover
      anchor={anchor}
      side="right"
      align="start"
      gap={0}
      width={280}
      constrainHeight={false}
      onDismiss={() => {
        commitName();
        onClose();
      }}
      role="menu"
      aria-label="Mono options"
      onContextMenu={(event) => event.preventDefault()}
      className="p-2"
    >
      <input
        ref={input}
        value={name}
        placeholder={defaultMonoName(mono.mascot)}
        maxLength={40}
        aria-label="Mono name"
        onChange={(event) => setName(event.target.value)}
        onBlur={commitName}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          commitName();
          onClose();
        }}
        className="mb-2 w-full rounded-lg border border-content/10 bg-content/5 px-2.5 py-1.5 text-[13px] text-content outline-none ring-accent/40 placeholder:text-content/45 focus:ring-1"
      />
      <div className="mb-2 flex flex-col gap-2">
        <MascotPicker
          current={look.mascot}
          color={look.color}
          onPick={(mascot) => saveMonoMascot(monoId, mascot)}
        />
        <ColorPicker
          inline
          current={look.color}
          onPick={(color) => updateMono(monoId, (mono) => ({ ...mono, color }))}
        />
      </div>
      <div role="separator" className="my-1 h-px bg-content/10" />
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          commitName();
          setMonoPinned(monoId, !mono.pinned);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-content/85 hover:bg-content/8"
      >
        {mono.pinned ? (
          <PinOff className="size-3.5 shrink-0" strokeWidth={1.75} />
        ) : (
          <Pin className="size-3.5 shrink-0" strokeWidth={1.75} />
        )}
        {mono.pinned ? "Unpin mono" : "Pin mono"}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          commitName();
          onBackground();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-content/85 hover:bg-content/8"
      >
        <ImagePlus className="size-3.5 shrink-0" strokeWidth={1.75} />
        Background image
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={onDelete}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-red-400 hover:bg-content/8"
      >
        <Trash2 className="size-3.5 shrink-0" strokeWidth={1.75} />
        Delete mono…
      </button>
    </Popover>
  );
}
