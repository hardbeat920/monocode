import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowLeft,
  Building2,
  FileText,
  KeyRound,
  MonitorCog,
  ShieldCheck,
  Terminal,
  WifiOff,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { SITE_VERSION } from "@/lib/site";

export const metadata: Metadata = {
  title: "Enterprise deployment — PulseCode",
  description:
    "Deploy PulseCode on managed Windows fleets: silent NSIS install, Intune Win32 app, per-user data, proxy and offline update behavior, and the current signing limits.",
};

const PATHS = [
  {
    Icon: Building2,
    title: "Managed installer",
    text: "NSIS per-user install, silent flags, registry detection and Intune command lines.",
  },
  {
    Icon: FileText,
    title: "Portable copy",
    text: "No installer or admin rights. Keep the folder together; updates still install the NSIS build.",
  },
  {
    Icon: WifiOff,
    title: "Restricted network",
    text: "Which endpoints the updater needs, and how blocking them freezes updates without breaking local work.",
  },
];

export default function EnterpriseDocsPage() {
  return (
    <div className="min-h-screen bg-transparent text-[var(--color-foreground)]">
      <Navbar />

      <main id="main" tabIndex={-1} className="mx-auto max-w-5xl px-4 py-14 sm:px-6 lg:px-8">
        <Link
          href="/docs"
          className="inline-flex items-center gap-2 text-sm text-[var(--color-muted-foreground)] transition-colors hover:text-[var(--color-foreground)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Docs</span>
        </Link>

        <div className="mt-6 border-b border-[var(--color-border)] pb-8">
          <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
            Enterprise deployment
          </p>
          <h1 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight sm:text-5xl">
            Deploy PulseCode on a Windows fleet
          </h1>
          <p className="mt-3 max-w-3xl text-base leading-relaxed text-[var(--color-muted-foreground)]">
            This page covers the supported per-user installer, Intune deployment, data
            locations, proxy behavior and the current signing limits for PulseCode{" "}
            {SITE_VERSION}. It is written for IT administrators, not end users.
          </p>
        </div>

        <div className="mt-8 grid gap-4 sm:grid-cols-3">
          {PATHS.map(({ Icon, title, text }) => (
            <div
              key={title}
              className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-5"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-accent)]">
                <Icon className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="mt-4 font-[family-name:var(--font-space-grotesk)] text-base font-semibold">
                {title}
              </h2>
              <p className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">{text}</p>
            </div>
          ))}
        </div>

        <section className="mt-10 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <Terminal className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold">
              Silent install and removal
            </h2>
          </div>
          <p className="mt-3 text-sm leading-6 text-[var(--color-muted-foreground)]">
            The NSIS installer is per-user, installs to{" "}
            <code className="font-mono text-xs">%LOCALAPPDATA%\PulseCode</code>, and does not
            require administrator rights. Deploy it in the user context. Do not run it as
            SYSTEM: SYSTEM would install into the SYSTEM profile, not the signed-in user.
          </p>
          <pre
            tabIndex={0}
            role="region"
            aria-label="Silent install and uninstall commands"
            className="mt-5 overflow-x-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-code-bg)] p-4 font-mono text-xs leading-relaxed text-[var(--color-code-fg)]"
          >
            <code>{`# Install
PulseCode_${SITE_VERSION}_x64-setup.exe /S

# Uninstall
"%LOCALAPPDATA%\\PulseCode\\uninstall.exe" /S`}</code>
          </pre>
          <p className="mt-3 text-xs leading-5 text-[var(--color-subtle-foreground)]">
            There is no per-machine MSI in this release. A machine-wide install would need a
            separate installer identity and is not supported yet.
          </p>
        </section>

        <section className="mt-8 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <MonitorCog className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold">
              Intune Win32 app
            </h2>
          </div>
          <p className="mt-3 text-sm leading-6 text-[var(--color-muted-foreground)]">
            Wrap the NSIS installer with the Microsoft Win32 Content Prep Tool, then create a
            Windows app (Win32) in Intune. Use the user install context. The registry key is
            written under HKCU, so a machine-context install or a SYSTEM detection rule will
            miss it.
          </p>
          <dl className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-4">
              <dt className="font-mono text-[11px] uppercase tracking-widest text-[var(--color-accent)]">
                Install command
              </dt>
              <dd className="mt-2 break-all font-mono text-xs">
                PulseCode_{SITE_VERSION}_x64-setup.exe /S
              </dd>
            </div>
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-4">
              <dt className="font-mono text-[11px] uppercase tracking-widest text-[var(--color-accent)]">
                Uninstall command
              </dt>
              <dd className="mt-2 break-all font-mono text-xs">
                &quot;%LOCALAPPDATA%\PulseCode\uninstall.exe&quot; /S
              </dd>
            </div>
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-4 sm:col-span-2">
              <dt className="font-mono text-[11px] uppercase tracking-widest text-[var(--color-accent)]">
                Detection rule
              </dt>
              <dd className="mt-2 text-sm leading-6 text-[var(--color-muted-foreground)]">
                Registry:{" "}
                <code className="font-mono text-xs">
                  HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\PulseCode
                </code>
                , value <code className="font-mono text-xs">DisplayVersion</code>, string
                comparison. Or detect the file{" "}
                <code className="font-mono text-xs">
                  %LOCALAPPDATA%\PulseCode\PulseCode.exe
                </code>{" "}
                and its version.
              </dd>
            </div>
          </dl>
        </section>

        <section className="mt-8 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <KeyRound className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold">
              Data, reset and support
            </h2>
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-4">
              <p className="font-mono text-[11px] uppercase tracking-widest text-[var(--color-accent)]">
                Sessions and settings
              </p>
              <p className="mt-2 font-mono text-xs">%APPDATA%\com.pulsecode.desktop</p>
              <p className="mt-2 text-xs leading-5 text-[var(--color-muted-foreground)]">
                SQLite database, preferences, checkpoints, notes and remote-machine records.
              </p>
            </div>
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-4">
              <p className="font-mono text-[11px] uppercase tracking-widest text-[var(--color-accent)]">
                WebView storage
              </p>
              <p className="mt-2 font-mono text-xs">%LOCALAPPDATA%\com.pulsecode.desktop</p>
              <p className="mt-2 text-xs leading-5 text-[var(--color-muted-foreground)]">
                Browser cache and local storage. Safe to delete while the app is closed.
              </p>
            </div>
          </div>
          <p className="mt-4 text-sm leading-6 text-[var(--color-muted-foreground)]">
            To reset a user, close PulseCode and remove both folders. This deletes local
            sessions and settings; it does not revoke provider logins in the agent CLIs.
          </p>
          <p className="mt-3 text-sm leading-6 text-[var(--color-muted-foreground)]">
            This build does not write a persistent support log file. For a crash, collect the
            Windows Event Viewer Application log entry and a screenshot. Do not upload{" "}
            <code className="font-mono text-xs">pulsecode.db</code> to support: it contains
            session data and may contain credentials or tokens.
          </p>
        </section>

        <section className="mt-8 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold">
              Updates, proxy and signing
            </h2>
          </div>
          <div className="mt-5 space-y-4 text-sm leading-6 text-[var(--color-muted-foreground)]">
            <p>
              <strong className="text-[var(--color-foreground)]">Update channel:</strong> the
              desktop updater reads{" "}
              <code className="font-mono text-xs">
                https://pulsecode-one.vercel.app/api/updater/latest.json
              </code>{" "}
              and verifies the updater-signed NSIS artifact. To freeze updates, block that host and the
              release download host. Local sessions continue to work offline.
            </p>
            <p>
              <strong className="text-[var(--color-foreground)]">Auto-download:</strong> on by
              default. Users can turn it off in Settings → Updates; a manual update check remains
              available. This build has no ADMX/MDM policy to disable update checks.
            </p>
            <p>
              <strong className="text-[var(--color-foreground)]">Proxy:</strong> there is no
              app-level proxy field. WebView traffic uses the Windows system proxy. The updater
              and release fetch use their HTTP client defaults. Validate the exact proxy path
              before a fleet rollout, and allow the update host plus the release download host.
            </p>
            <p>
              <strong className="text-[var(--color-foreground)]">Signing:</strong> the updater
              artifact is signed and verified by the app, but the NSIS installer is not
              Authenticode-signed in this free release path. SmartScreen may show an unknown
              publisher on first launch. winget does not remove that warning. Verify the
              published <code className="font-mono text-xs">SHA256SUMS</code> and do not teach
              users to bypass SmartScreen.
            </p>
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href="/security"
              className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-4 py-2 text-sm font-medium transition-colors hover:border-[var(--color-accent)]"
            >
              Security policy
            </Link>
            <a
              href="/api/download?platform=windows&format=portable"
              className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-4 py-2 text-sm font-medium transition-colors hover:border-[var(--color-accent)]"
            >
              Portable ZIP
            </a>
          </div>
        </section>

        <section className="mt-8 rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 sm:p-8">
          <h2 className="font-[family-name:var(--font-space-grotesk)] text-2xl font-bold">
            Not supported yet
          </h2>
          <ul className="mt-4 grid gap-2 text-sm text-[var(--color-muted-foreground)] sm:grid-cols-2">
            {[
              "Per-machine / SYSTEM install",
              "MSIX or Microsoft Store deployment",
              "ARM64 Windows build",
              "SSO / SAML",
              "ADMX or MDM policy templates",
              "Audit-log export",
              "Authenticode-signed installer",
            ].map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-border-strong)]" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>

        <p className="mt-8 text-sm text-[var(--color-muted-foreground)]">
          Security contact:{" "}
          <a className="text-[var(--color-accent)] hover:underline" href="mailto:itisaddy7@gmail.com">
            itisaddy7@gmail.com
          </a>{" "}
          ·{" "}
          <Link className="text-[var(--color-accent)] hover:underline" href="/security">
            disclosure policy
          </Link>
        </p>
      </main>
    </div>
  );
}
