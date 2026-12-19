import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from "react";
import { ChevronUp } from "../../shared/ui/icons";
import {
  listMonos,
  monoLook,
  monoOthersCollapsedSnapshot,
  monosSnapshot,
  partitionMonos,
  subscribeMonoOthersCollapsed,
  subscribeMonos,
  type Mono,
  type MonoState,
} from "../../features/monos/model/mono";
import { summarizeCollapsedMonos } from "./MonoRailSection";

/**
 * The busy Monos whose rows are wholly above the scroller's top edge, and
 * where the lowest of those rows ends in its content. Hidden unpinned Monos
 * share the collapsible Monos header toggle.
 */
export function offscreenBusyMonos(
  scroller: HTMLElement,
  monos: readonly Mono[],
  states: ReadonlyMap<string, MonoState>,
): { ids: string[]; bottom: number } {
  const ids: string[] = [];
  let bottom = 0;
  // Every row of a hidden rail measures as if it were at the edge.
  if (scroller.clientHeight === 0) return { ids, bottom };
  const edge = scroller.getBoundingClientRect().top;
  const collect = (row: Element, rowIds: readonly string[]) => {
    const busy = rowIds.filter(
      (id) => (states.get(id)?.status ?? "idle") !== "idle",
    );
    if (busy.length === 0) return;
    const end = row.getBoundingClientRect().bottom - edge;
    if (end > 0) return;
    ids.push(...busy);
    bottom = Math.max(bottom, end + scroller.scrollTop);
  };
  for (const row of scroller.querySelectorAll("[data-mono-row]")) {
    collect(row, [row.getAttribute("data-mono-row")!]);
  }
  const others = scroller.querySelector(
    '[data-mono-others-toggle][aria-expanded="false"]',
  );
  if (others) {
    collect(
      others,
      partitionMonos(monos).others.map((mono) => mono.id),
    );
  }
  return { ids, bottom };
}

/** Names the Mono when there is one, and counts them otherwise. */
export function offscreenMonosLabel(
  { working, needsYou }: { working: number; needsYou: number },
  name?: string,
): string {
  if (name) return `${name} ${working ? "working" : "needs you"}`;
  const parts: string[] = [];
  if (working) parts.push(`${working} working`);
  if (needsYou) {
    parts.push(`${needsYou} ${needsYou === 1 ? "needs" : "need"} you`);
  }
  return parts.join(" · ");
}

/**
 * A pill at the rail's top edge for working and waiting Monos that have
 * scrolled above it. Goes beside the scroller, after it, in a shared
 * `relative` parent.
 */
export function MonoEdgeIndicator({
  scrollRef,
  states,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  states: ReadonlyMap<string, MonoState>;
}) {
  const snapshot = useSyncExternalStore(subscribeMonos, monosSnapshot);
  // Collapsing Others moves rows without rendering the rail around this.
  useSyncExternalStore(
    subscribeMonoOthersCollapsed,
    monoOthersCollapsedSnapshot,
  );
  const monos = useMemo(() => listMonos(), [snapshot]);
  const [ids, setIds] = useState<readonly string[]>([]);

  const measure = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const next = offscreenBusyMonos(scroller, monos, states).ids;
    setIds((prev) => (prev.join("\0") === next.join("\0") ? prev : next));
  };
  const latestMeasure = useRef(measure);
  // Any render can have moved a row or changed a status.
  useLayoutEffect(() => {
    latestMeasure.current = measure;
    measure();
  });
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onChange = () => latestMeasure.current();
    scroller.addEventListener("scroll", onChange, { passive: true });
    const observer = new ResizeObserver(onChange);
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", onChange);
      observer.disconnect();
    };
  }, [scrollRef]);

  const offscreen = monos.filter((mono) => ids.includes(mono.id));
  const summary = summarizeCollapsedMonos(offscreen, undefined, states);
  const count = summary.working + summary.needsYou;
  if (count === 0) return null;

  const only =
    count === 1
      ? offscreen.find(
          (mono) => (states.get(mono.id)?.status ?? "idle") !== "idle",
        )
      : undefined;
  const label = offscreenMonosLabel(summary, only && monoLook(only).name);

  const reveal = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const { bottom } = offscreenBusyMonos(scroller, monos, states);
    // As far up as keeps the nearest one in view: to the very top, unless
    // the Monos are taller than the rail.
    scroller.scrollTo({
      top: Math.max(0, bottom - scroller.clientHeight),
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  };

  return (
    <div
      data-mono-edge
      className="mono-edge-veil pointer-events-none absolute inset-x-0 top-0 z-10 flex h-12 items-start justify-center px-2 pt-1"
      style={
        {
          "--mono-edge-tint": summary.workingColor ?? "var(--color-amber-500)",
        } as CSSProperties
      }
    >
      <button
        type="button"
        title={label}
        aria-label={`${label}, scroll up to show`}
        onClick={reveal}
        // Not inside the scroller, so the wheel would stop over the pill.
        onWheel={(event) => scrollRef.current?.scrollBy({ top: event.deltaY })}
        className="pointer-events-auto flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-content/10 bg-background-base px-2 text-[11px] font-medium text-content/70 shadow-md hover:border-content/20 hover:text-content"
      >
        <ChevronUp
          aria-hidden
          className="size-3 shrink-0 text-content/45"
          strokeWidth={2}
        />
        {summary.working > 0 ? (
          <span
            aria-hidden
            data-mono-edge-working={summary.working}
            className="size-1.5 shrink-0 rounded-full motion-safe:animate-pulse"
            style={{ backgroundColor: summary.workingColor }}
          />
        ) : null}
        {summary.needsYou > 0 ? (
          <span
            aria-hidden
            data-mono-edge-needs-you={summary.needsYou}
            className="size-1.5 shrink-0 rounded-full bg-amber-500"
          />
        ) : null}
        <span className="min-w-0 truncate">{label}</span>
      </button>
    </div>
  );
}
