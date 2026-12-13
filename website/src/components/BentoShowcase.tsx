import {
  Cpu,
  GitBranch,
  Layers,
  Lock,
  Network,
  TerminalSquare,
} from "lucide-react";
import { PROVIDER_LABELS } from "@/lib/site";

const FEATURED_AGENTS = [
  "Claude Code",
  "Codex",
  "Cursor",
  "Gemini CLI",
  "GitHub Copilot",
  "Aider",
];

const BENTO_CARDS = [
  {
    title: "Your Agents, Side by Side",
    badge: "Bring Your Own Logins",
    description:
      `Run ${FEATURED_AGENTS.join(", ")}, and ${PROVIDER_LABELS.length - FEATURED_AGENTS.length} more agent CLIs side by side on your own machine with your existing subscriptions — PulseCode never resells tokens.`,
    Icon: Layers,
    span: "lg:col-span-2",
    snippet: "tabs · parallel PTYs · your subscriptions",
  },
  {
    title: "Git Worktrees + Lifecycle Hooks",
    badge: ".pulsecode/hooks.json",
    description:
      "Isolate every agent task in its own Git worktree with SHA-256 verified pre_turn, post_turn, worktree_create, and worktree_remove hooks.",
    Icon: GitBranch,
    span: "lg:col-span-1",
    snippet: "hooks: pre_turn -> post_turn -> verified",
  },
  {
    title: "Experimental SSH Remote Host",
    badge: "Experimental · monocode-host",
    description:
      "Run agent sessions on another Windows, Linux, or macOS machine over SSH (experimental, with reduced features; remote projects have no terminals). The host owns the provider processes and session database, so closing the desktop or losing the tunnel does not stop a session.",
    Icon: TerminalSquare,
    span: "lg:col-span-1",
    snippet: "ssh tunnel -> monocode-host sessions · no terminals",
  },
  {
    title: "Zero-Knowledge E2EE Relay",
    badge: "AES-256-GCM",
    description:
      "Pair your Android APK, browser Web Companion, or iPhone beta to your desktop daemon through direct QUIC/mTLS or a self-hostable WebSocket relay: both sides derive the session key from the pairing secret with HKDF-SHA256 and encrypt with AES-256-GCM.",
    Icon: Lock,
    span: "lg:col-span-2",
    snippet: "monocode-daemon relay --bind 127.0.0.1:8787",
  },
  {
    title: "Sub-Agent DAG Orchestrator",
    badge: "Budget Capped",
    description:
      "Enqueue multi-step background agent plans with dependency DAGs, credential isolation, scoped worker tokens, and strict maxTurns, timeoutSecs, and maxTokens limits.",
    Icon: Network,
    span: "lg:col-span-2",
    snippet: "orchestrator.enqueue(plan) · live status stream",
  },
  {
    title: "Unified SQLite WAL Store",
    badge: "Production Tauri 2 · GPUI Preview",
    description:
      "React/Tauri is the production app; the experimental Rust GPUI native preview shares the same database. Sessions, notes, preferences, and Kanban board state live in the unified store, and the legacy GPUI SQLite migration keeps a .bak copy before merging.",
    Icon: Cpu,
    span: "lg:col-span-1",
    snippet: "pulsecode.db · WAL mode · .bak-guarded legacy migration",
  },
];

export function BentoShowcase() {
  return (
    <section id="features" className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
      <div className="max-w-2xl">
        <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
          Core Capabilities
        </p>
        <h2 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight text-[var(--color-foreground)] sm:text-4xl">
          Built for parallel AI coding workflows
        </h2>
        <p className="mt-3 text-base leading-relaxed text-[var(--color-muted-foreground)]">
          Every pane, worktree, and background daemon is engineered to keep multiple coding agents fast, isolated, and observable.
        </p>
      </div>

      <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {BENTO_CARDS.map(({ title, badge, description, Icon, span, snippet }) => (
          <article
            key={title}
            className={`group flex flex-col justify-between rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 backdrop-blur-sm transition-colors duration-200 hover:border-[var(--color-border-strong)] ${span}`}
          >
            <div>
              <div className="flex items-center justify-between gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-accent)]">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
                <span className="rounded-full border border-[var(--color-border)] bg-[var(--color-background)] px-2.5 py-1 font-mono text-xs text-[var(--color-muted-foreground)]">
                  {badge}
                </span>
              </div>

              <h3 className="mt-5 font-[family-name:var(--font-space-grotesk)] text-xl font-semibold text-[var(--color-foreground)]">
                {title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--color-muted-foreground)]">
                {description}
              </p>
            </div>

            <div className="mt-6 rounded-lg border border-[var(--color-border)]/80 bg-[var(--color-code-bg)] px-3 py-2 font-mono text-xs text-[var(--color-subtle-foreground)]">
              {snippet}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
