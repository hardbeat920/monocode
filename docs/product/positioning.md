# PulseCode Positioning

Status: active · 2026-12-15  
Owner: product  
Use this file as the source of truth for README, website, docs, pricing, and release copy.

## One-liner

**PulseCode is the Windows-native, approval-first agent workspace for teams that need governed local execution.**

## Ideal customer

Windows developer teams (5–200 engineers), agencies, and regulated or enterprise environments that:

- cannot standardize on a Mac-only tool,
- do not want to self-host or maintain an open-source stack,
- need an auditable approval path for agent commands,
- want to keep agent subscriptions, credentials, and code on their own machines.

## Three proof points

1. **Windows-native deployment** — native Tauri 2 app, signed updater artifacts, and a Windows-first workflow.
2. **Approval-first remote operation** — answer pending tool prompts from Android over a self-hosted E2EE relay, with per-CLI access modes.
3. **One workspace, many agents** — 26+ providers, isolated Git worktrees, issue-to-PR flow, and no per-agent tool sprawl.

## What PulseCode is not

- Not an open-source project.
- Not a model or an inference provider.
- Not a cloud sandbox provider.
- Not a full mobile IDE; the phone is for approval, chat, and review.

## Non-goals for the current plan

- Open-sourcing the core.
- Owning a general-purpose cloud agent platform.
- macOS/Linux GA builds in the next 90 days.
- A full mobile terminal.
- A custom tax and accounting back office.

## Banned claims

Never use these in public copy unless the claim is measured and approved:

- “open source”, “open-source”, “OSS”.
- “rebrand”, “renamed”, “formerly”, or any previous product name.
- “faster”, “lighter”, “lower memory” without a published benchmark and methodology.
- “secure” without naming the specific control (signed updates, E2EE, audit log, etc.).
- “unlimited” for paid resources unless the plan actually has no fair-use limit.
- “free forever” for features that are not in the Free tier.
- Any repository URL, internal file path, or private host in user-facing copy.

## Competitor one-liners

- **Orca** — open-source agent IDE with the broadest ecosystem and community.
- **Paseo** — open-source, cross-device, self-hosted agent development environment.
- **Emdash** — open-source desktop ADE with deep issue and CI integrations.
- **Conductor** — polished, Mac-first, paid cloud workflow for parallel agents.

## Distribution

- Windows NSIS per-user installer, installer-free portable ZIP, and a winget
  manifest. Public winget submission is pending; the version-pinned download
  route keeps the backing repository out of the manifest.
- The updater artifact is signed and verified by the app. The NSIS installer is
  not Authenticode-signed in the free release path, so SmartScreen may warn
  until a paid certificate is funded.
- Public local control is `pulsecode-cli` for scripts and MCP clients. It talks
  to the running daemon; it does not add a cloud endpoint.

## Surfaces

- README first screen: one-liner + three proof points.
- Website hero: one-liner; no feature dump above the fold.
- Pricing: free during beta; paid plans announced with the Team release.
- Release notes: what the product does now; never how it changed names.
- Security page: controls, data flow, disclosure, supported versions.
