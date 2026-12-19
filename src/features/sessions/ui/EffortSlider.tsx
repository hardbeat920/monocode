import {
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { CircleHelp } from "../../../shared/ui/icons";
import "./EffortSlider.css";

export interface EffortSliderOption {
  value: string;
  label: string;
}

export interface EffortSliderProps {
  title?: string;
  options: readonly EffortSliderOption[];
  value: string;
  onChange: (value: string) => void;
  sparkColor?: string;
  showHeader?: boolean;
}

const EDGE = 11;

export function EffortSlider({
  title = "Effort",
  options,
  value,
  onChange,
  sparkColor = "#b39dff",
  showHeader = true,
}: EffortSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const currentIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  );
  const current = options[currentIndex] ?? options[0];
  const count = options.length;
  const maxed = count > 1 && currentIndex === count - 1;

  const commitIndex = (nextIndex: number) => {
    const clamped = Math.max(0, Math.min(count - 1, nextIndex));
    const opt = options[clamped];
    if (opt && opt.value !== value) {
      onChange(opt.value);
    }
  };

  const indexFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    if (count <= 1) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const k = (e.clientX - rect.left - EDGE) / Math.max(1, rect.width - 2 * EDGE);
    commitIndex(Math.round(k * (count - 1)));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowUp"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowDown"
          ? -1
          : 0;
    if (step) {
      e.preventDefault();
      e.stopPropagation();
      commitIndex(currentIndex + step);
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      commitIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      commitIndex(count - 1);
    }
  };

  const stepAt = (i: number) =>
    count <= 1
      ? "50%"
      : `calc(${EDGE}px + (100% - ${EDGE * 2}px) * ${i / (count - 1)})`;

  const fillAt = (i: number) => {
    if (count <= 1 || i === count - 1) return "100%";
    return `calc(${stepAt(i)} + 7px)`;
  };

  return (
    <div
      className="effort-slider"
      data-max={maxed ? "" : undefined}
      style={{ "--es-spark": sparkColor } as CSSProperties}
    >
      {showHeader ? (
        <div className="effort-slider__head">
          <span className="effort-slider__title">{title}</span>
          <span className="effort-slider__level">{current?.label ?? ""}</span>
          <span
            className="effort-slider__help"
            title="Higher effort thinks longer before answering"
          >
            <CircleHelp size={14} strokeWidth={1.8} />
          </span>
        </div>
      ) : null}

      <div className="effort-slider__ends">
        <span>Faster</span>
        <span>Smarter</span>
      </div>

      <div
        ref={trackRef}
        className="effort-slider__track"
        role="slider"
        tabIndex={0}
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, count - 1)}
        aria-valuenow={currentIndex}
        aria-valuetext={current?.label ?? ""}
        style={
          {
            "--es-x": stepAt(currentIndex),
            "--es-fill": fillAt(currentIndex),
          } as CSSProperties
        }
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          e.currentTarget.focus({ preventScroll: true });
          indexFromPointer(e);
        }}
        onPointerMove={(e) => {
          if (e.buttons & 1) indexFromPointer(e);
        }}
        onKeyDown={onKeyDown}
      >
        <span className="effort-slider__fill" />
        {options.map((opt, i) => {
          const lower = opt.value.toLowerCase();
          const tone =
            lower === "max"
              ? "max"
              : lower === "ultra"
                ? "ultra"
                : undefined;
          return (
            <button
              key={opt.value}
              type="button"
              tabIndex={-1}
              aria-label={opt.label}
              title={opt.label}
              data-effort-tone={tone}
              className="effort-slider__dot"
              style={{ left: stepAt(i) }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                commitIndex(i);
              }}
            />
          );
        })}
        <span className="effort-slider__thumb" />
      </div>
    </div>
  );
}
