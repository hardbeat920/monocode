import { base64ToBytes } from "./relayClient";
import { requireDaemonClient } from "./transport";

export type DaemonPtyAttachResult = {
  attached: boolean;
  replay: Uint8Array | null;
};

type DataHandler = (data: Uint8Array) => void;
type ExitHandler = (code: number | null) => void;

export function decodeDaemonPtyChunk(dataBase64: string): Uint8Array | null {
  if (!dataBase64) return null;
  try {
    return base64ToBytes(dataBase64);
  } catch {
    return null;
  }
}

export async function spawnPty(
  id: string,
  cwd: string,
  cols: number,
  rows: number,
): Promise<void> {
  await requireDaemonClient().call("pty.spawn", { id, cwd, cols, rows });
}

export async function attachOrSpawnPty(
  id: string,
  cwd: string,
  cols: number,
  rows: number,
): Promise<DaemonPtyAttachResult> {
  const client = requireDaemonClient();
  const spawned = await client.call<{
    id: string;
    attached: boolean;
  }>("pty.spawn", { id, cwd, cols, rows });

  let replay: Uint8Array | null = null;
  if (spawned.attached) {
    const read = await client.call<{ dataBase64: string }>("pty.read", {
      id,
      cursor: 0,
    });
    replay = decodeDaemonPtyChunk(read.dataBase64);
  }

  return {
    attached: spawned.attached,
    replay,
  };
}

export async function writePty(id: string, data: string): Promise<void> {
  await requireDaemonClient().call("pty.write", { id, data });
}

export async function resizePty(
  id: string,
  cols: number,
  rows: number,
): Promise<void> {
  await requireDaemonClient().call("pty.resize", { id, cols, rows });
}

export async function getPtyStatus(
  _id: string,
): Promise<{ foreground: string | null }> {
  return { foreground: null };
}

export async function killPty(id: string): Promise<void> {
  await requireDaemonClient()
    .call("pty.kill", { id })
    .catch(() => undefined);
}

export function subscribePty(
  id: string,
  onData: DataHandler,
  onExit: ExitHandler,
): () => void {
  const client = requireDaemonClient();
  const unsubData = client.onNotification<{
    id: string;
    dataBase64: string;
  }>("pty.data", (payload) => {
    if (payload.id !== id) return;
    const chunk = decodeDaemonPtyChunk(payload.dataBase64);
    if (chunk && chunk.byteLength > 0) {
      onData(chunk);
    }
  });
  const unsubExit = client.onNotification<{ id: string; exitCode?: number | null }>(
    "pty.exit",
    (payload) => {
      if (payload.id === id) {
        onExit(payload.exitCode ?? null);
      }
    },
  );
  return () => {
    unsubData();
    unsubExit();
  };
}
