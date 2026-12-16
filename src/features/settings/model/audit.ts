import { invoke } from "@tauri-apps/api/core";

export type AuditEvent = {
  id: number;
  ts: number;
  actor: string;
  sessionId?: string;
  event: string;
  payload: unknown;
  prevHash: string;
  hash: string;
};

export type AuditVerification = {
  valid: boolean;
  count: number;
  brokenAt?: number;
  reason?: string;
};

export type AuditExport = {
  path: string;
  count: number;
  verification: AuditVerification;
};

export type AuditFilter = {
  event?: string;
  sessionId?: string;
  query?: string;
  limit?: number;
};

export const AUDIT_EVENT_OPTIONS = [
  "session.created",
  "session.deleted",
  "turn.started",
  "turn.finished",
  "approval.requested",
  "approval.resolved",
  "permission.changed",
  "budget.warning",
  "budget.stopped",
  "update.installed",
  "plugin.installed",
  "plugin.exported",
  "webhook.delivered",
  "webhook.failed",
  "teams.delivered",
  "teams.failed",
  "teams.approval_resolved",
  "license.activated",
  "license.deactivated",
  "license.founder_claimed",
  "run.queued",
  "run.started",
  "run.finished",
  "pulse.approval_requested",
  "pulse.approval_resolved",
] as const;

function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

export async function appendAuditEvent(input: {
  actor: string;
  sessionId?: string;
  event: string;
  payload?: unknown;
}): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("audit_append", {
      input: {
        actor: input.actor,
        sessionId: input.sessionId,
        event: input.event,
        payload: input.payload ?? {},
      },
    });
  } catch {
    // Background audit persistence is best-effort; never break the audited
    // user action when the database is temporarily unavailable.
  }
}

export function listAuditEvents(
  filter: AuditFilter = {},
): Promise<AuditEvent[]> {
  return invoke<AuditEvent[]>("audit_list", { filter });
}

export function verifyAuditLog(): Promise<AuditVerification> {
  return invoke<AuditVerification>("audit_verify");
}

export function exportAuditJsonl(path: string): Promise<AuditExport> {
  return invoke<AuditExport>("audit_export", { path });
}
