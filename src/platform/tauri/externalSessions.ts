import { invoke } from "@tauri-apps/api/core";
import type {
  ExternalSessionSummary,
  ExternalSessionTranscript,
} from "../../integrations/harness";

export async function listDiskExternalSessions(options?: {
  projectCwd?: string;
  harnesses?: string[];
  query?: string;
  limit?: number;
}): Promise<ExternalSessionSummary[]> {
  return invoke<ExternalSessionSummary[]>("external_sessions_list", {
    projectCwd: options?.projectCwd ?? null,
    harnesses: options?.harnesses ?? null,
    query: options?.query ?? null,
    limit: options?.limit ?? null,
  });
}

export async function readDiskExternalSession(
  harness: string,
  providerSessionId: string,
  cwd?: string,
): Promise<ExternalSessionTranscript> {
  return invoke<ExternalSessionTranscript>("external_session_read", {
    harness,
    providerSessionId,
    cwd: cwd ?? null,
  });
}
