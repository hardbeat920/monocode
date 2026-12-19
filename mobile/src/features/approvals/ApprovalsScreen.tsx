import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { useWorkspace } from "@/features/workspace/WorkspaceProvider";
import { showAlert } from "@/ui/alert";
import { themedStyles, useColors } from "@/ui/theme";

import { confirmAllowWithBiometrics } from "./biometrics";

export type ApprovalParams = {
  projectId?: string;
  sessionId?: string;
  conversationId?: string;
  monoId?: string;
  requestId?: string | number;
  taskId?: string;
  command?: string;
  expiresAt?: string | number;
  intent?: "allow" | "deny" | string;
};

function asNumber(value: string | number | undefined): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function asText(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * A tool call waiting for the user's answer, opened from a notification or a
 * deep link. Allow always asks for biometrics first; Deny answers directly.
 */
export function ApprovalsScreen({ params }: { params: ApprovalParams }) {
  const { sessions, respondApproval } = useWorkspace();
  const styles = useStyles();
  const colors = useColors();

  const session =
    sessions.find((entry) => params.sessionId && entry.id === params.sessionId) ??
    sessions.find(
      (entry) => params.conversationId && entry.id === params.conversationId,
    ) ??
    sessions.find((entry) => params.monoId && entry.monoId === params.monoId) ??
    sessions.find(
      (entry) =>
        params.conversationId?.startsWith("mono:") &&
        entry.monoId === params.conversationId.slice("mono:".length),
    );

  const pendingApprovals =
    session?.approvals && session.approvals.length > 0
      ? session.approvals
      : session?.approval
        ? [session.approval]
        : [];
  const paramRequestId = asNumber(params.requestId);
  const pending =
    paramRequestId !== undefined
      ? pendingApprovals.find((entry) => entry.requestId === paramRequestId) ??
        pendingApprovals[0]
      : pendingApprovals[0];
  const requestId = paramRequestId ?? pending?.requestId;
  const taskId =
    asText(pending?.taskId) ||
    asText(params.taskId) ||
    asText(pending?.title) ||
    "Tool call";
  const command =
    asText(pending?.command) ||
    asText(params.command) ||
    asText(pending?.title) ||
    "Tool call";
  const expiresAt = pending?.expiresAt ?? asNumber(params.expiresAt);
  const sessionTitle = session?.title || "Session";
  const conversationId =
    params.conversationId ||
    (session?.monoId ? `mono:${session.monoId}` : session?.id) ||
    params.sessionId ||
    "";

  // The notification carries everything needed to answer, so a cold launch
  // or a cached catalog must not block an approval while the workspace poll
  // catches up. A newer pending request in the catalog means this one was
  // already replaced or answered.
  const unavailable = requestId === undefined || conversationId.length === 0;
  const stale = Boolean(
    pendingApprovals.length > 0 &&
      requestId !== undefined &&
      !pendingApprovals.some((entry) => entry.requestId === requestId),
  );

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<"allow" | "deny" | null>(null);
  const [answered, setAnswered] = useState(false);
  const inFlight = useRef(false);
  const triggeredIntent = useRef(false);

  const expired = !unavailable && !stale && expiresAt !== undefined && now > expiresAt;
  const resolved = stale || answered;
  const canAnswer =
    !unavailable &&
    !resolved &&
    !expired &&
    requestId !== undefined &&
    conversationId.length > 0 &&
    !busy;

  const allow = async () => {
    if (!canAnswer || requestId === undefined || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setActive("allow");
    try {
      const confirmed = await confirmAllowWithBiometrics();
      if (!confirmed) {
        showAlert(
          "Approval not allowed",
          "Confirm with Face ID or fingerprint to allow this tool call.",
        );
        return;
      }
      if (expiresAt !== undefined && Date.now() > expiresAt) {
        showAlert("Approval expired", "This approval request has expired.");
        return;
      }
      await respondApproval(conversationId, requestId, "allow");
      setAnswered(true);
    } catch (reason) {
      showAlert(
        "Approval not sent",
        reason instanceof Error ? reason.message : String(reason),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
      setActive(null);
    }
  };

  const deny = async () => {
    if (!canAnswer || requestId === undefined || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setActive("deny");
    try {
      if (expiresAt !== undefined && Date.now() > expiresAt) {
        showAlert("Approval expired", "This approval request has expired.");
        return;
      }
      await respondApproval(conversationId, requestId, "deny");
      setAnswered(true);
    } catch (reason) {
      showAlert(
        "Approval not sent",
        reason instanceof Error ? reason.message : String(reason),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
      setActive(null);
    }
  };

  const intent =
    params.intent === "allow" || params.intent === "deny" ? params.intent : undefined;
  useEffect(() => {
    if (!intent || triggeredIntent.current || !canAnswer) return;
    // The action prompts and sets state, so run it after the render commits
    // rather than synchronously inside the effect.
    const timer = setTimeout(() => {
      if (triggeredIntent.current) return;
      triggeredIntent.current = true;
      if (intent === "allow") void allow();
      else void deny();
    }, 0);
    return () => clearTimeout(timer);
    // The intent runs once, as soon as the approval is pending and valid.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent, canAnswer]);

  const status = unavailable
    ? "unavailable"
    : resolved
      ? "resolved"
      : expired
        ? "expired"
        : "pending";
  const statusTitle =
    status === "unavailable"
      ? "Approval unavailable"
      : status === "resolved"
        ? answered
          ? "Approval sent"
          : "Approval resolved"
        : status === "expired"
          ? "Approval expired"
          : null;
  const statusMessage =
    status === "unavailable"
      ? "This approval link is incomplete or no longer available."
      : status === "resolved"
        ? "This tool call is no longer waiting for approval."
        : status === "expired"
          ? "This approval request has expired."
          : null;

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.header}>
        <Text style={styles.eyebrow}>Tool approval</Text>
        <Text style={styles.session} numberOfLines={2}>
          {sessionTitle}
        </Text>
      </View>

      {statusTitle && statusMessage ? (
        <View
          style={styles.banner}
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
        >
          <Text style={styles.bannerTitle}>{statusTitle}</Text>
          <Text style={styles.bannerText}>{statusMessage}</Text>
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.label}>Command</Text>
        <Text style={styles.command} selectable>
          {command}
        </Text>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>Task</Text>
          <Text style={styles.rowValue}>{taskId}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>Request</Text>
          <Text style={styles.rowValue}>
            {requestId !== undefined ? `#${requestId}` : "Unavailable"}
          </Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>Session</Text>
          <Text style={styles.rowValue}>{sessionTitle}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>Expires</Text>
          <Text style={styles.rowValue}>
            {expiresAt !== undefined
              ? new Date(expiresAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : "No expiry"}
          </Text>
        </View>
      </View>

      <Text style={styles.note}>
        Allow confirms with Face ID or fingerprint. Deny stops the tool call.
      </Text>

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Deny"
          accessibilityState={{ disabled: !canAnswer }}
          disabled={!canAnswer}
          onPress={() => void deny()}
          style={({ pressed: down }) => [
            styles.button,
            styles.deny,
            !canAnswer && styles.dimmed,
            down && styles.pressed,
          ]}
        >
          {active === "deny" ? (
            <ActivityIndicator size="small" color={colors.content} />
          ) : (
            <Text style={styles.denyLabel}>Deny</Text>
          )}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Allow"
          accessibilityState={{ disabled: !canAnswer }}
          disabled={!canAnswer}
          onPress={() => void allow()}
          style={({ pressed: down }) => [
            styles.button,
            styles.allow,
            !canAnswer && styles.dimmed,
            down && styles.pressed,
          ]}
        >
          {active === "allow" ? (
            <ActivityIndicator size="small" color={colors.inverse} />
          ) : (
            <Text style={styles.allowLabel}>Allow</Text>
          )}
        </Pressable>
      </View>
    </ScrollView>
  );
}

const useStyles = themedStyles((colors) => ({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
    gap: 16,
  },
  header: {
    gap: 4,
  },
  eyebrow: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: "600",
  },
  session: {
    color: colors.content,
    fontSize: 22,
    fontWeight: "700",
  },
  banner: {
    padding: 14,
    borderRadius: 16,
    borderCurve: "continuous",
    backgroundColor: colors.surface,
    gap: 4,
  },
  bannerTitle: {
    color: colors.content,
    fontSize: 15,
    fontWeight: "700",
  },
  bannerText: {
    color: colors.muted,
    fontSize: 13,
  },
  card: {
    padding: 16,
    borderRadius: 18,
    borderCurve: "continuous",
    backgroundColor: colors.surface,
    gap: 10,
  },
  label: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
  },
  command: {
    color: colors.content,
    fontSize: 16,
    fontWeight: "600",
    lineHeight: 22,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.stroke,
  },
  rowLabel: {
    color: colors.muted,
    fontSize: 13,
  },
  rowValue: {
    flexShrink: 1,
    textAlign: "right",
    color: colors.content,
    fontSize: 13,
    fontWeight: "500",
  },
  note: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 18,
  },
  actions: {
    flexDirection: "row",
    gap: 12,
  },
  button: {
    flex: 1,
    minHeight: 50,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
  },
  deny: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.stroke,
    backgroundColor: colors.fill,
  },
  allow: {
    backgroundColor: colors.content,
  },
  denyLabel: {
    color: colors.content,
    fontSize: 15,
    fontWeight: "600",
  },
  allowLabel: {
    color: colors.inverse,
    fontSize: 15,
    fontWeight: "600",
  },
  dimmed: {
    opacity: 0.4,
  },
  pressed: {
    opacity: 0.7,
  },
}));
