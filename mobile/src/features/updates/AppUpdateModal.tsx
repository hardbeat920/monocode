import { useEffect } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { Icon } from "@/ui/Icon";
import { PulseCodeBrand } from "@/ui/PulseCodeBrand";
import { radii, themedStyles, useColors, withAlpha } from "@/ui/theme";

import {
  cancelActiveDownload,
  checkForUpdates,
  dismissUpdateModal,
  downloadAndInstallUpdate,
  handleAppForeground,
  installDownloadedUpdate,
  openBrowserDownload,
  openInstallPermissionSettings,
  useAppUpdate,
} from "./updateStore";
import { CHANGELOG_URL, formatBytes, formatReleaseDate } from "./version";

/**
 * Mounts once at the root layout on Android:
 * - Runs a quiet startup check (throttled to every 4 hours)
 * - Resumes pending APK installation after returning from Android permission settings
 * - Renders the update / download / install modal whenever active
 */
export function AppUpdateHost() {
  const update = useAppUpdate();

  useEffect(() => {
    if (Platform.OS !== "android") return;

    const timer = setTimeout(() => {
      void checkForUpdates({ manual: false });
    }, 1500);

    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void handleAppForeground();
      }
    });

    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, []);

  if (Platform.OS !== "android" || !update.modalVisible) {
    return null;
  }

  return <UpdateDialog />;
}

function UpdateDialog() {
  const colors = useColors();
  const styles = useStyles();
  const update = useAppUpdate();
  const release = update.release;

  const isDownloading = update.status === "downloading";
  const isNeedsPermission = update.status === "needs-permission";
  const isReady = update.status === "ready" || update.status === "installing";
  const isError = update.status === "error";
  const isChecking = update.status === "checking";

  const pct =
    update.progress >= 0 ? Math.round(update.progress * 100) : null;
  const sizeLabel = formatBytes(release?.size);
  const dateLabel = formatReleaseDate(release?.publishedAt);
  const downloadedLabel = formatBytes(update.bytesWritten);
  const totalLabel = formatBytes(
    update.totalBytes > 0 ? update.totalBytes : release?.size,
  );

  const heading = isDownloading
    ? "Downloading update"
    : isNeedsPermission
      ? "Allow PulseCode updates"
      : isReady
        ? "Ready to install"
        : isChecking
          ? "Checking for updates"
          : isError
            ? "Update couldn't finish"
            : "Update available";

  const subtitle = isDownloading
    ? totalLabel
      ? `${downloadedLabel || "0 MB"} of ${totalLabel}${pct !== null ? ` (${pct}%)` : ""}`
      : downloadedLabel
        ? `Downloaded ${downloadedLabel}...`
        : "Starting download..."
    : isNeedsPermission
      ? "Enable \"Install unknown apps\" for PulseCode in Android Settings. Installation will resume automatically when you return."
      : isReady
        ? `PulseCode v${release?.version ?? ""} is downloaded and ready to install.`
        : isError
          ? update.error ?? "Something went wrong while updating."
          : release
            ? `A new version of PulseCode is ready for your phone.`
            : "Checking the latest PulseCode release.";

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (!isDownloading) dismissUpdateModal();
      }}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <PulseCodeBrand size={28} fontSize={15} />
            </View>
            {!isDownloading ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close update dialog"
                onPress={dismissUpdateModal}
                hitSlop={10}
                style={({ pressed }) => [
                  styles.closeBtn,
                  pressed && styles.pressed,
                ]}
              >
                <Icon name="close" size={18} color={colors.muted} />
              </Pressable>
            ) : null}
          </View>

          {/* Title & version pills */}
          <Text style={styles.title}>{heading}</Text>

          {release ? (
            <View style={styles.metaRow}>
              <View style={styles.versionPill}>
                <Text style={styles.versionOld}>v{update.currentVersion}</Text>
                <Icon name="chevronRight" size={13} color={colors.muted} />
                <Text style={styles.versionNew}>v{release.version}</Text>
              </View>
              {sizeLabel ? (
                <Text style={styles.metaText}>{sizeLabel}</Text>
              ) : null}
              {dateLabel ? (
                <Text style={styles.metaText}>{dateLabel}</Text>
              ) : null}
            </View>
          ) : null}

          <Text style={styles.subtitle}>{subtitle}</Text>

          {/* Download progress bar */}
          {isDownloading ? (
            <View style={styles.progressSection}>
              <View style={styles.progressTrack}>
                <View
                  style={[
                    styles.progressFill,
                    {
                      width:
                        pct !== null
                          ? `${Math.max(4, Math.min(100, pct))}%`
                          : "35%",
                    },
                  ]}
                />
              </View>
            </View>
          ) : null}

          {/* Checking spinner */}
          {isChecking ? (
            <View style={styles.checkingRow}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text style={styles.checkingText}>Contacting PulseCode...</Text>
            </View>
          ) : null}

          {/* Release notes */}
          {release && release.notes.length > 0 && !isNeedsPermission ? (
            <View style={styles.notesCard}>
              <View style={styles.notesHeader}>
                <Icon name="sparkle" size={14} color={colors.accent} />
                <Text style={styles.notesTitle}>What’s new</Text>
              </View>
              <ScrollView
                style={styles.notesScroll}
                showsVerticalScrollIndicator={false}
              >
                {release.notes.map((line, index) => (
                  <View key={`${index}-${line.slice(0, 24)}`} style={styles.noteRow}>
                    <View style={styles.noteDot} />
                    <Text style={styles.noteText}>{line}</Text>
                  </View>
                ))}
              </ScrollView>
            </View>
          ) : null}

          {/* Actions */}
          <View style={styles.actions}>
            {isDownloading ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Cancel download"
                onPress={cancelActiveDownload}
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.secondaryBtnText}>Cancel download</Text>
              </Pressable>
            ) : isNeedsPermission ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Open Android install permission settings"
                  onPress={() => void openInstallPermissionSettings()}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    pressed && styles.pressed,
                  ]}
                >
                  <Icon name="settings" size={18} color={colors.inverse} />
                  <Text style={styles.primaryBtnText}>Open Settings</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Try installing again"
                  onPress={() => void installDownloadedUpdate()}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.secondaryBtnText}>I enabled it, install now</Text>
                </Pressable>
              </>
            ) : isReady ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Install update"
                  onPress={() => void installDownloadedUpdate()}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    pressed && styles.pressed,
                  ]}
                >
                  <Icon name="download" size={18} color={colors.inverse} />
                  <Text style={styles.primaryBtnText}>
                    {update.status === "installing"
                      ? "Re-open installer"
                      : "Install update"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Install later"
                  onPress={dismissUpdateModal}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.secondaryBtnText}>Later</Text>
                </Pressable>
              </>
            ) : isError ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Retry update"
                  onPress={() =>
                    void (release
                      ? downloadAndInstallUpdate()
                      : checkForUpdates({ manual: true }))
                  }
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    pressed && styles.pressed,
                  ]}
                >
                  <Icon name="refresh" size={17} color={colors.inverse} />
                  <Text style={styles.primaryBtnText}>Try again</Text>
                </Pressable>
                {release ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Download in browser"
                    onPress={() => void openBrowserDownload()}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.secondaryBtnText}>Download in browser</Text>
                  </Pressable>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Dismiss"
                    onPress={dismissUpdateModal}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.secondaryBtnText}>Close</Text>
                  </Pressable>
                )}
              </>
            ) : release ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Download and install update"
                  onPress={() => void downloadAndInstallUpdate()}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    pressed && styles.pressed,
                  ]}
                >
                  <Icon name="download" size={18} color={colors.inverse} />
                  <Text style={styles.primaryBtnText}>Update now</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Remind me later"
                  onPress={dismissUpdateModal}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.secondaryBtnText}>Later</Text>
                </Pressable>
              </>
            ) : null}
          </View>

          {/* Subtle full changelog link */}
          {release && !isDownloading ? (
            <Pressable
              accessibilityRole="link"
              onPress={() =>
                void Linking.openURL(release.changelogUrl || CHANGELOG_URL).catch(() => {})
              }
              style={({ pressed }) => [
                styles.changelogLink,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.changelogLinkText}>View full changelog</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const useStyles = themedStyles((colors) => ({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.62)",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  sheet: {
    backgroundColor: colors.sheet,
    borderRadius: radii.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.stroke,
    padding: 20,
    maxHeight: "82%",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    color: colors.content,
    fontSize: 21,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  versionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: withAlpha(colors.accent, 0.14),
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: withAlpha(colors.accent, 0.35),
  },
  versionOld: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: "600",
  },
  versionNew: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: "700",
  },
  metaText: {
    color: colors.muted,
    fontSize: 12,
  },
  subtitle: {
    color: colors.muted,
    fontSize: 14,
    lineHeight: 20,
    marginTop: 10,
  },
  progressSection: {
    marginTop: 16,
  },
  progressTrack: {
    height: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceRaised,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  checkingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 16,
  },
  checkingText: {
    color: colors.muted,
    fontSize: 14,
  },
  notesCard: {
    marginTop: 16,
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.stroke,
    padding: 14,
    maxHeight: 210,
  },
  notesHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 10,
  },
  notesTitle: {
    color: colors.content,
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  notesScroll: {
    flexGrow: 0,
  },
  noteRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginBottom: 8,
  },
  noteDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.accent,
    marginTop: 7,
  },
  noteText: {
    flex: 1,
    color: colors.content,
    fontSize: 13,
    lineHeight: 19,
  },
  actions: {
    marginTop: 18,
    gap: 10,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: colors.accent,
    borderRadius: 14,
    paddingVertical: 13,
    paddingHorizontal: 16,
  },
  primaryBtnText: {
    color: colors.inverse,
    fontSize: 15,
    fontWeight: "700",
  },
  secondaryBtn: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.stroke,
  },
  secondaryBtnText: {
    color: colors.content,
    fontSize: 14,
    fontWeight: "600",
  },
  changelogLink: {
    marginTop: 12,
    alignItems: "center",
    paddingVertical: 4,
  },
  changelogLinkText: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: "500",
  },
  pressed: {
    opacity: 0.72,
  },
}));
