import { useId } from "react";
import { SPARK_BLADES } from "./PulseCodeLogo";

export type PulseStarburstStatus = "idle" | "working" | "needs-you";

type Props = {
  /** Palette color (`hsl(...)` or `#rrggbb`) or `currentColor`. */
  color?: string;
  status?: PulseStarburstStatus;
  /** Skips ambient motion, for badges or still rows. */
  still?: boolean;
  className?: string;
};

/**
 * The canonical 8-blade Living Core Starburst extracted from PulseCodeLogo.
 * Represents a Pulse across rails, chat headers, pickers, and settings.
 */
export function PulseStarburst({
  color = "currentColor",
  status = "idle",
  still = false,
  className = "size-7 shrink-0",
}: Props) {
  const uid = useId();
  const auraId = `${uid}-pulse-aura`;
  const variant =
    still ? "mark" : status === "working" ? "loader" : "settled";

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 73 73"
      overflow="visible"
      aria-hidden="true"
      className={`pulsecode-logo pulsecode-logo--${variant} pulsecode-starburst pulsecode-starburst--${variant} ${
        status === "needs-you" && !still ? "motion-safe:animate-pulse" : ""
      } ${className}`}
      style={color && color !== "currentColor" ? { color } : undefined}
    >
      <defs>
        <radialGradient id={auraId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={color} stopOpacity="0.52" />
          <stop offset="65%" stopColor={color} stopOpacity="0.18" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </radialGradient>
      </defs>

      <circle
        cx="36.5"
        cy="36.51"
        r="24"
        fill={`url(#${auraId})`}
        className="pulsecode-spark-core"
      />

      <g className="pulsecode-spark-spin">
        <g transform="translate(-96 -72)">
          {SPARK_BLADES.map((d, index) => (
            <path
              key={d}
              fill={color}
              fillOpacity={index % 2 === 0 ? 1 : 0.78}
              d={d}
              className="pulsecode-spark-blade"
            />
          ))}
        </g>
      </g>

      {status === "needs-you" ? (
        <circle
          cx="63"
          cy="10"
          r="6.5"
          fill={color}
          stroke="var(--color-background-base, #070B12)"
          strokeWidth="2.5"
        />
      ) : null}
    </svg>
  );
}
