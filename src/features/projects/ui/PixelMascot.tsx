import {
  PulseStarburst,
  type PulseStarburstStatus,
} from "../../../shared/ui/PulseStarburst";

/** What a Pulse is doing: idle breathes softly, working spins/pulses, waiting highlights. */
export type PixelMascotStatus = PulseStarburstStatus;

type Props = {
  /** Legacy mascot key kept for persisted Pulse compatibility. */
  name?: string;
  /** Palette color, `hsl(H S% L%)` or `#rrggbb`. */
  color: string;
  status?: PixelMascotStatus;
  /** Skips ambient motion, for static rows or list thumbnails. */
  still?: boolean;
  className?: string;
};

/** Pulse avatar: renders the PulseCode Living Core Starburst tinted to its color. */
export function PixelMascot({
  color,
  status = "idle",
  still = false,
  className = "size-7 shrink-0",
}: Props) {
  return (
    <PulseStarburst
      color={color}
      status={status}
      still={still}
      className={`pixel-mascot ${className}`}
    />
  );
}
