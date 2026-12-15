import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { showAlert } from "@/ui/alert";

import { useConnection } from "@/features/connection/ConnectionProvider";
import {
  NOTIFICATION_CATEGORIES,
  useNotificationPreferences,
  type NotificationCategory,
} from "@/features/settings/notifications";
import type { SessionSummary } from "@/features/workspace/types";

// Only for when the app is out of view; one landing as it comes back stays
// in the list.
Notifications.setNotificationHandler({
  handleNotification: async () => {
    const away = AppState.currentState !== "active";
    return {
      shouldShowBanner: away,
      shouldShowList: true,
      shouldPlaySound: away,
      shouldSetBadge: false,
    };
  },
});

type Seen = Pick<SessionSummary, "busy" | "waiting">;
type Data = { projectId: string; sessionId: string };
/** Further and further apart, for a push token that didn't come. */
const RETRY_MS = [5_000, 15_000, 45_000];
/** Where a pushed notification opens: a session, or a Pulse chat. */
type Target = Partial<Data> & {
  monoId?: string;
  conversationId?: string;
  requestId?: string | number;
  categoryId?: string;
};
const SESSION_CHANNEL = "sessions";
const APPROVAL_CATEGORY = "approval";
const ACTION_ALLOW = "ALLOW";
const ACTION_DENY = "DENY";
const ACTION_TTL_MS = 20_000;

type PendingApprovalAction = {
  notificationId: string;
  conversationId: string;
  requestId: string | number;
  decision: "allow" | "deny";
  target: Target;
  expiresAt: number;
};

function navigateToTarget(data: Target | undefined) {
  if (!data) return;
  if (data.monoId && data.projectId && data.sessionId) {
    router.push({
      pathname: "/session",
      params: { projectId: data.projectId, sessionId: data.sessionId },
    });
    return;
  }
  if (data.monoId) {
    router.push({ pathname: "/mono/[monoId]", params: { monoId: data.monoId } });
    return;
  }
  if (!data.projectId || !data.sessionId) return;
  router.push({
    pathname: "/project/[projectId]/session/[sessionId]",
    params: { projectId: data.projectId, sessionId: data.sessionId },
  });
}

/**
 * Notifications for the desktop's sessions. A desktop that can sends them
 * by push, so they arrive with the app closed or backgrounded. The phone
 * registers its push token and disabled categories each time it connects,
 * falling back cleanly to local polling alerts otherwise.
 */
export function SessionNotifications() {
  const connection = useConnection();
  const preferences = useNotificationPreferences();
  const current = useRef(preferences);
  // Read by the effects below; kept up to date ahead of them.
  useEffect(() => {
    current.current = preferences;
  });
  // Each session as last seen; null until a list from the desktop itself
  // arrives, as the one cached from last time is no news.
  const seen = useRef<Map<string, Seen> | null>(null);
  const anyOn = NOTIFICATION_CATEGORIES.some(({ id }) =>
    preferences.enabled(id),
  );
  const projectId = Constants.expoConfig?.extra?.eas?.projectId;
  const hasNativePushCreds =
    Platform.OS === "ios" ||
    (Platform.OS === "android" &&
      Boolean(Constants.expoConfig?.android?.googleServicesFile));
  const push =
    connection.catalog.push === true &&
    hasNativePushCreds &&
    Boolean(projectId);
  const disabled = NOTIFICATION_CATEGORIES.filter(
    ({ id }) => !preferences.enabled(id),
  )
    .map(({ id }) => id)
    .join(",");
  // Bumped once the permission prompt is answered, and on coming back from
  // system settings, where notifications may have been turned on or off.
  const [permissionCheck, setPermissionCheck] = useState(0);
  const command = useRef(connection.command);
  useEffect(() => {
    command.current = connection.command;
  });
  // Whether the desktop holds this phone's token; until it does, the phone
  // goes on posting its own alerts.
  const registered = useRef(false);
  const pendingAction = useRef<PendingApprovalAction | null>(null);
  const handledActionKeys = useRef<Set<string>>(new Set());

  // Register interactive Allow/Deny category on native platforms.
  useEffect(() => {
    if (Platform.OS === "web") return;
    void Notifications.setNotificationCategoryAsync(APPROVAL_CATEGORY, [
      {
        identifier: ACTION_ALLOW,
        buttonTitle: "Allow",
        options: { opensAppToForeground: true },
      },
      {
        identifier: ACTION_DENY,
        buttonTitle: "Deny",
        options: { opensAppToForeground: true, isDestructive: true },
      },
    ]).catch((reason) =>
      console.warn("Could not register approval notification actions", reason),
    );
  }, []);

  // Ask after pairing, only when alerts are enabled and the OS allows asking.
  useEffect(() => {
    if (!anyOn || !connection.pairing) return;
    const prepare = async () => {
      // Android needs a channel before its permission prompt can appear.
      if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync(SESSION_CHANNEL, {
          name: "Session alerts",
          importance: Notifications.AndroidImportance.HIGH,
        });
      }
      const settings = await Notifications.getPermissionsAsync();
      const shouldRequest =
        Platform.OS === "ios"
          ? settings.ios?.status ===
            Notifications.IosAuthorizationStatus.NOT_DETERMINED
          : settings.status !== "granted";
      if (shouldRequest && settings.canAskAgain) {
        await Notifications.requestPermissionsAsync();
      }
      setPermissionCheck((count) => count + 1);
    };
    void prepare().catch((reason) =>
      console.warn("Could not enable session notifications", reason),
    );
  }, [anyOn, connection.pairing]);

  useEffect(() => {
    if (!push) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setPermissionCheck((count) => count + 1);
    });
    return () => subscription.remove();
  }, [push]);

  // Tell the desktop where to push, or that it no longer can.
  useEffect(() => {
    if (!push || !connection.connected || !projectId) {
      registered.current = false;
      return;
    }
    let cancelled = false;
    const register = async () => {
      const settings = await Notifications.getPermissionsAsync();
      const token = settings.granted
        ? (
            await Notifications.getExpoPushTokenAsync({
              projectId,
            })
          ).data
        : null;
      if (cancelled) return;
      await command.current("device.push", {
        token,
        disabled: disabled ? disabled.split(",") : [],
      });
      registered.current = token !== null;
    };
    // A token can fail to come, say while offline: try again a few times.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (tries: number) =>
      void register().catch((reason) => {
        if (cancelled) return;
        if (tries < RETRY_MS.length) {
          timer = setTimeout(() => attempt(tries + 1), RETRY_MS[tries]);
        } else {
          console.warn("Could not register for push notifications", reason);
        }
      });
    attempt(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [push, projectId, connection.connected, disabled, permissionCheck]);

  useEffect(() => {
    if (!connection.connected) {
      seen.current = null;
      return;
    }
    const sessions = connection.catalog.sessions;
    const before = seen.current;
    seen.current = new Map(
      sessions.map((session) => [
        session.id,
        { busy: session.busy, waiting: session.waiting },
      ]),
    );
    if (!before) return;
    // In front of the user, the app itself shows what changed; the desktop
    // that pushes sends the rest.
    if (AppState.currentState === "active" || (push && registered.current))
      return;
    const preferences = current.current;
    const projects = connection.catalog.projects;
    for (const session of sessions) {
      const last = before.get(session.id);
      if (!last) continue;
      const category: NotificationCategory | null =
        session.waiting && session.waiting !== last.waiting
          ? "agentInput"
          : last.busy && !session.busy && !session.waiting
            ? "agentFinished"
            : null;
      if (!category || !preferences.enabled(category)) continue;
      const project = projects.find((entry) => entry.id === session.projectId);
      const isApproval = category === "agentInput" && session.waiting === "approval";
      const approvalRequestId = isApproval ? session.approval?.requestId : undefined;
      void Notifications.scheduleNotificationAsync({
        content: {
          title: session.title || "Session",
          subtitle: project?.name,
          categoryIdentifier:
            isApproval && approvalRequestId !== undefined
              ? APPROVAL_CATEGORY
              : undefined,
          body:
            category === "agentFinished"
              ? "Finished"
              : isApproval
                ? "Needs your approval"
                : "Has a question for you",
          data: {
            projectId: session.projectId,
            sessionId: session.id,
            ...(isApproval && approvalRequestId !== undefined
              ? {
                  conversationId: session.id,
                  requestId: approvalRequestId,
                  categoryId: APPROVAL_CATEGORY,
                }
              : {}),
          } satisfies Target,
        },
        trigger: Platform.OS === "android" ? { channelId: SESSION_CHANNEL } : null,
      });
    }
  }, [connection.connected, connection.catalog, push]);

  const flushPendingApproval = async () => {
    const action = pendingAction.current;
    if (!action || !connection.connected) return;
    if (Date.now() > action.expiresAt) {
      pendingAction.current = null;
      showAlert(
        "Approval expired",
        "Could not deliver approval before timeout; review the session directly.",
      );
      navigateToTarget(action.target);
      return;
    }
    pendingAction.current = null;
    try {
      await command.current("session.respondApproval", {
        conversationId: action.conversationId,
        requestId: action.requestId,
        decision: action.decision,
      });
      await Notifications.dismissNotificationAsync(action.notificationId).catch(
        () => {},
      );
    } catch (reason) {
      showAlert(
        "Approval failed",
        reason instanceof Error ? reason.message : String(reason),
      );
    }
    navigateToTarget(action.target);
  };

  useEffect(() => {
    if (connection.connected && pendingAction.current) {
      void flushPendingApproval();
    }
  });

  // A tap opens the session or Pulse, or executes Allow/Deny directly.
  const response = Notifications.useLastNotificationResponse();
  useEffect(() => {
    if (!response) return;
    const actionId = response.actionIdentifier;
    const notificationId = response.notification.request.identifier;
    const key = `${notificationId}:${actionId}`;
    if (handledActionKeys.current.has(key)) return;
    handledActionKeys.current.add(key);

    const data = response.notification.request.content.data as Target | undefined;
    void Notifications.clearLastNotificationResponseAsync();

    if (
      (actionId === ACTION_ALLOW || actionId === ACTION_DENY) &&
      data?.conversationId &&
      data?.requestId !== undefined
    ) {
      pendingAction.current = {
        notificationId,
        conversationId: data.conversationId,
        requestId: data.requestId,
        decision: actionId === ACTION_ALLOW ? "allow" : "deny",
        target: data,
        expiresAt: Date.now() + ACTION_TTL_MS,
      };
      if (connection.connected) {
        void flushPendingApproval();
      }
      return;
    }

    if (actionId !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    navigateToTarget(data);
  }, [response]);

  return null;
}

/** Whether notifications are turned off for the app; checked again each
 *  time the app comes back from system settings. */
export function useNotificationsBlocked() {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const check = () =>
      void Notifications.getPermissionsAsync().then((settings) =>
        setBlocked(settings.status === "denied" && !settings.canAskAgain),
      );
    check();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    return () => subscription.remove();
  }, []);
  return blocked;
}
