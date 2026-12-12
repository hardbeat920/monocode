import { invoke } from "@tauri-apps/api/core";
import {
  DaemonRpcClient,
  type DaemonStatus,
  type PathMapDirection,
  type RemoteDaemonInfo,
  type RemoteDaemonSummary,
  type WorkspacePathMapping,
} from "./client";

export function getDaemonStatus(): Promise<DaemonStatus> {
  return invoke<DaemonStatus>("daemon_status");
}

export function setDaemonServiceMode(enabled: boolean): Promise<DaemonStatus> {
  return invoke<DaemonStatus>("daemon_set_service_mode", { enabled });
}

export function stopDaemon(): Promise<void> {
  return invoke<void>("daemon_stop");
}

export function attachRemoteDaemon(params: {
  target: string;
  sshPort?: number | null;
  remotePort: number;
  token: string;
  mappings?: WorkspacePathMapping[];
}): Promise<RemoteDaemonInfo> {
  return invoke<RemoteDaemonInfo>("daemon_remote_attach", {
    target: params.target,
    sshPort: params.sshPort ?? null,
    remotePort: params.remotePort,
    token: params.token,
    mappings: params.mappings ?? null,
  });
}

export function listRemoteDaemons(): Promise<RemoteDaemonSummary[]> {
  return invoke<RemoteDaemonSummary[]>("daemon_remote_list");
}

export function detachRemoteDaemon(id: string): Promise<boolean> {
  return invoke<boolean>("daemon_remote_detach", { id });
}

export function mapRemoteDaemonPath(
  id: string,
  path: string,
  direction: PathMapDirection,
): Promise<string> {
  return invoke<string>("daemon_remote_map_path", { id, path, direction });
}

export async function connectRemoteDaemonFromTauri(params: {
  target: string;
  sshPort?: number | null;
  remotePort: number;
  token: string;
  mappings?: WorkspacePathMapping[];
}): Promise<{ info: RemoteDaemonInfo; client: DaemonRpcClient }> {
  const info = await attachRemoteDaemon(params);
  const client = new DaemonRpcClient(info.wsUrl, info.token);
  await client.connect();
  return { info, client };
}

export async function connectDaemonFromTauri(): Promise<DaemonRpcClient> {
  const status = await getDaemonStatus();
  if (!status.connected || !status.wsUrl || !status.token) {
    throw new Error("PulseCode daemon is not running");
  }
  const client = new DaemonRpcClient(status.wsUrl, status.token);
  await client.connect();
  return client;
}
