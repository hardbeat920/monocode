"use client";

import { useEffect, useState } from "react";
import { PulseCodeLogo } from "./PulseCodeLogo";

// The splash is decorative: keep it brief so it never holds back the hero's LCP.
const VISIBLE_MS = 350;
const FADE_MS = 220;

export function SiteLoader() {
  const [phase, setPhase] = useState<"visible" | "fading" | "done">("visible");

  useEffect(() => {
    let fadeTimer = 0;
    let unmountTimer = 0;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      unmountTimer = window.setTimeout(() => setPhase("done"), 0);
      return () => window.clearTimeout(unmountTimer);
    }

    const restartFadeOut = () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(unmountTimer);
      setPhase("fading");
      unmountTimer = window.setTimeout(() => setPhase("done"), FADE_MS);
    };

    fadeTimer = window.setTimeout(restartFadeOut, VISIBLE_MS);
    window.addEventListener("load", restartFadeOut, { once: true });

    return () => {
      window.removeEventListener("load", restartFadeOut);
      window.clearTimeout(fadeTimer);
      window.clearTimeout(unmountTimer);
    };
  }, []);

  if (phase === "done") return null;

  return (
    <div
      role="status"
      aria-label="Loading PulseCode"
      className={`pulsecode-site-loader fixed inset-0 z-50 flex flex-col items-center justify-center bg-[var(--color-background)] transition-all duration-200 ease-out motion-reduce:transition-none ${
        phase === "fading"
          ? "pointer-events-none scale-[1.015] opacity-0"
          : "opacity-100"
      }`}
    >
      {/* Subtle ambient backdrop spotlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute h-72 w-72 rounded-full bg-[radial-gradient(circle,rgba(77,163,245,0.10)_0%,rgba(34,197,94,0.06)_42%,transparent_72%)] blur-2xl"
      />

      <div className="pulsecode-loader-card relative flex flex-col items-center gap-5">
        <PulseCodeLogo
          variant="loader"
          className="h-24 w-24 text-[var(--color-foreground)]"
        />

        <div className="flex flex-col items-center gap-2.5">
          <span className="font-[family-name:var(--font-space-grotesk)] text-lg font-semibold tracking-tight text-[var(--color-foreground)]">
            PulseCode
          </span>
          <div className="h-[2px] w-28 overflow-hidden rounded-full bg-[var(--color-border)]/70">
            <div className="pulsecode-hairline h-full w-14 rounded-full bg-gradient-to-r from-[#4DA3F5] via-[#22C55E] to-transparent" />
          </div>
        </div>
      </div>
    </div>
  );
}
