import Image from "next/image";
import Link from "next/link";
import { ArrowRight, CheckCircle2, ShieldCheck, Smartphone, Terminal } from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { PulseCodeLogo } from "@/components/PulseCodeLogo";
import { BentoShowcase } from "@/components/BentoShowcase";
import { RecentUpdates } from "@/components/RecentUpdates";
import { DownloadSelector } from "@/components/DownloadSelector";
import { downloadLabels, latestRelease } from "@/lib/release";
import { PROVIDER_LABELS, SITE_VERSION, SUPPORT_EMAIL } from "@/lib/site";

const FEATURED_AGENTS = [
  "Claude Code",
  "Codex",
  "Cursor",
  "Gemini CLI",
  "GitHub Copilot",
  "Aider",
];

const ARCH_SPECS = [
  {
    label: "Self-Hosted E2EE Relay",
    value: "HKDF-SHA256 + AES-256-GCM",
    detail:
      "Pair your phone, then steer the desktop from it: both sides derive the session key from the pairing secret and encrypt every frame, interoperable with browser Web Crypto. Run the relay on your own host.",
  },
  {
    label: "Pulse Orchestration",
    value: "Dependency DAG · Scoped Workers",
    detail:
      "Queue multi-step background plans against a dependency DAG with credential isolation per worker, scoped worker tokens, and strict maxTurns, timeoutSecs, and maxTokens caps.",
  },
  {
    label: "Daemon RPC Surface & Store",
    value: "81 JSON-RPC Methods · SQLite WAL",
    detail:
      "system, kv, board, worktreeHooks, worktrees, sessions, notes, paths, fs, pty, relay, orchestrator, pulses, preview, companion — over one unified store shared by the production Tauri 2 app and the experimental GPUI preview.",
  },
];

export default async function HomePage() {
  const release = await latestRelease();
  const labels = downloadLabels(release);
  return (
    <div className="min-h-screen bg-transparent text-[var(--color-foreground)]">
      <Navbar />

      <main id="main" tabIndex={-1}>
        {/* Hero Section */}
        <section className="relative overflow-hidden border-b border-[var(--color-border)]/70">
          <div className="relative z-10 mx-auto max-w-6xl px-4 pb-16 pt-16 sm:px-6 sm:pt-24 lg:px-8">
            <div className="mx-auto max-w-3xl text-center">
              <div className="inline-flex items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-card)]/85 px-3.5 py-1.5 text-xs font-medium text-[var(--color-subtle-foreground)] backdrop-blur-sm">
                <span
                  className="h-2 w-2 rounded-full bg-[var(--color-live)] animate-pulse-live"
                  aria-hidden="true"
                />
                <span>v{SITE_VERSION} · Unified Rust Daemon + Tauri 2</span>
              </div>

              <h1 className="mt-6 font-[family-name:var(--font-space-grotesk)] text-4xl font-bold tracking-tight text-[var(--color-foreground)] sm:text-6xl">
                Your agents. Your machine. Your approval.
              </h1>

              <p className="mt-5 text-base leading-relaxed text-[var(--color-muted-foreground)] sm:text-lg">
                The Windows-native, approval-first workspace for running {PROVIDER_LABELS.length} agent CLIs
                in parallel Git worktrees, with Pulse orchestration and phone approvals over a self-hosted
                end-to-end encrypted relay. You bring your own logins — no token resale, no markup.
              </p>

              <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
                <a
                  href="#download"
                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg bg-[var(--color-accent)] px-6 py-3 text-sm font-semibold text-[var(--color-on-accent)] transition-colors duration-200 hover:bg-[var(--color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
                >
                  <span>Download for Desktop</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </a>
                {labels.available.android ? (
                  <a
                    href="/api/download?platform=android"
                    className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-card)]/90 px-6 py-3 text-sm font-medium text-[var(--color-foreground)] backdrop-blur-xs transition-colors duration-200 hover:border-[var(--color-muted-foreground)] hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
                  >
                    <Smartphone className="h-4 w-4 text-[var(--color-accent)]" aria-hidden="true" />
                    <span>Download Android APK</span>
                  </a>
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex min-h-[44px] cursor-not-allowed items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-card)]/60 px-6 py-3 text-sm font-medium text-[var(--color-muted-foreground)]"
                  >
                    <Smartphone className="h-4 w-4 opacity-60" aria-hidden="true" />
                    <span>Android APK coming soon</span>
                  </span>
                )}
                <a
                  href="#architecture"
                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-card)]/90 px-6 py-3 text-sm font-medium text-[var(--color-foreground)] backdrop-blur-xs transition-colors duration-200 hover:border-[var(--color-muted-foreground)] hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
                >
                  <Terminal className="h-4 w-4 text-[var(--color-accent)]" aria-hidden="true" />
                  <span>Explore Architecture</span>
                </a>
              </div>

              <p className="mx-auto mt-8 max-w-3xl font-mono text-[11px] leading-relaxed text-[var(--color-subtle-foreground)]">
                {FEATURED_AGENTS.join(" · ")} · +{PROVIDER_LABELS.length - FEATURED_AGENTS.length} more — {PROVIDER_LABELS.length} agent CLIs in all.
              </p>
            </div>

            {/* Product Screenshot */}
            <div className="mt-12 overflow-hidden rounded-2xl border border-[var(--color-border-strong)]/80 bg-[var(--color-card)] shadow-2xl">
              <div className="flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-background)] px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-[var(--color-border-strong)]" aria-hidden="true" />
                  <span className="h-2.5 w-2.5 rounded-full bg-[var(--color-border-strong)]" aria-hidden="true" />
                  <span className="h-2.5 w-2.5 rounded-full bg-[var(--color-border-strong)]" aria-hidden="true" />
                </div>
                <span className="font-mono text-xs text-[var(--color-muted-foreground)]">
                  PulseCode — Parallel Agent Sessions
                </span>
                <span className="font-mono text-[11px] text-[var(--color-live)]">
                  daemon: connected
                </span>
              </div>
              <Image
                src="/images/pulsecode-workspace.jpg"
                alt="PulseCode desktop workspace showing the sidebar with Inbox, Notes and Automations, an empty Sessions list, and a new session composer"
                width={1680}
                height={1050}
                priority
                className="h-auto w-full object-cover"
              />
            </div>
          </div>
        </section>

        {/* Bento Grid Showcase */}
        <BentoShowcase />

        {/* Recent Product Updates */}
        <RecentUpdates />

        {/* Architecture & Tech Specs Strip */}
        <section
          id="architecture"
          className="border-y border-[var(--color-border)]/80 bg-[var(--color-primary)]/40 py-20 backdrop-blur-xs"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
              <div className="max-w-xl">
                <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
                  Core-First Architecture
                </p>
                <h2 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight text-[var(--color-foreground)]">
                  Your machine is the infrastructure.
                </h2>
              </div>
              <div className="flex items-center gap-2 text-sm text-[var(--color-subtle-foreground)]">
                <ShieldCheck className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
                <span>PulseCode does not sell tokens — use your own logins.</span>
              </div>
            </div>

            <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-3">
              {ARCH_SPECS.map((spec) => (
                <div
                  key={spec.label}
                  className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)] p-6"
                >
                  <p className="font-mono text-xs text-[var(--color-muted-foreground)]">{spec.label}</p>
                  <p className="mt-2 font-[family-name:var(--font-space-grotesk)] text-xl font-bold text-[var(--color-foreground)]">
                    {spec.value}
                  </p>
                  <p className="mt-2 text-sm text-[var(--color-muted-foreground)]">{spec.detail}</p>
                </div>
              ))}
            </div>

            <div className="mt-8 grid grid-cols-1 gap-3 text-sm text-[var(--color-subtle-foreground)] sm:grid-cols-3">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
                <span>GUI-scoped &amp; Always-On Service daemon modes</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
                <span>E2EE web companion pairing via the self-hostable relay</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
                <span>Credential isolation &amp; scoped worker tokens on Pulses</span>
              </div>
            </div>
          </div>
        </section>

        {/* Download Section */}
        <section
          id="download"
          className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8"
        >
          <div className="mb-8 max-w-2xl">
            <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
              Get Started
            </p>
            <h2 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight text-[var(--color-foreground)] sm:text-4xl">
              Install PulseCode on your machine
            </h2>
            <p className="mt-3 text-base text-[var(--color-muted-foreground)]">
              Pick your platform to grab the latest release. For experimental SSH remote sessions, see Docs for manual host setup and pairing details.
            </p>
          </div>

          <DownloadSelector labels={labels} />
        </section>
      </main>

      <footer className="border-t border-[var(--color-border)]/80 bg-[var(--color-background)]/80 py-10 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-4 text-sm text-[var(--color-muted-foreground)] sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div className="group flex items-center gap-2.5">
            <span className="pulsecode-badge flex h-6 w-6 items-center justify-center rounded bg-[#0F172A] ring-1 ring-[var(--color-border)]">
              <PulseCodeLogo variant="mark" className="h-[18px] w-[18px] text-[#F8FAFC]" />
            </span>
            <span className="font-medium text-[var(--color-foreground)]">PulseCode</span>
            <span>·</span>
            <span>The Windows-native agent workspace.</span>
          </div>

          <div className="flex flex-wrap items-center gap-6">
            <Link href="/docs" className="transition-colors hover:text-[var(--color-foreground)]">
              Docs
            </Link>
            <Link href="/roadmap" className="transition-colors hover:text-[var(--color-foreground)]">
              Roadmap
            </Link>
            <Link href="/pricing" className="transition-colors hover:text-[var(--color-foreground)]">
              Pricing
            </Link>
            <Link href="/changelog" className="transition-colors hover:text-[var(--color-foreground)]">
              Changelog
            </Link>
            <Link href="/security" className="transition-colors hover:text-[var(--color-foreground)]">
              Security
            </Link>
            <a href={`mailto:${SUPPORT_EMAIL}`} className="transition-colors hover:text-[var(--color-foreground)]">
              Support
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
