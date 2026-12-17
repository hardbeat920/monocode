# PulseCode public roadmap

Last updated: 2026-12-17

This roadmap is a direction, not a dated contract. Priorities can change as we
learn from operators. Section definitions:

- **Now** — available in the current beta build.
- **Next** — actively being built or validated; no dates promised.
- **Later** — wanted, not started; order is not fixed.
- **Not planned** — intentional non-goals for the current strategy.

## Now

- Windows-native desktop workspace with 26+ agent CLIs and parallel Git worktrees.
- Pulse orchestration with dependency DAGs, scoped workers, and run caps.
- Per-CLI permission policies, approval gates, audit log export, and cost/token budgets.
- Android companion with push approvals, biometric confirmation, and diff review.
- Self-hosted end-to-end encrypted relay for phone sessions.
- `pulsecode` CLI and MCP server for local scripts and MCP clients.
- Outbound webhooks, Microsoft Teams approval cards, and Skill Pack import/export.
- Signed updater artifacts, SHA-256 checksums, SBOM, winget manifest, portable ZIP, and local diagnostics export.
- Public comparison pages, migration guides, and pricing page with pilot waitlist.

## Next

- Billing sandbox and signed license fulfillment (prices stay unannounced until it passes).
- Team pilot with design partners and a 30-day feedback cycle.
- Live Microsoft Teams webhook verification and physical Android approval pass.
- Winget public submission and Windows Authenticode signing when the certificate is funded.

## Later

- Hosted end-to-end encrypted relay, cross-device sync, and shared sessions.
- Team automations, shared approval queues, organization audit view, budgets, and roles.
- SSO, SCIM, MDM, and retention controls for enterprise deployments.
- macOS and Linux builds after the Windows wedge has 90 days of signal.
- Public community space (Discord or equivalent) once the owner creates and moderates it.
- Domain cutover to a dedicated PulseCode domain.

## Not planned

- Making the core source code public.
- Reselling model tokens or hosting models.
- Becoming a general-purpose cloud agent platform.
- A full mobile terminal; the phone stays focused on approvals, chat, and diff review.
- Custom tax and accounting back office; a merchant of record will handle tax.
- Paywalling or removing features that are already free in the beta.

## Request a feature

Email itisaddy7@gmail.com with the subject `PulseCode feature request` and tell us:
the workflow you are trying to run, your team size, and what you use today.
