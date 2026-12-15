import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowLeft,
  FileCheck2,
  LockKeyhole,
  Mail,
  Server,
  ShieldCheck,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { SUPPORT_EMAIL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Security — PulseCode",
  description:
    "How PulseCode handles local execution, agent credentials, encrypted relay traffic, signed updates, release checksums, and vulnerability disclosure.",
};

const DATA_FLOW = [
  {
    label: "Agent prompts and code",
    detail:
      "Sent only to the agent CLI and model provider you choose. PulseCode does not proxy or retain model traffic.",
  },
  {
    label: "Relay traffic",
    detail:
      "Encrypted end to end between the desktop and the paired phone. The relay forwards ciphertext and does not hold session keys.",
  },
  {
    label: "Update checks",
    detail:
      "The app reads the public release feed to compare versions. No project, session, or prompt data is included.",
  },
  {
    label: "Analytics",
    detail:
      "No advertising SDKs and no third-party analytics are built into the desktop app or the Android companion.",
  },
];

const CONTROLS = [
  {
    title: "Local-first execution",
    body: "Agents run on your machine against your checkout. Session state lives in a local database; the desktop app can run without a PulseCode account.",
    Icon: Server,
  },
  {
    title: "Scoped credentials",
    body: "Agent logins stay with the CLI that owns them. Pairing codes and relay tokens are scoped to a device and can be revoked from Settings.",
    Icon: LockKeyhole,
  },
  {
    title: "Signed updates",
    body: "The updater verifies the release manifest signature before installing. Release files also ship with SHA-256 checksums for manual verification.",
    Icon: FileCheck2,
  },
  {
    title: "Disclosure",
    body: "Security reports go to a private mailbox. We acknowledge within 3 business days and coordinate disclosure for up to 90 days.",
    Icon: ShieldCheck,
  },
];

export default function SecurityPage() {
  return (
    <div className="min-h-screen bg-transparent text-[var(--color-foreground)]">
      <Navbar />
      <main id="main" className="mx-auto max-w-4xl px-4 py-14 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm text-[var(--color-muted-foreground)] transition-colors hover:text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to PulseCode
        </Link>

        <p className="mt-10 font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
          Trust
        </p>
        <h1 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight sm:text-4xl">
          Security at PulseCode
        </h1>
        <p className="mt-4 max-w-2xl text-base leading-7 text-[var(--color-muted-foreground)]">
          PulseCode is built around local execution: your agents, your machine, your credentials.
          This page describes what stays local, what leaves your machine, and how to report a
          security issue.
        </p>

        <section aria-labelledby="controls" className="mt-12">
          <h2 id="controls" className="font-[family-name:var(--font-space-grotesk)] text-2xl font-semibold tracking-tight">
            Controls
          </h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {CONTROLS.map(({ title, body, Icon }) => (
              <div
                key={title}
                className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)] p-5"
              >
                <Icon className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
                <h3 className="mt-3 text-base font-semibold">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="data-flow" className="mt-12">
          <h2 id="data-flow" className="font-[family-name:var(--font-space-grotesk)] text-2xl font-semibold tracking-tight">
            What leaves your machine
          </h2>
          <div className="mt-5 overflow-hidden rounded-2xl border border-[var(--color-border)]">
            {DATA_FLOW.map(({ label, detail }) => (
              <div
                key={label}
                className="grid gap-2 border-b border-[var(--color-border)]/70 bg-[var(--color-card)] p-5 last:border-b-0 sm:grid-cols-[11rem_1fr]"
              >
                <p className="font-medium">{label}</p>
                <p className="text-sm leading-6 text-[var(--color-muted-foreground)]">{detail}</p>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="integrity" className="mt-12">
          <h2 id="integrity" className="font-[family-name:var(--font-space-grotesk)] text-2xl font-semibold tracking-tight">
            Release integrity
          </h2>
          <p className="mt-4 text-base leading-7 text-[var(--color-muted-foreground)]">
            New releases publish the installer, its updater signature, SHA-256 checksums, and a
            CycloneDX software bill of materials. Verify the checksums before running an installer
            from a mirror, and keep the app on the latest supported release.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href="/#download"
              className="inline-flex min-h-[40px] items-center rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-semibold text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              Download the latest release
            </Link>
            <Link
              href="/changelog"
              className="inline-flex min-h-[40px] items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-4 py-2 text-sm font-semibold transition-colors hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              Read the changelog
            </Link>
          </div>
        </section>

        <section aria-labelledby="supported" className="mt-12">
          <h2 id="supported" className="font-[family-name:var(--font-space-grotesk)] text-2xl font-semibold tracking-tight">
            Supported versions
          </h2>
          <div className="mt-5 overflow-hidden rounded-2xl border border-[var(--color-border)]">
            <div className="grid grid-cols-2 border-b border-[var(--color-border)]/70 bg-[var(--color-card)] px-5 py-3 text-sm font-semibold">
              <span>Version</span>
              <span>Supported</span>
            </div>
            <div className="grid grid-cols-2 border-b border-[var(--color-border)]/70 bg-[var(--color-card)] px-5 py-3 text-sm">
              <span className="font-mono">0.2.x</span>
              <span>Yes</span>
            </div>
            <div className="grid grid-cols-2 bg-[var(--color-card)] px-5 py-3 text-sm">
              <span className="font-mono">&lt; 0.2</span>
              <span>No</span>
            </div>
          </div>
        </section>

        <p className="mt-6 text-sm text-[var(--color-muted-foreground)]">
          Deploying to a managed Windows fleet? Read the{" "}
          <Link href="/docs/enterprise" className="text-[var(--color-accent)] hover:underline">
            enterprise deployment guide
          </Link>
          .
        </p>

        <section aria-labelledby="report" className="mt-12 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)] p-6">
          <div className="flex items-start gap-3">
            <Mail className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
            <div>
              <h2 id="report" className="font-[family-name:var(--font-space-grotesk)] text-xl font-semibold">
                Report a vulnerability
              </h2>
              <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">
                Email{" "}
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className="font-medium text-[var(--color-foreground)] underline underline-offset-4"
                >
                  {SUPPORT_EMAIL}
                </a>{" "}
                with the version, platform, impact, and reproduction steps. Do not open a public
                issue for a suspected vulnerability. The supported versions are listed above; keep
                the app on the latest release.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
