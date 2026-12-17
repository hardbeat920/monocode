import type { Metadata } from "next";
import { PROVIDER_LABELS, WEBSITE_URL } from "@/lib/site";

export type CompetitorSlug = "orca" | "paseo" | "conductor" | "emdash";

export interface SourceLink {
  label: string;
  url: string;
}

export interface CompetitorWin {
  title: string;
  body: string;
}

export interface Competitor {
  slug: CompetitorSlug;
  name: string;
  tagline: string;
  positioning: string;
  platforms: string;
  license: string;
  agents: string;
  mobile: string;
  remote: string;
  review: string;
  extensibility: string;
  pricing: string;
  sourceUrls: SourceLink[];
  whereCompetitorWins: CompetitorWin[];
  caveats?: string[];
  lastVerified: string;
}

export interface ProductProfile {
  positioning: string;
  platforms: string;
  license: string;
  agents: string;
  mobile: string;
  remote: string;
  review: string;
  extensibility: string;
  pricing: string;
}

export const LAST_VERIFIED = "2026-12-17";

export const PULSECODE_PROFILE: ProductProfile = {
  positioning:
    "Windows-native, approval-first agent workspace for teams that need governed local execution.",
  platforms:
    "Windows x64 desktop app and an Android companion. macOS and Linux builds are not part of the current release.",
  license: "Proprietary.",
  agents: `${PROVIDER_LABELS.length}+ CLI and ACP providers, plus custom providers.`,
  mobile:
    "Android companion with QR pairing, end-to-end encrypted relay, chat, diff review, file browsing, and tool approvals.",
  remote:
    "SSH daemons and an optional end-to-end encrypted web relay for remote sessions and phone approvals.",
  review:
    "Parallel git worktrees, diff review, commit, push, pull requests, CI repair, and a preview with element picker.",
  extensibility:
    "CLI, MCP server support, skill packs, .pulsecode/hooks.json lifecycle hooks, and automation triggers for time, GitHub, GitLab, Linear, Jira, and Azure DevOps.",
  pricing:
    "Free during beta. Pro, Team, and Enterprise pricing will be announced with the Team release.",
};

export const COMPARISON_ROWS: { key: keyof ProductProfile; label: string }[] = [
  { key: "positioning", label: "Positioning" },
  { key: "platforms", label: "Platforms" },
  { key: "license", label: "License" },
  { key: "agents", label: "Supported agents" },
  { key: "mobile", label: "Mobile" },
  { key: "remote", label: "Remote / phone access" },
  { key: "review", label: "Diff and review" },
  { key: "extensibility", label: "Extensibility" },
  { key: "pricing", label: "Pricing" },
];

export const PULSECODE_DIFFERENCES = [
  {
    title: "Windows-native first",
    body: "PulseCode is built as a Windows x64 desktop app with an Android companion, not a Mac-first tool with a Windows port. macOS and Linux are not committed today.",
  },
  {
    title: "Approval-first remote operation",
    body: "The Android companion exists for chat, diff review, and approving agent tool calls over an optional end-to-end encrypted relay. It is not a full mobile IDE.",
  },
  {
    title: "One workspace, many agents",
    body: `${PROVIDER_LABELS.length}+ CLI and ACP providers run in parallel git worktrees with issue-to-PR flow and CI repair, so teams do not need a separate workspace per agent.`,
  },
  {
    title: "Local-first by default",
    body: "Free use needs no PulseCode account and session state stays on your machine. You bring your own agent subscriptions and keys; PulseCode does not resell model tokens.",
  },
];

export const COMPETITORS: Record<CompetitorSlug, Competitor> = {
  orca: {
    slug: "orca",
    name: "Orca",
    tagline:
      "Orca is an Agent Development Environment (ADE) for running CLI coding agents side by side in isolated git worktrees.",
    positioning:
      "Agent Development Environment (ADE) for running CLI coding agents side by side in isolated git worktrees, with terminal, diff review, built-in browser, SSH/remote development, and Bots. Built by Lovecast Inc. d/b/a Stably AI.",
    platforms:
      "Desktop apps for macOS, Windows, and Linux. Native iOS and Android companion apps (labeled beta in the official docs). Web client through Remote Orca Server pairing.",
    license:
      "Free and open source under the MIT license. An Enterprise offering is available through contact sales.",
    agents:
      "Preconfigured picker for Claude Code, Codex, OpenCode, Gemini CLI, Cursor CLI, GitHub Copilot CLI, Antigravity, Muse Code, Cline, Goose, Amp, Kimi, Qwen, Aider, Droid, and more; any CLI agent can also run in a terminal.",
    mobile:
      "Native iOS and Android beta app that pairs with desktop Orca or Remote Orca Server for agent monitoring, chat, terminal scrollback, replies, file browsing and editing, source control, diff review, PR/MR comments, workspace creation, notifications, and account switching.",
    remote:
      "Four modes: local desktop, SSH targets, self-hosted Remote Orca Server (orca serve or desktop sharing via Tailscale or link), and BYO Cloud VM recipes (Vercel Sandbox, Fly, Modal, SSH, Docker). Orca does not sell managed VPS hosting.",
    review:
      "Combined diff across staged, unstaged, and untracked files; line numbers; image diffs (side-by-side, swipe, onion-skin); HTML preview; three-way merge-conflict UI; staging; whitespace markers; compare against commit, branch, or base; annotate AI diffs; commit and push; GitHub and GitLab PR/MR review.",
    extensibility:
      "Plugin directory (about 1,165 plugins for themes, editors, languages, panels, and remote/VM recipes), Orca CLI, installable agent skills registry, MCP server support, Bots with Slack/GitHub/Linear connectors, and scheduled automations.",
    pricing:
      "Free and open source under MIT. Enterprise pricing is not publicly listed and is available through contact sales.",
    sourceUrls: [
      { label: "orca.dev", url: "https://orca.dev/" },
      { label: "Ways to run", url: "https://orca.dev/docs/ways-to-run" },
      { label: "Supported agents", url: "https://orca.dev/docs/agents/supported" },
      { label: "Mobile companion", url: "https://orca.dev/docs/mobile" },
      { label: "Diff viewer", url: "https://orca.dev/docs/review/diff-viewer" },
      { label: "CLI overview", url: "https://orca.dev/docs/cli/overview" },
      { label: "Plugins", url: "https://orca.dev/plugins" },
      { label: "Enterprise", url: "https://orca.dev/enterprise" },
      { label: "GitHub repository", url: "https://github.com/stablyai/orca" },
    ],
    whereCompetitorWins: [
      {
        title: "Cross-platform desktop and mobile apps",
        body: "Orca ships desktop apps for macOS, Windows, and Linux plus native iOS and Android companion apps (beta). PulseCode currently ships a Windows x64 desktop app and an Android companion.",
      },
      {
        title: "Large public plugin directory",
        body: "Orca maintains a plugin directory of about 1,165 plugins covering themes, editors, languages, panels, and remote/VM recipes from both the Orca team and the community.",
      },
      {
        title: "MIT-licensed source",
        body: "Orca is MIT-licensed, so teams that want to read, audit, or fork the source code have that option. PulseCode is proprietary.",
      },
      {
        title: "Bots and scheduled automations",
        body: "Orca Bots connect to Slack, GitHub, and Linear with scheduled automations, alongside MCP server support and an installable agent skills registry.",
      },
    ],
    caveats: [
      "Orca Enterprise pricing is not publicly listed and is available only through contact sales.",
      "Orca labels its iOS and Android companion apps as beta in its official documentation.",
    ],
    lastVerified: LAST_VERIFIED,
  },
  paseo: {
    slug: "paseo",
    name: "Paseo",
    tagline:
      "Paseo is an open-source agentic development environment for running many coding agents in parallel on your own machines.",
    positioning:
      "Open-source full agentic development environment for running many coding agents in parallel on your own machines, replacing the IDE with agents, editor, terminals, diffs and PR review, and a built-in browser. Desktop, mobile, web, and CLI clients connect to a local or remote daemon.",
    platforms:
      "Native apps for macOS, Windows, Linux, iOS, and Android; web app through a self-hosted daemon; Homebrew and npm packages; official Docker image.",
    license:
      "Application is Apache-2.0 with no telemetry or tracking and no required Paseo account. The Hub is also Apache-2.0 and self-hostable for free.",
    agents:
      "Native support for Claude Code, Codex, GitHub Copilot, OpenCode, Pi, Antigravity, Muse Code, fx, Hoplite, Oh My Pi, and others; any ACP-compatible agent through catalog or custom providers (35+ listed, including Cursor, Gemini CLI, Amp, Cline, Devin CLI, Factory Droid, goose, Junie, Kilo Code, Kimi, Qwen, Grok, and Mistral Vibe).",
    mobile:
      "Full native iOS and Android apps. The official homepage claims full feature parity with desktop; the docs state mobile includes agents, files, terminals, and diffs. Voice input and output are supported.",
    remote:
      "A daemon owns agents and workspaces; desktop, mobile, web, and CLI clients connect to it over SSH, Tailscale, a direct connection, or an optional end-to-end encrypted relay. The daemon can run on another machine, VM, or Docker container.",
    review:
      "Diff review and pull request review, editor, terminals, test runs, and a built-in browser alongside parallel worktrees.",
    extensibility:
      "Application plugins (providers, sidebar views, hooks), MCP tools (browser and agent/workspace tools), CLI, TypeScript SDK, orchestration skills, scheduled runs and heartbeats, and Hub triggers for GitHub, Linear, Slack, Discord, and webhooks.",
    pricing:
      "App is free and open source under Apache-2.0; self-hosted Hub is free. Hosted Hub: Free $0 (50 agent runs per month, 1 seat) or Pro $15 per seat per month (unlimited runs, no seat cap).",
    sourceUrls: [
      { label: "paseo.sh", url: "https://paseo.sh/" },
      { label: "Why Paseo", url: "https://paseo.sh/docs/why.md" },
      { label: "Supported providers", url: "https://paseo.sh/docs/supported-providers.md" },
      { label: "Connectivity", url: "https://paseo.sh/docs/connectivity.md" },
      { label: "Security", url: "https://paseo.sh/docs/security.md" },
      { label: "Hub and pricing", url: "https://paseo.sh/hub" },
      { label: "GitHub repository", url: "https://github.com/getpaseo/paseo" },
    ],
    whereCompetitorWins: [
      {
        title: "Native mobile apps with full-parity claims",
        body: "Paseo ships native iOS and Android apps and its homepage claims full feature parity with desktop, including voice input and output. PulseCode's Android companion is focused on approvals, chat, and diff review.",
      },
      {
        title: "Broad platform and install coverage",
        body: "Paseo ships native apps for macOS, Windows, Linux, iOS, and Android, a web app through its daemon, Homebrew and npm packages, and an official Docker image.",
      },
      {
        title: "Open source with a self-hostable Hub",
        body: "Paseo is Apache-2.0 licensed with no telemetry and no required account. Its Hub is also Apache-2.0 and self-hostable for free, with a hosted tier starting at $0.",
      },
      {
        title: "Flexible daemon connectivity",
        body: "A Paseo daemon can be reached over SSH, Tailscale, a direct connection, or an optional end-to-end encrypted relay, and can run on another machine, VM, or Docker container.",
      },
    ],
    caveats: [
      "The full-desktop-parity claim for mobile comes from Paseo's homepage; its docs describe mobile as having agents, files, terminals, and diffs.",
    ],
    lastVerified: LAST_VERIFIED,
  },
  conductor: {
    slug: "conductor",
    name: "Conductor",
    tagline:
      "Conductor is a Mac app for running coding agents in parallel workspaces, with a Cloud offering for team workspaces.",
    positioning:
      "Mac app for running Claude Code, Codex, Cursor, and other agents in parallel in isolated workspaces and worktrees, with review and merge workflow. Conductor Cloud adds shared team cloud workspaces and multiplayer. Conductor announced joining Meta in November 2026, then reversed a planned cloud shutdown; releases continued through version 0.105.0 in December 2026.",
    platforms:
      "Desktop Mac only. Native iOS app for cloud workspaces and experimental local remote control. Cloud workspaces run in Linux Vercel sandboxes.",
    license:
      "Proprietary. No public source repository or open-source license is published on the official site.",
    agents:
      "Claude Code, Codex, Cursor, OpenCode, Muse Code, and Antigravity. Claude Code, Codex, OpenCode, and Muse Code are bundled; Cursor uses the Cursor Agent API; Antigravity is installed separately.",
    mobile:
      "Conductor for iOS (October 2026): chat with agents and merge PRs from a phone, working with cloud workspaces. Experimental Remote Control lets iOS browse and create local Mac workspaces, read and send chats, pick models, stop agents, and archive workspaces; it requires the Mac to be open, awake, and online on the same account with end-to-end encrypted pairing.",
    remote:
      "Conductor Cloud runs agents in isolated cloud sandboxes (4 vCPU, 8 GB RAM, 32 GB ephemeral NVMe, us-east-1) that keep working after the laptop closes; cloud chats are stored on Conductor servers; GitHub repositories only. Also includes the iOS app and experimental iPhone-to-Mac Remote Control.",
    review:
      "Diff viewer with inline comments, PR pages, checks and merge readiness, turn-by-turn checkpoints, historical diffs, file-viewed state, PR stacks, and merge.",
    extensibility:
      "MCP server configuration for agents, a Conductor MCP server and HTTP API for cloud workspace management, custom system prompts and actions, setup and archive scripts, slash commands, managed organization settings, and deep links. No third-party plugin ecosystem was verified.",
    pricing:
      "The local Mac app is free to use. Pro, Team (invite-only), and Enterprise plans exist for Cloud features; public plan prices are not publicly listed and were not verified.",
    sourceUrls: [
      { label: "conductor.build", url: "https://www.conductor.build/" },
      { label: "Supported harnesses", url: "https://www.conductor.build/docs/reference/harnesses" },
      { label: "FAQ", url: "https://www.conductor.build/docs/faq" },
      { label: "Conductor Cloud", url: "https://www.conductor.build/docs/cloud" },
      { label: "Cloud FAQ", url: "https://www.conductor.build/docs/cloud/faq" },
      { label: "Remote Control", url: "https://www.conductor.build/docs/reference/remote-control" },
      { label: "Announcement", url: "https://www.conductor.build/announcement" },
      { label: "Changelog", url: "https://www.conductor.build/changelog" },
    ],
    whereCompetitorWins: [
      {
        title: "Managed cloud sandboxes",
        body: "Conductor Cloud runs agents in isolated Linux sandboxes (4 vCPU, 8 GB RAM) that keep working after your laptop closes, with GitHub repositories and cloud chats stored on Conductor servers.",
      },
      {
        title: "Team cloud workspaces and multiplayer",
        body: "Conductor Cloud adds shared cloud workspaces, shared chats, presence, multiplayer, an organization-wide Cloud Computer, SSO, roles, and centralized billing. Plan prices are not publicly listed.",
      },
      {
        title: "iOS app and remote control",
        body: "Conductor ships a native iOS app for chatting with agents and merging PRs, plus an experimental Remote Control feature for browsing and driving local Mac workspaces from an iPhone.",
      },
      {
        title: "Review and PR workflow",
        body: "Conductor includes inline diff comments, PR pages, checks and merge readiness, turn-by-turn checkpoints, historical diffs, and PR stacks.",
      },
    ],
    caveats: [
      "Conductor Pro, Team, and Enterprise plan prices are not publicly listed; they were not verified from official public pages.",
      "The local Mac app is free to use. Conductor is Mac-only, so Windows teams cannot run the desktop app natively.",
      "Conductor's third-party plugin ecosystem was not verified; only MCP configuration, the Conductor MCP server, HTTP API, and scripts were confirmed.",
    ],
    lastVerified: LAST_VERIFIED,
  },
  emdash: {
    slug: "emdash",
    name: "Emdash",
    tagline:
      "Emdash ships an open-source desktop ADE (Emdash Classic) and an early-access team product (Emdash 2.0).",
    positioning:
      "Emdash currently has two product lines. Emdash Classic is an open-source desktop ADE for parallel coding agents in git worktrees on macOS, Windows, and Linux, with a built-in browser, schedules, prompts/skills/MCP library, and SSH remote development, and is in maintenance and fixes mode. Emdash 2.0 is an early-access cloud and team product positioned as coding agents for your whole team, running on your own infrastructure or Emdash cloud with Slack, Linear, GitHub, and phone delegation.",
    platforms:
      "Emdash Classic desktop: macOS, Windows, and Linux. Emdash 2.0: early access; the official site describes local, own-server, or Emdash cloud deployment.",
    license:
      "Emdash Classic is Apache-2.0 and free. Emdash 2.0 is a separate early-access commercial product whose license terms and pricing were not verified from official public pages.",
    agents:
      "Emdash Classic supports 35 coding agent CLIs detected automatically, including Claude Code, Codex, Cursor, OpenCode, Amp, Antigravity, GitHub Copilot, Droid, Goose, Qwen Code, Devin, Kiro, Kimi, Cline, and Roo-style agents. Emdash 2.0 adds custom agents through ACP.",
    mobile:
      "Emdash Classic has no verified native mobile app. Emdash 2.0 markets handing off work from Slack, Linear, GitHub, or your phone, but a native mobile app or mobile feature details were not verified from official docs.",
    remote:
      "Emdash Classic remote development runs a Workspace Server on your own machine over SSH without exposing a public port; agents, terminals, files, git, search, and automations run remotely, with SSH config and key, password, or agent auth. Emdash 2.0 supports own infrastructure, Emdash cloud, and phone handoff in early access.",
    review:
      "Classic diff view with Changed, Staged, and Pull Requests views; stage, unstage, and discard; unified and split layouts; commit, push, and create PR; PR files, commits, checks, comments, and merge state; inline editing of unstaged diffs; and CI checks.",
    extensibility:
      "Classic includes a Library for reusable prompts, Agent Skills (OpenAI and Anthropic catalogs, custom SKILL.md synced to popular CLIs), and MCP server management (54-server catalog with stdio and HTTP and multi-agent sync). Emdash 2.0 shares environments, skills, MCP servers, and secrets across a team.",
    pricing:
      "Emdash Classic is free and open source under Apache-2.0. Emdash 2.0 is in early access and its pricing is not publicly listed and was not verified.",
    sourceUrls: [
      { label: "emdash.com", url: "https://emdash.com/" },
      { label: "Emdash Classic", url: "https://emdash.com/classic" },
      { label: "Providers", url: "https://emdash.com/docs/providers" },
      { label: "Diff view", url: "https://emdash.com/docs/diff-view" },
      { label: "Remote development", url: "https://emdash.com/docs/remote-development" },
      { label: "Agent Skills", url: "https://emdash.com/docs/library/skills" },
      { label: "MCP management", url: "https://emdash.com/docs/library/mcp" },
      { label: "What's next for Emdash", url: "https://emdash.com/blog/whats-next-for-emdash" },
      { label: "GitHub repository", url: "https://github.com/generalaction/emdash" },
    ],
    whereCompetitorWins: [
      {
        title: "Open-source Classic with wide agent detection",
        body: "Emdash Classic is Apache-2.0 and detects 35 coding agent CLIs automatically across macOS, Windows, and Linux.",
      },
      {
        title: "Skills and MCP library",
        body: "Emdash Classic includes a Library for reusable prompts, Agent Skills synced to popular CLIs, and an MCP server catalog of 54 servers with multi-agent sync.",
      },
      {
        title: "Team sharing in Emdash 2.0",
        body: "Emdash 2.0 is positioned around team workflows: shared environments, skills, MCP servers, and secrets, plus delegation from Slack, Linear, GitHub, or your phone in early access.",
      },
      {
        title: "SSH Workspace Server",
        body: "Emdash Classic remote development runs a Workspace Server on your own machine over SSH without exposing a public port, with agents, terminals, files, git, search, and automations running remotely.",
      },
    ],
    caveats: [
      "Emdash 2.0 is in early access: its pricing, license terms, and native mobile app details were not verified from official public pages.",
      "Emdash Classic is in maintenance and fixes mode while Emdash 2.0 is developed, and no native mobile app was verified for Classic.",
    ],
    lastVerified: LAST_VERIFIED,
  },
};

export const COMPETITOR_SLUGS: CompetitorSlug[] = ["orca", "paseo", "conductor", "emdash"];

export function comparisonPath(slug: CompetitorSlug): string {
  return `/compare/${slug}`;
}

export function comparisonUrl(slug: CompetitorSlug): string {
  return `${WEBSITE_URL}/compare/${slug}`;
}

export function comparisonMetadata(competitor: Competitor): Metadata {
  const title = `PulseCode vs ${competitor.name} — honest comparison`;
  const description = `Compare PulseCode and ${competitor.name} on platforms, license, supported agents, mobile, remote access, diff review, extensibility, and pricing. Sources linked and last verified ${competitor.lastVerified}.`;
  const canonical = comparisonUrl(competitor.slug);
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: {
      title,
      description,
      type: "article",
      url: canonical,
    },
  };
}
