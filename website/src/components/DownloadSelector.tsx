"use client";

import { useState } from "react";
import { Check, Copy, Download, Laptop, Monitor, Smartphone, Terminal } from "lucide-react";
import type { DownloadLabels } from "@/lib/release";

type PlatformKey = "windows" | "android" | "macos" | "linux";

interface PlatformRelease {
  label: string;
  subtitle: string;
  primaryLabel: string;
  primaryUrl: string;
  secondaryLabel: string;
  secondaryUrl: string;
  steps: string;
  notes: string;
}


const releasesFor = (labels: DownloadLabels): Record<PlatformKey, PlatformRelease> => ({
  windows: {
    label: "Windows (x64)",
    subtitle: "NSIS Installer + Auto-Updater",
    primaryLabel: labels.windows,
    primaryUrl: "/api/download?platform=windows",
    secondaryLabel: "Android APK",
    secondaryUrl: "/api/download?platform=android",
    steps: "1. Run the downloaded installer\n2. Open PulseCode\n3. Settings → Connections → Your phones to pair",
    notes:
      "Windows 10 / 11 x86_64 · NSIS installer with signed updater metadata and in-app auto-updater · Portable ZIP in Docs",
  },
  android: {
    label: "Android (APK)",
    subtitle: "Companion App + E2EE Relay",
    primaryLabel: labels.android,
    primaryUrl: "/api/download?platform=android",
    secondaryLabel: "Release Notes",
    secondaryUrl: "/changelog",
    steps: "1. Download the APK\n2. Allow installs from this source\n3. Scan the QR in Settings → Connections",
    notes:
      "Android 8.0+ (arm64-v8a / armeabi-v7a / x86_64) · Direct QUIC/mTLS LAN or zero-knowledge E2EE relay pairing",
  },
  macos: {
    label: "macOS",
    subtitle: "Apple Silicon & Intel",
    primaryLabel: labels.macos,
    primaryUrl: "/api/download?platform=macos",
    secondaryLabel: "Release Notes",
    secondaryUrl: "/changelog",
    steps: "1. macOS package not published yet\n2. Use the Windows installer (x64) for now",
    notes:
      "macOS 13+ · Prebuilt package downloads will appear here once published",
  },
  linux: {
    label: "Linux (x86_64)",
    subtitle: ".deb, .rpm, and AppImage",
    primaryLabel: labels.linux,
    primaryUrl: "/api/download?platform=linux",
    secondaryLabel: "Release Notes",
    secondaryUrl: "/changelog",
    steps: "1. Linux packages not published yet\n2. Watch the changelog for the first build",
    notes:
      "Ubuntu / Debian / Fedora · Package downloads will appear here once published; Wayland & X11 supported",
  },
});

export function DownloadSelector({ labels }: { labels: DownloadLabels }) {
  const [platform, setPlatform] = useState<PlatformKey>("windows");
  const [copied, setCopied] = useState(false);
  const releases = releasesFor(labels);
  const activeAvailable = labels.available[platform];


  const active = releases[platform];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(active.steps);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 backdrop-blur-sm sm:p-8">
      <div
        role="group"
        aria-label="Select operating system"
        className="mb-6 inline-flex flex-wrap gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-1.5"
      >
        {(
          [
            { key: "windows", label: "Windows", Icon: Monitor },
            { key: "android", label: "Android APK", Icon: Smartphone },
            { key: "macos", label: "macOS", Icon: Laptop },
            { key: "linux", label: "Linux", Icon: Terminal },
          ] as const
        ).map(({ key, label, Icon }) => {
          const selected = platform === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={selected}
              onClick={() => setPlatform(key)}
              className={`inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)] ${
                selected
                  ? "bg-[var(--color-accent)] text-[var(--color-on-accent)] font-semibold"
                  : "text-[var(--color-muted-foreground)] hover:bg-[var(--color-primary)] hover:text-[var(--color-foreground)]"
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr] lg:items-center">
        <div>
          <p className="font-mono text-xs uppercase tracking-wider text-[var(--color-accent)]">
            {active.label}
            {labels.version ? ` · v${labels.version}` : ""}
          </p>
          <h3 className="mt-1 font-[family-name:var(--font-space-grotesk)] text-2xl font-bold text-[var(--color-foreground)]">
            {active.subtitle}
          </h3>
          <p className="mt-2 text-sm text-[var(--color-muted-foreground)]">{active.notes}</p>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            {activeAvailable ? (
              <a
                href={active.primaryUrl}
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg bg-[var(--color-accent)] px-5 py-2.5 text-sm font-semibold text-[var(--color-on-accent)] transition-colors duration-200 hover:bg-[var(--color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>{active.primaryLabel}</span>
              </a>
            ) : (
              <span
                aria-disabled="true"
                className="inline-flex min-h-[44px] cursor-not-allowed items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-primary)]/60 px-5 py-2.5 text-sm font-medium text-[var(--color-muted-foreground)]"
              >
                <Download className="h-4 w-4 opacity-60" aria-hidden="true" />
                <span>{active.primaryLabel}</span>
              </span>
            )}

            <a
              href={active.secondaryUrl}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-primary)] px-4 py-2.5 text-sm font-medium text-[var(--color-foreground)] transition-colors duration-200 hover:border-[var(--color-muted-foreground)] hover:bg-[var(--color-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              <span>{active.secondaryLabel}</span>
            </a>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-code-bg)] p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-xs text-[var(--color-muted-foreground)]">
              Getting Started
            </span>
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copy getting started steps"
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-card)] px-2.5 py-1 font-mono text-xs text-[var(--color-foreground)] transition-colors duration-200 hover:border-[var(--color-border-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[var(--color-accent)]" aria-hidden="true" />
                  <span className="text-[var(--color-accent)]">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
          <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-[var(--color-code-fg)]">
            <code>{active.steps}</code>
          </pre>
        </div>
      </div>
    </div>
  );
}
