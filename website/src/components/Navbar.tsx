"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Download, Menu, X } from "lucide-react";
import { PulseCodeLogo } from "./PulseCodeLogo";
import { ThemeToggle } from "./ThemeToggle";
import { SITE_VERSION } from "@/lib/site";

const desktopLinkClass =
  "transition-colors duration-200 hover:text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--color-ring)]";

const mobileLinkClass =
  "flex min-h-[44px] items-center rounded-lg px-2 text-sm font-medium text-[var(--color-muted-foreground)] transition-colors duration-200 hover:text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]";

export function Navbar() {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--color-border)]/80 bg-[var(--color-background)]/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-2 px-3 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="group flex min-w-0 shrink items-center gap-2 rounded-lg py-1 pr-2 transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
        >
          <span className="pulsecode-badge flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F172A] ring-1 ring-[var(--color-border)]">
            <PulseCodeLogo variant="mark" className="h-6 w-6 text-[#F8FAFC]" />
          </span>
          <span className="hidden truncate font-[family-name:var(--font-space-grotesk)] text-lg font-semibold tracking-tight text-[var(--color-foreground)] min-[400px]:inline-block">
            PulseCode
          </span>
          <span className="hidden rounded-full border border-[var(--color-border)] bg-[var(--color-card)] px-2 py-0.5 font-mono text-[11px] text-[var(--color-muted-foreground)] sm:inline-block">
            v{SITE_VERSION}
          </span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-7 text-sm font-medium text-[var(--color-muted-foreground)] md:flex"
        >
          <Link href="/#features" className={desktopLinkClass}>
            Features
          </Link>
          <Link href="/#architecture" className={desktopLinkClass}>
            Architecture
          </Link>
          <Link href="/docs" className={desktopLinkClass}>
            Docs
          </Link>
          <Link href="/pricing" className={desktopLinkClass}>
            Pricing
          </Link>
          <Link href="/changelog" className={desktopLinkClass}>
            Changelog
          </Link>
        </nav>

        <div className="flex shrink-0 items-center gap-2">
          <button
            ref={buttonRef}
            type="button"
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? "Close navigation menu" : "Open navigation menu"}
            onClick={() => setOpen((value) => !value)}
            className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] text-[var(--color-foreground)] transition-colors duration-200 hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)] md:hidden"
          >
            {open ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
          <ThemeToggle />
          <Link
            href="/#download"
            aria-label="Download PulseCode"
            className="inline-flex min-h-[40px] shrink-0 cursor-pointer items-center gap-2 rounded-lg bg-[var(--color-accent)] px-3 py-2 text-sm font-semibold text-[var(--color-on-accent)] transition-colors duration-200 hover:bg-[var(--color-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)] sm:px-4"
            onClick={() => setOpen(false)}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span className="hidden whitespace-nowrap sm:inline">Download</span>
          </Link>
        </div>
      </div>

      <nav
        id="mobile-nav"
        aria-label="Mobile navigation"
        className={
          open
            ? "border-t border-[var(--color-border)]/80 bg-[var(--color-background)]/95 px-4 py-2 sm:px-6 md:hidden"
            : "hidden"
        }
      >
        <ul className="flex flex-col">
          <li>
            <Link href="/#features" className={mobileLinkClass} onClick={() => setOpen(false)}>
              Features
            </Link>
          </li>
          <li>
            <Link href="/#architecture" className={mobileLinkClass} onClick={() => setOpen(false)}>
              Architecture
            </Link>
          </li>
          <li>
            <Link href="/docs" className={mobileLinkClass} onClick={() => setOpen(false)}>
              Docs
            </Link>
          </li>
          <li>
            <Link href="/pricing" className={mobileLinkClass} onClick={() => setOpen(false)}>
              Pricing
            </Link>
          </li>
          <li>
            <Link href="/changelog" className={mobileLinkClass} onClick={() => setOpen(false)}>
              Changelog
            </Link>
          </li>
        </ul>
      </nav>
    </header>
  );
}
