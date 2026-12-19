# Outbound webhooks

PulseCode can POST signed JSON events to one endpoint you control. The endpoint,
secret and delivery log stay on this machine. Nothing is proxied through a
PulseCode service.

## Setup

Settings → Workspace → **Webhooks**.

1. Enter an HTTPS endpoint. `http://localhost` is accepted for local testing.
2. **Generate secret** and copy it into your receiver. It is shown once; only
   the fact that a secret exists is shown after that.
3. Choose events and enable the integration.
4. **Send test** writes one delivery to the recent-deliveries table.

The secret is stored in the app data folder (`webhooks.json`). On Unix the file
is written with mode `0600`; on Windows it inherits the user-profile ACL. Delete
that file or rotate the secret if it leaks.

## Events

| Type | When |
| --- | --- |
| `session.finished` | A session turn finishes |
| `approval.requested` | An agent asks for a tool approval |
| `approval.resolved` | The user allows or denies it |
| `pr.created` | `gh pr create` succeeds from PulseCode |
| `ci.failed` | Fetched GitHub checks contain a failed check for a new head |

Payload:

```json
{
  "id": "evt_8f14e45fceea167a5a36dedd4bea2543",
  "type": "approval.requested",
  "createdAt": 1765800000000,
  "data": {
    "sessionId": "abc",
    "requestId": 7,
    "title": "Fix login",
    "harness": "codex",
    "cwd": "C:/repo"
  }
}
```

## Signature

The signature is HMAC-SHA256 over the **exact request body bytes**:

```text
X-PulseCode-Signature: sha256=<hex>
```

Verify before parsing:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(rawBody, secret, header) {
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(header ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}
```

```python
import hmac, hashlib

def verify(raw_body: bytes, secret: str, header: str | None) -> bool:
    expected = "sha256=" + hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header or "")
```

Use the raw body, not a re-serialized object: key order and whitespace are part
of the signed bytes.

## Delivery

- One attempt plus up to **3 retries** per event.
- **10 second** timeout per attempt.
- Any `2xx` is success; redirects are not followed.
- The recent-deliveries table keeps the last 50 attempts in memory. It is not
  persisted across restarts.
- The log shows only `scheme://host`, never the path or query, because webhook
  URLs often embed a token.

## Why no inbound webhooks

Inbound calls would need a public listener and an auth model on a desktop app.
Outbound-only keeps the app behind the user's firewall. Use the public CLI or MCP
server for local automation instead.
