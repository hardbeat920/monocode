import { useEffect, useRef, type RefObject } from "react";
import { allModels, isEffortSettingId } from "../model/models";
import type { HarnessId } from "../model/session";

type Spark = {
  x: number;
  y: number;
  r: number;
  vy: number;
  sway: number;
  phase: number;
  life: number;
  span: number;
};

export interface TypingEnergy {
  energy: number;
  strokes: number;
}

export function isMaxEffortSelected(
  harness: HarnessId,
  modelId: string,
  values?: Record<string, string | boolean | undefined>,
): boolean {
  const list = allModels().filter((item) => item.harness === harness);
  const current = list.find(
    (item) => item.id === modelId || item.nativeId === modelId,
  );
  const setting = current?.settings?.find((s) => isEffortSettingId(s.id));
  if (!setting || setting.options.length <= 1) return false;
  const activeValue = values?.[setting.id] ?? setting.value;
  return activeValue === setting.options[setting.options.length - 1]?.value;
}

export function ComposerSparks({
  active,
  typingRef,
  sparkColor = "#b39dff",
  sparkBoost = 1,
}: {
  active: boolean;
  typingRef: RefObject<TypingEnergy>;
  sparkColor?: string;
  sparkBoost?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!active || !canvas) return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    typingRef.current.strokes = 0;
    let raf = 0;
    let last = performance.now();
    let w = 0;
    let h = 0;
    let due = 0;
    let speed = 1;
    let pulse = 0;
    const parts: Spark[] = [];
    let resizePending = false;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = rect.width;
      h = rect.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const spawn = (burst: boolean) => {
      parts.push({
        x: Math.random() * w,
        y: burst ? h * (0.2 + Math.random() * 0.8) : h + 3,
        r: 0.9 + Math.random() * 1.1,
        vy: -(7 + Math.random() * 9),
        sway: (Math.random() - 0.5) * 10,
        phase: Math.random() * Math.PI * 2,
        life: burst ? Math.random() * 1.2 : 0,
        span: 2.4 + Math.random() * 2.4,
      });
    };

    const tick = (now: number) => {
      if (resizePending) {
        resizePending = false;
        resize();
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const typed = typingRef.current;
      typed.energy *= Math.exp(-dt / 0.8);
      pulse *= Math.exp(-dt / 0.16);
      if (typed.strokes > 0) {
        typed.strokes = 0;
        if (sparkBoost > 0) pulse = 1;
      }
      const energy = typed.energy * sparkBoost;
      speed += (1 + energy * 6 - speed) * (1 - Math.exp(-dt / 0.15));
      due += dt;
      while (due > 0.14) {
        due -= 0.14;
        if (parts.length < 30) spawn(false);
      }

      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = sparkColor;
      ctx.shadowColor = sparkColor;
      ctx.shadowBlur = 6 + energy * 10 + pulse * 6;
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const p = parts[i];
        p.life += dt;
        if (p.life > p.span) {
          parts.splice(i, 1);
          continue;
        }
        const k = p.life / p.span;
        const twinkle =
          0.7 + 0.3 * Math.sin((now / 160) * (1 + energy) + p.phase);
        p.y += p.vy * dt * speed;
        if (p.y < -4) {
          p.y = h + 3;
          p.x = Math.random() * w;
        }
        const edge = Math.min(
          1,
          Math.max(0, p.y / 14),
          Math.max(0, (h - p.y) / 14),
        );
        ctx.globalAlpha =
          Math.min(1, Math.sin(k * Math.PI) * (0.9 + energy * 0.25) * twinkle) *
          edge;
        ctx.beginPath();
        ctx.arc(
          p.x + Math.sin((now / 900) * (1 + energy * 0.8) + p.phase) * p.sway,
          p.y,
          p.r * twinkle * (1 + energy * 0.35),
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
      raf = requestAnimationFrame(tick);
    };

    resize();
    for (let i = 0; i < 24; i += 1) spawn(true);
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            resizePending = true;
          })
        : null;
    ro?.observe(canvas);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      ctx.clearRect(0, 0, w, h);
    };
  }, [active, sparkBoost, sparkColor, typingRef]);

  if (!active) return null;

  return (
    <>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-1 rounded-[inherit] transition-opacity duration-500"
        style={{
          background: `radial-gradient(140% 120% at 0% 100%, color-mix(in srgb, ${sparkColor} 20%, transparent), transparent 62%)`,
        }}
      />
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-1 size-full rounded-[inherit]"
      />
    </>
  );
}
