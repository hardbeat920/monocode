import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPath,
  deletePath,
  listDir,
  readTextFile,
  renamePath,
  writeTextFile,
} from "../tauri/fs";
import {
  attachOrSpawnPty,
  killPty,
  resizePty,
  subscribePty,
  writePty,
} from "../tauri/pty";
import { bytesToBase64 } from "./relayClient";
import {
  bootstrapDaemonTransportFromLocation,
  isDaemonTransportActive,
  setActiveDaemonClient,
  type DaemonRpcTransport,
} from "./transport";

function createFakeDaemonTransport() {
  const calls: Array<{ method: string; params: unknown }> = [];
  const listeners = new Map<string, Set<(params: unknown) => void>>();

  const transport: DaemonRpcTransport = {
    async call<T = unknown>(method: string, params?: unknown): Promise<T> {
      calls.push({ method, params });
      switch (method) {
        case "fs.listDir":
          return [
            { name: "src", path: "/repo/src", isDir: true, ignored: false },
          ] as T;
        case "fs.createPath":
          return { path: "/repo/src/new.ts" } as T;
        case "fs.renamePath":
          return { path: "/repo/src/renamed.ts" } as T;
        case "fs.deletePath":
          return { ok: true } as T;
        case "fs.readDocument":
          return {
            kind: "text",
            text: "hello daemon web",
            crlf: false,
            cr: false,
            bom: false,
          } as T;
        case "fs.writeFile":
          return { ok: true, bytesWritten: 5 } as T;
        case "pty.spawn":
          return { id: "term-1", attached: true } as T;
        case "pty.read":
          return {
            dataBase64: bytesToBase64(new TextEncoder().encode("replay-ok")),
          } as T;
        case "pty.write":
        case "pty.resize":
          return { ok: true } as T;
        case "pty.kill":
          return { killed: true } as T;
        default:
          throw new Error(`Unexpected RPC method: ${method}`);
      }
    },
    onNotification<T = unknown>(
      method: string,
      handler: (params: T) => void,
    ): () => void {
      let set = listeners.get(method);
      if (!set) {
        set = new Set();
        listeners.set(method, set);
      }
      const wrapped = handler as (params: unknown) => void;
      set.add(wrapped);
      return () => set?.delete(wrapped);
    },
    close: vi.fn(),
  };

  const emit = (method: string, params: unknown) => {
    for (const handler of listeners.get(method) ?? []) {
      handler(params);
    }
  };

  return { transport, calls, emit };
}

describe("daemon platform transport parity", () => {
  afterEach(() => {
    setActiveDaemonClient(null);
  });

  it("routes tauri/fs calls through daemon RPC when daemon transport is active", async () => {
    expect(isDaemonTransportActive()).toBe(false);
    const { transport, calls } = createFakeDaemonTransport();
    setActiveDaemonClient(transport);
    expect(isDaemonTransportActive()).toBe(true);

    expect(await listDir("/repo")).toEqual([
      { name: "src", path: "/repo/src", isDir: true, ignored: false },
    ]);
    expect(await createPath("/repo/src", "new.ts", false)).toBe(
      "/repo/src/new.ts",
    );
    expect(await renamePath("/repo/src/new.ts", "renamed.ts")).toBe(
      "/repo/src/renamed.ts",
    );
    expect(await readTextFile("/repo/src/renamed.ts")).toBe("hello daemon web");
    await writeTextFile("/repo/src/renamed.ts", "hello");
    await deletePath("/repo/src/renamed.ts");

    expect(calls.map((c) => c.method)).toEqual([
      "fs.listDir",
      "fs.createPath",
      "fs.renamePath",
      "fs.readDocument",
      "fs.writeFile",
      "fs.deletePath",
    ]);
  });

  it("routes tauri/pty attach, IO, resize, notifications, and kill through daemon RPC", async () => {
    const { transport, calls, emit } = createFakeDaemonTransport();
    setActiveDaemonClient(transport);

    const attached = await attachOrSpawnPty("term-1", "/repo", 100, 30);
    expect(attached.attached).toBe(true);
    expect(new TextDecoder().decode(attached.replay!)).toBe("replay-ok");

    const chunks: string[] = [];
    let exitedWith: number | null | undefined;
    const unsub = subscribePty(
      "term-1",
      (bytes) => chunks.push(new TextDecoder().decode(bytes)),
      (code) => {
        exitedWith = code;
      },
    );

    await writePty("term-1", "ls\n");
    await resizePty("term-1", 120, 40);
    emit("pty.data", {
      id: "term-1",
      dataBase64: bytesToBase64(new TextEncoder().encode("live-chunk")),
    });
    emit("pty.exit", { id: "term-1", exitCode: 0 });
    await killPty("term-1");
    unsub();

    expect(chunks).toEqual(["live-chunk"]);
    expect(exitedWith).toBe(0);
    expect(calls.map((c) => c.method)).toEqual([
      "pty.spawn",
      "pty.read",
      "pty.write",
      "pty.resize",
      "pty.kill",
    ]);
  });

  it("extracts #p= relay secrets from URL hash and scrubs history state", () => {
    const uri = `pulsecode://relay?url=${encodeURIComponent("ws://127.0.0.1:8787")}&room=r1&secret=${encodeURIComponent(bytesToBase64(new Uint8Array(32).fill(5)))}`;
    const replaceState = vi.fn();
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: {
          pathname: "/app",
          search: "",
          hash: `#p=${encodeURIComponent(uri)}`,
        },
        history: { replaceState },
      },
    });
    try {
      const client = bootstrapDaemonTransportFromLocation();
      expect(client).not.toBeNull();
      expect(replaceState).toHaveBeenCalledWith(null, "", "/app");
      client?.close();
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
    }
  });
});
