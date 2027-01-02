import { beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  onWrite: async (_sessionId: string, _line: string): Promise<void> => {},
}));

vi.mock("./child", () => ({
  writeChild: (sessionId: string, line: string) =>
    transport.onWrite(sessionId, line),
}));

import { JsonRpcClient } from "./jsonRpc";

describe("JsonRpcClient", () => {
  beforeEach(() => {
    transport.onWrite = async () => {};
  });

  it("accepts a response delivered before the write resolves", async () => {
    let client!: JsonRpcClient;
    transport.onWrite = async (_sessionId, line) => {
      const outbound = JSON.parse(line) as { id: number };
      client.pushLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: outbound.id,
          result: { ok: true },
        }),
      );
    };
    client = new JsonRpcClient("fast", {});

    await expect(client.request("session/set_mode")).resolves.toEqual({
      ok: true,
    });
  });

  it("rejects and removes a request when writing fails", async () => {
    transport.onWrite = async () => {
      throw new Error("pipe closed");
    };
    const client = new JsonRpcClient("failed", {});

    await expect(client.request("initialize")).rejects.toThrow("pipe closed");
  });

  it("bounds a blocked write instead of outliving the request deadline", async () => {
    vi.useFakeTimers();
    try {
      transport.onWrite = () => new Promise<void>(() => undefined);
      const client = new JsonRpcClient("wedged", {});
      const outcome = client.request("initialize", undefined, 60_000).then(
        () => "resolved",
        (e: Error) => e.message,
      );
      // The 15s write bound fires long before the request's own 60s deadline.
      await vi.advanceTimersByTimeAsync(16_000);
      await expect(outcome).resolves.toMatch(/timed out/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let a slow request deadline report as unhandled while the write is pending", async () => {
    vi.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      transport.onWrite = () => new Promise<void>(() => undefined);
      const client = new JsonRpcClient("quiet", {});
      const request = client.request("initialize", undefined, 5_000);
      const settled = request.catch((e: Error) => e.message);
      // At 5s the request's own deadline fires while the write stays blocked;
      // the outer promise only settles once the write bound returns it at 15s.
      await vi.advanceTimersByTimeAsync(6_000);
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(settled).resolves.toMatch(/timed out/);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      vi.useRealTimers();
    }
  });
  it("counts an idle deadline from the server's last message", async () => {
    vi.useFakeTimers();
    try {
      const client = new JsonRpcClient("idle", {});
      const outcome = client
        .request("session/prompt", undefined, 60_000, { idle: true })
        .then(() => "resolved", (e: Error) => e.message);
      for (let i = 0; i < 5; i += 1) {
        await vi.advanceTimersByTimeAsync(50_000);
        client.pushLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update" }));
      }
      await expect(Promise.race([outcome, Promise.resolve("pending")])).resolves.toBe("pending");
      await vi.advanceTimersByTimeAsync(61_000);
      await expect(outcome).resolves.toBe("session/prompt timed out");
    } finally {
      vi.useRealTimers();
    }
  });

  it("pauses an idle deadline while the server waits on our reply", async () => {
    vi.useFakeTimers();
    try {
      const client = new JsonRpcClient("approval", {});
      const outcome = client
        .request("session/prompt", undefined, 60_000, { idle: true })
        .then(() => "resolved", (e: Error) => e.message);
      client.pushLine(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "session/request_permission" }));
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await expect(Promise.race([outcome, Promise.resolve("pending")])).resolves.toBe("pending");
      await client.respond(7, { outcome: "allow" });
      await vi.advanceTimersByTimeAsync(61_000);
      await expect(outcome).resolves.toBe("session/prompt timed out");
    } finally {
      vi.useRealTimers();
    }
  });
});
