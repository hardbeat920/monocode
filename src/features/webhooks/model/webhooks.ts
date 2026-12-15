import { invoke } from "@tauri-apps/api/core";

export type WebhookEventKind =
  | "session.finished"
  | "approval.requested"
  | "approval.resolved"
  | "pr.created"
  | "ci.failed";

export const WEBHOOK_EVENT_LABELS: Record<WebhookEventKind, string> = {
  "session.finished": "Session finished",
  "approval.requested": "Approval requested",
  "approval.resolved": "Approval resolved",
  "pr.created": "Pull request created",
  "ci.failed": "CI failed",
};

export type WebhookConfig = {
  enabled: boolean;
  url: string;
  secretSet: boolean;
  events: WebhookEventKind[];
};

export type WebhookDelivery = {
  id: string;
  event: string;
  url: string;
  status: "delivered" | "failed";
  attempts: number;
  statusCode: number | null;
  error: string | null;
  at: number;
};

/** Fire-and-forget: a missing or disabled endpoint never affects app work. */
export function dispatchWebhook(
  kind: WebhookEventKind,
  data: Record<string, unknown>,
): void {
  if (
    typeof window === "undefined" ||
    !("__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>))
  ) {
    return;
  }
  void invoke("webhooks_dispatch", { kind, data }).catch(() => undefined);
}

export function getWebhookConfig(): Promise<WebhookConfig> {
  return invoke<WebhookConfig>("webhooks_get");
}

export function saveWebhookConfig(input: {
  enabled: boolean;
  url: string;
  secret?: string;
  events: WebhookEventKind[];
}): Promise<WebhookConfig> {
  return invoke<WebhookConfig>("webhooks_save", { config: input });
}

export function generateWebhookSecret(): Promise<string> {
  return invoke<string>("webhooks_generate_secret");
}

export function getWebhookLog(): Promise<WebhookDelivery[]> {
  return invoke<WebhookDelivery[]>("webhooks_log");
}

export function testWebhook(): Promise<WebhookDelivery> {
  return invoke<WebhookDelivery>("webhooks_test");
}
