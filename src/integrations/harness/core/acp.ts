import {
  JsonRpcClient,
  type JsonRpcHandlers,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcRequestOptions,
} from "./jsonRpc";

export type { JsonRpcMessage, JsonRpcRequestOptions };

export type AcpHandlers = {
  onNotification?: (method: string, params: unknown) => void;
  onRequest?: (
    id: number,
    method: string,
    params: unknown,
  ) => void | Promise<void>;
};

/** ACP JSON-RPC client — thin wrapper preserving the Cursor numeric-id API. */
export class AcpClient {
  private readonly rpc: JsonRpcClient;
  private readonly wireIds = new Map<number, JsonRpcId>();
  private nextSyntheticId = -1;

  constructor(
    sessionId: string,
    private readonly handlers: AcpHandlers,
  ) {
    const rpcHandlers: JsonRpcHandlers = {
      onNotification: (method, params) =>
        this.handlers.onNotification?.(method, params),
      onRequest: (id, method, params) => {
        let numeric: number;
        if (typeof id === "number" && Number.isFinite(id)) {
          numeric = id;
        } else {
          numeric = this.nextSyntheticId--;
          this.wireIds.set(numeric, id);
        }
        Promise.resolve(
          this.handlers.onRequest?.(numeric, method, params),
        ).catch(() => undefined);
      },
    };
    this.rpc = new JsonRpcClient(sessionId, rpcHandlers, {
      includeJsonrpc: true,
      label: "acp",
    });
  }

  pushLine(line: string) {
    this.rpc.pushLine(line);
  }

  close(error?: Error) {
    this.wireIds.clear();
    this.rpc.close(error);
  }

  rejectPending(error?: Error) {
    this.wireIds.clear();
    this.rpc.rejectPending(error);
  }

  request<T>(
    method: string,
    params?: unknown,
    timeoutMs = 0,
    options?: JsonRpcRequestOptions,
  ): Promise<T> {
    return this.rpc.request<T>(method, params, timeoutMs, options);
  }

  notify(method: string, params?: unknown): Promise<void> {
    return this.rpc.notify(method, params);
  }

  respond(id: number, result: unknown): Promise<void> {
    const wireId = this.wireIds.get(id) ?? id;
    this.wireIds.delete(id);
    return this.rpc.respond(wireId as JsonRpcId, result);
  }

  respondError(
    id: number,
    error: { code: number; message: string; data?: unknown },
  ): Promise<void> {
    const wireId = this.wireIds.get(id) ?? id;
    this.wireIds.delete(id);
    return this.rpc.respondError(wireId as JsonRpcId, error);
  }
}
