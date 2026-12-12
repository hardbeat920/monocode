export interface DaemonHealth {
  status: string;
  version: string;
  pid: number;
  uptimeMs: number;
  serviceMode: boolean;
}

export interface DaemonCapabilities {
  methods: string[];
}

export interface DaemonStatus {
  connected: boolean;
  wsUrl: string | null;
  token: string | null;
  pid: number | null;
  serviceMode: boolean;
  externalProcess: boolean;
}

export interface WorkspacePathMapping {
  localRoot: string;
  remoteRoot: string;
}

export type PathMapDirection = "localToRemote" | "remoteToLocal";

export interface RemoteDaemonSummary {
  id: string;
  target: string;
  sshPort: number | null;
  remotePort: number;
  localPort: number;
  wsUrl: string;
  mappings: WorkspacePathMapping[];
}

export interface RemoteDaemonInfo extends RemoteDaemonSummary {
  token: string;
}

export interface PtySpawnResult {
  id: string;
  cwd: string;
  cols: number;
  rows: number;
  attached: boolean;
}

export interface PtyReadResult {
  id: string;
  dataBase64: string;
  cursor: number;
  nextCursor: number;
  alive: boolean;
  exitCode: number | null;
}

interface JsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  params?: unknown;
  result?: T;
  error?: {
    code: number;
    message: string;
  };
}

export function buildDaemonWsUrl(wsUrl: string, token: string): string {
  const base = wsUrl.endsWith("/") ? wsUrl.slice(0, -1) : wsUrl;
  return `${base}/?token=${encodeURIComponent(token)}`;
}

export class DaemonRpcClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();
  private notificationListeners = new Map<
    string,
    Set<(params: unknown) => void>
  >();
  private connectPromise: Promise<void> | null = null;

  constructor(
    private readonly wsUrl: string,
    private readonly token: string,
    private readonly createWebSocket: (url: string) => WebSocket = (url) =>
      new WebSocket(url),
  ) {}

  connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = new Promise<void>((resolve, reject) => {
      const socket = this.createWebSocket(
        buildDaemonWsUrl(this.wsUrl, this.token),
      );
      this.ws = socket;

      const cleanupPending = (reason: string) => {
        for (const [, waiter] of this.pending) {
          waiter.reject(new Error(reason));
        }
        this.pending.clear();
      };

      socket.onopen = () => {
        this.connectPromise = null;
        resolve();
      };

      socket.onerror = () => {
        this.connectPromise = null;
        reject(new Error("Failed to connect to PulseCode daemon WebSocket"));
      };

      socket.onclose = () => {
        this.connectPromise = null;
        if (this.ws === socket) {
          this.ws = null;
        }
        cleanupPending("Daemon WebSocket closed");
      };

      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as JsonRpcResponse;
          if (msg.id === undefined && typeof msg.method === "string") {
            const listeners = this.notificationListeners.get(msg.method);
            if (listeners) {
              for (const listener of listeners) {
                listener(msg.params);
              }
            }
            return;
          }
          if (msg.id === undefined) return;
          const waiter = this.pending.get(msg.id);
          if (!waiter) return;
          this.pending.delete(msg.id);
          if (msg.error) {
            waiter.reject(new Error(msg.error.message));
          } else {
            waiter.resolve(msg.result);
          }
        } catch {
          // Ignore malformed frames
        }
      };
    });

    return this.connectPromise;
  }

  async call<T = unknown>(method: string, params?: unknown): Promise<T> {
    await this.connect();
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error("Daemon WebSocket is not connected");
    }
    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: params ?? null,
    });
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
      });
      socket.send(payload);
    });
  }

  health(): Promise<DaemonHealth> {
    return this.call<DaemonHealth>("system.health");
  }

  capabilities(): Promise<DaemonCapabilities> {
    return this.call<DaemonCapabilities>("system.capabilities");
  }

  listSessions(params?: {
    cwd?: string;
    includeArchived?: boolean;
  }): Promise<unknown[]> {
    return this.call<unknown[]>("sessions.list", params ?? {});
  }

  getSession(sessionId: string): Promise<unknown | null> {
    return this.call<unknown | null>("sessions.get", { sessionId });
  }

  onNotification<T = unknown>(
    method: string,
    handler: (params: T) => void,
  ): () => void {
    let set = this.notificationListeners.get(method);
    if (!set) {
      set = new Set();
      this.notificationListeners.set(method, set);
    }
    const wrapped = handler as (params: unknown) => void;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
      if (set && set.size === 0) {
        this.notificationListeners.delete(method);
      }
    };
  }

  resolvePath(
    mappings: WorkspacePathMapping[],
    path: string,
    direction: PathMapDirection,
  ): Promise<{ path: string }> {
    return this.call<{ path: string }>("paths.resolve", {
      mappings,
      path,
      direction,
    });
  }

  fsListDir(path: string): Promise<unknown[]> {
    return this.call<unknown[]>("fs.listDir", { path });
  }

  fsReadDocument(path: string): Promise<unknown> {
    return this.call<unknown>("fs.readDocument", { path });
  }

  fsWriteFile(
    path: string,
    content: string,
  ): Promise<{ ok: boolean; bytesWritten: number }> {
    return this.call<{ ok: boolean; bytesWritten: number }>("fs.writeFile", {
      path,
      content,
    });
  }

  ptySpawn(params: {
    id?: string;
    cwd: string;
    cols?: number;
    rows?: number;
    shell?: string;
  }): Promise<PtySpawnResult> {
    return this.call<PtySpawnResult>("pty.spawn", params);
  }

  ptyWrite(id: string, data: string): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>("pty.write", { id, data });
  }

  ptyResize(
    id: string,
    cols: number,
    rows: number,
  ): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>("pty.resize", { id, cols, rows });
  }

  ptyRead(id: string, cursor = 0): Promise<PtyReadResult> {
    return this.call<PtyReadResult>("pty.read", { id, cursor });
  }

  ptyKill(id: string): Promise<{ killed: boolean }> {
    return this.call<{ killed: boolean }>("pty.kill", { id });
  }

  relayStatus(): Promise<
    Array<{
      roomId: string;
      relayUrl: string;
      deviceId: string;
      connected: boolean;
      peerCount: number;
    }>
  > {
    return this.call("relay.status");
  }

  relayConnect(params: {
    relayUrl: string;
    roomId?: string;
    pairingSecretBase64?: string;
  }): Promise<{
    roomId: string;
    relayUrl: string;
    pairingSecretBase64: string;
    pairingUri: string;
    deviceId: string;
  }> {
    return this.call("relay.connect", params);
  }

  relayDisconnect(roomId: string): Promise<{ disconnected: boolean }> {
    return this.call<{ disconnected: boolean }>("relay.disconnect", { roomId });
  }

  orchestratorEnqueue(params: {
    id?: string;
    repoPath: string;
    prompt: string;
    tasks?: Array<{
      id: string;
      title: string;
      prompt: string;
      dependsOn?: string[];
      files?: string[];
    }>;
    isolateCredentials?: boolean;
    maxTurns?: number;
    timeoutSecs?: number;
    maxTokens?: number;
  }): Promise<unknown> {
    return this.call("orchestrator.enqueue", params);
  }

  orchestratorList(status?: string): Promise<unknown[]> {
    return this.call<unknown[]>(
      "orchestrator.list",
      status ? { status } : {},
    );
  }

  orchestratorGet(id: string): Promise<unknown | null> {
    return this.call<unknown | null>("orchestrator.get", { id });
  }

  orchestratorCancel(id: string): Promise<unknown> {
    return this.call("orchestrator.cancel", { id });
  }

  worktreeHooksDiscover(repoRoot: string): Promise<unknown | null> {
    return this.call("worktreeHooks.discover", { repoRoot });
  }

  worktreeHooksTrust(repoRoot: string, sha256: string): Promise<unknown> {
    return this.call("worktreeHooks.trust", { repoRoot, sha256 });
  }

  worktreeHooksRun(
    repoRoot: string,
    phase: "setup" | "teardown" | "pre_turn" | "post_turn",
    worktreeRoot?: string,
  ): Promise<unknown> {
    return this.call("worktreeHooks.run", {
      repoRoot,
      phase,
      worktreeRoot: worktreeRoot ?? null,
    });
  }

  listNotes(): Promise<unknown[]> {
    return this.call<unknown[]>("notes.list");
  }

  close(): void {
    this.connectPromise = null;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
