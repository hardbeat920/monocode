import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import { projectName } from "../../../shared/lib/paths";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  GitBranch,
  LoaderCircle,
  Play,
  RefreshCw,
  Search,
  StickyNote,
} from "../../../shared/ui/icons";
import type { Note } from "../../notes/notes";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  BOARD_COLUMNS,
  buildKanbanBoard,
  type BoardCard,
  type BoardColumnId,
  type BoardItemState,
  type BoardLiveSessionInfo,
} from "../model/kanbanBoard";
import type { InboxItem } from "../model/githubTasks";
import { InboxProviderMark } from "./InboxProviderMark";

type KanbanBoardViewProps = {
  inboxItems: readonly InboxItem[];
  notes: readonly Note[];
  boardStates: readonly BoardItemState[];
  liveSessions?: readonly BoardLiveSessionInfo[];
  relatedSummaries?: readonly SessionSummary[];
  scopeProject?: string;
  searchInput: string;
  onSearchChange: (next: string) => void;
  onMoveColumn: (
    card: BoardCard,
    column: BoardColumnId,
  ) => Promise<void> | void;
  onStartAgent: (
    card: BoardCard,
    options: { useWorktree: boolean },
  ) => Promise<void> | void;
  onOpenSession?: (sessionId: string) => void | Promise<void>;
  onInspectCard: (card: BoardCard) => void;
  onRefresh?: () => void;
  loading?: boolean;
  viewModeToggle: ReactNode;
};

function sessionStatusLabel(session: BoardLiveSessionInfo): {
  text: string;
  tone: string;
} {
  if ((session.pendingPermissionsCount ?? 0) > 0) {
    return {
      text: "Needs approval",
      tone: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    };
  }
  if ((session.pendingQuestionsCount ?? 0) > 0) {
    return {
      text: "Question",
      tone: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    };
  }
  if (session.turnStatus === "running") {
    return {
      text: "Running",
      tone: "bg-accent/15 text-accent border-accent/30",
    };
  }
  if (session.turnStatus === "error") {
    return {
      text: "Error",
      tone: "bg-red-500/15 text-red-400 border-red-500/30",
    };
  }
  return {
    text: "Idle",
    tone: "bg-content/10 text-content/70 border-stroke",
  };
}

export function KanbanBoardView({
  inboxItems,
  notes,
  boardStates,
  liveSessions = [],
  relatedSummaries = [],
  scopeProject,
  searchInput,
  onSearchChange,
  onMoveColumn,
  onStartAgent,
  onOpenSession,
  onInspectCard,
  onRefresh,
  loading = false,
  viewModeToggle,
}: KanbanBoardViewProps) {
  const [includeAllNotes, setIncludeAllNotes] = useState(false);
  const [useWorktree, setUseWorktree] = useState(true);
  const [startingKey, setStartingKey] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<BoardColumnId | null>(
    null,
  );

  const columns = useMemo(
    () =>
      buildKanbanBoard({
        inboxItems,
        notes,
        boardStates,
        liveSessions,
        relatedSummaries,
        includeAllNotes,
        scopeProject,
        query: searchInput,
      }),
    [
      inboxItems,
      notes,
      boardStates,
      liveSessions,
      relatedSummaries,
      includeAllNotes,
      scopeProject,
      searchInput,
    ],
  );

  const allCardsByKey = useMemo(() => {
    const map = new Map<string, BoardCard>();
    for (const col of BOARD_COLUMNS) {
      for (const card of columns[col.id]) {
        map.set(card.itemKey, card);
      }
    }
    return map;
  }, [columns]);

  const handleStart = async (card: BoardCard) => {
    if (startingKey) return;
    setStartingKey(card.itemKey);
    try {
      await onStartAgent(card, { useWorktree });
    } finally {
      setStartingKey((current) => (current === card.itemKey ? null : current));
    }
  };

  const handleDragStart = (
    event: DragEvent<HTMLElement>,
    card: BoardCard,
  ) => {
    event.dataTransfer.setData("text/plain", card.itemKey);
    event.dataTransfer.effectAllowed = "move";
  };

  const handleDrop = (
    event: DragEvent<HTMLElement>,
    targetColumn: BoardColumnId,
  ) => {
    event.preventDefault();
    setDragOverColumn(null);
    const key = event.dataTransfer.getData("text/plain");
    const card = allCardsByKey.get(key);
    if (card && card.column !== targetColumn) {
      void onMoveColumn(card, targetColumn);
    }
  };

  return (
    <div
      data-kanban-board
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-transparent text-content"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-stroke px-3">
        <div className="relative flex h-7 min-w-0 max-w-xs flex-1 items-center">
          <Search className="pointer-events-none absolute left-2 size-3 shrink-0 opacity-50" />
          <input
            value={searchInput}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Filter board"
            aria-label="Filter board"
            spellCheck={false}
            autoComplete="off"
            className="h-7 w-full rounded-md border border-stroke bg-transparent pl-7 pr-2 text-[12px] text-content outline-none placeholder:text-content/40 focus:border-content/30"
          />
        </div>

        <button
          type="button"
          onClick={() => setIncludeAllNotes((value) => !value)}
          aria-pressed={includeAllNotes}
          className={`flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors ${
            includeAllNotes
              ? "border-accent/40 bg-accent/15 text-content"
              : "border-stroke text-content/65 hover:bg-content/5 hover:text-content"
          }`}
          title="Include all notes, or only notes tagged #kanban / #todo / #task"
        >
          <StickyNote className="size-3 shrink-0" strokeWidth={1.75} />
          <span>{includeAllNotes ? "All notes" : "Tagged notes"}</span>
        </button>

        <button
          type="button"
          onClick={() => setUseWorktree((value) => !value)}
          aria-pressed={useWorktree}
          className={`flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors ${
            useWorktree
              ? "border-accent/40 bg-accent/15 text-content"
              : "border-stroke text-content/65 hover:bg-content/5 hover:text-content"
          }`}
          title="Create an isolated Git worktree (with setup hooks) when starting an agent"
        >
          <GitBranch className="size-3 shrink-0" strokeWidth={1.75} />
          <span>{useWorktree ? "New worktree" : "Project dir"}</span>
        </button>

        <span
          className="hidden rounded-md border border-stroke px-2 py-0.5 text-[10px] text-content/45 sm:inline-block"
          title="External issue trackers are never mutated when moving cards"
        >
          Trackers read-only
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          {onRefresh ? (
            <button
              type="button"
              aria-label="Refresh board"
              onClick={onRefresh}
              className="grid size-7 place-items-center rounded-md text-content/55 hover:bg-content/10 hover:text-content"
            >
              {loading ? (
                <LoaderCircle
                  className="size-3.5 animate-spin"
                  strokeWidth={1.75}
                />
              ) : (
                <RefreshCw className="size-3.5" strokeWidth={1.75} />
              )}
            </button>
          ) : null}
          {viewModeToggle}
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto p-3 md:grid-cols-2 xl:grid-cols-4">
        {BOARD_COLUMNS.map((col, colIndex) => {
          const cards = columns[col.id];
          const isDropTarget = dragOverColumn === col.id;
          return (
            <section
              key={col.id}
              aria-label={col.label}
              data-board-column={col.id}
              onDragOver={(event) => {
                event.preventDefault();
                if (dragOverColumn !== col.id) setDragOverColumn(col.id);
              }}
              onDragLeave={() => {
                if (dragOverColumn === col.id) setDragOverColumn(null);
              }}
              onDrop={(event) => handleDrop(event, col.id)}
              className={`flex min-h-[220px] flex-col rounded-xl border bg-content/[0.02] transition-colors ${
                isDropTarget
                  ? "border-accent/60 bg-accent/[0.04]"
                  : "border-stroke"
              }`}
            >
              <header className="flex items-center justify-between border-b border-stroke px-3 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate text-[12px] font-medium text-content">
                      {col.label}
                    </h3>
                    <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] tabular-nums text-content/65">
                      {cards.length}
                    </span>
                  </div>
                </div>
              </header>

              <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
                {cards.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-stroke/60 p-4 text-center text-[11px] text-content/40">
                    {col.description}
                  </div>
                ) : (
                  cards.map((card) => {
                    const prevCol =
                      colIndex > 0 ? BOARD_COLUMNS[colIndex - 1]?.id : null;
                    const nextCol =
                      colIndex < BOARD_COLUMNS.length - 1
                        ? BOARD_COLUMNS[colIndex + 1]?.id
                        : null;
                    const isStarting = startingKey === card.itemKey;
                    const sessionBadge = card.linkedSession
                      ? sessionStatusLabel(card.linkedSession)
                      : null;

                    return (
                      <article
                        key={card.itemKey}
                        draggable
                        onDragStart={(event) => handleDragStart(event, card)}
                        data-board-card={card.itemKey}
                        className="group flex flex-col gap-2 rounded-lg border border-stroke bg-surface p-2.5 shadow-sm transition-colors hover:border-content/25"
                      >
                        <div className="flex items-center justify-between gap-1.5 text-[11px] text-content/55">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {card.kind === "note" ? (
                              <StickyNote
                                className="size-3 shrink-0 text-amber-400"
                                strokeWidth={1.75}
                              />
                            ) : (
                              <InboxProviderMark
                                provider={card.inboxItem?.provider ?? "github"}
                              />
                            )}
                            <span className="truncate font-mono text-[10px]">
                              {card.refLabel}
                            </span>
                            {card.projectPath ? (
                              <span className="truncate rounded bg-content/5 px-1.5 py-0.5 text-[10px] text-content/60">
                                {projectName(card.projectPath)}
                              </span>
                            ) : null}
                          </div>
                          {card.url ? (
                            <button
                              type="button"
                              aria-label={`Open ${card.refLabel} in browser`}
                              onClick={() => {
                                void openUrl(card.url!);
                              }}
                              className="rounded p-0.5 text-content/40 hover:bg-content/10 hover:text-content"
                            >
                              <ExternalLink
                                className="size-3"
                                strokeWidth={1.75}
                              />
                            </button>
                          ) : null}
                        </div>

                        <button
                          type="button"
                          onClick={() => onInspectCard(card)}
                          className="text-left text-[12px] font-medium leading-snug text-content hover:underline"
                        >
                          {card.title}
                        </button>

                        {card.tags.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {card.tags.slice(0, 3).map((tag) => (
                              <span
                                key={tag}
                                className="rounded bg-content/5 px-1.5 py-0.5 text-[10px] text-content/60"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        ) : null}

                        {sessionBadge && card.linkedSession ? (
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                            <span
                              className={`rounded border px-1.5 py-0.5 font-medium ${sessionBadge.tone}`}
                            >
                              {sessionBadge.text}
                            </span>
                            {card.worktreeCwd ? (
                              <span
                                className="flex items-center gap-1 truncate text-content/50"
                                title={card.worktreeCwd}
                              >
                                <GitBranch
                                  className="size-2.5 shrink-0"
                                  strokeWidth={1.75}
                                />
                                {card.linkedSession.branch ?? "worktree"}
                              </span>
                            ) : null}
                            {(card.linkedSession.additions ?? 0) > 0 ||
                            (card.linkedSession.deletions ?? 0) > 0 ? (
                              <span className="tabular-nums text-content/55">
                                +{card.linkedSession.additions ?? 0} / -
                                {card.linkedSession.deletions ?? 0}
                              </span>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="flex items-center justify-between gap-1 border-t border-stroke/60 pt-2">
                          <div className="flex items-center gap-1">
                            {card.linkedSession && onOpenSession ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void onOpenSession(card.linkedSession!.id)
                                }
                                className="flex h-6 items-center gap-1 rounded-md border border-stroke px-2 text-[11px] text-content/80 hover:bg-content/10 hover:text-content"
                              >
                                Open Session
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isStarting}
                                onClick={() => void handleStart(card)}
                                className="flex h-6 items-center gap-1 rounded-md bg-accent/15 px-2 text-[11px] font-medium text-accent hover:bg-accent/25 disabled:opacity-50"
                              >
                                {isStarting ? (
                                  <LoaderCircle
                                    className="size-3 animate-spin"
                                    strokeWidth={1.75}
                                  />
                                ) : (
                                  <Play
                                    className="size-2.5"
                                    strokeWidth={2}
                                  />
                                )}
                                <span>Start Agent</span>
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              disabled={!prevCol}
                              aria-label={`Move ${card.title} left`}
                              onClick={() =>
                                prevCol && void onMoveColumn(card, prevCol)
                              }
                              className="grid size-6 place-items-center rounded text-content/50 hover:bg-content/10 hover:text-content disabled:opacity-25 disabled:hover:bg-transparent"
                            >
                              <ChevronLeft
                                className="size-3.5"
                                strokeWidth={1.75}
                              />
                            </button>
                            <button
                              type="button"
                              disabled={!nextCol}
                              aria-label={`Move ${card.title} right`}
                              onClick={() =>
                                nextCol && void onMoveColumn(card, nextCol)
                              }
                              className="grid size-6 place-items-center rounded text-content/50 hover:bg-content/10 hover:text-content disabled:opacity-25 disabled:hover:bg-transparent"
                            >
                              <ChevronRight
                                className="size-3.5"
                                strokeWidth={1.75}
                              />
                            </button>
                            {card.column !== "done" ? (
                              <button
                                type="button"
                                aria-label={`Mark ${card.title} done`}
                                title="Mark Done"
                                onClick={() => void onMoveColumn(card, "done")}
                                className="grid size-6 place-items-center rounded text-content/50 hover:bg-content/10 hover:text-emerald-400"
                              >
                                <Check
                                  className="size-3.5"
                                  strokeWidth={1.75}
                                />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
