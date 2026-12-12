import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowLeft,
  GitBranch,
  Lock,
  Network,
  Server,
  Terminal,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { SITE_VERSION, WEBSITE_URL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Docs — PulseCode",
  description:
    "Documentation for PulseCode: daemon service modes, .pulsecode/hooks.json lifecycle hooks, experimental SSH remote host, E2EE relay, and sub-agent DAG orchestration.",
};

const DOC_SECTIONS = [
  {
    id: "daemon-modes",
    title: "1. Dual-Mode Daemon Lifetime",
    Icon: Server,
    summary:
      "PulseCode runs a local Rust daemon (monocode-daemon) that serves the desktop app. By default it binds to 127.0.0.1 on an ephemeral port.",
    code: `# GUI-scoped: exits when the GUI process is gone
monocode-daemon --gui-pid PID

# Always-on service mode
monocode-daemon --service --bind 127.0.0.1 --port 8787`,
    notes: [
      "With --gui-pid, the daemon watches that pid and shuts down when the process is no longer alive.",
      "--service marks service mode; on startup the daemon writes daemon-lock.json (pid, port, wsUrl, token, serviceMode) to its data directory.",
      "Other flags: --port, --data-dir, --token, --token-file. Run monocode-daemon --help for the full list.",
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
    code: `# Settings → Connections → Add machine (when a packaged host archive is published)
# Manual / development host:
# On the remote machine (Node.js 24+), build & launch the companion host daemon:
npm ci
npm run host:build
node build/host/monocode-host.mjs start
node build/host/monocode-host.mjs pair --name "My laptop"

# On your laptop, forward the host loopback port:
ssh -N -L 3774:127.0.0.1:3774 user@your-host
# Settings → Connections → Connect to an existing host by URL:
# http://127.0.0.1:3774  + the device token printed by pair`,
    notes: [
      `Automatic provisioning requires a packaged host archive and SHA-256 manifest for the remote architecture. In v${SITE_VERSION}, connect using manual SSH forwarding below unless a packaged host archive is provided.`,
      "On the remote machine, use Node.js 24 or newer to build and start the host runtime, then run pair to print a device ID and token (create a separate credential per desktop; tokens grant control of the host as its OS user).",
      "Then open the SSH tunnel from your laptop (ssh -N -L 3774:127.0.0.1:3774 user@your-host) and, in Settings → Connections → Connect to an existing host by URL, enter http://127.0.0.1:3774 and the device token. The host binds only to 127.0.0.1:3774.",
      "Not available in remote projects yet: @ file mentions, operator mode, terminals, worktree deletion, and skills or slash commands other than /plan and /compact.",
    ],
  },
  {
    id: "e2ee-relay",
    title: "4. Zero-Knowledge E2EE Relay",
    Icon: Lock,
    summary:
      "Self-host a zero-knowledge WebSocket relay or pair your Android / iOS mobile companion directly using HKDF-SHA256 + AES-256-GCM or QUIC/mTLS.",
    code: `# Start the standalone zero-knowledge WebSocket relay
monocode-daemon relay --bind 127.0.0.1:8787`,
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
    id: "build-source",
    title: "6. Desktop & Mobile Distribution",
    Icon: Terminal,
    summary:
      "PulseCode distributes signed desktop installers and Android companion APKs directly from pulsecode-one.vercel.app with silent in-app background updates.",
    code: `# Download signed Windows installer
curl -L -o PulseCode-setup.exe "https://pulsecode-one.vercel.app/api/download?platform=windows"

# Download signed Android companion APK
curl -L -o PulseCode-android.apk "https://pulsecode-one.vercel.app/api/download?platform=android"`,
    notes: [
      "Windows (x64): Signed NSIS installer with silent background auto-updater and post-update What's New comparison.",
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
