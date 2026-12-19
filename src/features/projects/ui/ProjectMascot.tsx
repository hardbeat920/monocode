import { PulseStarburst } from "../../../shared/ui/PulseStarburst";

type Props = {
  project: string;
  /** Project color; omit to inherit the surrounding text color. */
  color?: string;
  /** Legacy mascot pick kept for persisted workspace compatibility. */
  name?: string | null;
  className?: string;
  /** Runs the Pulse starburst choreography and hop while a turn is in flight. */
  active?: boolean;
};

/** Project icon: renders the PulseCode Living Core Starburst in the project's color. */
export function ProjectMascot({
  color,
  className = "size-3 shrink-0",
  active = false,
}: Props) {
  return (
    <PulseStarburst
      color={color ?? "currentColor"}
      status={active ? "working" : "idle"}
      still={!active}
      className={`${className} ${active ? "mascot-active" : ""}`.trim()}
    />
  );
}
