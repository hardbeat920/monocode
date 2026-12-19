import {
  connectDaemonFromTauri,
  getActiveDaemonClient,
  isTauriRuntime,
  setActiveDaemonClient,
  type DaemonRpcTransport,
} from "../../../platform/daemon";

export type DaemonPulseStatus =
  | "queued"
  | "working"
  | "idle"
  | "blocked"
  | "completed"
  | "failed"
  | "cancelled";

export type DaemonBlockedReason =
  | {
      kind: "approval";
      request_id: string;
      tool: string;
      summary?: string;
    }
  | {
      kind: "question";
      request_id: string;
      prompt: string;
      options: string[];
    }
  | {
      kind: "loop_detected";
      tool: string;
      consecutive_failures: number;
    }
  | {
      kind: "budget_exceeded";
      metric: string;
      limit: number;
      used: number;
    };

export type DaemonPulseNode = {
  id: string;
  parentPulseId?: string | null;
  rootSessionId: string;
  role: string;
  title: string;
  harness: string;
  model: string;
  cwd: string;
  worktreeCwd?: string | null;
  status: DaemonPulseStatus;
  blockedReason?: DaemonBlockedReason | null;
  leasedPort?: number | null;
  pid?: number | null;
  providerSessionId?: string | null;
  turnsUsed: number;
  maxTurns: number;
  tokensUsed: number;
  maxTokens: number;
  timeoutSecs: number;
  isolateCredentials: boolean;
  resultText?: string | null;
  errorText?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
};

export type DaemonPulseMessage = {
  id: string;
  threadId: string;
  fromPulseId: string;
  toPulseId: string;
  kind: "ask" | "reply" | "event" | "steer";
  replyToId?: string | null;
  payload: Record<string, unknown>;
  readAtMs?: number | null;
  createdAtMs: number;
};

export type WorktreeLease = {
  worktreeCwd: string;
  repoRoot: string;
  pulseId?: string | null;
  portStart: number;
  portCount: number;
  env: Record<string, string>;
  createdAtMs: number;
};

export type DaemonPulsesSnapshot = {
  connected: boolean;
  nodes: DaemonPulseNode[];
  unreadByPulse: Record<string, DaemonPulseMessage[]>;
};

const EMPTY_SNAPSHOT: DaemonPulsesSnapshot = {
  connected: false,
  nodes: [],
  unreadByPulse: {},
};

export function isDaemonPulseBlocked(node: Pick<DaemonPulseNode, "status">): boolean {
  return node.status === "blocked";
}

export function daemonPulseStatusLabel(
  node: Pick<DaemonPulseNode, "status" | "blockedReason">,
): string {
  if (node.status === "blocked" && node.blockedReason) {
    switch (node.blockedReason.kind) {
      case "loop_detected":
        return `Loop detected (${node.blockedReason.consecutive_failures}x)`;
      case "budget_exceeded":
        return `Budget limit (${node.blockedReason.metric})`;
      case "approval":
        return "Needs approval";
      case "question":
        return "Needs input";
    }
  }
  switch (node.status) {
    case "queued":
      return "Queued";
    case "working":
      return "Working";
    case "idle":
      return "Idle";
    case "blocked":
      return "Blocked";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
  }
}

export function daemonPulsesForParent(
  nodes: readonly DaemonPulseNode[],
  parentId: string,
): DaemonPulseNode[] {
  return nodes.filter((node) => node.parentPulseId === parentId);
}

class DaemonPulsesStore {
  private state: DaemonPulsesSnapshot = EMPTY_SNAPSHOT;
  private listeners = new Set<() => void>();
  private unsubscribers: (() => void)[] = [];
  private attachedClient: DaemonRpcTransport | null = null;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  snapshot = (): DaemonPulsesSnapshot => this.state;

  private emit() {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private setState(next: DaemonPulsesSnapshot) {
    this.state = next;
    this.emit();
  }

  upsertNode(node: DaemonPulseNode) {
    const existing = this.state.nodes.findIndex((item) => item.id === node.id);
    const nodes =
      existing >= 0
        ? this.state.nodes.map((item, idx) => (idx === existing ? node : item))
        : [node, ...this.state.nodes];
    this.setState({ ...this.state, nodes });
  }

  recordMessage(message: DaemonPulseMessage) {
    if (message.readAtMs != null) return;
    const prevList = this.state.unreadByPulse[message.toPulseId] ?? [];
    if (prevList.some((m) => m.id === message.id)) return;
    const unreadByPulse = {
      ...this.state.unreadByPulse,
      [message.toPulseId]: [...prevList, message],
    };
    this.setState({ ...this.state, unreadByPulse });
  }

  detach() {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers = [];
    this.attachedClient = null;
    if (this.state.connected) {
      this.setState({ ...this.state, connected: false });
    }
  }

  async attach(client: DaemonRpcTransport): Promise<void> {
    if (this.attachedClient === client) return;
    this.detach();
    this.attachedClient = client;

    this.unsubscribers.push(
      client.onNotification<DaemonPulseNode>("pulse.spawned", (node) => {
        if (node?.id) this.upsertNode(node);
      }),
      client.onNotification<DaemonPulseNode>("pulse.statusChanged", (node) => {
        if (node?.id) this.upsertNode(node);
      }),
      client.onNotification<DaemonPulseMessage>("pulse.message", (msg) => {
        if (msg?.id) this.recordMessage(msg);
      }),
    );

    const [nodes, inbox] = await Promise.all([
      client
        .call<DaemonPulseNode[]>("pulses.list", { includeCompleted: true })
        .catch(() => [] as DaemonPulseNode[]),
      client
        .call<DaemonPulseMessage[]>("pulses.inbox", { unreadOnly: true })
        .catch(() => [] as DaemonPulseMessage[]),
    ]);

    if (this.attachedClient !== client) return;
    const unreadByPulse: Record<string, DaemonPulseMessage[]> = {};
    for (const item of inbox) {
      const list = unreadByPulse[item.toPulseId] ?? [];
      list.push(item);
      unreadByPulse[item.toPulseId] = list;
    }
    this.setState({
      connected: true,
      nodes,
      unreadByPulse,
    });
  }

  async attachFromRuntime(): Promise<boolean> {
    let client = getActiveDaemonClient();
    if (!client && isTauriRuntime()) {
      try {
        client = await connectDaemonFromTauri();
        setActiveDaemonClient(client);
      } catch {
        return false;
      }
    }
    if (!client) return false;
    await this.attach(client);
    return true;
  }

  private requireClient(): DaemonRpcTransport {
    const client = this.attachedClient ?? getActiveDaemonClient();
    if (!client) {
      throw new Error("PulseCode daemon is not connected");
    }
    return client;
  }

  async get(pulseId: string): Promise<DaemonPulseNode | null> {
    const node = await this.requireClient().call<DaemonPulseNode | null>(
      "pulses.get",
      { pulseId },
    );
    if (node) this.upsertNode(node);
    return node;
  }

  async respondApproval(
    pulseId: string,
    requestId: string | undefined,
    decision: "allow" | "session" | "deny",
  ): Promise<DaemonPulseNode> {
    const node = await this.requireClient().call<DaemonPulseNode>("pulses.respond", {
      pulseId,
      requestId,
      decision,
    });
    this.upsertNode(node);
    return node;
  }

  async answer(
    pulseId: string,
    requestId: string | undefined,
    answers: string[][],
  ): Promise<DaemonPulseNode> {
    const node = await this.requireClient().call<DaemonPulseNode>("pulses.answer", {
      pulseId,
      requestId,
      answers,
    });
    this.upsertNode(node);
    return node;
  }

  async steer(pulseId: string, text: string): Promise<DaemonPulseNode> {
    const node = await this.requireClient().call<DaemonPulseNode>("pulses.steer", {
      pulseId,
      text,
    });
    this.upsertNode(node);
    return node;
  }

  async stop(pulseId: string): Promise<DaemonPulseNode> {
    const node = await this.requireClient().call<DaemonPulseNode>("pulses.stop", {
      pulseId,
    });
    this.upsertNode(node);
    return node;
  }

  async leaseWorktreePort(
    worktreeCwd: string,
    repoRoot?: string,
  ): Promise<WorktreeLease> {
    return this.requireClient().call<WorktreeLease>("worktrees.leasePort", {
      worktreeCwd,
      repoRoot,
    });
  }

  resetForTests() {
    this.detach();
    this.state = EMPTY_SNAPSHOT;
    this.emit();
  }
}

export const daemonPulsesStore = new DaemonPulsesStore();
