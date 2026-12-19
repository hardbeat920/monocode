import type { Metadata } from "next";
import { WEBSITE_URL } from "@/lib/site";

export type MigrationSlug = "orca" | "paseo" | "conductor";

export interface MigrationStep {
  title: string;
  body: string;
  command?: string;
}

export interface MigrationGuideData {
  slug: MigrationSlug;
  name: string;
  tagline: string;
  intro: string;
  lastVerified: string;
  bestFor: string;
  steps: MigrationStep[];
  staysBehind: string[];
  compareHref: string;
  sourceUrl: string;
}

export const MIGRATION_LAST_VERIFIED = "2026-12-17";

export const SHARED_CARRIES_OVER = [
  "Git repositories already on disk: choose Projects → + → Open folder… and select the same repository. Nothing is exported or copied.",
  "Existing Git worktrees: standard Git worktrees stay on disk and can be selected in PulseCode; create new ones from the session checkout picker or Settings → Worktrees → Project worktrees.",
  "Installed agent CLIs: PulseCode detects supported CLIs found on your PATH under Settings → Providers. Each CLI keeps its own login and config.",
] as const;

export const SHARED_NOT_IMPORTED = [
  "PulseCode preferences and permission policies: configure them fresh in Settings; nothing is read from the previous app.",
  "PulseCode conversation history: sessions are stored by PulseCode; previous-app chats are not imported.",
  "Plugins and competitor-specific extensions: their formats are not imported. Recreate MCP servers in Settings → MCP and file skills under Settings → Skills.",
] as const;

export function migrationPath(slug: MigrationSlug): string {
  return `/docs/migrate/${slug}`;
}

export function migrationUrl(slug: MigrationSlug): string {
  return `${WEBSITE_URL}/docs/migrate/${slug}`;
}

export function migrationMetadata(slug: MigrationSlug): Metadata {
  const guide = migrationGuides[slug];
  const canonical = migrationUrl(slug);
  return {
    title: `Migrate from ${guide.name} to PulseCode`,
    description: `Move from ${guide.name} to PulseCode: reuse your repositories, Git worktrees, and installed agent CLIs, and see exactly what stays behind. Last verified ${guide.lastVerified}.`,
    alternates: { canonical },
    openGraph: {
      title: `Migrate from ${guide.name} to PulseCode`,
      description: `Reuse your repos, worktrees, and agent CLIs. See what carries over and what stays behind when moving from ${guide.name}.`,
      type: "article",
      url: canonical,
    },
  };
}

export const migrationGuides: Record<MigrationSlug, MigrationGuideData> = {
  orca: {
    slug: "orca",
    name: "Orca",
    tagline:
      "Keep your repos, worktrees, and CLI agents. Leave Orca-specific plugins and settings behind.",
    intro:
      "Orca and PulseCode both run CLI coding agents in Git worktrees. On the same Windows machine, PulseCode can open the folders and worktrees you already have; there is no export file to move.",
    lastVerified: MIGRATION_LAST_VERIFIED,
    bestFor:
      "Teams on Windows that want the same repositories and CLI agents in an approval-first workspace.",
    steps: [
      {
        title: "Install PulseCode",
        body: "Download the Windows installer or Android companion from the downloads section. If your agent CLIs are already installed on this PC, keep them; PulseCode will detect them on PATH.",
      },
      {
        title: "Open the same repository",
        body: "In PulseCode, choose Projects → + → Open folder… and select the repository folder Orca was using. Uncommitted edits remain in that working copy.",
      },
      {
        title: "Reuse or recreate worktrees",
        body: "Select an existing Git worktree from the checkout picker, or create a new one from the branch picker. Orca workspace metadata is not imported; standard Git worktrees remain usable.",
      },
      {
        title: "Check providers and defaults",
        body: "Open Settings → Providers and confirm the installed CLIs. Set the default provider/model for new sessions; CLI logins stay in each CLI's own config.",
      },
      {
        title: "Recreate integrations",
        body: "Re-add MCP servers under Settings → MCP, file skills under Settings → Skills, and repo hooks in .pulsecode/hooks.json or .pulsecode/worktree.json. Orca plugins, Bots, skills registry entries, and VM recipes are not imported.",
      },
      {
        title: "Start the first session",
        body: "Choose New session, pick the repository and checkout, select a provider, and send a prompt. Approval gates use PulseCode's own permission policy.",
      },
    ],
    staysBehind: [
      "Orca's plugin directory and plugin settings",
      "Orca Bots, scheduled automations, and agent skills registry entries",
      "Orca remote/VM recipes and Remote Orca Server pairing",
      "Orca chat history and app preferences",
    ],
    compareHref: "/compare/orca",
    sourceUrl: "https://orca.dev/",
  },
  paseo: {
    slug: "paseo",
    name: "Paseo",
    tagline:
      "Bring the same repository and CLI logins. Recreate Paseo plugins, triggers, and daemon connections separately.",
    intro:
      "Paseo runs agents against local repositories and worktrees through its daemon. PulseCode starts its own local service with the desktop app, so existing repos and PATH-installed CLIs can be reused without exporting sessions.",
    lastVerified: MIGRATION_LAST_VERIFIED,
    bestFor:
      "Windows users moving from a Paseo desktop/daemon setup to a local approval-first workspace.",
    steps: [
      {
        title: "Install PulseCode",
        body: "Install PulseCode for Windows (and the Android companion if you want mobile approvals). Keep your existing agent CLIs installed on PATH.",
      },
      {
        title: "Open the same repository",
        body: "Use Projects → + → Open folder… and select the repository. If the repo lived on another machine, clone it first with git clone <url>.",
        command: "git clone <url>",
      },
      {
        title: "Choose a worktree",
        body: "Reuse an existing Git worktree or create a new one from the session checkout picker. Paseo's daemon and workspace state are not imported; the Git checkouts themselves remain standard.",
      },
      {
        title: "Verify providers and auth",
        body: "Open Settings → Providers. PulseCode lists supported CLIs found on PATH; sign in through each CLI if its login is missing. Set a default provider/model for new sessions.",
      },
      {
        title: "Recreate servers, skills, and hooks",
        body: "Re-add MCP servers in Settings → MCP, manage file skills in Settings → Skills, and place repo hooks in .pulsecode/. Paseo application plugins, Hub triggers, heartbeats, and custom provider plugins are not imported.",
      },
      {
        title: "Pair your phone and start",
        body: "Pair the Android companion from Settings → Connections → Your phones → Pair device. Then choose New session, select the repo and checkout, and send your first prompt.",
      },
    ],
    staysBehind: [
      "Paseo application plugins and custom provider plugins",
      "Paseo Hub triggers, scheduled runs/heartbeats, and hosted Hub data",
      "Paseo daemon configuration, CLI/SDK scripts, and remote connections",
      "Paseo chat history and app preferences",
    ],
    compareHref: "/compare/paseo",
    sourceUrl: "https://paseo.sh/",
  },
  conductor: {
    slug: "conductor",
    name: "Conductor",
    tagline:
      "Move your Windows work to a local repo and CLI setup. Conductor Cloud and Mac-only state stay behind.",
    intro:
      "Conductor is a Mac app with local workspaces and Conductor Cloud. Moving to PulseCode means moving the Git repository to Windows, then opening it locally; cloud workspaces and app-specific configuration are not transferred.",
    lastVerified: MIGRATION_LAST_VERIFIED,
    bestFor:
      "Teams standardizing on Windows that want local repositories and agent CLIs with approval-first execution.",
    steps: [
      {
        title: "Push or clone the repository",
        body: "Commit and push work you want to keep from your Mac, then install Git and PulseCode on Windows. Clone the repository on Windows with git clone <url> or copy the repository folder if it is already available.",
        command: "git clone <url>",
      },
      {
        title: "Open the repository",
        body: "In PulseCode choose Projects → + → Open folder… and select the cloned folder. Conductor checkouts on macOS are not visible to Windows; recreate local branches/worktrees after cloning.",
      },
      {
        title: "Install supported agent CLIs",
        body: "Install the CLI agents you use on Windows and sign in to each. Open Settings → Providers to confirm PulseCode detects them on PATH and choose a default model.",
      },
      {
        title: "Recreate worktree workflow",
        body: "Create PulseCode worktrees from the session checkout picker or manage them in Settings → Worktrees → Project worktrees. Add repo setup/teardown commands to .pulsecode/hooks.json or .pulsecode/setup.ps1 / .pulsecode/teardown.ps1.",
      },
      {
        title: "Recreate MCP and prompts",
        body: "Re-add MCP server configuration under Settings → MCP and save reusable instructions as file skills under Settings → Skills or project rules. Conductor custom system prompts, actions, slash commands, and scripts are not imported.",
      },
      {
        title: "Start locally",
        body: "Choose New session, pick the repository and provider, and send a prompt. Conductor Cloud sandboxes and cloud chats remain in Conductor; PulseCode runs locally unless you configure an experimental remote host.",
      },
    ],
    staysBehind: [
      "Conductor Cloud workspaces, sandboxes, and cloud chat history",
      "Conductor team/organization settings and shared cloud workspaces",
      "Conductor custom prompts, actions, slash commands, and setup/archive scripts",
      "Conductor iOS remote control pairing and cloud billing",
    ],
    compareHref: "/compare/conductor",
    sourceUrl: "https://www.conductor.build/",
  },
};
