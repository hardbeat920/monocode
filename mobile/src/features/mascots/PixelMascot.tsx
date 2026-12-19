import { View } from "react-native";

import { themedStyles, withAlpha } from "@/ui/theme";

import { PulseStarburst, type PulseStarburstStatus } from "./PulseStarburst";

/** What a Pulse is doing, matching desktop PulseStarburst states. */
export type MascotStatus = PulseStarburstStatus;

/**
 * Pulse avatar: renders the PulseCode Living Core Starburst tinted to its color,
 * animating when working or ambient when idle.
 */
export function PixelMascot({
  color,
  status = "idle",
  size = 22,
  still = false,
}: {
  name?: string;
  color: string;
  status?: MascotStatus;
  size?: number;
  centered?: boolean;
  still?: boolean;
}) {
  return <PulseStarburst color={color} status={status} size={size} still={still} />;
}

/** Pulse avatar plus the status circle in the top-right corner. */
export function MonoMascot({
  name,
  color,
  status = "idle",
  size = 22,
}: {
  name?: string;
  color: string;
  status?: MascotStatus;
  size?: number;
}) {
  const styles = useStyles();
  return (
    <View style={{ width: size, height: size }}>
      <PixelMascot name={name} color={color} status={status} still={status === "idle"} size={size} />
      <View
        style={[
          styles.dot,
          status === "working"
            ? { backgroundColor: color }
            : status === "needs-you"
              ? styles.dotNeedsYou
              : styles.dotIdle,
        ]}
      />
    </View>
  );
}

const useStyles = themedStyles((colors) => ({
  dot: {
    position: "absolute",
    top: -2,
    right: -2,
    width: 7,
    height: 7,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.drawer,
  },
  dotNeedsYou: {
    backgroundColor: colors.accent,
  },
  dotIdle: {
    backgroundColor: withAlpha(colors.content, 0.3),
  },
}));
