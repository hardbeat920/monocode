import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ writeChild: vi.fn() }));

vi.mock("../../core/child", () => ({ writeChild: mocks.writeChild }));

import { PiRpc } from "./piClient";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

afterEach(() => {
  mocks.writeChild.mockReset();
  vi.useRealTimers();
});

describe("PiRpc.request", () => {
  it("rejects when the transport write fails", async () => {
    mocks.writeChild.mockRejectedValue(new Error("write failed"));
    const rpc = new PiRpc("probe", vi.fn());

    await expect(rpc.request({ type: "get_commands" })).rejects.toThrow(
      "write failed",
    );
    rpc.close();
  });

  it("times out even when the transport write stalls", async () => {
    vi.useFakeTimers();
    const write = deferred<void>();
    mocks.writeChild.mockReturnValue(write.promise);
    const rpc = new PiRpc("probe", vi.fn());
    const request = rpc.request({ type: "get_commands" }, 100);
    const rejected = expect(request).rejects.toThrow(
      "Pi get_commands timed out",
    );

    await vi.advanceTimersByTimeAsync(100);
    await rejected;

    write.resolve();
    rpc.close();
  });

  it("negotiates protocol v2 on ready and reassembles rpc_chunk frames", async () => {
    mocks.writeChild.mockResolvedValue(undefined);
    const onFrame = vi.fn();
    const rpc = new PiRpc("probe", onFrame, "omp");

    rpc.pushLine(
      JSON.stringify({
        type: "ready",
        protocolVersion: 1,
        supportedProtocolVersions: [1, 2],
      }),
    );
    await Promise.resolve();
    const negPayload = JSON.parse(mocks.writeChild.mock.calls[0][1]);
    expect(negPayload.type).toBe("negotiate_protocol");
    expect(negPayload.protocolVersion).toBe(2);

    rpc.pushLine(
      JSON.stringify({
        type: "response",
        id: negPayload.id,
        command: "negotiate_protocol",
        success: true,
        data: { protocolVersion: 2 },
      }),
    );
    expect(await rpc.ensureProtocolV2()).toBe(true);

    const request = rpc.request({ type: "get_available_models" }, 100);
    await Promise.resolve();
    const modelReq = JSON.parse(mocks.writeChild.mock.calls[1][1]);
    const full = Buffer.from(
      JSON.stringify({
        type: "response",
        id: modelReq.id,
        command: "get_available_models",
        success: true,
        data: { models: [{ provider: "openai", id: "gpt-5" }] },
      }),
      "utf8",
    );
    const half = Math.floor(full.length / 2);
    rpc.pushLine(
      JSON.stringify({
        type: "rpc_chunk",
        chunkId: "c1",
        index: 0,
        count: 2,
        byteLength: full.length,
        data: full.subarray(0, half).toString("base64"),
      }),
    );
    rpc.pushLine(
      JSON.stringify({
        type: "rpc_chunk",
        chunkId: "c1",
        index: 1,
        count: 2,
        byteLength: full.length,
        data: full.subarray(half).toString("base64"),
      }),
    );

    const response = await request;
    expect(response.success).toBe(true);
    expect((response.data as { models: unknown[] }).models).toHaveLength(1);
    expect(onFrame).toHaveBeenCalledTimes(1);
    rpc.close();
  });
});
