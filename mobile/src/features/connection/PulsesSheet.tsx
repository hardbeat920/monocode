import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";

import { AdaptiveBottomSheet } from "@/ui/AdaptiveBottomSheet";
import { Icon } from "@/ui/Icon";
import { radii, themedStyles, useColors, withAlpha } from "@/ui/theme";
import { confirmAllowWithBiometrics } from "@/features/approvals/biometrics";
import { useConnection, type PulseSummary } from "./ConnectionProvider";

type PulsesSheetProps = {
  isPresented: boolean;
  onDismiss: () => void;
};

type RawDaemonBlockedReason = {
  kind?: string;
  request_id?: string;
  tool?: string;
  summary?: string;
  prompt?: string;
  metric?: string;
};

type RawDaemonPulseNode = {
  id: string;
  title?: string;
  role?: string;
  harness?: string;
  status?: string;
  cwd?: string;
  worktreeCwd?: string;
  blockedReason?: RawDaemonBlockedReason | null;
};

type NormalizedPulse = PulseSummary & {
  blockedKind?: string;
  requestId?: string;
};

type PulsesListPayload =
  | NormalizedPulse[]
  | {
      pulses?: NormalizedPulse[];
      nodes?: RawDaemonPulseNode[];
      unreadByPulse?: Record<string, unknown[]>;
    };

function normalizePulsesPayload(res: PulsesListPayload | undefined): NormalizedPulse[] {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (Array.isArray(res.pulses)) return res.pulses;
  if (!Array.isArray(res.nodes)) return [];
  return res.nodes.map((node) => {
    const blocked = node.blockedReason ?? undefined;
    const question =
      blocked?.kind === "question"
        ? blocked.prompt
        : blocked?.kind === "approval"
          ? blocked.summary || `Approve tool: ${blocked.tool ?? "action"}`
          : blocked?.kind === "loop_detected"
            ? `Loop detected on ${blocked.tool ?? "tool"}`
            : blocked?.kind === "budget_exceeded"
              ? `Budget exceeded (${blocked.metric ?? "usage"})`
              : undefined;
    return {
      pulseId: node.id,
      id: node.id,
      name: node.title ?? node.id,
      role: node.role,
      harness: node.harness,
      status: node.status,
      cwd: node.cwd,
      workspacePath: node.worktreeCwd ?? node.cwd,
      unread: res.unreadByPulse?.[node.id]?.length ?? 0,
      question,
      blockedKind: blocked?.kind,
      requestId: blocked?.request_id,
    };
  });
}

export function PulsesSheet({ isPresented, onDismiss }: PulsesSheetProps) {
  const colors = useColors();
  const styles = useStyles();
  const { command } = useConnection();
  const [pulses, setPulses] = useState<NormalizedPulse[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [draftByPulse, setDraftByPulse] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const loadPulses = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await command<PulsesListPayload>("pulses.list", {});
      setPulses(normalizePulsesPayload(res));
    } catch (reason) {
      setPulses([]);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [command]);

  useEffect(() => {
    if (!isPresented) return;
    let active = true;
    queueMicrotask(() => {
      if (active) void loadPulses();
    });
    return () => {
      active = false;
    };
  }, [isPresented, loadPulses]);

  const sendAction = async (
    pulse: NormalizedPulse,
    action: "respond" | "answer" | "steer" | "stop" | "allow" | "deny",
  ) => {
    const id = pulse.pulseId ?? pulse.id;
    if (!id) return;
    const text = (draftByPulse[id] ?? "").trim();
    if ((action === "answer" || action === "steer") && !text) return;
    setBusyId(id);
    setError(null);
    try {
      if (action === "stop") {
        await command("pulses.stop", { pulseId: id });
      } else if (action === "allow" || action === "deny" || action === "respond") {
        const decision = action === "allow" ? "allow" : action === "deny" ? "deny" : "allow";
        if (decision === "allow") {
          const confirmed = await confirmAllowWithBiometrics();
          if (!confirmed) return;
        }
        await command("pulses.respond", {
          pulseId: id,
          ...(pulse.requestId ? { requestId: pulse.requestId } : {}),
          decision,
        });
      } else if (action === "answer") {
        await command("pulses.answer", {
          pulseId: id,
          ...(pulse.requestId ? { requestId: pulse.requestId } : {}),
          answers: [[text]],
        });
      } else {
        await command("pulses.steer", { pulseId: id, text });
      }
      if (action === "answer" || action === "steer") {
        setDraftByPulse((prev) => ({ ...prev, [id]: "" }));
      }
      await loadPulses();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AdaptiveBottomSheet isPresented={isPresented} onDismiss={onDismiss} height={460}>
      <View style={styles.container}>
        <View style={styles.header}>
          <Text style={styles.title}>Pulses</Text>
          <View style={styles.headerActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Refresh pulses"
              onPress={() => void loadPulses()}
              style={styles.iconBtn}
            >
              <Icon name="refresh" size={18} color={colors.muted} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close pulses"
              onPress={onDismiss}
              style={styles.iconBtn}
            >
              <Icon name="close" size={18} color={colors.muted} />
            </Pressable>
          </View>
        </View>

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        {loading && pulses.length === 0 ? (
          <View style={styles.emptyBox}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : pulses.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>No active Pulses running right now.</Text>
          </View>
        ) : (
          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {pulses.map((pulse, idx) => {
              const id = pulse.pulseId ?? pulse.id ?? `pulse-${idx}`;
              const status = pulse.status ?? "running";
              const isApproval = pulse.blockedKind === "approval";
              const isQuestion =
                pulse.blockedKind === "question" ||
                (!isApproval && (status === "waiting" || Boolean(pulse.question)));
              const waiting = isApproval || isQuestion || status === "blocked";
              const draft = draftByPulse[id] ?? "";
              const isBusy = busyId === id;

              return (
                <View key={id} style={styles.card}>
                  <View style={styles.cardTop}>
                    <View style={styles.cardTitleWrap}>
                      <Text style={styles.cardTitle} numberOfLines={1}>
                        {pulse.name || id}
                      </Text>
                      <Text style={styles.cardMeta} numberOfLines={1}>
                        {[pulse.harness, pulse.branch, pulse.role].filter(Boolean).join(" · ") || "Pulse agent"}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.badge,
                        {
                          backgroundColor: waiting
                            ? withAlpha(colors.accent, 0.16)
                            : withAlpha(colors.content, 0.08),
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.badgeText,
                          { color: waiting ? colors.accent : colors.muted },
                        ]}
                      >
                        {status}
                      </Text>
                    </View>
                  </View>

                  {pulse.question ? (
                    <Text style={styles.questionText}>{pulse.question}</Text>
                  ) : null}

                  {isApproval ? (
                    <View style={styles.inputRow}>
                      <Pressable
                        accessibilityRole="button"
                        disabled={isBusy}
                        onPress={() => void sendAction(pulse, "allow")}
                        style={[styles.actionBtn, { backgroundColor: colors.accent }]}
                      >
                        <Text style={styles.actionText}>Allow</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={isBusy}
                        onPress={() => void sendAction(pulse, "deny")}
                        style={[
                          styles.stopBtn,
                          { backgroundColor: withAlpha(colors.deletions, 0.16) },
                        ]}
                      >
                        <Text style={[styles.stopText, { color: colors.deletions }]}>
                          Deny
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={isBusy}
                        onPress={() => void sendAction(pulse, "stop")}
                        style={[
                          styles.stopBtn,
                          { backgroundColor: withAlpha(colors.deletions, 0.16) },
                        ]}
                      >
                        <Text style={[styles.stopText, { color: colors.deletions }]}>
                          Stop
                        </Text>
                      </Pressable>
                    </View>
                  ) : (
                    <View style={styles.inputRow}>
                      <TextInput
                        value={draft}
                        onChangeText={(next) =>
                          setDraftByPulse((prev) => ({ ...prev, [id]: next }))
                        }
                        placeholder={isQuestion ? "Reply to Pulse..." : "Steer this Pulse..."}
                        placeholderTextColor={colors.muted}
                        style={styles.input}
                        editable={!isBusy}
                      />
                      <Pressable
                        accessibilityRole="button"
                        disabled={isBusy || !draft.trim()}
                        onPress={() =>
                          void sendAction(pulse, isQuestion ? "answer" : "steer")
                        }
                        style={[
                          styles.actionBtn,
                          {
                            backgroundColor: draft.trim()
                              ? colors.accent
                              : withAlpha(colors.muted, 0.2),
                          },
                        ]}
                      >
                        <Text style={styles.actionText}>
                          {isQuestion ? "Reply" : "Steer"}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={isBusy}
                        onPress={() => void sendAction(pulse, "stop")}
                        style={[
                          styles.stopBtn,
                          { backgroundColor: withAlpha(colors.deletions, 0.16) },
                        ]}
                      >
                        <Text style={[styles.stopText, { color: colors.deletions }]}>
                          Stop
                        </Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>
    </AdaptiveBottomSheet>
  );
}

const useStyles = themedStyles((colors) => ({
  container: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 20,
    gap: 12,
    maxHeight: 520,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  title: {
    fontSize: 18,
    fontWeight: "600",
    color: colors.content,
  },
  headerActions: {
    flexDirection: "row",
    gap: 8,
  },
  iconBtn: {
    padding: 6,
  },
  errorText: {
    fontSize: 13,
    color: colors.deletions,
  },
  emptyBox: {
    paddingVertical: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyText: {
    fontSize: 14,
    color: colors.muted,
  },
  list: {
    maxHeight: 400,
  },
  listContent: {
    gap: 10,
    paddingBottom: 8,
  },
  card: {
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: withAlpha(colors.content, 0.1),
    padding: 12,
    gap: 8,
  },
  cardTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  cardTitleWrap: {
    flex: 1,
    gap: 2,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: colors.content,
  },
  cardMeta: {
    fontSize: 12,
    color: colors.muted,
  },
  badge: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "600",
    textTransform: "uppercase",
  },
  questionText: {
    fontSize: 13,
    color: colors.content,
    lineHeight: 18,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  input: {
    flex: 1,
    fontSize: 13,
    color: colors.content,
    borderWidth: 1,
    borderColor: withAlpha(colors.content, 0.14),
    borderRadius: radii.row,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  actionBtn: {
    borderRadius: radii.row,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  actionText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#ffffff",
  },
  stopBtn: {
    borderRadius: radii.row,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  stopText: {
    fontSize: 12,
    fontWeight: "600",
  },
}));
