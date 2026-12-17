# Closed-Source Growth Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Phase 0 implemented; Phase 1 free scope implemented; Phase 2 CLI, MCP and skill packs implemented; Phase 3 governance tasks 3.1–3.6 implemented (3.5 live Teams webhook verification pending credentials); Phase 4 tasks 4.1–4.3 implemented (4.1 physical Android device check pending); Phase 5.1–5.3 and 5.5 implemented · 2026-12-17 · Phase 5.4 pending billing provider credentials · Phase 6 pending
**Goal:** Grow PulseCode from a feature-complete Windows ADE into a credible closed-source, Windows-first, governed agent workspace that teams can deploy and trust.

**Architecture:** Three layers, shipped in order: (1) trust and Windows distribution, (2) open protocol around a closed core, (3) enterprise governance and a focused mobile wedge. Product breadth stays agent-agnostic; differentiation comes from Windows deployment, approval-first remote control, and auditable execution.

**Tech Stack:** Tauri 2 + Rust (`src-tauri`, `crates/pulsecode-*`), React/TypeScript (`src/`), Next.js website (`website/`), Expo Android companion (`mobile/`), Node release scripts (`scripts/`), GitHub Actions.

**Spec:** This document is both the strategy and the implementation plan. It is based on the 2026-12-15 competitor review (Orca, Paseo, Emdash, Conductor) and the current `v0.2.0` codebase.

---

## Global Constraints

- **Closed source stays closed.** Do not open-source the core, publish the private repo, or add an OSS license.
- **Windows x64 first.** Android companion is the second platform. macOS/Linux are exploration only, not committed in this plan.
- **Domain work is Phase 6.** The owner executes it last. No task before Phase 6 may block on a custom domain or rename release URLs.
- **Local-first by default.** No required cloud account, no default telemetry, no code upload to PulseCode servers. E2EE relay stays optional.
- **No release bypasses.** `git push` runs `.githooks/pre-push`; never use `--no-verify`, never change `core.hooksPath`, never publish a release by hand.
- **Public copy rules.** Website, README, changelog, release notes, and `latest.json` describe what the product does now. Never mention a rebrand, rename, or legacy brand names.
- **Measured claims only.** No performance, security, or market claim ships without a reproducible measurement or a cited source.
- **Each phase ends with a shippable artifact.** Do not accumulate half-finished work across phases.

## Non-Goals (next 90 days)

- Open-sourcing any part of the core.
- Owning and operating a general-purpose cloud agent platform.
- Full mobile terminal emulator. The mobile wedge is approvals, chat, and diff review.
- A complete billing back office. Phase 5 ships a billing sandbox and offline license fulfillment; tax/accounting stays with the merchant of record.
- macOS/Linux GA builds.
- Replacing the existing release gate or version flow.

## Baseline (verified 2026-12-15)

| Area | Current state |
|---|---|
| Release | `v0.2.0`, published, Windows NSIS + Android APK |
| Desktop | Windows x64, Tauri 2 + Rust daemon + React UI |
| Mobile | Android companion, QR pairing, E2EE relay, tool approvals |
| Agents | 26+ CLI/ACP providers, custom providers |
| Core workflow | Parallel worktrees, sessions, chat/terminal, editor, diff, commit/push/PR, CI repair, preview + element picker |
| Automation | Time, GitHub, GitLab, Linear, Jira, Azure DevOps triggers; issue inbox |
| Remote | SSH daemons, E2EE web relay |
| Distribution | `pulsecode-one.vercel.app`, release assets on GitHub |
| Trust surface | No public security page, no SBOM, no public checksums, no public CLI/plugin API |
| Community | Closed source, no public repo/community surface |
| Competitor snapshot | Orca: MIT, 183.8k GitHub stars, Win/Mac/Linux + iOS/Android. Paseo: Apache-2.0, 28.1k stars, desktop/mobile/web/CLI. Emdash: Apache-2.0, 6.4k stars, 34 agents. Conductor: closed source, macOS only, paid cloud |

## Positioning

> **PulseCode is the Windows-native, approval-first agent workspace for teams that need governed local execution.**

**Ideal customer:** Windows developer teams (5–200 engineers), agencies, and regulated/enterprise environments that cannot standardize on a Mac-only tool, do not want to self-host an open-source stack, and need an auditable approval path for agent commands.

**Three proof points to defend in every surface:**

1. **Native Windows deployment** — signed installer, portable mode, winget, enterprise packaging, WSL/PowerShell aware.
2. **Approval-first remote operation** — phone approvals, E2EE relay, per-CLI permissions, audit trail.
3. **One workspace, many agents** — 26+ providers, isolated worktrees, issue-to-PR flow, no per-agent tool sprawl.

**What PulseCode is not:** not an open-source project, not a model, not a cloud sandbox provider, not a full mobile IDE.

## Pricing and Packaging Policy

**Current state:** PulseCode is free. There is no account, no license check, and no paid feature gate. The public pricing page must say:

> **PulseCode is free during beta. Pro, Team, and Enterprise pricing will be announced with the Team release. Join the pilot to get early access and founder pricing.**

Do not publish a price, countdown, or “offer ends” date until the Team features and billing sandbox are working. “Announced soon” is honest only while the paid value is being built.

**Founder promise:** every feature available in the app today stays free for existing installs. New collaboration, governance, and enterprise features are paid. No data lock, no forced account, no offline break, no removal of an existing Free feature.

### Target tiers (internal; publish only when billing is live)

| | **Free** | **Pro** | **Team** | **Enterprise** |
|---|---|---|---|---|
| **Price** | $0 forever | $12/mo or $99/yr | $29/seat/mo or $290/yr | from $10k/yr, annual |
| **Who** | individual, local | power user, consultant | 3–50 engineers | 50+, regulated |
| **Agents** | all 26+ | all | all | all |
| **Worktrees / sessions** | unlimited local | unlimited local | unlimited | unlimited |
| **Devices** | 1 desktop + 1 phone | 3 desktops + phones | per seat | per seat |
| **Sync / relay** | local only | hosted E2EE relay, cross-device | team relay, shared sessions | self-hosted relay |
| **Automation** | local schedules, issue triggers | advanced webhooks, templates | shared automations, approvals | policy-driven |
| **Governance** | basic approvals | per-CLI policies | audit log, budgets, roles, Teams | SSO, SCIM, MDM, retention |
| **Support** | community | email | priority | dedicated + SLA |
| **Updates** | stable | stable + beta | stable + beta | LTS channel |

**Rules:**

- **Do not charge for the core local workflow.** Orca, Paseo, and Emdash are free/open source; charging for worktrees, agents, chat, diff, or PR would kill adoption.
- **Charge for what open source does not give easily:** hosted relay convenience, team collaboration, audit, policy, SSO/MDM, support, and LTS.
- **No token markup.** Users bring their own agent subscriptions and keys. PulseCode never resells model tokens.
- **No forced cloud.** Free works fully offline. Paid sync is optional.
- **No feature removal from Free.** Existing Free features stay Free; new paid features are additive.
- **Founder pricing:** installs before the public announcement get 12 months of Pro at no cost, then choose Free or Pro. Design partners get Team free during the pilot.
- **Price positioning:** Pro under Paseo Hub’s $15/seat; Team under Conductor’s $50/mo Pro. Do not race to $5; it signals a hobby tool and cannot fund support.

### Billing and license mechanics

- **Merchant of record:** Paddle or Lemon Squeezy. They handle VAT/sales tax and global payment methods. Do not build a custom tax back office.
- **License key:** Ed25519-signed JSON with `v`, `plan`, `seats`, `expires`, `features`, `licensee`, `keyId`. The app verifies the signature locally with an embedded public key.
- **Offline-first:** Free needs no license. Pro/Team work offline for 14 days after the last successful activation; after that they fall back to Free, never lock data.
- **Trials:** 14-day Pro trial without a card; 30-day Team pilot with a human onboarding call.
- **Refunds:** 30 days, no questions. Cancel anytime; access continues to the end of the paid period.
- **Existing users:** founder license applied automatically by install date or a one-time claim in Settings.

### Announcement plan

1. **Now:** `/pricing` says “Free during beta; paid plans announced with the Team release.” Collect pilot emails only.
2. **Phase 3:** ship entitlements, offline license verification, and the founder claim flow. Keep the public page price-free.
3. **Phase 5:** run a 30-day Team pilot with 3 design partners; measure willingness to pay.
4. **After pilot:** publish prices, start billing in sandbox, then live. Give existing users 30 days’ notice and founder pricing.
5. **Never:** fake countdowns, forced account creation, surprise paywalls, or disabling local features on expiry.

### Pricing metrics (targets, validate with the pilot)

| Metric | Target |
|---|---|
| Free → Pro conversion | 3–5% |
| Team pilot → paid | 30–50% |
| Monthly logo churn | < 3% |
| Net revenue retention | > 110% |
| Support cost per paid account | measured; must fall with self-serve docs |

## Success Metrics (provisional; set final numbers after baseline instrumentation)

| Metric | 90-day target |
|---|---|
| Design partners using weekly | 3 |
| Paid pilots signed | 2 |
| Activation: first agent run completed | ≥ 50% of new installs |
| 30-day retention of activated users | ≥ 25% |
| Crash-free sessions | ≥ 99.5% |
| Cold start (Windows x64) | measured and published; no regression |
| RAM with 8 live sessions | measured and published; no regression |
| Enterprise/security conversations | 10 |

## Phase Map

```mermaid
flowchart LR
  P0[Phase 0<br/>Foundation] --> P1[Phase 1<br/>Windows trust & distribution]
  P0 --> P2[Phase 2<br/>Open protocol]
  P1 --> P3[Phase 3<br/>Governance]
  P2 --> P3
  P3 --> P4[Phase 4<br/>Mobile & performance]
  P4 --> P5[Phase 5<br/>GTM]
  P5 --> P6[Phase 6<br/>Domain & URLs<br/>owner, last]
```

**Assumed capacity:** 1–2 engineers + part-time design/GTM. Solo execution doubles the calendar time.

---

## Phase 0 — Foundation (Week 1)

### Task 0.1: Positioning and claims sheet

**Files:**
- Create: `docs/product/positioning.md`
- Modify: `README.md`
- Modify: `website/src/lib/site.ts`

**Interfaces:**
- Produces: the canonical one-liner, ICP, three proof points, and banned-claims list used by all later copy.

- [ ] **Step 1: Write `docs/product/positioning.md`** with these exact sections: one-liner, ideal customer, three proof points, non-goals, banned claims, competitor one-liners.
- [ ] **Step 2: Add the banned-claims list** — no “open-source”, no “rebrand/formerly”, no legacy brand names, no unmeasured “faster/lighter” claims.
- [ ] **Step 3: Align `README.md`** so its first screen uses the one-liner and the three proof points; keep the existing feature list.
- [ ] **Step 4: Align `website/src/lib/site.ts`** tagline with the one-liner. Do not change download URLs in this phase.
- [ ] **Step 5: Verify copy**

```bash
npm run check:web
rg -ni 'open[- ]source|rebrand|formerly|monocode|monos' website/src README.md
```

Expected: `check:web` passes; the `rg` hits, if any, are only internal identifiers explicitly allowed by `scripts/push-gate.mjs`.

- [ ] **Step 6: Commit**

```bash
git add docs/product/positioning.md README.md website/src/lib/site.ts
git commit -m "docs: lock closed-source positioning and claims"
```

### Task 0.2: Public security and trust page

**Files:**
- Create: `website/src/app/security/page.tsx`
- Create: `website/public/.well-known/security.txt`
- Create: `SECURITY.md`
- Modify: `website/src/app/page.tsx` (footer link)

**Interfaces:**
- Produces: `/security` page and `/.well-known/security.txt`; later release tasks link SBOM and checksums here.

- [ ] **Step 1: Write the security page** with these sections: architecture diagram (Tauri UI, Rust daemon, local SQLite, optional E2EE relay), data flow, telemetry defaults, update signing, vulnerability disclosure, supported versions, SBOM/checksums placeholder link.
- [ ] **Step 2: Write `SECURITY.md`** with reporting email, 90-day disclosure window, supported versions table, and “do not open public issues for vulnerabilities”.
- [ ] **Step 3: Write `security.txt`** with `Contact`, `Expires`, `Preferred-Languages`, `Canonical`.
- [ ] **Step 4: Add the footer link** to `/security` on `website/src/app/page.tsx`.
- [ ] **Step 5: Verify**

```bash
npm --prefix website exec -- tsc --noEmit
npm run check:web
```

Expected: both pass; `/security` renders without a client error.

- [ ] **Step 6: Commit**

```bash
git add SECURITY.md website/public/.well-known/security.txt website/src/app/security/page.tsx website/src/app/page.tsx
git commit -m "docs: publish security and trust surface"
```

### Task 0.3: Release checksums and SBOM

**Files:**
- Create: `scripts/generate-checksums.mjs`
- Create: `scripts/generate-checksums.test.mjs`
- Create: `scripts/generate-sbom.mjs`
- Modify: `.github/workflows/windows-release.yml`
- Modify: `scripts/publish-release.mjs`
- Modify: `scripts/push-gate.mjs`
- Modify: `scripts/push-gate.test.mjs`

**Interfaces:**
- Produces: `SHA256SUMS` and `pulsecode-<version>.cdx.json` next to the installer, APK, and `latest.json`; gate refuses a release with missing or mismatched checksums.

- [ ] **Step 1: Write the failing checksum test** in `scripts/generate-checksums.test.mjs`: a temp dir with two files yields a sorted `SHA256SUMS` with two lines, 64-hex digest, two spaces, and basename.
- [ ] **Step 2: Run it and confirm it fails**

```bash
node --test scripts/generate-checksums.test.mjs
```

Expected: FAIL because the script does not exist.

- [ ] **Step 3: Implement `scripts/generate-checksums.mjs`** using `node:crypto`, sorted basenames, LF endings, no BOM.
- [ ] **Step 4: Run the test**

```bash
node --test scripts/generate-checksums.test.mjs
```

Expected: PASS.

- [ ] **Step 5: Implement `scripts/generate-sbom.mjs`** to produce CycloneDX JSON from `package-lock.json`, `mobile/package-lock.json`, and `Cargo.lock`; pin the tool version; fail if any lockfile is missing.
- [ ] **Step 6: Wire both into the Windows release workflow** after the artifacts exist and before `latest.json` is written.
- [ ] **Step 7: Add the gate check** in `scripts/push-gate.mjs --verify-release <version>`: `SHA256SUMS` exists, every listed file exists, digests match, SBOM exists and parses.
- [ ] **Step 8: Add gate tests** for missing checksum, wrong digest, malformed SBOM.
- [ ] **Step 9: Run the checks**

```bash
node --test scripts/generate-checksums.test.mjs scripts/push-gate.test.mjs
```

Expected: tests pass. The full `--verify-release 0.2.0` check runs on the next release, after the release prep generates checksums and the SBOM for the new artifact set.

- [ ] **Step 10: Commit**

```bash
git add scripts/generate-checksums.mjs scripts/generate-checksums.test.mjs scripts/generate-sbom.mjs scripts/publish-release.mjs scripts/push-gate.mjs scripts/push-gate.test.mjs .github/workflows/windows-release.yml
git commit -m "release: add checksums and SBOM"
```

---

## Phase 1 — Windows Trust and Distribution (Weeks 2–4)

**Free-scope status (2026-12-15):** Task 1.1 (winget manifest + portable ZIP) and
Task 1.4 (enterprise deployment docs) are implemented. Task 1.2 has the install
matrix and an ARM64 no-go result. Task 1.3 (Authenticode) is blocked: free OSS
signing programs exclude closed-source projects, so the installer stays unsigned
until a paid Azure Trusted Signing / commercial certificate is funded.

### Task 1.1: winget manifest and portable ZIP

**Files:**
- Create: `packaging/winget/PulseCode.PulseCode.yaml`
- Create: `packaging/winget/PulseCode.PulseCode.installer.yaml`
- Create: `packaging/winget/PulseCode.PulseCode.locale.en-US.yaml`
- Create: `scripts/generate-winget-manifest.mjs`
- Create: `scripts/generate-winget-manifest.test.mjs`
- Create: `scripts/package-portable.mjs`
- Modify: `.github/workflows/windows-release.yml`

**Interfaces:**
- Produces: a winget manifest per release and `PulseCode-<version>-portable.zip`; both reference the signed installer or the unpacked app.

- [ ] **Step 1: Write the failing manifest test** — given version `0.2.0` and SHA256 `abc`, the generated installer manifest contains `PackageIdentifier: PulseCode.PulseCode`, `PackageVersion: 0.2.0`, `InstallerSha256: abc`, `InstallerType: nullsoft`.
- [ ] **Step 2: Run it and confirm it fails**

```bash
node --test scripts/generate-winget-manifest.test.mjs
```

Expected: FAIL because the generator does not exist.

- [ ] **Step 3: Implement the generator** with deterministic YAML and no timestamps.
- [ ] **Step 4: Run the test**

```bash
node --test scripts/generate-winget-manifest.test.mjs
```

Expected: PASS.

- [ ] **Step 5: Implement `scripts/package-portable.mjs`** to copy the built app, resources, and a `README-portable.txt` into a ZIP; preserve the app data directory behavior.
- [ ] **Step 6: Build and smoke-test the portable ZIP** on Windows: unzip to a temp dir, launch, open a session, close.
- [ ] **Step 7: Submit the first manifest** to `microsoft/winget-pkgs` using the generated files; record the PR URL in `docs/product/positioning.md` under Distribution.
- [ ] **Step 8: Add the portable ZIP and winget manifest to the release assets** in `.github/workflows/windows-release.yml`.
- [ ] **Step 9: Commit**

```bash
git add packaging/winget scripts/generate-winget-manifest.mjs scripts/generate-winget-manifest.test.mjs scripts/package-portable.mjs .github/workflows/windows-release.yml
git commit -m "release: add winget manifest and portable build"
```

### Task 1.2: Windows install matrix and ARM64 spike

**Files:**
- Create: `docs/product/windows-install-matrix.md`
- Modify: `src-tauri/tauri.conf.json`
- Modify: `scripts/build-native.mjs`
- Modify: `.github/workflows/windows-release.yml`

**Interfaces:**
- Produces: documented support matrix for x64 installer, portable ZIP, winget, MSIX (if viable), and ARM64 (go/no-go).

- [ ] **Step 1: Write the matrix doc** with columns: package, architecture, silent install, auto-update, enterprise deployment, status.
- [ ] **Step 2: Spike ARM64** — attempt `cargo build --target aarch64-pc-windows-msvc` and `npx tauri build --target aarch64-pc-windows-msvc`; record the exact failure or success.
- [ ] **Step 3: If ARM64 builds**, add the target to the release matrix and smoke-test on Windows ARM (or document that only x64 CI is verified).
- [ ] **Step 4: If ARM64 does not build**, write the blocker and the estimated fix in the matrix; do not claim ARM64 support.
- [ ] **Step 5: Add MSIX decision** — only proceed if the existing NSIS flow can be wrapped without a second updater; otherwise mark “not planned”.
- [ ] **Step 6: Verify**

```bash
cargo check --workspace
npm run check:web
```

Expected: both pass.

- [ ] **Step 7: Commit**

```bash
git add docs/product/windows-install-matrix.md src-tauri/tauri.conf.json scripts/build-native.mjs .github/workflows/windows-release.yml
git commit -m "release: document Windows install matrix"
```

### Task 1.3: Authenticode signing and gate enforcement

**Files:**
- Modify: `src-tauri/tauri.conf.json`
- Modify: `scripts/push-gate.mjs`
- Modify: `scripts/push-gate.test.mjs`
- Modify: `.github/workflows/windows-release.yml`
- Reference: `docs/superpowers/plans/2026-12-13-windows-authenticode-signing.md`

**Interfaces:**
- Consumes: the signing approach and order from the deferred Authenticode plan.
- Produces: a gate that refuses an unsigned installer; a release artifact whose Authenticode signature is valid and issued to PulseCode.

- [ ] **Step 1: Implement the preferred `bundle.windows.signCommand`** from the deferred plan.
- [ ] **Step 2: Build one signed installer** and verify**

```powershell
Get-AuthenticodeSignature .\PulseCode_<version>_x64-setup.exe | Format-List Status, SignerCertificate
signtool verify /pa /v .\PulseCode_<version>_x64-setup.exe
```

Expected: `Status: Valid`; signer subject contains `PulseCode`.

- [ ] **Step 3: Add the gate check** in `scripts/push-gate.mjs --verify-release`: refuse if Authenticode is missing/invalid or the subject does not match.
- [ ] **Step 4: Add gate tests** for unsigned, invalid, and valid fixtures (mock the PowerShell output; do not require a real cert in unit tests).
- [ ] **Step 5: If the certificate is not yet available**, keep the gate check behind an explicit `--allow-unsigned` development flag that is rejected for `--verify-release`; never ship an unsigned release.
- [ ] **Step 6: Commit**

```bash
git add src-tauri/tauri.conf.json scripts/push-gate.mjs scripts/push-gate.test.mjs .github/workflows/windows-release.yml
git commit -m "release: require Authenticode signing"
```

### Task 1.4: Enterprise deployment documentation

**Files:**
- Modify: `website/src/app/docs/page.tsx`
- Create: `website/src/app/docs/enterprise/page.tsx`
- Modify: `website/src/app/docs/page.tsx` (link)

**Interfaces:**
- Produces: an enterprise deployment page covering silent install, Intune, proxy, offline, data directories, logs, update channel, and security contact.

- [ ] **Step 1: Write the enterprise page** with exact commands: `/S` install, uninstall, per-user vs per-machine, data dir `%APPDATA%\com.pulsecode.desktop`, log locations, proxy variables, offline update policy.
- [ ] **Step 2: Add an Intune section** with the Win32 app command line and detection rule.
- [ ] **Step 3: Add a “what is not supported yet” section** — SSO, MDM policy templates, audit export (link to Phase 3 tasks).
- [ ] **Step 4: Link the page from the docs index and the security page.**
- [ ] **Step 5: Verify**

```bash
npm --prefix website exec -- tsc --noEmit
npm run check:web
```

Expected: both pass.

- [ ] **Step 6: Commit**

```bash
git add website/src/app/docs/page.tsx website/src/app/docs/enterprise/page.tsx website/src/app/security/page.tsx
git commit -m "docs: add enterprise deployment guide"
```

---

## Phase 2 — Open Protocol Around a Closed Core (Weeks 3–7)

**Status (2026-12-16):** Task 2.1 (public CLI), Task 2.2 (MCP server), Task
2.3 (outbound webhooks) and Task 2.4 (skill packs, replacing the full plugin
API) are implemented. The CLI ships as `pulsecode-cli.exe`; the portable ZIP
also contains `bin/pulsecode.cmd`. The Windows NSIS installer bundles
`bin\pulsecode-cli.exe`, adds that directory to the per-user PATH on install,
and removes only that entry on uninstall; live install, reinstall, and
uninstall smoke passed on 2026-12-17 with a 2185-character PATH.

### Task 2.1: Public `pulsecode` CLI

**Files:**
- Create: `crates/pulsecode-cli/Cargo.toml`
- Create: `crates/pulsecode-cli/src/main.rs`
- Create: `crates/pulsecode-cli/src/args.rs`
- Create: `crates/pulsecode-cli/src/commands.rs`
- Create: `crates/pulsecode-cli/tests/cli.rs`
- Modify: `Cargo.toml` (workspace members)
- Modify: `scripts/build-native.mjs`
- Modify: `.github/workflows/windows-release.yml`
- Modify: `scripts/native-installer.nsi` (add `pulsecode.exe`)
- Reference: `crates/pulsecode-daemon/src/ctl.rs`, `src-tauri/src/control_cli.rs`

**Interfaces:**
- Consumes: `pulsecode_daemon::ctl::call_blocking(method, params, request_id, timeout)` and the daemon lock/token.
- Produces: `pulsecode.exe` with these commands:
  - `pulsecode status` → `system.health`
  - `pulsecode sessions list` → `sessions.list`
  - `pulsecode sessions read <id>` → `sessions.read`
  - `pulsecode sessions send <id> <text>` → `sessions.send`
  - `pulsecode worktrees list` → `worktrees.list`
  - `pulsecode worktrees create <branch>` → `worktrees.create`
  - `pulsecode approvals list` → orchestration `list`
  - `pulsecode approvals respond <taskId> <requestId> allow|deny` → orchestration `respond`
  - `pulsecode preview open <url>` → `preview.open`

- [ ] **Step 1: Write the failing arg-parsing test** in `crates/pulsecode-cli/tests/cli.rs`: `sessions send abc "hello"` maps to method `sessions.send` with `{ "id": "abc", "text": "hello" }`.
- [ ] **Step 2: Run it and confirm it fails**

```bash
cargo test -p pulsecode-cli --test cli
```

Expected: FAIL because the crate does not exist.

- [ ] **Step 3: Add the crate and minimal parser** to make the test pass.
- [ ] **Step 4: Add the remaining command mappings** and `--help` output with examples.
- [ ] **Step 5: Add a fake-daemon integration test** using a local WebSocket or the existing `ctl` test seam; assert one JSON-RPC request and one JSON response.
- [ ] **Step 6: Build the binary and smoke-test against a running app**

```bash
cargo build -p pulsecode-cli
./target/debug/pulsecode.exe status
./target/debug/pulsecode.exe sessions list
```

Expected: `status` reports the live daemon; `sessions list` returns JSON.

- [ ] **Step 7: Package the binary** in `scripts/build-native.mjs`, the NSIS installer, and the release assets; add it to `PATH` via the installer.
- [ ] **Step 8: Run the checks**

```bash
cargo fmt --check
cargo check --workspace
cargo test -p pulsecode-cli
npm run check:web
```

Expected: all pass.

- [ ] **Step 9: Commit**

```bash
git add Cargo.toml crates/pulsecode-cli scripts/build-native.mjs scripts/native-installer.nsi .github/workflows/windows-release.yml
git commit -m "feat: add public pulsecode CLI"
```

### Task 2.2: MCP server for PulseCode

**Files:**
- Create: `crates/pulsecode-cli/src/mcp.rs`
- Create: `crates/pulsecode-cli/tests/mcp.rs`
- Modify: `crates/pulsecode-cli/src/main.rs`
- Modify: `crates/pulsecode-cli/Cargo.toml`
- Create: `docs/integrations/mcp.md`

**Interfaces:**
- Produces: `pulsecode mcp` over stdio, speaking MCP JSON-RPC; tools:
  - `pulsecode_status`
  - `pulsecode_sessions_list`
  - `pulsecode_sessions_send`
  - `pulsecode_worktrees_list`
  - `pulsecode_worktrees_create`
  - `pulsecode_approvals_list`
  - `pulsecode_approvals_respond`
  - `pulsecode_preview_open`

- [ ] **Step 1: Write the failing MCP handshake test** — initialize request returns `protocolVersion`, `serverInfo.name = "pulsecode"`, and the tool list contains all eight names.
- [ ] **Step 2: Run it and confirm it fails**

```bash
cargo test -p pulsecode-cli --test mcp
```

Expected: FAIL because `mcp` is not implemented.

- [ ] **Step 3: Implement the stdio loop** with one JSON object per line, no logging to stdout, errors on stderr.
- [ ] **Step 4: Map each tool to the daemon RPC** using the same functions as the CLI.
- [ ] **Step 5: Add the docs page** with Claude Code / Codex / generic MCP client configuration using `pulsecode mcp`.
- [ ] **Step 6: Run the tests**

```bash
cargo test -p pulsecode-cli
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add crates/pulsecode-cli docs/integrations/mcp.md
git commit -m "feat: expose PulseCode over MCP"
```

### Task 2.3: Outbound webhooks

**Files (actual):**
- Create: `src-tauri/src/webhooks.rs`
- Modify: `src-tauri/src/lib.rs`, `src-tauri/src/fs.rs`, `src-tauri/Cargo.toml`
- Create: `src/features/webhooks/model/webhooks.ts`
- Modify: `src/features/settings/model/settings.ts`,
  `src/features/settings/ui/SettingsView.tsx`,
  `src/features/settings/ui/WebhooksSettings.tsx`,
  `src/app/shell/SettingsRail.tsx`
- Modify: `src/features/notifications/model/notifications.ts`,
  `src/features/inbox/model/githubPrChecks.ts`
- Docs: `docs/integrations/webhooks.md`

**Why not the daemon:** the approval, session and PR events are produced in the
desktop process, and the dispatcher needs the app data directory for its secret.
The daemon cannot see normal harness turns, so a daemon-only dispatcher would
miss most events.

**Interfaces:**
- Produces: signed webhooks for `session.finished`, `approval.requested`,
  `approval.resolved`, `pr.created`, `ci.failed`; HMAC-SHA256 header
  `X-PulseCode-Signature: sha256=<hex>`.

- [x] **Step 1: Signature test** — known HMAC vector and tampered-body test.
- [x] **Step 2: Dispatcher** with a 10s timeout, 3 retries, and a 50-entry
  in-memory delivery log.
- [x] **Step 3: Settings UI** for URL, secret generation, event checkboxes,
  enable, save, and “Send test”.
- [x] **Step 4: Event wiring** for session finish, approval request/resolve,
  PR creation and failed CI checks.
- [x] **Step 5: Verify**

```bash
cargo test -p pulsecode --lib webhooks
npx tsc --noEmit
npx vitest run src/features/settings/ui/SettingsView.test.ts
```

- [x] **Step 6: Commit**

### Task 2.4: Skill Pack Import/Export (replaces plugin API v1)

**Implemented 2026-12-16:** see `docs/plugins/skill-packs.md` and
`docs/superpowers/specs/2026-12-15-skill-pack-import-export-design.md`.
The full plugin API remains deferred.

**Files:**
- Create: `docs/plugins/plugin-api.md`
- Create: `crates/pulsecode-daemon/src/plugins/mod.rs`
- Create: `crates/pulsecode-daemon/src/plugins/manifest.rs`
- Create: `crates/pulsecode-daemon/tests/plugins.rs`
- Create: `src/features/plugins/ui/PluginsPage.tsx`
- Modify: `src/features/settings/ui/SettingsView.tsx`
- Modify: `src/app/App.tsx` (route)

**Interfaces:**
- Produces: `plugin.json` manifest with `id`, `name`, `version`, `entry`, `permissions` (`commands`, `notifications`), and `panels`; host loads plugins from `%APPDATA%\com.pulsecode.desktop\plugins\<id>`.
- **Security:** no plugin filesystem/network access in v1; only declared slash commands and read-only panels.

- [ ] **Step 1: Write the manifest validation test** — missing `id` fails; unknown permission fails; valid manifest passes.
- [ ] **Step 2: Implement validation** and load-on-startup.
- [ ] **Step 3: Add the plugin settings page** with enable/disable, permissions, and “Reload”.
- [ ] **Step 4: Add docs** with a minimal example plugin and the security model.
- [ ] **Step 5: Verify**

```bash
cargo test -p pulsecode-daemon --test plugins
npm run check:web
cargo check --workspace
```

Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add docs/plugins crates/pulsecode-daemon/src/plugins crates/pulsecode-daemon/tests/plugins.rs src/features/plugins src/features/settings/ui/SettingsView.tsx src/app/App.tsx
git commit -m "feat: add read-only plugin API v1"
```

---

## Phase 3 — Governance (Weeks 6–10)

**Status (2026-12-16):** Tasks 3.1–3.6 implemented (3.5 live Teams webhook verification pending credentials). Task 3.6 keeps the already-shipped audit export free; the entitlement model reserves `audit_export` for paid plans without locking an existing Free feature.

### Task 3.1: Per-CLI permission policies

**Files:**
- Create: `src/features/settings/model/agentPolicy.ts`
- Create: `src/features/settings/ui/AgentPolicySettings.tsx`
- Create: `src/features/settings/model/agentPolicy.test.ts`
- Modify: `src/features/settings/ui/SettingsView.tsx`
- Modify: `src/integrations/harness/core/acp.ts` (tool-call enforcement)
- Modify: `src-tauri/src/harness.rs` (policy application)

**Interfaces:**
- Produces: three profiles — `safe`, `standard`, `full` — per provider; `safe` denies writes and shell unless approved; `standard` allows project writes and asks for shell/network; `full` allows all with audit.
- Consumes: existing per-CLI permission handling.

- [x] **Step 1: Write failing policy tests** — default is `standard`; `safe` maps a write request to `requires_approval`; `full` maps it to `allow`.
- [x] **Step 2: Implement the policy model and UI.**
- [x] **Step 3: Apply the policy in the harness** before a tool call; emit an audit event on every decision. The permission boundary is the TypeScript harness layer (`registry.ts`, `acpHarness.ts`, and provider permission handlers); permission requests do not reach the Rust process manager.
- [x] **Step 4: Verify**

```bash
npx vitest run src/features/settings/model/agentPolicy.test.ts
cargo check --workspace
npm run check:web
```

Expected: all pass.

- [x] **Step 5: Commit**

```bash
git add src/features/settings src/integrations/harness src-tauri/src/harness.rs
git commit -m "feat: add per-CLI permission policies"
```

### Task 3.2: Append-only audit log

**Implemented 2026-12-16.**

**Files:**
- Added: `crates/pulsecode-core/src/audit.rs` (hash chain, verify, JSONL export)
- Added: `crates/pulsecode-core/tests/audit.rs`
- Modified: `crates/pulsecode-core/src/lib.rs`, `store.rs`, `store/shared_schema.sql`
- Modified: `src-tauri/src/session_store.rs` (migration v21; the desktop migration runner lives here, not in the core store)
- Added: `src-tauri/src/audit.rs` and Tauri command registration in `src-tauri/src/lib.rs`
- Modified: `src-tauri/src/webhooks.rs`, `src-tauri/src/session_store.rs` event hooks
- Modified: `crates/pulsecode-daemon/src/lib.rs`, `orchestrator.rs`, `pulse_supervisor.rs`, `companion_router.rs`
- Added: `src/features/settings/model/audit.ts`, `audit.test.ts`, `ui/AuditLog.tsx`, `ui/AuditLog.test.ts`
- Modified: `src/features/settings/ui/SettingsView.tsx`, `model/settings.ts`, `model/agentPolicy.ts`
- Modified: `src/features/skills/model/skillPacks.ts`, `src/app/model/updater.ts`, `src/integrations/harness/core/registry.ts`

**Interfaces:**
- Produces: `audit_events` table with `id`, `ts`, `actor`, `session_id`, `event`, `payload_json`, `prev_hash`, `hash`; append-only SQLite triggers; verified JSONL export.
- Events: `session.created`, `session.deleted`, `turn.started`, `turn.finished`, `approval.requested`, `approval.resolved`, `permission.changed`, `update.installed`, `plugin.installed`, `plugin.exported`, `webhook.delivered`, `webhook.failed`, `run.queued`, `run.started`, `run.finished`, `pulse.approval_requested`, `pulse.approval_resolved`.

- [x] **Step 1: Write the failing hash-chain test** — three events chain; mutating the middle event breaks verification.
- [x] **Step 2: Implement append + verify** with SHA-256 over the canonical JSON of the event plus `prev_hash`.
- [x] **Step 3: Add export** to a user-selected path; include the verification result.
- [x] **Step 4: Add the UI table** with filters and “Export JSONL”.
- [x] **Step 5: Verify**

```bash
cargo test -p pulsecode-core --test audit
npm run check:web
cargo check --workspace
```

Expected: all pass.

- [x] **Step 6: Commit**

```bash
git add crates/pulsecode-core crates/pulsecode-core/src/store.rs crates/pulsecode-core/src/store/shared_schema.sql src/features/settings/ui/AuditLog.tsx src/features/settings/ui/SettingsView.tsx
git commit -m "feat: add append-only audit log"
```

### Task 3.3: Cost and token budgets

**Files:**
- Create: `src/features/usage/model/budget.ts`
- Create: `src/features/usage/ui/BudgetSettings.tsx`
- Create: `src/features/usage/ui/UsagePanel.tsx`
- Create: `src/features/usage/model/budget.test.ts`
- Modify: `src/features/settings/ui/SettingsView.tsx`
- Modify: `crates/pulsecode-daemon/src/pulse_supervisor.rs` (usage persistence)
- Modify: `crates/pulsecode-daemon/src/orchestrator.rs` (run totals)

**Interfaces:**
- Produces: per-session and per-provider budgets (USD or tokens); warning at 80%, stop at 100%; usage persists across restarts.

- [x] **Step 1: Write failing tests** — a budget of 100 with 80 used returns `warn`; 100 used returns `stop`.
- [x] **Step 2: Implement the budget model and UI.**
- [x] **Step 3: Parse provider usage** from the existing `devin_usage.rs`, `pi_usage.rs`, and provider events; store per session. Provider `turn.metrics` already persist in each session's `blocks_json`; the existing Devin and Pi account quota fetchers remain the source for subscription windows.
- [x] **Step 4: Enforce stop** before the next turn; show a clear reason in the session. Session budgets are checked in the composer; session and provider budgets are checked again in the harness registry before the adapter starts.
- [x] **Step 5: Verify**

```bash
npx vitest run src/features/usage/model/budget.test.ts
cargo check --workspace
npm run check:web
```

Expected: all pass.

- [x] **Step 6: Commit**

```bash
git add src/features/usage src/features/settings/ui/SettingsView.tsx crates/pulsecode-daemon
git commit -m "feat: add token and cost budgets"
```

### Task 3.4: Decision gates and checkpoints for Pulses

**Files:**
- Create: `src/features/orchestration/model/gates.ts`
- Create: `src/features/orchestration/model/gates.test.ts`
- Modify: `src/features/orchestration/model/orchestration.ts`
- Modify: `src/features/orchestration/model/orchestrationState.ts`
- Modify: `src/features/orchestration/ui/OrchestrationSidebarAgents.tsx`
- Modify: `src/app/App.tsx`
- Modify: `crates/pulsecode-daemon/src/orchestrator.rs`
- Modify: `crates/pulsecode-daemon/src/lib.rs`

**Interfaces:**
- Produces: gate types `before_write`, `before_shell`, `before_merge`; a run pauses at a gate until the user responds; checkpoint records worktree HEAD and session revision. Daemon task queue exposes the same gates and clean-checkpoint restore through RPC.

- [x] **Step 1: Write failing gate tests** — a `before_write` gate blocks a write task; `respond allow` releases it; `deny` cancels it.
- [x] **Step 2: Implement gate state in the orchestrator** and persist it in the run record. Tasks declare gates on `delegate`; the desktop run pauses in `gates`/`checkpoints`, and the daemon persists `gate_json`/`checkpoint_json` with `orchestrator.requestGate`, `respondGate`, `saveCheckpoint`, and `restoreCheckpoint`.
- [x] **Step 3: Add UI** to show the gate, the pending action, and allow/deny. The orchestration sidebar renders a decision-gate panel with checkpoint metadata and Restore checkpoint when the checkpoint is clean.
- [x] **Step 4: Add checkpoint metadata** to the run and a “restore” action that only restores a clean checkpoint. Checkpoint capture reads worktree HEAD, session block revision, and whether every recorded file is undoable; restore re-checks the worktree and checkpoint safety before undoing.
- [x] **Step 5: Verify**

```bash
npx vitest run src/features/orchestration/model/gates.test.ts
cargo test -p pulsecode-daemon
npm run check:web
```

Expected: all pass.

- [x] **Step 6: Commit**

```bash
git add src/features/orchestration src/features/pulses crates/pulsecode-daemon/src/orchestrator.rs
git commit -m "feat: add decision gates and checkpoints"
```

### Task 3.5: Microsoft Teams approvals

**Files:**
- Create: `crates/pulsecode-daemon/src/teams.rs`
- Create: `crates/pulsecode-daemon/tests/teams.rs`
- Modify: `src/features/settings/ui/WebhooksSettings.tsx`
- Create: `docs/integrations/teams.md`

**Interfaces:**
- Produces: Teams Adaptive Card with `Approve` / `Deny` actions; callback URL validates a signed token; the decision uses the same orchestration `respond` path.

- [x] **Step 1: Write the failing card test** — a pending approval produces a card with the session title, command, and two actions.
- [x] **Step 2: Implement card generation and callback validation.**
- [x] **Step 3: Add settings** for Teams webhook URL and shared secret.
- [ ] **Step 4: Test with a Teams channel webhook** and record the result in `docs/integrations/teams.md`.
- [x] **Step 5: Commit**

```bash
git add crates/pulsecode-daemon/src/teams.rs crates/pulsecode-daemon/tests/teams.rs src/features/settings/ui/WebhooksSettings.tsx docs/integrations/teams.md
git commit -m "feat: add Microsoft Teams approvals"
```

### Task 3.6: Entitlements and offline license keys

**Files:**
- Create: `crates/pulsecode-core/src/license.rs`
- Create: `crates/pulsecode-core/tests/license.rs`
- Create: `src/features/settings/model/entitlements.ts`
- Create: `src/features/settings/model/entitlements.test.ts`
- Create: `src/features/settings/ui/LicenseSettings.tsx`
- Modify: `src/features/settings/ui/SettingsView.tsx`
- Modify: `crates/pulsecode-core/src/lib.rs`
- Modify: `crates/pulsecode-core/Cargo.toml` (enable `ring` Ed25519 verification if not already enabled)

**Interfaces:**
- Consumes: `ring::signature::ED25519` for local signature verification.
- Produces: license JSON `{ "v": 1, "plan": "free" | "pro" | "team" | "enterprise", "seats": 1, "expires": "2027-12-15", "features": ["audit_export"], "licensee": "Acme", "keyId": "k_01H8Z" }`, signed over canonical JSON.
- **Rules:** no license means Free; invalid/tampered means Free; expired means Free after a 14-day grace period; no local data is ever locked.

- [x] **Step 1: Write the failing verifier test** — a valid signed license unlocks `audit_export`; a one-byte payload change fails; an expired license returns Free with `graceDaysRemaining = 14`.
- [x] **Step 2: Run it and confirm it fails**

```bash
cargo test -p pulsecode-core --test license
```

Expected: FAIL because the verifier does not exist.

- [x] **Step 3: Implement canonical JSON + Ed25519 verification** and the entitlement mapping (`free`, `pro`, `team`, `enterprise`).
- [x] **Step 4: Add the TypeScript entitlement model** and tests for `hasFeature("audit_export")`, seat count, and expiry.
- [x] **Step 5: Add `LicenseSettings`** with paste license, plan/seats/expiry, “Deactivate this device”, and a founder-claim button.
- [x] **Step 6: Run the checks**

```bash
cargo test -p pulsecode-core --test license
npx vitest run src/features/settings/model/entitlements.test.ts
cargo check --workspace
npm run check:web
```

Expected: all pass.

- [x] **Step 7: Commit**

```bash
git add crates/pulsecode-core/src/license.rs crates/pulsecode-core/tests/license.rs crates/pulsecode-core/src/lib.rs crates/pulsecode-core/Cargo.toml src/features/settings/model/entitlements.ts src/features/settings/model/entitlements.test.ts src/features/settings/ui/LicenseSettings.tsx src/features/settings/ui/SettingsView.tsx
git commit -m "feat: add offline entitlements and license keys"
```

---

## Phase 4 — Mobile Wedge and Performance (Weeks 8–12)

### Task 4.1: Mobile push approvals and diff review

**Status (2026-12-17):** implemented and verified by automated tests; physical Android device check pending (no device attached). See `docs/product/mobile-test.md`.

**Files:**
- Modify: `mobile/src/features/notifications/SessionNotifications.tsx` (push registration, payload, approval routing)
- Create: `mobile/src/features/approvals/ApprovalsScreen.tsx`
- Create: `mobile/src/features/approvals/biometrics.ts`
- Create: `mobile/src/features/sessions/SessionReviewScreen.tsx`
- Create: `mobile/src/app/approval.tsx`
- Create: `mobile/src/app/review.tsx`
- Modify: `mobile/src/features/sessions/SessionToolbar.tsx`
- Modify: `mobile/src/features/workspace/ProjectScreen.tsx`
- Modify: `mobile/src/features/workspace/types.ts`
- Modify: `mobile/app.json` (Face ID permission)
- Modify: `src-tauri/src/mobile_access.rs` (approval payload validation)
- Modify: `crates/pulsecode-daemon/src/companion_router.rs` (approval response validation)

**Interfaces:**
- Produces: push notification on `approval.requested`; tapping opens the approval; allow/deny uses the existing E2EE relay; diff review shows changed files and comments, no terminal.

- [x] **Step 1: Write the failing payload test** — an approval event includes session id, task id, request id, command, and expiry.
- [x] **Step 2: Implement the payload and push registration.**
- [x] **Step 3: Build the approvals screen** with biometric confirmation before allow.
- [x] **Step 4: Build the diff review screen** with file list and unified diff.
- [ ] **Step 5: Test on a physical Android device** through the relay; record results in `docs/product/mobile-test.md`. **(blocked: no Android device attached; see the checklist in `docs/product/mobile-test.md`)**
- [x] **Step 6: Commit**

```bash
git add mobile src-tauri/src/mobile_access.rs crates/pulsecode-daemon/src/companion_router.rs docs/product/mobile-test.md
git commit -m "feat: add mobile push approvals and diff review"
```

### Task 4.2: Performance benchmark and published numbers

**Status (2026-12-17):** implemented; PulseCode-only Windows x64 snapshot published. Cold start, 8-session memory, idle CPU, and installer size were measured three runs each; no competitor comparison was run.

**Files:**
- Modify: `scripts/bench-memory.mjs`
- Create: `scripts/bench-startup.mjs`
- Create: `docs/benchmarks/2026-12-windows.md`
- Create: `docs/benchmarks/README.md`
- Modify: `src/main.tsx` (one-shot `pulsecode:composer-ready` mark)
- Modify: `src-tauri/src/session_store.rs` (`PULSECODE_DATA_DIR` benchmark profile override)

**Interfaces:**
- Produces: reproducible cold start, RAM with 8 sessions, CPU idle, and installer size numbers for Windows x64; JSON output plus a human-readable table.

- [x] **Step 1: Extend the memory benchmark** to launch the app, open 8 sessions, wait for idle, sample RSS and working set over 60 seconds, and write JSON.
- [x] **Step 2: Add a startup benchmark** that measures process start to first window and to first usable composer.
- [x] **Step 3: Run on the reference Windows machine** three times; record median and p95.
- [x] **Step 4: Publish `docs/benchmarks/2026-12-windows.md`** with methodology, hardware, and raw JSON.
- [x] **Step 5: If comparing to Orca/Paseo/Emdash**, run the same methodology on the same machine and include versions; otherwise publish PulseCode-only numbers and say so. **(PulseCode-only published; no competitor run on this machine.)**
- [x] **Step 6: Commit**

```bash
git add scripts/bench-memory.mjs scripts/bench-startup.mjs docs/benchmarks
git commit -m "docs: publish Windows performance benchmarks"
```

### Task 4.3: Local crash-free diagnostics

**Status (2026-12-17):** implemented; local-only ZIP export verified on a running debug build and opened to confirm redaction and crash markers. Added `src-tauri/src/diagnostics.rs` plus Tauri commands; frontend error logging is local-only.

**Files:**
- Create: `src/features/settings/ui/Diagnostics.tsx`
- Create: `src/features/settings/model/diagnostics.ts`
- Create: `src-tauri/src/diagnostics.rs`
- Modify: `src/features/settings/ui/SettingsView.tsx`
- Modify: `src/features/settings/model/settings.ts`
- Modify: `src/main.tsx`
- Modify: `src-tauri/src/lib.rs`
- Modify: `src-tauri/src/hang_watchdog.rs`

**Interfaces:**
- Produces: a “Export diagnostics” bundle with app version, OS, GPU, last 200 log lines, crash markers, and session counts; no automatic upload.

- [x] **Step 1: Implement the local diagnostics collector** with redaction of paths and tokens.
- [x] **Step 2: Add the settings page** with export and “copy summary”.
- [x] **Step 3: Test by exporting on a running app** and opening the ZIP.
- [x] **Step 4: Commit**

```bash
git add src/features/settings/ui/Diagnostics.tsx src/features/settings/model/diagnostics.ts src/features/settings/ui/SettingsView.tsx src-tauri/src/hang_watchdog.rs
git commit -m "feat: add local diagnostics export"
```

---

## Phase 5 — GTM and Packaging (Weeks 10–12)

### Task 5.1: Comparison pages

**Status (2026-12-17):** implemented and verified; facts checked against official sources and labeled `Last verified: 2026-12-17`. Unverified pricing/licensing details are called out on the pages.

**Files:**
- Create: `website/src/lib/compare.ts`
- Create: `website/src/components/ComparisonPage.tsx`
- Create: `website/src/app/compare/orca/page.tsx`
- Create: `website/src/app/compare/paseo/page.tsx`
- Create: `website/src/app/compare/conductor/page.tsx`
- Create: `website/src/app/compare/emdash/page.tsx`
- Modify: `website/src/app/sitemap.ts`

**Interfaces:**
- Produces: honest comparison pages with a `Last verified` date, source links, and a “where the competitor wins” section.

- [x] **Step 1: Write the comparison data** with fields: platform, license, agents, mobile, remote, review, extensibility, price, source URL.
- [x] **Step 2: Build the four pages** from the shared data; do not duplicate copy per page.
- [x] **Step 3: Add “where Orca/Paseo/Emdash/Conductor wins”** sections; no strawman comparisons.
- [x] **Step 4: Add canonical URLs, meta description, and sitemap entries.**
- [x] **Step 5: Verify**

```bash
npm --prefix website exec -- tsc --noEmit
npm run check:web
```

Expected: both pass.

- [x] **Step 6: Commit**

```bash
git add website/src/lib/compare.ts website/src/app/compare website/src/app/sitemap.ts
git commit -m "docs: add honest competitor comparisons"
```

### Task 5.2: Migration guides

**Status (2026-12-17):** implemented; guides for Orca, Paseo, and Conductor published at `/docs/migrate/{orca,paseo,conductor}` with exact menu paths, `Last verified: 2026-12-17`, and "what stays behind" sections. Verified: `tsc --noEmit` exit 0; `npm run check:web` passed (576 test files / 5866 tests passed, 2 files / 13 tests skipped); website copy gate `website copy: OK`; `npm --prefix website run build` generated `/docs/migrate/orca`, `/docs/migrate/paseo`, and `/docs/migrate/conductor`; live route check returned HTTP 200 for all three guides, docs index links, comparison pages, and sitemap entries.

**Files:**
- Create: `website/src/app/docs/migrate/orca/page.tsx`
- Create: `website/src/app/docs/migrate/conductor/page.tsx`
- Create: `website/src/app/docs/migrate/paseo/page.tsx`
- Modify: `website/src/app/docs/page.tsx`

**Interfaces:**
- Produces: step-by-step migration from each competitor: install, point at the same repos, import settings where possible, start first session.

- [x] **Step 1: Document what imports automatically** (repos, worktrees, agent CLIs) and what does not (settings, sessions, plugins).
- [x] **Step 2: Write the three guides** with screenshots or exact menu paths.
- [x] **Step 3: Add a “what stays behind” section** for each.
- [x] **Step 4: Verify build and links.**
- [x] **Step 5: Commit**

The work landed as three split commits plus a final polish commit:
- `6146d33b` — `docs: add migration guide data and layout` (`website/src/lib/migrationGuides.ts`, `website/src/components/MigrationGuide.tsx`)
- `e515eb0b` — `docs: add competitor migration guides` (`website/src/app/docs/migrate/{orca,paseo,conductor}/page.tsx`, `website/src/app/docs/page.tsx`, `website/src/app/sitemap.ts`)
- `91f62285` — `docs: mark Task 5.2 implemented` (`docs/superpowers/plans/2026-12-15-closed-source-growth.md`, `docs/superpowers/plans/2026-12-17-migration-guides.md`)
- final polish (`docs: polish migration guides and plan records`) — sitemap uses `migrationUrl`, renderer displays `guide.tagline`, and both plan records are updated

```bash
git add website/src/lib/migrationGuides.ts website/src/components/MigrationGuide.tsx website/src/app/docs/migrate website/src/app/docs/page.tsx website/src/app/sitemap.ts docs/superpowers/plans/2026-12-15-closed-source-growth.md docs/superpowers/plans/2026-12-17-migration-guides.md
git commit -m "docs: polish migration guides and plan records"
```

### Task 5.3: Pricing page — free now, prices announced with Team

**Status (2026-12-17):** implemented; public `/pricing` is price-free (no dollar amounts, countdown, or checkout); the waitlist opens a prefilled email to support and the site stores no answers. Verified `tsc --noEmit`, `npm run check:web`, website production build (`/pricing` generated), website copy gate, dollar-amount scan, and HTTP 200 route smoke check.

**Files:**
- Create: `website/src/app/pricing/page.tsx`
- Create: `website/src/lib/pricing.ts`
- Create: `website/src/components/PricingWaitlistForm.tsx`
- Modify: `website/src/components/Navbar.tsx`
- Modify: `website/src/app/page.tsx` (footer)
- Modify: `website/src/app/sitemap.ts`
- Create: `docs/product/pricing.md`
- Create: `docs/superpowers/plans/2026-12-17-pricing-page.md`

**Interfaces:**
- Produces: a `/pricing` page that says PulseCode is free during beta; Pro/Team/Enterprise pricing will be announced with the Team release; waitlist only.
- **Do not publish prices, a countdown, or a checkout** in this task. The page must not promise a date.

- [x] **Step 1: Write `docs/product/pricing.md`** with the internal target tiers from this plan and the public copy rules: free now, founder promise, announced with Team, no fake urgency.
- [x] **Step 2: Build the page** with a Free card and three “announced with Team” cards; no dollar amounts.
- [x] **Step 3: Add a feature matrix** — Free includes all current features; Pro/Team/Enterprise features are labeled “planned”, not “available”.
- [x] **Step 4: Add a waitlist form** (email + company + team size + “what would you pay for?”) with privacy copy.
- [x] **Step 5: Add an FAQ** — what stays free, founder promise, no account required, offline use, bring-your-own agent keys, refunds after billing.
- [x] **Step 6: Verify**

```bash
npm --prefix website exec -- tsc --noEmit
npm run check:web
```

Expected: both pass.

- [x] **Step 7: Commit**

```bash
git add website/src/app/pricing website/src/lib/pricing.ts website/src/components/PricingWaitlistForm.tsx website/src/components/Navbar.tsx website/src/app/page.tsx website/src/app/sitemap.ts docs/product/pricing.md docs/superpowers/plans/2026-12-17-pricing-page.md docs/superpowers/plans/2026-12-15-closed-source-growth.md
git commit -m "docs: add free-now pricing page and pilot waitlist"
```

### Task 5.4: Billing sandbox and license fulfillment

**Files:**
- Create: `website/src/app/api/billing/webhook/route.ts`
- Create: `website/src/app/api/billing/webhook/route.test.ts`
- Create: `scripts/issue-license.mjs`
- Create: `scripts/issue-license.test.mjs`
- Create: `docs/product/billing.md`
- Modify: `website/src/app/pricing/page.tsx` (enable checkout only after sandbox test)

**Interfaces:**
- Consumes: Paddle or Lemon Squeezy webhook events, price IDs mapped to `pro_monthly`, `pro_yearly`, `team_monthly`, `team_yearly`, `enterprise_annual`.
- Produces: an Ed25519-signed license JSON delivered by email; idempotent by provider event ID; no card data touches PulseCode servers.
- **Secrets:** `PULSECODE_LICENSE_PRIVATE_KEY` and provider webhook secret live only in the deployment environment, never in the repo.

- [ ] **Step 1: Write the failing price-mapping test** — `pro_monthly` maps to `{ plan: "pro", seats: 1, term: "monthly" }`; unknown price ID returns 400.
- [ ] **Step 2: Implement `scripts/issue-license.mjs`** with canonical JSON, Ed25519 signing, and a test key fixture; assert the output verifies with the public key from Task 3.6.
- [ ] **Step 3: Implement the webhook** — verify the provider signature, deduplicate by event ID, map the price, issue the license, send the email, and record the event.
- [ ] **Step 4: Add `docs/product/billing.md`** with sandbox setup, test cards, refund flow, tax handling, and the “cancel at period end” behavior.
- [ ] **Step 5: Run the sandbox purchase end-to-end** — buy Pro in sandbox, receive the license, paste it into the app, confirm the entitlement, then simulate expiry and confirm fallback to Free.
- [ ] **Step 6: Only after the sandbox passes, publish the real prices** and enable checkout on `/pricing`.
- [ ] **Step 7: Verify**

```bash
node --test scripts/issue-license.test.mjs
npm --prefix website exec -- tsc --noEmit
npm run check:web
```

Expected: all pass.

- [ ] **Step 8: Commit**

```bash
git add website/src/app/api/billing scripts/issue-license.mjs scripts/issue-license.test.mjs docs/product/billing.md website/src/app/pricing/page.tsx
git commit -m "feat: add billing sandbox and license fulfillment"
```

### Task 5.5: Public roadmap and community surface

**Status (2026-12-17):** implemented and verified; public `/roadmap` lists Now, Next, Later, and Not planned with no dates or fake Discord link. Verified website tsc, check:web, production build, copy gate, claims scan, and HTTP route smoke check.

**Files:**
- Create: `docs/community/roadmap.md`
- Create: `website/src/app/roadmap/page.tsx`
- Modify: `website/src/app/page.tsx` (footer)
- Modify: `website/src/app/sitemap.ts`
- Create: `docs/superpowers/plans/2026-12-17-roadmap-page.md`

**Interfaces:**
- Produces: a public roadmap with `Now`, `Next`, `Later`, `Not planned`; a feature-request path using `mailto:SUPPORT_EMAIL`.
- Note: the feature-request path uses `mailto:SUPPORT_EMAIL`; no placeholder Discord link is published. A real Discord invite can be added when the owner creates one.

- [x] **Step 1: Write the roadmap** from Phases 0–5; do not promise dates you cannot keep.
- [x] **Step 2: Build the page** and link it in the footer.
- [x] **Step 3: Add a “request a feature” link** to a public form or Discord.
- [x] **Step 4: Verify build.**
- [x] **Step 5: Commit**

```bash
git add docs/community/roadmap.md website/src/app/roadmap website/src/app/page.tsx
git commit -m "docs: publish public roadmap"
```

---

## Phase 6 — Domain and Public URLs (Owner, Last)

**Owner:** user. **Do not start until Phases 1–5 are shipped and the owner explicitly says go.** This phase is intentionally last because every earlier task uses the current Vercel/GitHub URLs.

### Task 6.1: Domain, DNS, and website cutover

**Files (owner may delegate the edits after buying the domain):**
- Modify: `website/src/lib/site.ts`
- Modify: `README.md`
- Modify: `src-tauri/tauri.conf.json` (updater endpoints, if the release host changes)
- Modify: `latest.json` generation in `scripts/publish-release.mjs`
- Modify: `.github/workflows/windows-release.yml` (artifact URLs, if needed)

- [ ] **Step 1: Buy the primary domain** — `pulsecode.dev` or `pulsecode.app`. Prefer `.dev` for developer trust; `.app` is acceptable if `.dev` is unavailable.
- [ ] **Step 2: Add the domain to Vercel** and set the production domain.
- [ ] **Step 3: Create `download.pulsecode.dev`** (or `/download` on the primary domain) that redirects to the latest GitHub release asset. Never expose the legacy repo path in public copy.
- [ ] **Step 4: Update `website/src/lib/site.ts`** with the new canonical URL and download URLs.
- [ ] **Step 5: Update `README.md`** badges and links.
- [ ] **Step 6: Update `latest.json` URLs** and the updater endpoint in `src-tauri/tauri.conf.json`.
- [ ] **Step 7: Add a 301 redirect** from the Vercel subdomain to the new domain.
- [ ] **Step 8: Verify**

```bash
curl -sI https://pulsecode.dev | head -5
curl -s https://pulsecode.dev/api/download?platform=windows | head -5
curl -s https://pulsecode.dev/changelog | head -5
```

Expected: 200/301 as intended; download returns the latest installer; changelog renders.

- [ ] **Step 9: Cut the release** only after the domain and download route are verified; follow the existing release order.
- [ ] **Step 10: Commit**

```bash
git add website/src/lib/site.ts README.md src-tauri/tauri.conf.json scripts/publish-release.mjs .github/workflows/windows-release.yml
git commit -m "release: move public URLs to pulsecode domain"
```

---

## Release Discipline

Every phase that changes ship behavior ends with:

```bash
npm run check:web
npm --prefix website exec -- tsc --noEmit
cargo fmt --check
cargo check --workspace
node --test scripts/push-gate.test.mjs scripts/bump-version.test.mjs scripts/android-release-key.test.mjs scripts/agent-push-guard.test.mjs
```

A release additionally requires:

```bash
npm run portable:package
npm run release:assets
node scripts/push-gate.mjs --verify-release <version>
node scripts/publish-release.mjs <version>
```

Do not tag or publish if any step fails. Fix the cause; never bypass the gate.

## Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Closed source loses trust vs Orca/Paseo/Emdash | Security page, SBOM, checksums, signed builds, pen test, audit log, no default telemetry |
| Windows-only TAM is too small | Enterprise Windows wedge first; macOS/Linux only after 90 days and only with a clear signal |
| Feature race with Orca | Do not compete on breadth; compete on Windows deployment, approvals, audit, and native performance |
| Plugin API becomes a security hole | v1 is read-only commands/panels; no filesystem/network; explicit permissions |
| Paid tier before value | Free local stays; paid is governance/sync/support, with a waitlist until billing and Team features exist |
| Charging for the core workflow | Free includes every feature shipped today; paid is additive collaboration/governance |
| Existing-user backlash | Founder promise, 30-day notice, and 12 months of Pro at no cost for pre-announcement installs |
| License bypass | Offline Ed25519 keys, 14-day grace, fallback to Free; never lock local data |
| Tax/VAT and refunds | Merchant of record (Paddle or Lemon Squeezy), 30-day refund policy, no custom tax code |
| Domain work blocks releases | Phase 6 is last; all earlier work uses stable existing URLs |
| Benchmark claims are challenged | Publish methodology, hardware, raw JSON, and versions; no comparison without same-machine runs |
| Mobile push scope grows | Approvals + chat + diff only; no terminal in the 90-day plan |

## Definition of Done

- [ ] `docs/product/positioning.md` exists and all public copy matches it.
- [ ] `/security`, `SECURITY.md`, and `security.txt` are live.
- [ ] Every release ships `SHA256SUMS` and an SBOM; the gate verifies both.
- [ ] Windows installer is Authenticode-signed; the gate refuses unsigned builds.
- [ ] `pulsecode` CLI and `pulsecode mcp` work against a live app.
- [ ] Per-CLI permission policies and the audit log are shipped.
- [ ] Mobile push approvals and diff review are tested on a physical Android device.
- [ ] Performance numbers are published with methodology.
- [ ] Four comparison pages and three migration guides are live.
- [ ] Pricing page says “Free during beta; prices announced with Team” and collects pilot emails only.
- [ ] Offline entitlements and license keys are shipped; Free works without a license.
- [ ] Billing sandbox issues, verifies, and expires a license end-to-end before public prices go live.
- [ ] Domain cutover is complete **only after** the owner starts Phase 6.
