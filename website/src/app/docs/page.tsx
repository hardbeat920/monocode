import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  GitBranch,
  Lock,
  Network,
  Server,
  Terminal,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { migrationPath } from "@/lib/migrationGuides";
import { SITE_VERSION, WEBSITE_URL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Docs — PulseCode",
  description:
    "Documentation for PulseCode: installation, lifecycle hooks, remote SSH, E2EE relay, orchestration, and migration guides for Orca, Paseo, and Conductor.",
};

const MIGRATION_LINKS = [
  {
    title: "Migrate from Orca",
    text: "Reuse repos, worktrees, and PATH-installed CLIs.",
    href: migrationPath("orca"),
  },
  {
    title: "Migrate from Paseo",
    text: "Bring the same repo and CLI logins; recreate Paseo integrations.",
    href: migrationPath("paseo"),
  },
  {
    title: "Migrate from Conductor",
    text: "Move from Mac/Cloud to a local Windows repo and CLI setup.",
    href: migrationPath("conductor"),
  },
];

const DOC_SECTIONS = [
  {
    id: "install",
    title: "1. Install & Launch",
    Icon: Server,
    summary:
      "PulseCode ships as a Windows installer with a signed updater manifest and an Android companion APK. The desktop app starts, manages, and stops its local background service for you.",
    code: `# Download Windows installer
curl -L -o PulseCode-setup.exe "https://pulsecode-one.vercel.app/api/download?platform=windows"

# Download Android companion APK
curl -L -o PulseCode-android.apk "https://pulsecode-one.vercel.app/api/download?platform=android"`,
    notes: [
      "Run the Windows installer, then open PulseCode. The background service starts with the app and shuts down when the app exits.",
      "On Android, allow installs from your browser when prompted, then open the companion and pair it from Desktop Settings → Connections → Your phones.",
      "The desktop auto-updater checks for updater-signed releases in the background. Android updates are offered in Settings → App updates.",
    ],
  },
  {
    id: "worktree-hooks",
    title: "2. Lifecycle Hooks (.pulsecode/hooks.json)",
    Icon: GitBranch,
    summary:
      "Run deterministic repo scripts around Git worktrees and agent turns with SHA-256 trust verification.",
    code: `{
  "worktree_create": "bun install --frozen-lockfile",
  "pre_turn": "cargo check --quiet",
  "post_turn": "cargo fmt --check",
  "worktree_remove": "git status --short"
}`,
    notes: [
      "Supported phases: worktree_create, worktree_remove, pre_turn, post_turn - one command string per phase.",
      "The app also scans .pulsecode/worktree.json, .pulsecode/setup.sh/.ps1, and .pulsecode/teardown.sh/.ps1.",
      "Discovered hook files are hashed with SHA-256 and run only when the stored trusted hash matches - config changes need explicit trust approval.",
    ],
  },
  {
    id: "ssh-remote",
    title: "3. Remote SSH Host (Experimental)",
    Icon: Terminal,
    summary:
      "Experimental: run agent sessions on another machine over SSH. The remote host owns the provider processes and session database - closing the desktop or losing the SSH tunnel does not stop a host session.",
    code: `# Desktop: Settings → Connections → Add machine
# Remote host packages are not published yet for every platform.

# Connect to a host you already run through an SSH tunnel:
ssh -N -L 3774:127.0.0.1:3774 user@your-host
# Then in Settings → Connections → Connect to an existing host by URL:
# http://127.0.0.1:3774  + the device token shown by the host`,
    notes: [
      `Remote SSH is experimental in v${SITE_VERSION}. There is no download for a remote host package yet, so the Add machine flow waits on a published host archive for the remote architecture.`,
      "The host binds only to 127.0.0.1:3774. Reach it through the SSH tunnel above rather than exposing the port.",
      "Create a separate device token per desktop; a token grants control of the host as its OS user.",
      "Not available in remote projects yet: @ file mentions, operator mode, terminals, worktree deletion, and skills or slash commands other than /plan and /compact.",
    ],
  },
  {
    id: "e2ee-relay",
    title: "4. Zero-Knowledge E2EE Relay",
    Icon: Lock,
    summary:
      "Self-host a zero-knowledge WebSocket relay or pair your Android / iOS mobile companion directly using HKDF-SHA256 + AES-256-GCM or QUIC/mTLS.",
    code: `# Desktop: Settings → Connections → Your phones → Pair device
# Scan the QR code (or open the pairing link) on your phone
# Both sides derive the session key from the pairing secret`,
    notes: [
      "Both endpoints derive the session key from the pairing secret with HKDF-SHA256 and encrypt every frame end-to-end with AES-256-GCM before crossing the relay.",
      "The browser Web Companion, Android APK, and iPhone app connect seamlessly over direct QUIC/mTLS LAN or the E2EE relay.",
      `Grab the latest Android APK directly from the Download selector at ${WEBSITE_URL}/#download or scan the QR code inside Desktop Settings → Connections (Your phones).`,
    ],
  },
  {
    id: "orchestrator",
    title: "5. Sub-Agent DAG Orchestrator",
    Icon: Network,
    summary:
      "Queue multi-step background agent plans with dependency validation, budget caps, and a credential-isolation flag.",
    code: `{
  "maxTurns": 24,
  "timeoutSecs": 900,
  "maxTokens": 500000
}`,
    notes: [
      "Budget caps shown at their defaults: maxTurns 24, timeoutSecs 900, maxTokens 500000.",
      "Spawned Pulse workers run with credential stripping (isolateCredentials) and a scoped worker token limited to coordination RPCs.",
      "Live status updates stream in real time as each worker advances or requests input.",
    ],
  },
  {
    id: "distribution",
    title: "6. Downloads & Updates",
    Icon: Terminal,
    summary:
      "PulseCode distributes desktop installers with signed updater manifests and Android companion APKs directly from pulsecode-one.vercel.app with silent in-app background updates.",
    code: `# Download Windows installer
curl -L -o PulseCode-setup.exe "https://pulsecode-one.vercel.app/api/download?platform=windows"

# Download installer-free portable ZIP
curl -L -o PulseCode-portable.zip "https://pulsecode-one.vercel.app/api/download?platform=windows&format=portable"

# Download Android companion APK
curl -L -o PulseCode-android.apk "https://pulsecode-one.vercel.app/api/download?platform=android"`,
    notes: [
      "Windows (x64): NSIS installer with a signed updater manifest, silent background auto-updater and post-update What's New comparison. When a release includes a portable ZIP, it needs no installer; its in-app update installs the NSIS build.",
      "Android (APK): Signed companion build supporting direct LAN QUIC/mTLS pairing and zero-knowledge E2EE relay.",
      "macOS & Linux packages will appear automatically on the Downloads page as they become available. For enterprise builds or support, contact itisaddy7@gmail.com.",
    ],
  },
];


export default function DocsPage() {
  return (
    <div className="min-h-screen bg-transparent text-[var(--color-foreground)]">
      <Navbar />

      <main id="main" tabIndex={-1} className="mx-auto max-w-5xl px-4 py-14 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm text-[var(--color-muted-foreground)] transition-colors hover:text-[var(--color-foreground)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Home</span>
        </Link>

        <div className="mt-6 border-b border-[var(--color-border)] pb-8">
          <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
            Documentation
          </p>
          <h1 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight sm:text-5xl">
            PulseCode Architecture &amp; CLI Guide
          </h1>
          <p className="mt-3 max-w-2xl text-base text-[var(--color-muted-foreground)]">
            Everything you need to run PulseCode locally, connect an experimental remote SSH host, configure worktree hooks, or host your own E2EE relay.
          </p>

          <div className="mt-6 flex flex-wrap gap-2">
            {DOC_SECTIONS.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                className="rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-3 py-1.5 font-mono text-xs text-[var(--color-subtle-foreground)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-foreground)]"
              >
                {s.title}
              </a>
            ))}
          </div>
        </div>

        <Link
          href="/docs/enterprise"
          className="mt-6 inline-flex items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] px-4 py-3 text-sm font-medium text-[var(--color-foreground)] transition-colors hover:border-[var(--color-accent)]"
        >
          <Server className="h-4 w-4 text-[var(--color-accent)]" aria-hidden="true" />
          Enterprise deployment guide: silent install, Intune, proxy, signing
        </Link>

        <section className="mt-10" aria-labelledby="migration-guides">
          <h2
            id="migration-guides"
            className="font-[family-name:var(--font-space-grotesk)] text-xl font-bold text-[var(--color-foreground)] sm:text-2xl"
          >
            Migrating from another ADE
          </h2>
          <nav aria-label="Migration guides" className="mt-4 grid gap-4 sm:grid-cols-3">
            {MIGRATION_LINKS.map(({ title, text, href }) => (
              <Link
                key={href}
                href={href}
                className="group rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-5 transition-colors hover:border-[var(--color-accent)]"
              >
                <span className="flex items-center justify-between gap-2 font-[family-name:var(--font-space-grotesk)] text-base font-semibold">
                  {title}
                  <ArrowRight
                    className="h-4 w-4 shrink-0 text-[var(--color-accent)] transition-transform group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </span>
                <span className="mt-2 block text-sm leading-6 text-[var(--color-muted-foreground)]">
                  {text}
                </span>
              </Link>
            ))}
          </nav>
        </section>

        <div className="mt-10 space-y-8">
          {DOC_SECTIONS.map(({ id, title, Icon, summary, code, notes }) => (
            <section
              key={id}
              id={id}
              className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 backdrop-blur-sm sm:p-8"
            >
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-accent)]">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
                <h2 className="font-[family-name:var(--font-space-grotesk)] text-xl font-bold text-[var(--color-foreground)] sm:text-2xl">
                  {title}
                </h2>
              </div>

              <p className="mt-3 text-sm leading-relaxed text-[var(--color-muted-foreground)] sm:text-base">
                {summary}
              </p>

              <pre
                tabIndex={0}
                role="region"
                aria-label={`Code example: ${title}`}
                className="mt-5 overflow-x-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-code-bg)] p-4 font-mono text-xs leading-relaxed text-[var(--color-code-fg)]">
                <code>{code}</code>
              </pre>

              <ul className="mt-4 space-y-1.5 text-sm text-[var(--color-subtle-foreground)]">
                {notes.map((note) => (
                  <li key={note} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" />
                    <span>{note}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

      </main>
    </div>
  );
}
