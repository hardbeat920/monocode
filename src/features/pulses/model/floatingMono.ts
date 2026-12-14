import type { ApprovalDecision } from "../../../integrations/harness";
import type { Attachment, Session } from "../../sessions/model/session";
import type { UserQuestionReply } from "../../sessions/model/userQuestion";
import { displayAttachments } from "../../sessions/model/attachments";
import { listPulseAgents, pulseAgentLook, pulseAgentState, type PulseAgentStatus } from "./mono";
import { pixelLayers } from "../../projects/model/pixelMascots";

export const FLOATING_PULSE_AGENT_CHANGED = "pulse_chat_changed";
export const FLOATING_PULSE_AGENT_REQUEST = "pulse_chat_request";
export type FloatingPulseAgentEntry = {
  id: string;
  name: string;
  mascot: string;
  color: string;
  sessionId: string | null;
  status: PulseAgentStatus;
};
export type FloatingPulseAgentView = {
  monos: FloatingPulseAgentEntry[];
  monoId: string | null;
  session: Session | null;
  error: string | null;
};
export type FloatingPulseAgentAction =
  | { kind: "open" }
  | { kind: "submit"; text: string; attachments: Attachment[] }
  | { kind: "stop" }
  | { kind: "create" }
  | { kind: "approval"; requestId: number; decision: ApprovalDecision }
  | { kind: "question"; requestId: number; reply: UserQuestionReply }
  | { kind: "questionInteraction"; requestId: number }
  | { kind: "reveal" }
  | { kind: "openFile"; path: string }
  | { kind: "openArtifact"; id: string }
  | { kind: "resume" };
export type FloatingPulseAgentRequest = {
  id: number;
  monoId: string;
  action: FloatingPulseAgentAction;
};

export function floatingPulseAgentRoster(
  enabled: boolean,
  sessions: readonly Session[] = [],
): FloatingPulseAgentEntry[] {
  return enabled
    ? listPulseAgents().map((pulseAgent) => {
        const session = sessions.find((s) => s.id === pulseAgent.sessionId);
        return {
          id: pulseAgent.id,
          ...pulseAgentLook(pulseAgent),
          sessionId: pulseAgent.sessionId ?? null,
          status: session ? pulseAgentState(session).status : "idle",
        };
      })
    : [];
}

/** Draw the same portraits in AppKit without a second set of mascot assets. */
export function floatingPulseAgentMenuMascots(pulseAgents: FloatingPulseAgentEntry[]) {
  return pulseAgents.map((pulseAgent) => {
    const { body, open } = pixelLayers(pulseAgent.mascot, pulseAgent.color);
    return { monoId: pulseAgent.id, rects: [...body, ...open] };
  });
}

/** Blob URLs belong to their webview; send attachment bytes/paths instead. */
export function floatingPulseAgentSession(session: Session): Session {
  return {
    ...session,
    blocks: session.blocks.map((block) =>
      block.attachments?.length
        ? { ...block, attachments: floatingPulseAgentAttachments(block.attachments) }
        : block,
    ),
    queuedMessages: session.queuedMessages?.map((message) => ({
      ...message,
      attachments: floatingPulseAgentAttachments(message.attachments),
    })),
  };
}

export function floatingPulseAgentAttachments(
  attachments: Attachment[],
): Attachment[] {
  return displayAttachments(attachments).map(
    ({ previewUrl: _preview, ...file }) => file,
  );
}

export type FloatingPulseAgentHost = {
  open(pulseAgentId: string): Promise<Session | undefined>;
  submit(
    sessionId: string,
    text: string,
    attachments: Attachment[],
  ): boolean | void;
  stop(sessionId: string): void;
  approval(
    sessionId: string,
    requestId: number,
    decision: ApprovalDecision,
  ): void;
  question(
    sessionId: string,
    requestId: number,
    reply: UserQuestionReply,
  ): void;
  questionInteraction(sessionId: string, requestId: number): void;
  reveal(pulseAgentId: string): Promise<void>;
  openFile(path: string): void | Promise<void>;
  openArtifact?(pulseAgentId: string, id: string): void | Promise<void>;
  resume(sessionId: string): void;
  /** Add a Mono and show it in place of the chat that asked. */
  create?(fromPulseAgentId: string): Promise<void>;
};

/** Preparation may await disk; recheck the receipt before mutating a session. */
export async function deliverFloatingPulseAgentRequest(
  request: FloatingPulseAgentRequest,
  host: FloatingPulseAgentHost,
  accept: () => Promise<boolean>,
): Promise<Session | undefined> {
  const session = await host.open(request.monoId);
  if (!session) throw new Error("That Pulse is no longer available.");
  if (!(await accept())) return undefined;
  const action = request.action;
  switch (action.kind) {
    case "open":
      break;
    case "submit":
      if (host.submit(session.id, action.text, action.attachments) === false)
        throw new Error(
          "The message could not be sent. Try again in a moment.",
        );
      break;
    case "stop":
      host.stop(session.id);
      break;
    case "approval":
      host.approval(session.id, action.requestId, action.decision);
      break;
    case "question":
      host.question(session.id, action.requestId, action.reply);
      break;
    case "questionInteraction":
      host.questionInteraction(session.id, action.requestId);
      break;
    case "reveal":
      await host.reveal(request.monoId);
      break;
    case "openFile":
      await host.openFile(action.path);
      break;
    case "openArtifact":
      if (!host.openArtifact) throw new Error("Artifacts are unavailable.");
      await host.openArtifact(request.monoId, action.id);
      break;
    case "resume":
      host.resume(session.id);
      break;
    case "create":
      if (!host.create) throw new Error("New Pulses are unavailable here.");
      await host.create(request.monoId);
      break;
    default:
      throw new Error("Unknown chat action.");
  }
  return session;
}
