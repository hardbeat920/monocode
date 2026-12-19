import { describe, expect, it } from "vitest";
import { buildDaemonWsUrl, DaemonRpcClient } from "./client";

class MockWebSocket {
  static OPEN = 1;
  readyState = MockWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  sent: string[] = [];

  constructor(public readonly url: string) {
    queueMicrotask(() => {
      this.onopen?.();
    });
  }

  send(payload: string) {
    this.sent.push(payload);
    const req = JSON.parse(payload) as { id: number; method: string };
    queueMicrotask(() => {
      if (req.method === "fail.test") {
        this.onmessage?.({
          data: JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            error: { code: -32601, message: "Method not found" },
          }),
        });
      } else {
        this.onmessage?.({
          data: JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: { status: "ok", method: req.method },
          }),
        });
      }
    });
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe("DaemonRpcClient", () => {
  it("encodes auth token in WebSocket URL", () => {
    expect(buildDaemonWsUrl("ws://127.0.0.1:9000", "tok+123/=")).toBe(
      "ws://127.0.0.1:9000/?token=tok%2B123%2F%3D",
    );
  });

  it("correlates JSON-RPC requests and propagates errors", async () => {
    let createdUrl = "";
    const client = new DaemonRpcClient("ws://127.0.0.1:4123", "secret", (url) => {
      createdUrl = url;
      return new MockWebSocket(url) as unknown as WebSocket;
    });

    const health = await client.health();
    expect(createdUrl).toBe("ws://127.0.0.1:4123/?token=secret");
    expect(health).toEqual({ status: "ok", method: "system.health" });

    await expect(client.call("fail.test")).rejects.toThrow("Method not found");
    client.close();
  });

  it("dispatches server-pushed JSON-RPC notifications without disrupting requests", async () => {
    let socketRef: MockWebSocket | null = null;
    const client = new DaemonRpcClient("ws://127.0.0.1:4123", "secret", (url) => {
      socketRef = new MockWebSocket(url);
      return socketRef as unknown as WebSocket;
    });

    const received: unknown[] = [];
    const unsubscribe = client.onNotification("pty.data", (params) => {
      received.push(params);
    });

    await client.connect();
    socketRef!.onmessage?.({
      data: JSON.stringify({
        jsonrpc: "2.0",
        method: "pty.data",
        params: { id: "pty-1", dataBase64: "aGVsbG8=" },
      }),
    });
    expect(received).toEqual([{ id: "pty-1", dataBase64: "aGVsbG8=" }]);

    unsubscribe();
    socketRef!.onmessage?.({
      data: JSON.stringify({
        jsonrpc: "2.0",
        method: "pty.data",
        params: { id: "pty-1", dataBase64: "d29ybGQ=" },
      }),
    });
    expect(received).toHaveLength(1);
    client.close();
  });
});
