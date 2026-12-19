import { Image, StyleSheet, Text, View } from "react-native";

import { PULSECODE_ICON } from "./brand";
import { themedStyles } from "./theme";

/**
 * Compact PulseCode icon badge and wordmark for mobile headers, drawers, and settings.
 */
export function PulseCodeBrand({
  size = 28,
  showWordmark = true,
  fontSize = 17,
}: {
  size?: number;
  showWordmark?: boolean;
  fontSize?: number;
}) {
  const styles = useStyles();
  const radius = Math.max(7, Math.round(size * 0.28));
  return (
    <View style={styles.row} accessibilityLabel="PulseCode">
      <View
        style={[
          styles.badge,
          { width: size, height: size, borderRadius: radius },
        ]}
      >
        <Image
          source={PULSECODE_ICON}
          style={{ width: size, height: size, borderRadius: radius }}
          accessibilityIgnoresInvertColors
        />
      </View>
      {showWordmark ? (
        <Text
          numberOfLines={1}
          style={[styles.wordmark, { fontSize, lineHeight: Math.round(fontSize * 1.2) }]}
        >
          PulseCode
        </Text>
      ) : null}
    </View>
  );
}

const useStyles = themedStyles((colors) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  badge: {
    overflow: "hidden",
    backgroundColor: "#111827",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.stroke,
  },
  wordmark: {
    color: colors.content,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
}));
