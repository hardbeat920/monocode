import { leafIds, type WorkspaceTab } from "../../workspace/model/layout";
import {
  pendingQuestionsOf,
  type Block,
  type Session,
} from "../../sessions/model/session";
import { toolCallLabel } from "../../sessions/model/transcriptActivity";

export type PendingApprovalNotice = {
  sessionId: string;
  requestId: number;
  label: string;
  kind: "approval" | "question";
  block?: Block;
};

/**
 * Every pending clarifying question in queue order, then every undecided
 * approval latest-first so the newest one stays primary.
 */
export function pendingApprovalNoticesForSession(
  session: Session,
): PendingApprovalNotice[] {
  const notices: PendingApprovalNotice[] = [];
  for (const question of pendingQuestionsOf(session)) {
    notices.push({
      sessionId: session.id,
      requestId: question.requestId,
      label: question.title || question.questions[0]?.prompt || "Question",
      kind: "question",
    });
  }
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    if (!block.approval || block.approval.decided) continue;
    notices.push({
      sessionId: session.id,
      requestId: block.approval.requestId,
      label: toolCallLabel(block, session.cwd),
      kind: "approval",
      block,
    });
  }
  return notices;
}

/** Primary pending notice: the first queued question, else the latest approval. */
export function pendingApprovalForSession(
  session: Session,
): PendingApprovalNotice | null {
  return pendingApprovalNoticesForSession(session)[0] ?? null;
}

/** True when the conversation pane for this session is focused and active. */
export function isSessionConversationFocused(
  sessionId: string,
  activeTabId: string,
  tabs: WorkspaceTab[],
  composerFocused: boolean,
): boolean {
  const tab = tabs.find((entry) => entry.id === activeTabId);
  if (!tab) return false;
  if (!leafIds(tab.layout).includes(sessionId)) return false;
  if (tab.focusedId !== sessionId) return false;
  return composerFocused;
}

export function hiddenApprovalNotices(
  sessions: Session[],
  activeTabId: string,
  tabs: WorkspaceTab[],
  composerFocused: boolean,
): Array<PendingApprovalNotice & { session: Session }> {
  const notices: Array<PendingApprovalNotice & { session: Session }> = [];
  for (const session of sessions) {
    if (session.inboxAsk) continue;
    // An orchestrated worker answers to its lead, never to the user directly.
    if (session.orchestrationLeadId) continue;
    const pending = pendingApprovalNoticesForSession(session);
    if (pending.length === 0) continue;
    if (
      isSessionConversationFocused(
        session.id,
        activeTabId,
        tabs,
        composerFocused,
      )
    ) {
      continue;
    }
    for (const notice of pending) notices.push({ ...notice, session });
  }
  return notices;
}
