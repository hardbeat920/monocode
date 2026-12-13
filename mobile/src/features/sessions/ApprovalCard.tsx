import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";

import { themedStyles, useColors } from "@/ui/theme";

type Decision = "allow" | "deny";

/**
 * A tool call the open session waits on, over the composer as the desktop's
 * prompt: what it asks to run, and Allow or Deny. Both buttons lock while the
 * answer is in flight, the one pressed showing that it is; the next poll
 * clears the card once the desktop has the answer.
 */
export function ApprovalCard({
  title,
  busy,
  onAllow,
  onDeny,
}: {
  /** The tool the desktop names, when it does. */
  title?: string;
  busy: boolean;
  onAllow: () => void;
  onDeny: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const [pressed, setPressed] = useState<Decision | null>(null);
  // A refusal leaves the card up and busy drops again, so let it be answered.
  const [wasBusy, setWasBusy] = useState(busy);
  if (wasBusy !== busy) {
    setWasBusy(busy);
    if (!busy) setPressed(null);
  }

  const locked = busy || pressed !== null;
  const answer = (decision: Decision) => {
    if (locked) return;
    setPressed(decision);
    if (decision === "allow") onAllow();
    else onDeny();
  };
  const label = title?.trim() || "Tool call";

  return (
    <View style={styles.card} accessibilityLiveRegion="polite">
      <Text style={styles.title} numberOfLines={1}>
        {label}
      </Text>
      <Text style={styles.text}>This session is waiting for your approval.</Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Deny"
          accessibilityState={{ disabled: locked }}
          disabled={locked}
          onPress={() => answer("deny")}
          style={({ pressed: down }) => [
            styles.button,
            styles.deny,
            locked && styles.dimmed,
            down && styles.pressed,
          ]}
        >
          {pressed === "deny" ? (
            <ActivityIndicator size="small" color={colors.content} />
          ) : (
            <Text style={styles.denyLabel}>Deny</Text>
          )}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Allow"
          accessibilityState={{ disabled: locked }}
          disabled={locked}
          onPress={() => answer("allow")}
          style={({ pressed: down }) => [
            styles.button,
            styles.allow,
            locked && styles.dimmed,
            down && styles.pressed,
          ]}
        >
          {pressed === "allow" ? (
            <ActivityIndicator size="small" color={colors.inverse} />
          ) : (
            <Text style={styles.allowLabel}>Allow</Text>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = themedStyles((colors) => ({
  card: {
    marginHorizontal: 12,
    marginBottom: 8,
    padding: 14,
    borderRadius: 18,
    backgroundColor: colors.fill,
    gap: 6,
  },
  title: {
    color: colors.content,
    fontSize: 14,
    fontWeight: "600",
  },
  text: {
    color: colors.content,
    fontSize: 13,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
    paddingTop: 4,
  },
  button: {
    minHeight: 44,
    minWidth: 88,
    paddingHorizontal: 18,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  deny: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.stroke,
  },
  allow: {
    backgroundColor: colors.content,
  },
  denyLabel: {
    color: colors.content,
    fontSize: 14,
    fontWeight: "600",
  },
  allowLabel: {
    color: colors.inverse,
    fontSize: 14,
    fontWeight: "600",
  },
  dimmed: {
    opacity: 0.4,
  },
  pressed: {
    opacity: 0.7,
  },
}));
