import { base64ToBytes } from "./relayClient";
import { requireDaemonClient } from "./transport";

export type DaemonFsEntry = {
  name: string;
  path: string;
  isDir: boolean;
  ignored: boolean;
};

type DaemonDocumentResponse =
  | { kind: "text"; text: string; crlf: boolean; cr: boolean; bom: boolean }
  | {
      kind: "image";
      format: string;
      width: number;
      height: number;
      originalSize: number;
      dataBase64: string;
    }
  | { kind: "video"; size: number }
  | { kind: "unsupported"; reason: string };

export function slash(path: string): string {
  return path.replace(/\\/g, "/");
}

export function basename(path: string): string {
  const trimmed = slash(path).replace(/\/+$/, "") || "/";
  if (/^[A-Za-z]:$/.test(trimmed)) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "/";
}

export function listDir(path: string): Promise<DaemonFsEntry[]> {
  return requireDaemonClient().call<DaemonFsEntry[]>("fs.listDir", { path });
}

export async function createPath(
  parent: string,
  name: string,
  isDir: boolean,
): Promise<string> {
  const res = await requireDaemonClient().call<{ path: string }>(
    "fs.createPath",
    { parent, name, isDir },
  );
  return slash(res.path);
}

export async function renamePath(path: string, name: string): Promise<string> {
  const res = await requireDaemonClient().call<{ path: string }>(
    "fs.renamePath",
    { path, name },
  );
  return slash(res.path);
}

export async function deletePath(path: string): Promise<void> {
  await requireDaemonClient().call("fs.deletePath", { path });
}

export async function readTextFile(path: string): Promise<string> {
  const doc = await requireDaemonClient().call<DaemonDocumentResponse>(
    "fs.readDocument",
    { path },
  );
  if (doc.kind !== "text") {
    throw new Error(`Cannot read non-text document (${doc.kind}): ${path}`);
  }
  return doc.text;
}

export async function readBinaryFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await requireDaemonClient().call<DaemonDocumentResponse>(
    "fs.readDocument",
    { path },
  );
  if (doc.kind === "image") {
    return base64ToBytes(doc.dataBase64);
  }
  if (doc.kind === "text") {
    return new TextEncoder().encode(doc.text);
  }
  throw new Error(`Binary preview unsupported (${doc.kind}): ${path}`);
}

export async function writeTextFile(
  path: string,
  content: string,
): Promise<void> {
  await requireDaemonClient().call("fs.writeFile", { path, content });
}
