import type { FailedPrChecksSnapshot } from "../../inbox/model/githubPrChecks";
import {
  pendingQuestionsOf,
  sessionDisplayTitle,
  type Session,
} from "../../sessions/model/session";
import { toolCallLabel } from "../../sessions/model/transcriptActivity";
import { leafIds, type WorkspaceTab } from "../../workspace/model/layout";

export type AttentionPriority =
  | "awaiting_approval"
  | "awaiting_question"
  | "ci_failed"
  | "completed_unread";

export type AttentionTarget =
  | {
      kind: "session";
      sessionId: string;
      tabId?: string;
      projectCwd: string;
    }
  | {
      kind: "ci_pr";
      cwd: string;
      repo: string;
      number: number;
    };

export type AttentionItem = {
  id: string;
  priority: AttentionPriority;
  title: string;
  subtitle: string;
  projectLabel: string;
  timestamp: number;
  target: AttentionTarget;
};

const PRIORITY_RANK: Record<AttentionPriority, number> = {
  awaiting_approval: 0,
  awaiting_question: 1,
  ci_failed: 2,
  completed_unread: 3,
};

function projectBaseName(cwd: string): string {
  const normalized = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) || normalized : normalized;
}

function sessionTimestamp(session: Session): number {
  for (let i = session.blocks.length - 1; i >= 0; i -= 1) {
    const block = session.blocks[i];
    const ts = block.startedAt ?? block.sentAt;
    if (ts != null) return ts;
  }
  return 0;
}

/**
 * Derive a priority-sorted Unified Attention Queue across approvals, clarifying
 * questions, failed CI checks, and unread finished sessions.
 */
export function buildAttentionQueue({
  sessions,
  tabs,
  unseenFinishedIds,
  failedPrChecks = [],
}: {
  sessions: readonly Session[];
  tabs: readonly WorkspaceTab[];
  unseenFinishedIds: ReadonlySet<string>;
  failedPrChecks?: readonly FailedPrChecksSnapshot[];
}): AttentionItem[] {
  const tabBySessionId = new Map<string, string>();
  for (const tab of tabs) {
    for (const leafId of leafIds(tab.layout)) {
      tabBySessionId.set(leafId, tab.id);
    }
  }

  const items: AttentionItem[] = [];
  const sessionsWithInputPrompt = new Set<string>();

  for (const session of sessions) {
    if (session.ephemeral || session.inboxAsk) continue;
    const targetSessionId = session.orchestrationLeadId ?? session.id;
    const tabId = tabBySessionId.get(targetSessionId);
    const title = sessionDisplayTitle(session.title, session.harness);
    const projectLabel = projectBaseName(session.cwd);

    // 1. Undecided tool approvals (highest priority)
    for (let i = session.blocks.length - 1; i >= 0; i -= 1) {
      const block = session.blocks[i];
      if (!block.approval || block.approval.decided) continue;
      sessionsWithInputPrompt.add(session.id);
      items.push({
        id: `approval:${session.id}:${block.approval.requestId}`,
        priority: "awaiting_approval",
        title,
        subtitle: `Approve: ${toolCallLabel(block, session.cwd)}`,
        projectLabel,
        timestamp:
          block.startedAt ?? block.sentAt ?? sessionTimestamp(session),
        target: {
          kind: "session",
          sessionId: session.id,
          tabId,
          projectCwd: session.cwd,
        },
      });
    }

    // 2. Pending clarifying questions
    for (const question of pendingQuestionsOf(session)) {
      sessionsWithInputPrompt.add(session.id);
      const qLabel =
        question.title ||
        question.questions[0]?.prompt ||
        "Question awaiting answer";
      items.push({
        id: `question:${session.id}:${question.requestId}`,
        priority: "awaiting_question",
        title,
        subtitle: qLabel,
        projectLabel,
        timestamp: sessionTimestamp(session),
        target: {
          kind: "session",
          sessionId: session.id,
          tabId,
          projectCwd: session.cwd,
        },
      });
    }
  }

  // 3a. Failed GitHub PR CI checks recorded during this session
  for (const pr of failedPrChecks) {
    if (pr.failedChecks.length === 0) continue;
    const summary =
      pr.failedChecks.length === 1
        ? `CI failed: ${pr.failedChecks[0]}`
        : `CI failed (${pr.failedChecks.length}): ${pr.failedChecks.slice(0, 2).join(", ")}`;
    items.push({
      id: `ci:${pr.key}`,
      priority: "ci_failed",
      title: `${pr.repo} #${pr.number}`,
      subtitle: summary,
      projectLabel: projectBaseName(pr.cwd),
      timestamp: pr.updatedAt,
      target: {
        kind: "ci_pr",
        cwd: pr.cwd,
        repo: pr.repo,
        number: pr.number,
      },
    });
  }

  // 4. Finished turns with unread output / diffs
  for (const session of sessions) {
    if (session.ephemeral || session.inboxAsk) continue;
    if (!unseenFinishedIds.has(session.id)) continue;
    if (sessionsWithInputPrompt.has(session.id)) continue;
    const tabId = tabBySessionId.get(session.orchestrationLeadId ?? session.id);
    items.push({
      id: `unread:${session.id}`,
      priority: "completed_unread",
      title: sessionDisplayTitle(session.title, session.harness),
      subtitle: "Turn completed · Ready to review",
      projectLabel: projectBaseName(session.cwd),
      timestamp: sessionTimestamp(session),
      target: {
        kind: "session",
        sessionId: session.id,
        tabId,
        projectCwd: session.cwd,
      },
    });
  }

  items.sort((a, b) => {
    const rankDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (rankDiff !== 0) return rankDiff;
    return b.timestamp - a.timestamp;
  });

  return items;
}

/** Map workspace tab ids to their highest-severity input attention state. */
export function attentionTabsById(
  items: readonly AttentionItem[],
): Map<string, "approval" | "question"> {
  const byTab = new Map<string, "approval" | "question">();
  for (const item of items) {
    if (item.target.kind !== "session" || !item.target.tabId) continue;
    if (item.priority === "awaiting_approval") {
      byTab.set(item.target.tabId, "approval");
    } else if (
      item.priority === "awaiting_question" &&
      !byTab.has(item.target.tabId)
    ) {
      byTab.set(item.target.tabId, "question");
    }
  }
  return byTab;
}
