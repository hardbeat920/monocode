import { Brain, Mic, SlidersHorizontal } from "lucide-react";

const UPDATES = [
  {
    title: "Voice Dictation + Whisper",
    badge: "VoicePill",
    description:
      "Speak prompts in the main composer or Quick Composer with live waveform, hold-to-talk, slide-to-cancel, selectable language (including Hinglish), and optional Groq/OpenAI/local Whisper fallback.",
    Icon: Mic,
    snippet: "live speech · whisper fallback · quick composer",
  },
  {
    title: "Effort Control",
    badge: "Faster → Smarter",
    description:
      "Set how hard the model works in both main and Quick Composer model selectors. Drag the spring slider or use arrow keys; higher effort tunes reasoning budget per model.",
    Icon: SlidersHorizontal,
    snippet: "drag or use arrow keys",
  },
  {
    title: "Live Thinking & Pulses",
    badge: "ThoughtLine · Pulses (Experimental)",
    description:
      "Follow reasoning steps in real time with ThoughtLine's elapsed timer and expandable trace. Pulses (experimental) are autonomous workspace agents that keep a memory and can run scheduled tasks you set up with them, featuring the Living Core Starburst mark. Type /operator to let an agent open sessions, manage worktrees, and work with notes.",
    Icon: Brain,
    snippet: "expand steps · live timer · starburst",
  },
];

export function RecentUpdates() {
  return (
    <section id="updates" className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
      <div className="max-w-2xl">
        <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">
          What&apos;s new
        </p>
        <h2 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight text-[var(--color-foreground)] sm:text-4xl">
          Recent PulseCode updates
        </h2>
        <p className="mt-3 text-base leading-relaxed text-[var(--color-muted-foreground)]">
          New ways to speak your intent, steer the model, and follow its reasoning.
        </p>
      </div>

      <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-3">
        {UPDATES.map(({ title, badge, description, Icon, snippet }) => (
          <article
            key={title}
            className="group flex flex-col justify-between rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]/85 p-6 backdrop-blur-sm transition-colors duration-200 hover:border-[var(--color-border-strong)]"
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