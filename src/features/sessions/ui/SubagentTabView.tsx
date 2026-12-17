import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AgentTranscript } from "./AgentTranscript";
import { useSessionSnapshot } from "../model/sessionStateStore";
import { TranscriptFind } from "./TranscriptFind";
import {
  clearTranscriptJump,
  peekTranscriptJump,
  subscribeTranscriptJump,
} from "../model/transcriptJump";
import { ProjectMascot } from "../../projects/ui/ProjectMascot";
import {
  isFailedStatus,
  subagentBrief,
  subagentModelName,
  subagentName,
  subagentReport,
  toolCallState,
} from "../model/transcriptActivity";
import {
  HARNESS_TITLE,
  sessionDisplayTitle,
  sessionWorkCwd,
  type Block,
  type Session,
} from "../model/session";
import {
  agentStepBlock,
  ToolDetailSession,
  useToolDetail,
} from "./useToolDetail";
import { createNote, noteTitle } from "../../notes";
import {
  loadNotesEnabled,
  subscribeNotesEnabled,
} from "../../settings/model/settings";

/**
 * Focused workspace tab showing one delegated subagent's live tasks, tool
 * calls, and final report alongside the parent turn.
 */
export function SubagentTabView({
  blockId,
  session: initialSession,
  visible,
  focused = visible,
  onOpenFile,
}: {
  blockId: string;
  session?: Session;
  visible: boolean;
  focused?: boolean;
  onOpenFile?: (path: string) => void;
}) {
  const session = useSessionSnapshot(initialSession, visible);
  const block = session?.blocks.find((entry) => entry.id === blockId);

  return (
    <ToolDetailSession.Provider value={session?.id}>
      {session && block ? (
        <SubagentTabBody
          session={session}
          block={block}
          visible={visible}
          focused={focused}
          onOpenFile={onOpenFile}
        />
      ) : (
        <div className="grid h-full place-items-center px-6 text-center">
          <p className="max-w-sm text-[12px] leading-5 text-content/45">
            This subagent run is no longer in the session.
          </p>
        </div>
      )}
    </ToolDetailSession.Provider>
  );
}

function SubagentTabBody({
  session,
  block,
  visible,
  focused,
  onOpenFile,
}: {
  session: Session;
  block: Block;
  visible: boolean;
  focused: boolean;
  onOpenFile?: (path: string) => void;
}) {
  const navigateBlockRef = useRef<
    ((blockId: string | null, query?: string) => boolean) | null
  >(null);
  const [navigatorReady, setNavigatorReady] = useState(false);
  const onNavigateReady = useCallback(
    (navigate: (blockId: string | null, query?: string) => boolean) => {
      navigateBlockRef.current = navigate;
      setNavigatorReady(true);
    },
    [],
  );
  const navigateBlock = useCallback(
    (blockId: string | null, query?: string) =>
      navigateBlockRef.current?.(blockId, query) ?? false,
    [],
  );
  const jumpRequest = useSyncExternalStore(
    subscribeTranscriptJump,
    () => peekTranscriptJump(session.id),
    () => null,
  );
  useEffect(() => {
    if (!visible || !navigatorReady || !jumpRequest) return;
    const frame = requestAnimationFrame(() => {
      if (navigateBlock(jumpRequest.blockId, jumpRequest.query)) {
        clearTranscriptJump(session.id, jumpRequest.token);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, navigatorReady, jumpRequest, navigateBlock, session.id]);

  const notesEnabled = useSyncExternalStore(
    subscribeNotesEnabled,
    loadNotesEnabled,
    () => true,
  );
  const saveNote = useCallback(
    async (text: string) => {
      const sessionTitle = sessionDisplayTitle(session.title, session.harness);
      await createNote({
        title:
          sessionTitle && sessionTitle !== "New session"
            ? sessionTitle
            : noteTitle(text),
        body: text,
        sourceSessionId: session.id,
        sourceCwd: session.cwd,
      });
    },
    [session.cwd, session.harness, session.id, session.title],
  );
  const saveSelectionNote = useCallback(
    async (text: string) => {
      await createNote({
        title: noteTitle(text),
        body: text,
        sourceSessionId: session.id,
        sourceCwd: session.cwd,
      });
    },
    [session.cwd, session.id],
  );

  const name = subagentName(block);
  const brief = subagentBrief(block);
  const model = subagentModelName(block);
  const state = toolCallState(block);
  const active = session.busy && state === "pending";
  const output = useToolDetail(block, true);
  const report = subagentReport(block, output.detail);
  const steps = block.agentRun?.steps ?? [];

  const transcriptBlocks = useMemo<Block[]>(() => {
    const stepBlocks = steps.map((step) => agentStepBlock(step, block.id));
    const list: Block[] = [
      {
        id: `${block.id}:prompt`,
        role: "user",
        text: brief,
      },
      ...stepBlocks,
    ];
    if (report) {
      if (state === "rejected") {
        list.push({
          id: `${block.id}:error`,
          role: "system",
          notice: "error",
          text: report,
        });
      } else {
        const lastMessage = [...steps]
          .reverse()
          .find((step) => step.kind === "message")?.text;
        if (lastMessage?.trim() !== report) {
          list.push({
            id: `${block.id}:report`,
            role: "assistant",
            text: report,
          });
        }
      }
    }
    return list;
  }, [block.id, brief, report, state, steps]);

  const toolSteps = steps.filter((step) => step.kind === "tool");
  const failedSteps = toolSteps.filter((step) =>
    isFailedStatus(step.status),
  ).length;
  const statusLabel =
    state === "rejected"
      ? "Failed"
      : active
        ? "Running…"
        : toolSteps.length === 0
          ? "Completed"
          : failedSteps > 0
            ? `${toolSteps.length} ${toolSteps.length === 1 ? "task" : "tasks"}, ${failedSteps} failed`
            : `${toolSteps.length} ${toolSteps.length === 1 ? "task" : "tasks"}`;

  const parentTitle = sessionDisplayTitle(session.title, session.harness);

  return (
    <div data-subagent-tab className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-stroke px-3.5 py-2 font-sans">
        <ProjectMascot
          project={name}
          active={active}
          className={`size-3.5 shrink-0 ${
            state === "rejected"
              ? "text-red-400"
              : state === "pending"
                ? "text-content/80"
                : "text-content/55"
          }`}
        />
        <span className="min-w-0 truncate text-[13px] font-medium text-content">
          {name}
        </span>
        {model ? (
          <span className="shrink-0 rounded bg-content/8 px-1.5 py-0.5 text-[11px] text-content/60">
            {model}
          </span>
        ) : null}
        <span
          className={`ml-auto shrink-0 text-[11px] ${
            state === "rejected"
              ? "text-red-400"
              : active
                ? "text-content/75"
                : "text-content/45"
          }`}
        >
          {statusLabel}
        </span>
      </header>
      <div className="relative min-h-0 flex-1">
        <AgentTranscript
          blocks={transcriptBlocks}
          busy={active}
          cwd={sessionWorkCwd(session)}
          harness={session.harness}
          model={block.agentRun?.model ?? session.model}
          visible={visible}
          onOpenFile={onOpenFile}
          onSaveNote={notesEnabled ? saveNote : undefined}
          onSaveSelectionNote={notesEnabled ? saveSelectionNote : undefined}
          onNavigateReady={onNavigateReady}
          sessionId={session.id}
        />
        <TranscriptFind
          blocks={transcriptBlocks}
          visible={visible}
          focused={focused}
          onNavigate={navigateBlock}
        />
      </div>
      <footer className="flex shrink-0 items-center gap-1.5 border-t border-stroke px-3 py-1.5 font-sans text-[11px] text-content/45">
        <span className="min-w-0 truncate" title={parentTitle}>
          Subagent from {parentTitle} · {HARNESS_TITLE[session.harness]}
        </span>
        <span className="ml-auto shrink-0">Read-only</span>
      </footer>
    </div>
  );
}
