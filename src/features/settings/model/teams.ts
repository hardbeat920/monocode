import {
  connectDaemonFromTauri,
  getActiveDaemonClient,
  isTauriRuntime,
  setActiveDaemonClient,
  type DaemonRpcTransport,
} from "../../../platform/daemon";

export type TeamsConfigView = {
  enabled: boolean;
  webhookUrl: string;
  secretSet: boolean;
  callbackBaseUrl: string;
};

export type TeamsDelivery = {
  status: "delivered" | "failed";
  statusCode: number | null;
  attempts: number;
  error: string | null;
};

async function daemonClient(): Promise<DaemonRpcTransport> {
  let client = getActiveDaemonClient();
  if (!client && isTauriRuntime()) {
    client = await connectDaemonFromTauri();
    setActiveDaemonClient(client);
  }
  if (!client) {
    throw new Error("PulseCode daemon is not connected");
  }
  return client;
}

export async function getTeamsConfig(): Promise<TeamsConfigView> {
  return (await daemonClient()).call<TeamsConfigView>("teams.getConfig");
}

export async function saveTeamsConfig(input: {
  enabled: boolean;
  webhookUrl: string;
  sharedSecret?: string;
  callbackBaseUrl: string;
}): Promise<TeamsConfigView> {
  return (await daemonClient()).call<TeamsConfigView>("teams.save", input);
}

export async function generateTeamsSecret(): Promise<string> {
  return (await daemonClient()).call<string>("teams.generateSecret");
}

export async function testTeams(): Promise<TeamsDelivery> {
  return (await daemonClient()).call<TeamsDelivery>("teams.test");
}
