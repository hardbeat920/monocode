import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Check, ChevronDown, Sparkles } from "./icons";
import { PulseCodeLogo } from "./PulseCodeLogo";
import "./ThoughtLine.css";

export type ThoughtLineGlyph = "pulsecode" | "sparkle" | "dot" | "none" | ReactNode;

export interface ThoughtLineProps {
  label?: string;
  doneLabel?: string;
  renderLabel?: (text: string, working: boolean) => ReactNode;
  glyph?: ThoughtLineGlyph;
  steps?: string[];
  children?: ReactNode;
  collapsible?: boolean;
  collapseOnSettle?: boolean;
  defaultOpen?: boolean;
  color?: string;
  glyphColor?: string;
  fontSize?: number;
  breathPeriod?: number;
  breathDepth?: number;
  shimmer?: boolean;
  shimmerDuration?: number;
  settleDuration?: number;
  settleBlur?: number;
  working?: boolean;
  settleAfter?: number;
  elapsed?: number;
  showTimer?: boolean;
  onSettle?: (seconds: number) => void;
  className?: string;
  style?: CSSProperties;
}

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_IN_OUT = "cubic-bezier(0.77, 0, 0.175, 1)";
const GLYPH_DONE = 0.62;
const EMPTY_STEPS: string[] = [];

const fmt = (ds: number) =>
  ds < 600
    ? `${(ds / 10).toFixed(1)}s`
    : `${Math.floor(ds / 600)}m ${((ds % 600) / 10).toFixed(1)}s`;

const spoken = (ds: number) =>
  ds < 600
    ? `${(ds / 10).toFixed(1)} seconds`
    : `${Math.floor(ds / 600)} minutes ${((ds % 600) / 10).toFixed(1)} seconds`;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function runWaapi(
  el: HTMLElement | null,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
): Animation | null {
  if (!el || typeof el.animate !== "function") return null;
  const anim = el.animate(keyframes, options);
  // Prevent unhandled AbortError rejections when an in-flight WAAPI animation is cancelled.
  anim?.finished?.catch(() => {});
  return anim;
}

export function ThoughtLine({
  label = "Thinking…",
  doneLabel = "",
  renderLabel,
  glyph = "pulsecode",
  steps = EMPTY_STEPS,
  children,
  collapsible = true,
  collapseOnSettle = true,
  defaultOpen = true,
  color = "currentColor",
  glyphColor = "",
  fontSize = 14,
  breathPeriod = 1.6,
  breathDepth = 0.45,
  shimmer = true,
  shimmerDuration = 1.8,
  settleDuration = 350,
  settleBlur = 2,
  working = true,
  settleAfter = 0,
  elapsed,
  showTimer = true,
  onSettle,
  className = "",
  style,
}: ThoughtLineProps) {
  const reduce = prefersReducedMotion();
  const [autoSettled, setAutoSettled] = useState(false);
  const [open, setOpen] = useState(defaultOpen);
  const isWorking = working && !autoSettled;
  const doneText = doneLabel || (showTimer ? "Thought for" : "Done thinking");
  const hasTrace = steps.length > 0 || Boolean(children);
  const depth = reduce ? Math.min(breathDepth, 0.2) : breathDepth;
  const periodMs = (reduce ? breathPeriod * 1.5 : breathPeriod) * 1000;
  const trough = 1 - depth;
  const sheen = shimmer && !reduce;

  const glyphRef = useRef<HTMLSpanElement>(null);
  const breathRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<HTMLSpanElement>(null);
  const stackRef = useRef<HTMLSpanElement>(null);
  const workRef = useRef<HTMLSpanElement>(null);
  const doneRef = useRef<HTMLSpanElement>(null);
  const dsRef = useRef(0);
  const prevWorking = useRef(isWorking);
  const latest = useRef<{ onSettle?: (seconds: number) => void }>({});
  latest.current = { onSettle };
  const [announce, setAnnounce] = useState(label);

  useEffect(() => {
    if (working) setAutoSettled(false);
  }, [working]);

  useEffect(() => {
    if (isWorking && defaultOpen) setOpen(true);
    else if (!isWorking && collapseOnSettle) setOpen(false);
  }, [isWorking, collapseOnSettle, defaultOpen]);

  useEffect(() => {
    const glyphEl = glyphRef.current;
    const breathEl = breathRef.current;
    if (!breathEl) return undefined;

    let cancelled = false;
    const running: Animation[] = [];
    const loop = (el: HTMLElement, delay = 0) => {
      const anim = runWaapi(
        el,
        [{ opacity: trough }, { opacity: 1 }, { opacity: trough }],
        {
          duration: periodMs,
          easing: EASE_IN_OUT,
          iterations: Infinity,
          delay,
        },
      );
      if (anim) running.push(anim);
    };

    if (isWorking) {
      if (depth > 0) {
        if (sheen) {
          const anim = runWaapi(breathEl, [{ opacity: 1 }], {
            duration: 200,
            easing: EASE_OUT,
            fill: "forwards",
          });
          if (anim) running.push(anim);
        }
        if (glyphEl) {
          const lead = runWaapi(glyphEl, [{ opacity: trough }], {
            duration: 200,
            easing: EASE_OUT,
            fill: "forwards",
          });
          if (lead) {
            running.push(lead);
            lead.finished
              ?.then(() => {
                if (cancelled) return;
                loop(glyphEl, 0);
                if (!sheen) loop(breathEl, 140);
              })
              .catch(() => {});
          }
        } else if (!sheen) {
          loop(breathEl, 140);
        }
      } else {
        const gAnim = runWaapi(glyphEl, [{ opacity: 1 }], {
          duration: 200,
          easing: EASE_OUT,
          fill: "forwards",
        });
        const bAnim = runWaapi(breathEl, [{ opacity: 1 }], {
          duration: 200,
          easing: EASE_OUT,
          fill: "forwards",
        });
        if (gAnim) running.push(gAnim);
        if (bAnim) running.push(bAnim);
      }
    } else {
      const gAnim = runWaapi(glyphEl, [{ opacity: GLYPH_DONE }], {
        duration: settleDuration,
        easing: EASE_OUT,
        fill: "forwards",
      });
      const bAnim = runWaapi(breathEl, [{ opacity: 1 }], {
        duration: settleDuration,
        easing: EASE_OUT,
        fill: "forwards",
      });
      if (gAnim) running.push(gAnim);
      if (bAnim) running.push(bAnim);
    }

    return () => {
      cancelled = true;
      for (const anim of running) {
        try {
          anim.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [isWorking, periodMs, depth, trough, settleDuration, glyph, sheen]);

  const paint = (ds: number) => {
    dsRef.current = ds;
    if (timerRef.current) timerRef.current.textContent = fmt(ds);
  };

  useLayoutEffect(() => {
    if (elapsed != null) {
      paint(Math.round(elapsed * 10));
      return undefined;
    }
    if (!isWorking) return undefined;
    const startedAt = performance.now();
    paint(0);
    const id = setInterval(() => {
      const ds = Math.floor((performance.now() - startedAt) / 100);
      paint(ds);
      if (settleAfter > 0 && ds >= Math.round(settleAfter * 10)) {
        setAutoSettled(true);
      }
    }, 100);
    return () => clearInterval(id);
  }, [isWorking, elapsed, settleAfter]);

  useLayoutEffect(() => {
    const t = timerRef.current;
    const stack = stackRef.current;
    if (!t || !stack) return undefined;
    const place = (glide: boolean) => {
      const active = isWorking ? workRef.current : doneRef.current;
      if (!active) return;
      const shift = active.offsetWidth - stack.offsetWidth;
      if (!glide) t.style.transition = "none";
      t.style.transform = `translateX(${shift}px)`;
      if (!glide) {
        void t.offsetWidth;
        t.style.transition = "";
      }
    };
    place(prevWorking.current !== isWorking);
    prevWorking.current = isWorking;
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => place(false));
    if (workRef.current) ro.observe(workRef.current);
    if (doneRef.current) ro.observe(doneRef.current);
    return () => ro.disconnect();
  }, [isWorking, label, doneText, fontSize, showTimer]);

  useEffect(() => {
    if (isWorking) {
      setAnnounce(label);
      return;
    }
    setAnnounce(showTimer ? `${doneText} ${spoken(dsRef.current)}` : doneText);
    latest.current.onSettle?.(dsRef.current / 10);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWorking]);

  const toggle = hasTrace && collapsible;
  const head = (
    <>
      {glyph !== "none" ? (
        <span ref={glyphRef} className="thought-line__glyph" aria-hidden="true">
          {glyph === "pulsecode" ? (
            <PulseCodeLogo
              variant={isWorking ? "loader" : "settled"}
              className="h-full w-full"
            />
          ) : glyph === "sparkle" ? (
            <Sparkles size="100%" strokeWidth={2} />
          ) : glyph === "dot" ? (
            <span className="thought-line__dot" />
          ) : (
            glyph
          )}
        </span>
      ) : null}
      <span ref={stackRef} className="thought-line__label" aria-hidden="true">
        <span
          ref={workRef}
          className="thought-line__text"
          data-active={isWorking ? "" : undefined}
        >
          <span
            ref={breathRef}
            className="thought-line__breath"
            data-shimmer={sheen ? "" : undefined}
          >
            {renderLabel ? renderLabel(label, true) : label}
          </span>
        </span>
        <span
          ref={doneRef}
          className="thought-line__text thought-line__text--done"
          data-active={isWorking ? undefined : ""}
        >
          {renderLabel ? renderLabel(doneText, false) : doneText}
        </span>
      </span>
      {showTimer ? (
        <span
          ref={timerRef}
          className="thought-line__timer"
          data-done={isWorking ? undefined : ""}
          aria-hidden="true"
        >
          0.0s
        </span>
      ) : null}
      {collapsible ? (
        <span
          className="thought-line__chevron"
          data-on={hasTrace ? "" : undefined}
          aria-hidden="true"
        >
          <ChevronDown size="1em" strokeWidth={2.2} />
        </span>
      ) : null}
      <span className="thought-line__sr" role="status">
        {announce}
      </span>
    </>
  );

  return (
    <div
      className={`thought-line${className ? ` ${className}` : ""}`}
      data-working={isWorking ? "" : undefined}
      data-open={open && hasTrace ? "" : undefined}
      style={
        {
          "--tl-font": `${fontSize}px`,
          "--tl-color": color,
          "--tl-glyph": glyphColor || color,
          "--tl-settle": `${settleDuration}ms`,
          "--tl-blur": `${settleBlur}px`,
          "--tl-shimmer": `${shimmerDuration}s`,
          ...style,
        } as CSSProperties
      }
    >
      {collapsible ? (
        <button
          type="button"
          className="thought-line__head"
          data-toggle={toggle ? "" : undefined}
          aria-expanded={toggle ? open : undefined}
          tabIndex={toggle ? 0 : -1}
          onClick={() => {
            if (toggle) setOpen((v) => !v);
          }}
        >
          {head}
        </button>
      ) : (
        <div className="thought-line__head">{head}</div>
      )}
      {hasTrace ? (
        <div
          className="thought-line__trace"
          data-open={open ? "" : undefined}
          aria-hidden={!open}
        >
          <div className="thought-line__fold">
            {steps.length > 0 ? (
              <div className="thought-line__steps">
                {steps.map((text, i) => {
                  const done = !isWorking || i < steps.length - 1;
                  return (
                    <div
                      key={`${i}-${text}`}
                      className="thought-line__step"
                      data-done={done ? "" : undefined}
                    >
                      <span className="thought-line__mark" aria-hidden="true">
                        {done ? (
                          <Check size="1em" strokeWidth={2.5} />
                        ) : (
                          <i className="thought-line__pulse" />
                        )}
                      </span>
                      <span className="thought-line__step-text">{text}</span>
                    </div>
                  );
                })}
              </div>
            ) : null}
            {children ? <div className="thought-line__body">{children}</div> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default ThoughtLine;
