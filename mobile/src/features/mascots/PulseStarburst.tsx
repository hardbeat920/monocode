import { useEffect, useId } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Defs, Path, RadialGradient, Stop } from "react-native-svg";

import { useColors } from "@/ui/theme";

export type PulseStarburstStatus = "idle" | "working" | "needs-you";

/** Canonical 8-blade Living Core Starburst paths shared with desktop PulseCodeLogo. */
const SPARK_BLADES = [
  "M 131.56 99.56 L 134.21 80.56 L 139.51 81.4 L 133.44 99.56 Z",
  "M 138.16 101.52 L 148.23 94.59 L 150.59 97.85 L 139.49 102.85 Z",
  "M 141.45 107.57 L 160.45 110.22 L 159.61 115.52 L 141.45 109.45 Z",
  "M 139.49 114.17 L 146.42 124.24 L 143.16 126.6 L 138.16 115.5 Z",
  "M 133.44 117.46 L 130.79 136.46 L 125.49 135.62 L 131.56 117.46 Z",
  "M 126.84 115.5 L 116.77 122.43 L 114.41 119.17 L 125.51 114.17 Z",
  "M 123.55 109.45 L 104.55 106.8 L 105.39 101.5 L 123.55 107.57 Z",
  "M 125.51 102.85 L 118.58 92.78 L 121.84 90.42 L 126.84 101.52 Z",
] as const;

const SPARK_EASE = Easing.bezier(0.22, 1, 0.36, 1);
const RAY_EASE = Easing.bezier(0.4, 0, 0.2, 1);

/**
 * The canonical 8-blade Living Core Starburst with the same choreography as desktop
 * Pulses: rotating drift and breathing rays while working, gentle ambient pulse
 * when idle, and a status dot when waiting for attention.
 */
export function PulseStarburst({
  color,
  status = "idle",
  still = false,
  size = 24,
}: {
  color: string;
  status?: PulseStarburstStatus;
  still?: boolean;
  size?: number;
}) {
  const uid = useId();
  const auraId = `${uid}-pulse-aura`;
  const colors = useColors();
  const reduced = useReducedMotion();
  const animate = !still && !reduced;

  const spin = useSharedValue(0);
  const rayScale = useSharedValue(1);
  const coreScale = useSharedValue(1);
  const coreOpacity = useSharedValue(status === "working" ? 0.52 : 0.34);

  useEffect(() => {
    cancelAnimation(spin);
    cancelAnimation(rayScale);
    cancelAnimation(coreScale);
    cancelAnimation(coreOpacity);

    if (!animate) {
      spin.set(0);
      rayScale.set(1);
      coreScale.set(1);
      coreOpacity.set(0.35);
      return;
    }

    if (status === "working") {
      spin.set(0);
      spin.set(
        withRepeat(
          withSequence(
            withTiming(360, { duration: 1968, easing: SPARK_EASE }),
            withDelay(432, withTiming(360, { duration: 0 })),
          ),
          -1,
        ),
      );
      rayScale.set(0.88);
      rayScale.set(
        withRepeat(
          withSequence(
            withTiming(1.12, { duration: 990, easing: RAY_EASE }),
            withTiming(0.95, { duration: 660, easing: RAY_EASE }),
            withTiming(0.88, { duration: 550, easing: RAY_EASE }),
          ),
          -1,
        ),
      );
      coreScale.set(0.86);
      coreScale.set(
        withRepeat(
          withSequence(
            withTiming(1.14, { duration: 1100, easing: Easing.inOut(Easing.sin) }),
            withTiming(0.86, { duration: 1100, easing: Easing.inOut(Easing.sin) }),
          ),
          -1,
        ),
      );
      coreOpacity.set(0.42);
      coreOpacity.set(
        withRepeat(
          withSequence(
            withTiming(1, { duration: 1100, easing: Easing.inOut(Easing.sin) }),
            withTiming(0.42, { duration: 1100, easing: Easing.inOut(Easing.sin) }),
          ),
          -1,
        ),
      );
      return;
    }

    spin.set(0);
    if (status === "needs-you") {
      rayScale.set(1);
      rayScale.set(
        withRepeat(
          withSequence(
            withTiming(1.07, { duration: 900, easing: Easing.inOut(Easing.sin) }),
            withTiming(0.96, { duration: 900, easing: Easing.inOut(Easing.sin) }),
          ),
          -1,
        ),
      );
    } else {
      rayScale.set(1);
    }

    coreScale.set(0.92);
    coreScale.set(
      withRepeat(
        withSequence(
          withTiming(1.05, { duration: 2250, easing: Easing.inOut(Easing.sin) }),
          withTiming(0.92, { duration: 2250, easing: Easing.inOut(Easing.sin) }),
        ),
        -1,
      ),
    );
    coreOpacity.set(0.32);
    coreOpacity.set(
      withRepeat(
        withSequence(
          withTiming(0.7, { duration: 2250, easing: Easing.inOut(Easing.sin) }),
          withTiming(0.32, { duration: 2250, easing: Easing.inOut(Easing.sin) }),
        ),
        -1,
      ),
    );
  }, [animate, status, spin, rayScale, coreScale, coreOpacity]);

  const coreStyle = useAnimatedStyle(() => ({
    opacity: coreOpacity.get(),
    transform: [{ scale: coreScale.get() }],
  }));

  const bladesStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${spin.get()}deg` }, { scale: rayScale.get() }],
  }));

  const badgeSize = Math.max(4, Math.round(size * 0.24));

  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden>
      <Animated.View style={[StyleSheet.absoluteFill, coreStyle]}>
        <Svg width={size} height={size} viewBox="96 72 73 73">
          <Defs>
            <RadialGradient id={auraId} cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor={color} stopOpacity={0.52} />
              <Stop offset="65%" stopColor={color} stopOpacity={0.18} />
              <Stop offset="100%" stopColor={color} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx={132.5} cy={108.51} r={24} fill={`url(#${auraId})`} />
        </Svg>
      </Animated.View>

      <Animated.View style={[StyleSheet.absoluteFill, bladesStyle]}>
        <Svg width={size} height={size} viewBox="96 72 73 73">
          {SPARK_BLADES.map((d, index) => (
            <Path
              key={d}
              d={d}
              fill={color}
              fillOpacity={index % 2 === 0 ? 1 : 0.78}
            />
          ))}
        </Svg>
      </Animated.View>

      {status === "needs-you" ? (
        <View
          style={{
            position: "absolute",
            right: -1,
            top: -1,
            width: badgeSize,
            height: badgeSize,
            borderRadius: badgeSize / 2,
            backgroundColor: color,
            borderWidth: Math.max(1, Math.round(size * 0.06)),
            borderColor: colors.background,
          }}
        />
      ) : null}
    </View>
  );
}
