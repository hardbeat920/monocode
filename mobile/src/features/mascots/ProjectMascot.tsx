import { PulseStarburst } from "./PulseStarburst";

/** Project icon: renders the PulseCode Living Core Starburst in the project's color. */
export function ProjectMascot({
  color,
  size = 18,
  active = false,
}: {
  project: string;
  color: string;
  /** Legacy pick kept for persisted workspace compatibility. */
  name?: string | null;
  size?: number;
  /** Runs the Pulse starburst animation while a turn is in flight. */
  active?: boolean;
}) {
  return (
    <PulseStarburst
      color={color}
      status={active ? "working" : "idle"}
      still={!active}
      size={size}
    />
  );
}
