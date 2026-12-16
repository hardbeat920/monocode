# Microsoft Teams approvals

PulseCode can post pending orchestrator decision gates to Microsoft Teams as an
Adaptive Card with **Approve** and **Deny** buttons. The buttons open a signed,
expiring callback URL handled by the local PulseCode daemon; approving or
denying resolves the same gate through the orchestrator `respondGate` path as
the desktop sidebar.

## Setup

1. In the Teams channel, create a **Workflows** webhook (Microsoft 365
   connector "When a webhook request is received" or "Post card in a chat or
   channel") and copy its HTTPS URL.
2. In PulseCode, open **Settings → Webhooks → Microsoft Teams approvals**.
3. Click **Generate secret**. The secret is stored locally in the daemon
   database and signs callback tokens with HMAC-SHA256.
4. Enter the Teams webhook URL.
5. Enter a **Public callback base URL** that reaches this daemon from Teams:
   - In production, use an HTTPS reverse proxy or tunnel URL that forwards
     `GET /teams/approval?token=…` to the daemon port.
   - When left blank, the card uses `http://127.0.0.1:<daemon-port>`, which is
     only useful for local testing on the same machine.
6. Enable Teams approvals, click **Save**, then **Send test**.

## Card behavior

When `orchestrator.requestGate` pauses a run, the daemon posts:

```json
{
  "type": "message",
  "attachments": [
    {
      "contentType": "application/vnd.microsoft.card.adaptive",
      "content": { "type": "AdaptiveCard", "actions": ["Approve", "Deny"] }
    }
  ]
}
```

The card shows the task summary, task id, gate kind, and the gated action. Each
action is an `Action.OpenUrl` carrying a token bound to `taskId`, `gateId`,
`decision` (`allow` or `deny`), and an expiry (24 hours). Tokens are
HMAC-SHA256 signed with the shared secret and verified in constant time.

## Callback and safety

- `GET /teams/approval?token=…` verifies the signature and expiry before
  touching the orchestrator. Invalid, tampered, expired, or replayed links
  return `400` and do not change task state.
- A valid callback calls `respond_gate`, which rejects gates that are no
  longer pending, so a link cannot be replayed after it has been used.
- Responses are plain HTML with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, and `Content-Security-Policy: default-src 'none'`.
- Delivery failures are retried up to three times and recorded as
  `teams.delivered` / `teams.failed` audit events. Resolved callbacks add
  `teams.approval_resolved`. The shared secret and webhook URL are never
  written to the audit payload.
- The daemon only accepts the callback route on its authenticated-adjacent
  local listener; Teams requests are validated by the signed token, not by the
  daemon auth token.

## Verification record

- Local end-to-end test (`crates/pulsecode-daemon/tests/teams.rs`): a local
  webhook receiver captures the Adaptive Card, extracts the signed Approve
  URL, calls the daemon callback over HTTP, and verifies the gate becomes
  `allowed` while a replay is rejected with `400`.
- Unit tests cover card content, HMAC tamper rejection, expiry, delivery
  retries, URL validation, and config persistence.
- A live Teams channel webhook delivery was **not** performed in this
  environment because no Teams Workflow URL or Microsoft tenant credentials
  were supplied. Use **Send test** after setup, and record the delivery result
  in the audit log before relying on it in production.

## Limitations

- Only daemon orchestrator decision gates are posted; local desktop
  orchestration gates stay in-app unless they are routed through the daemon
  orchestrator RPCs.
- Teams Workflows webhooks accept posted cards but do not provide interactive
  bot callbacks; the buttons work by opening the signed callback URL in the
  user's browser. The callback base URL must therefore be reachable from the
  user's Teams client.
