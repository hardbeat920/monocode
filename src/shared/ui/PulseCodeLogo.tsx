import { useId } from "react";

export const SPARK_BLADES = [
  "M 131.56 99.56 L 134.21 80.56 L 139.51 81.4 L 133.44 99.56 Z",
  "M 138.16 101.52 L 148.23 94.59 L 150.59 97.85 L 139.49 102.85 Z",
  "M 141.45 107.57 L 160.45 110.22 L 159.61 115.52 L 141.45 109.45 Z",
  "M 139.49 114.17 L 146.42 124.24 L 143.16 126.6 L 138.16 115.5 Z",
  "M 133.44 117.46 L 130.79 136.46 L 125.49 135.62 L 131.56 117.46 Z",
  "M 126.84 115.5 L 116.77 122.43 L 114.41 119.17 L 125.51 114.17 Z",
  "M 123.55 109.45 L 104.55 106.8 L 105.39 101.5 L 123.55 107.57 Z",
  "M 125.51 102.85 L 118.58 92.78 L 121.84 90.42 L 126.84 101.52 Z",
];

export type PulseCodeLogoProps = {
  className?: string;
  variant?: "loader" | "mark" | "settled";
};

/**
 * T1 Tilted Living Core Prism mark with organic starburst choreography.
 */
export function PulseCodeLogo({
  className = "h-6 w-6",
  variant = "mark",
}: PulseCodeLogoProps) {
  const uid = useId();
  const auraId = `${uid}-aura`;
  const sheenId = `${uid}-sheen`;
  const prismClipId = `${uid}-prism-clip`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 256 256"
      data-variant={variant}
      className={`pulsecode-logo pulsecode-logo--${variant} ${className}`}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={auraId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#4DA3F5" stopOpacity="0.48" />
          <stop offset="55%" stopColor="#22C55E" stopOpacity="0.26" />
          <stop offset="100%" stopColor="#22C55E" stopOpacity="0" />
        </radialGradient>

        <linearGradient id={sheenId} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#4DA3F5" stopOpacity="0" />
          <stop offset="35%" stopColor="#38BDF8" stopOpacity="0.34" />
          <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.65" />
          <stop offset="65%" stopColor="#22C55E" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#22C55E" stopOpacity="0" />
        </linearGradient>

        <clipPath id={prismClipId}>
          <path d="M 151.39 26.67 L 223.94 94.73 L 207.75 164.88 L 132.49 188.56 L 140.14 155.43 L 184.29 142.02 L 192.84 105.0 L 143.97 58.82 L 79.81 78.9 L 52.59 196.8 L 29.13 173.94 L 56.35 56.04 Z" />
        </clipPath>
      </defs>

      <g className="pulsecode-prism-frame">
        <path
          fill="currentColor"
          d="M 151.39 26.67 L 223.94 94.73 L 207.75 164.88 L 132.49 188.56 L 140.14 155.43 L 184.29 142.02 L 192.84 105.0 L 143.97 58.82 L 79.81 78.9 L 52.59 196.8 L 29.13 173.94 L 56.35 56.04 Z"
        />
        <g clipPath={`url(#${prismClipId})`}>
          <rect
            x="-120"
            y="-40"
            width="110"
            height="340"
            fill={`url(#${sheenId})`}
            className="pulsecode-prism-sheen"
          />
        </g>
      </g>

      <path
        fill="#22C55E"
        d="M 90.82 137.89 L 117.95 162.63 L 102.66 228.88 L 75.75 203.17 Z"
        className="pulsecode-prism-stem"
      />

      <circle
        cx="132.5"
        cy="108.51"
        r="30"
        fill={`url(#${auraId})`}
        className="pulsecode-spark-core"
      />

      <g
        className="pulsecode-spark-spin"
        style={{ filter: "drop-shadow(0 0 6px rgba(34, 197, 94, 0.4))" }}
      >
        {SPARK_BLADES.map((d, index) => (
          <path
            key={d}
            fill={index % 2 === 0 ? "#22C55E" : "#4ADE80"}
            fillOpacity={index % 2 === 0 ? 1 : 0.88}
            d={d}
            className="pulsecode-spark-blade"
            style={{ animationDelay: `${index * 0.16}s` }}
          />
        ))}
      </g>
    </svg>
  );
}
