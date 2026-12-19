import { invoke } from "@tauri-apps/api/core";
import type { Note } from "../../notes/notes";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { relatedSessionsForInboxItem } from "../../sessions/model/sessionWorkItem";
import { inboxItemKey, inboxItemRef, inboxItemStatus, type InboxItem } from "./githubTasks";

export type BoardColumnId = "ready" | "agent_working" | "needs_review" | "done";

export const BOARD_COLUMNS: ReadonlyArray<{
  id: BoardColumnId;
  label: string;
  description: string;
}> = [
  { id: "ready", label: "Ready", description: "Queued work items and notes" },
  {
    id: "agent_working",
    label: "Agent Working",
    description: "Active agent runs or awaiting input",
  },
  {
    id: "needs_review",
    label: "Needs Review",
    description: "Completed runs and open PRs to inspect",
  },
  { id: "done", label: "Done", description: "Completed or closed items" },
];

export type InboxViewMode = "list" | "board";

const INBOX_VIEW_MODE_KEY = "pulsecode.inbox.viewMode";
const TRACKER_SYNC_OPT_IN_PREFIX = "pulsecode.kanban.trackerSync.";
const BOARD_NOTE_TAGS = new Set(["kanban", "board", "todo", "task", "tasks"]);

export type BoardItemState = {
  itemKey: string;
  source: string;
  projectId?: string;
  boardColumn: BoardColumnId;
  sessionId?: string;
  worktreeCwd?: string;
  updatedAt: number;
};

export type BoardLiveSessionInfo = {
  id: string;
  title?: string;
  cwd?: string;
  worktreeCwd?: string;
  branch?: string;
  turnStatus?: "idle" | "running" | "error";
  pendingPermissionsCount?: number;
  pendingQuestionsCount?: number;
  additions?: number;
  deletions?: number;
  updatedAt?: number;
};

export type BoardCard = {
  itemKey: string;
  kind: "inbox" | "note";
  source: string;
  title: string;
  refLabel: string;
  projectPath?: string;
  url?: string;
  tags: string[];
  stateLabel?: string;
  updatedAt: number;
  column: BoardColumnId;
  boardState?: BoardItemState;
  linkedSession?: BoardLiveSessionInfo;
  worktreeCwd?: string;
  inboxItem?: InboxItem;
  note?: Note;
};

function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ !==
      "undefined"
  );
}

export function loadInboxViewMode(): InboxViewMode {
  try {
    return localStorage.getItem(INBOX_VIEW_MODE_KEY) === "board"
      ? "board"
      : "list";
  } catch {
    return "list";
  }
}

export function saveInboxViewMode(mode: InboxViewMode): void {
  try {
    localStorage.setItem(INBOX_VIEW_MODE_KEY, mode);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

/** External trackers remain read-only unless explicitly opted in per provider. */
export function loadBoardTrackerSyncOptIn(provider: string): boolean {
  try {
    return (
      localStorage.getItem(`${TRACKER_SYNC_OPT_IN_PREFIX}${provider}`) === "true"
    );
  } catch {
    return false;
  }
}

export function saveBoardTrackerSyncOptIn(
  provider: string,
  enabled: boolean,
): void {
  try {
    localStorage.setItem(
      `${TRACKER_SYNC_OPT_IN_PREFIX}${provider}`,
      enabled ? "true" : "false",
    );
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function noteBoardItemKey(noteId: string): string {
  return `note:${noteId}`;
}

export function isBoardEligibleNote(
  note: Note,
  persistedKeys: ReadonlySet<string>,
  includeAllNotes = false,
): boolean {
  if (includeAllNotes) return true;
  if (persistedKeys.has(noteBoardItemKey(note.id))) return true;
  return note.tags.some((tag) => BOARD_NOTE_TAGS.has(tag.trim().toLowerCase()));
}

function isSessionWorking(session: BoardLiveSessionInfo | undefined): boolean {
  if (!session) return false;
  return (
    session.turnStatus === "running" ||
    (session.pendingPermissionsCount ?? 0) > 0 ||
    (session.pendingQuestionsCount ?? 0) > 0
  );
}

export function deriveBoardColumn(params: {
  inboxItem?: InboxItem;
  boardState?: BoardItemState;
  linkedSession?: BoardLiveSessionInfo;
}): BoardColumnId {
  const { inboxItem, boardState, linkedSession } = params;

  if (isSessionWorking(linkedSession)) {
    return "agent_working";
  }

  if (boardState?.boardColumn === "done") {
    return "done";
  }

  // Auto-advance from Agent Working to Needs Review once the linked session stops running.
  if (boardState?.boardColumn === "agent_working" && linkedSession) {
    return "needs_review";
  }

  if (boardState?.boardColumn) {
    return boardState.boardColumn;
  }

  if (inboxItem) {
    const state = inboxItem.state?.toLowerCase();
    if (state === "closed" || state === "merged") return "done";
    if (inboxItem.kind === "pr" && state === "open") return "needs_review";
  }

  return "ready";
}

function parseTimestamp(value: string | number | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function matchesQuery(card: BoardCard, needle: string): boolean {
  if (!needle) return true;
  const hay = [
    card.title,
    card.refLabel,
    card.source,
    card.projectPath ?? "",
    ...card.tags,
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(needle);
}

export function buildKanbanBoard(params: {
  inboxItems: readonly InboxItem[];
  notes: readonly Note[];
  boardStates: readonly BoardItemState[];
  liveSessions?: readonly BoardLiveSessionInfo[];
  relatedSummaries?: readonly SessionSummary[];
  includeAllNotes?: boolean;
  scopeProject?: string;
  query?: string;
}): Record<BoardColumnId, BoardCard[]> {
  const {
    inboxItems,
    notes,
    boardStates,
    liveSessions = [],
    relatedSummaries = [],
    includeAllNotes = false,
    scopeProject,
    query = "",
  } = params;

  const stateByKey = new Map<string, BoardItemState>();
  for (const state of boardStates) {
    stateByKey.set(state.itemKey, state);
  }
  const persistedKeys = new Set(stateByKey.keys());

  const sessionById = new Map<string, BoardLiveSessionInfo>();
  for (const summary of relatedSummaries) {
    sessionById.set(summary.id, {
      id: summary.id,
      title: summary.title,
      cwd: summary.cwd,
      worktreeCwd: summary.worktreeCwd,
      branch: summary.branch,
      additions: summary.additions,
      deletions: summary.deletions,
      updatedAt: summary.updatedAt,
    });
  }
  for (const live of liveSessions) {
    const existing = sessionById.get(live.id);
    sessionById.set(live.id, existing ? { ...existing, ...live } : live);
  }

  const normalizedScope = scopeProject?.trim();
  const needle = query.trim().toLowerCase();
  const cards: BoardCard[] = [];

  for (const item of inboxItems) {
    if (
      normalizedScope &&
      item.projectPath &&
      item.projectPath !== normalizedScope
    ) {
      continue;
    }
    const itemKey = inboxItemKey(item);
    const boardState = stateByKey.get(itemKey);

    let linkedSession: BoardLiveSessionInfo | undefined;
    if (boardState?.sessionId) {
      linkedSession = sessionById.get(boardState.sessionId);
    }
    if (!linkedSession) {
      const matched = relatedSessionsForInboxItem(item, relatedSummaries)[0];
      if (matched) linkedSession = sessionById.get(matched.id);
    }

    const column = deriveBoardColumn({
      inboxItem: item,
      boardState,
      linkedSession,
    });

    const card: BoardCard = {
      itemKey,
      kind: "inbox",
      source: item.provider,
      title: item.title,
      refLabel: inboxItemRef(item),
      projectPath: item.projectPath,
      url: item.url,
      tags: (item.labels ?? []).map((label) => label.name),
      stateLabel: inboxItemStatus(item),
      updatedAt: Math.max(
        parseTimestamp(item.updatedAt),
        boardState?.updatedAt ?? 0,
      ),
      column,
      boardState,
      linkedSession,
      worktreeCwd: boardState?.worktreeCwd ?? linkedSession?.worktreeCwd,
      inboxItem: item,
    };

    if (matchesQuery(card, needle)) cards.push(card);
  }

  for (const note of notes) {
    if (!isBoardEligibleNote(note, persistedKeys, includeAllNotes)) continue;
    if (
      normalizedScope &&
      note.sourceCwd &&
      note.sourceCwd !== normalizedScope
    ) {
      continue;
    }
    const itemKey = noteBoardItemKey(note.id);
    const boardState = stateByKey.get(itemKey);
    const sessionId = boardState?.sessionId ?? note.sourceSessionId;
    const linkedSession = sessionId ? sessionById.get(sessionId) : undefined;
    const column = deriveBoardColumn({ boardState, linkedSession });

    const card: BoardCard = {
      itemKey,
      kind: "note",
      source: "note",
      title: note.title.trim() || "Untitled note",
      refLabel: `note/${note.slug}`,
      projectPath: note.sourceCwd,
      tags: note.tags,
      updatedAt: Math.max(note.updatedAt, boardState?.updatedAt ?? 0),
      column,
      boardState,
      linkedSession,
      worktreeCwd: boardState?.worktreeCwd ?? linkedSession?.worktreeCwd,
      note,
    };

    if (matchesQuery(card, needle)) cards.push(card);
  }

  const columns: Record<BoardColumnId, BoardCard[]> = {
    ready: [],
    agent_working: [],
    needs_review: [],
    done: [],
  };

  for (const card of cards) {
    columns[card.column].push(card);
  }
  for (const col of BOARD_COLUMNS) {
    columns[col.id].sort(
      (a, b) =>
        b.updatedAt - a.updatedAt || a.itemKey.localeCompare(b.itemKey),
    );
  }

  return columns;
}

export function boardCardBranchName(card: BoardCard): string {
  const slug = card.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const ref = card.refLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const parts = ["task", ref, slug].filter(Boolean);
  return parts.join("-").replace(/^task-/, "task/");
}

export async function listBoardState(
  projectId?: string,
): Promise<BoardItemState[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<BoardItemState[]>("board_state_list", {
      projectId: projectId ?? null,
    });
  } catch {
    return [];
  }
}

export async function setBoardStateColumn(params: {
  itemKey: string;
  source: string;
  projectId?: string;
  boardColumn: BoardColumnId;
}): Promise<BoardItemState | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<BoardItemState>("board_state_set_column", {
    itemKey: params.itemKey,
    source: params.source,
    projectId: params.projectId ?? null,
    boardColumn: params.boardColumn,
  });
}

export async function linkBoardStateSession(params: {
  itemKey: string;
  source: string;
  projectId?: string;
  boardColumn?: BoardColumnId;
  sessionId: string;
  worktreeCwd?: string;
}): Promise<BoardItemState | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<BoardItemState>("board_state_link_session", {
    itemKey: params.itemKey,
    source: params.source,
    projectId: params.projectId ?? null,
    boardColumn: params.boardColumn ?? "agent_working",
    sessionId: params.sessionId,
    worktreeCwd: params.worktreeCwd ?? null,
  });
}

export async function deleteBoardState(itemKey: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return await invoke<boolean>("board_state_delete", { itemKey });
}
