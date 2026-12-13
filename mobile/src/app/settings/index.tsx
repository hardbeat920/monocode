import { router, useLocalSearchParams, useNavigationContainerRef } from "expo-router";
import { Fragment, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Platform,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { showAlert } from "@/ui/alert";

import { useConnection } from "@/features/connection/ConnectionProvider";
import { MONOS_ENABLED } from "@/features/connection/selection";
import { useNotificationsBlocked } from "@/features/notifications/SessionNotifications";
import { useAppearancePreference } from "@/features/settings/appearance";
import { accessMode } from "@/features/models/access";
import {
  useDefaultModel,
  useDefaultRuntimeMode,
} from "@/features/settings/defaultModel";
import {
  NOTIFICATION_CATEGORIES,
  useNotificationPreferences,
  type NotificationCategory,
} from "@/features/settings/notifications";
import { useOpenSessionAfterStarting } from "@/features/settings/newSessions";
import { useChangeLayout, useMonoOnlyLayout } from "@/features/settings/monoOnly";
import { SettingsPage, SettingsRow } from "@/features/settings/SettingsUI";
import {
  checkForUpdates,
  openUpdateModal,
  useAppUpdate,
} from "@/features/updates/updateStore";
import { projectForRoute } from "@/features/workspace/routing";
import { useWorkspace } from "@/features/workspace/WorkspaceProvider";
import { Icon, type IconName } from "@/ui/Icon";
import { PulseCodeBrand } from "@/ui/PulseCodeBrand";
import { radii, themedStyles, THEMES, useColors, useTheme } from "@/ui/theme";

const CATEGORY_ICONS: Record<NotificationCategory, IconName> = {
  agentInput: "lock",
  agentFinished: "check",
  monoMessages: "chat",
};

export default function SettingsScreen() {
  const colors = useColors();
  const styles = useStyles();
  // The project open under settings, whose chat background it sets.
  const { projectId } = useLocalSearchParams<{ projectId?: string }>();
  const project = projectForRoute(useWorkspace().projects, projectId);
  const [appearance] = useAppearancePreference();
  const theme = THEMES[useTheme()].label;
  const defaultModel = useDefaultModel();
  const defaultAccess = useDefaultRuntimeMode();
  const notifications = useNotificationPreferences();
  const [openAfterStarting, setOpenAfterStarting] = useOpenSessionAfterStarting();
  const blocked = useNotificationsBlocked();
  const [monoOnly] = useMonoOnlyLayout();
  const navigation = useNavigationContainerRef();
  const switchLayout = useChangeLayout();
  // The layouts go about the app differently, so settings closes, and the
  // app starts again from the top in the new one under the loading cover:
  // the list of Monos, or back where the user last was.
  // The switch shows the pick at once, as the sheet slides away with it.
  const [picked, setPicked] = useState<boolean | null>(null);
  const changeLayout = (next: boolean) => {
    setPicked(next);
    switchLayout(next, {
      close: () => router.back(),
      reset: () => navigation.reset({ index: 0, routes: [{ name: "index" }] }),
    });
  };
  // Both pages act on the project open under settings.
  const params = project ? { projectId: project.id } : {};
  const connection = useConnection();
  const selected = connection.selection;
  const appUpdate = useAppUpdate();
  const handleCheckUpdates = () => {
    if (
      appUpdate.release &&
      (appUpdate.status === "available" ||
        appUpdate.status === "downloading" ||
        appUpdate.status === "ready" ||
        appUpdate.status === "needs-permission" ||
        appUpdate.status === "installing")
    ) {
      openUpdateModal();
      return;
    }
    void checkForUpdates({ manual: true }).then((outcome) => {
      if (outcome.kind === "up-to-date") {
        showAlert(
          "PulseCode is up to date",
          `You're running the latest version (v${outcome.currentVersion}).`,
        );
      } else if (outcome.kind === "error") {
        showAlert("Couldn't check for updates", outcome.message);
      }
    });
  };
  const updateRowLabel =
    appUpdate.status === "checking"
      ? "Checking for updates..."
      : appUpdate.status === "downloading"
        ? "Downloading update..."
        : appUpdate.status === "ready" || appUpdate.status === "installing"
          ? "Install downloaded update"
          : appUpdate.status === "needs-permission"
            ? "Finish installing update"
            : appUpdate.release
              ? "Update available"
              : "Check for updates";
  const updateRowValue =
    appUpdate.status === "downloading"
      ? appUpdate.progress >= 0
        ? `${Math.round(appUpdate.progress * 100)}%`
        : "In progress"
      : appUpdate.release
        ? `v${appUpdate.release.version}`
        : appUpdate.status === "up-to-date"
          ? "Up to date"
          : `v${appUpdate.currentVersion}`;
  const disconnect = () =>
    showAlert(
      "Disconnect desktop?",
      "You can pair again by scanning a new code. Your workspace choices will be remembered.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Disconnect",
          style: "destructive",
          onPress: () => {
            void connection
              .disconnect()
              .then(() => router.replace("/"))
              .catch((reason) =>
                showAlert("Could not disconnect", String(reason)),
              );
          },
        },
      ],
    );
  return (
    <SettingsPage>
      <View style={styles.desktop}>
        <Icon
          name={connection.connected ? "computer" : "computerOff"}
          size={22}
          color={connection.connected ? colors.content : colors.muted}
        />
        <View style={styles.desktopText}>
          <Text style={styles.desktopName} numberOfLines={1}>
            {connection.pairing?.desktop.name}
          </Text>
          <Text style={styles.desktopStatus}>
            {connection.connected
              ? connection.transport === "relay"
                ? `Connected via E2EE Relay (${connection.relayPeers} peer${connection.relayPeers === 1 ? "" : "s"})`
                : "Connected to desktop (LAN QUIC)"
              : connection.transport === "relay"
                ? `Relay status: ${connection.relayState}. Your saved workspace stays here.`
                : "Desktop unavailable. Your saved workspace stays here."}
          </Text>
        </View>
      </View>

      <Text style={styles.heading}>Notifications</Text>
      <View style={styles.card}>
        {NOTIFICATION_CATEGORIES.map((category, index) => (
          <Fragment key={category.id}>
            {index > 0 ? <View style={styles.divider} /> : null}
            <SettingsRow
              icon={CATEGORY_ICONS[category.id]}
              label={category.label}
              onPress={() =>
                notifications.setEnabled(
                  category.id,
                  !notifications.enabled(category.id),
                )
              }
              accessory={
                <Switch
                  value={notifications.enabled(category.id)}
                  onValueChange={(on) =>
                    notifications.setEnabled(category.id, on)
                  }
                  trackColor={{ true: colors.accent }}
                />
              }
            />
          </Fragment>
        ))}
      </View>
      {blocked ? (
        <Text style={styles.note} onPress={() => void Linking.openSettings()}>
          Notifications are off for this app in system settings.{" "}
          <Text style={{ color: colors.accent }}>Open Settings</Text>
        </Text>
      ) : null}

      <Text style={styles.heading}>Preferences</Text>
      <View style={styles.card}>
        <SettingsRow
          icon="appearance"
          label="Appearance"
          value={appearance === "system" ? theme : `${theme}, ${appearance}`}
          onPress={() =>
            router.push({ pathname: "/settings/appearance", params })
          }
        />
        <View style={styles.divider} />
        <SettingsRow
          icon="robot"
          label="Providers"
          value={defaultModel?.name ?? "Desktop default"}
          onPress={() =>
            router.push({ pathname: "/settings/providers", params })
          }
        />
        <View style={styles.divider} />
        <SettingsRow
          icon="lock"
          label="Permissions"
          value={
            defaultAccess ? accessMode(defaultAccess).label : "Desktop default"
          }
          onPress={() =>
            router.push({ pathname: "/settings/permissions", params })
          }
        />
      </View>

      <Text style={styles.heading}>New sessions</Text>
      <View style={styles.card}>
        <SettingsRow
          icon="chat"
          label="Open after starting"
          onPress={() => setOpenAfterStarting(!openAfterStarting)}
          accessory={
            <Switch
              accessibilityLabel="Open sessions after starting"
              value={openAfterStarting}
              onValueChange={setOpenAfterStarting}
              trackColor={{ true: colors.accent }}
            />
          }
        />
      </View>
      <Text style={styles.note}>
        Turn off to stay on the new session screen and start more sessions.
      </Text>

      {MONOS_ENABLED ? (
        <>
          <Text style={styles.heading}>Layout</Text>
          <View style={styles.card}>
            <SettingsRow
              icon="chat"
              label="Pulses only"
              onPress={() => changeLayout(!(picked ?? monoOnly))}
              accessory={
                <Switch
                  accessibilityLabel="Pulses only"
                  value={picked ?? monoOnly}
                  onValueChange={changeLayout}
                  trackColor={{ true: colors.accent }}
                />
              }
            />
          </View>
          <Text style={styles.note}>
            A list of your Pulses and their chats, with no sidebar or projects.
          </Text>
        </>
      ) : null}

      <Text style={styles.heading}>Workspace</Text>
      <View style={styles.card}>
        <SettingsRow
          icon="folder"
          label={MONOS_ENABLED ? "Projects and pulses" : "Projects"}
          value={String(
            (selected?.projectIds.length ?? 0) +
              (MONOS_ENABLED ? (selected?.monoIds.length ?? 0) : 0),
          )}
          onPress={() => router.push("/settings/workspace")}
        />
        <View style={styles.divider} />
        <SettingsRow
          icon="computer"
          label="Reconnect"
          showChevron={false}
          onPress={() => void connection.refresh()}
        />
      </View>

      {Platform.OS === "android" ? (
        <>
          <Text style={styles.heading}>App updates</Text>
          <View style={styles.card}>
            <SettingsRow
              icon="download"
              label={updateRowLabel}
              value={appUpdate.status === "checking" ? undefined : updateRowValue}
              showChevron={Boolean(appUpdate.release)}
              accessory={
                appUpdate.status === "checking" ? (
                  <ActivityIndicator size="small" color={colors.accent} />
                ) : undefined
              }
              onPress={handleCheckUpdates}
            />
          </View>
        </>
      ) : null}

      <View style={[styles.card, styles.lastCard]}>
        <SettingsRow
          icon="computerOff"
          label="Disconnect desktop"
          showChevron={false}
          destructive
          onPress={disconnect}
        />
      </View>

      {connection.error ? (
        <Text style={styles.error}>{connection.error}</Text>
      ) : null}

      <View style={styles.brandFooter}>
        <PulseCodeBrand size={24} fontSize={15} />
        <Text style={styles.brandMeta}>
          {Platform.OS === "android"
            ? "Android Companion"
            : Platform.OS === "web"
              ? "Web Companion"
              : "Mobile Companion"}{" "}
          · v
          {appUpdate.currentVersion}
        </Text>
      </View>
    </SettingsPage>
  );
}

const useStyles = themedStyles((colors) => ({
  desktop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 16,
    borderRadius: radii.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.stroke,
    backgroundColor: colors.surface,
  },
  desktopText: {
    flex: 1,
    gap: 2,
  },
  desktopName: {
    color: colors.content,
    fontSize: 17,
    fontWeight: "600",
  },
  desktopStatus: {
    color: colors.muted,
    fontSize: 14,
    lineHeight: 20,
  },
  // Grouped as iOS settings are: a muted heading over a rounded card.
  heading: {
    color: colors.muted,
    fontSize: 15,
    marginTop: 24,
    marginBottom: 8,
    marginLeft: 16,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.card,
    borderCurve: "continuous",
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  // Inset to the rows' labels, past their icons.
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 40,
    backgroundColor: colors.stroke,
  },
  note: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
    marginHorizontal: 16,
  },
  lastCard: {
    marginTop: 24,
  },
  error: {
    color: colors.deletions,
    fontSize: 14,
    lineHeight: 21,
    marginTop: 16,
  },
  brandFooter: {
    marginTop: 28,
    marginBottom: 8,
    alignItems: "center",
    gap: 6,
    opacity: 0.85,
  },
  brandMeta: {
    color: colors.muted,
    fontSize: 12,
  },
}));
