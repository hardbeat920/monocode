import { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { SessionSummary } from "@/features/workspace/types";
import { themedStyles, useColors, useScheme, withAlpha } from "@/ui/theme";

export type SessionActionDialogsProps = {
  renaming: SessionSummary | null;
  actionSession: SessionSummary | null;
  onCancelRename: () => void;
  onSubmitRename: (session: SessionSummary, nextTitle: string) => void;
  onCloseActions: () => void;
  onPickRename: (session: SessionSummary) => void;
  onPickDelete: (session: SessionSummary) => void;
};

function RenameSessionModal({
  renaming,
  onCancelRename,
  onSubmitRename,
}: {
  renaming: SessionSummary | null;
  onCancelRename: () => void;
  onSubmitRename: (session: SessionSummary, nextTitle: string) => void;
}) {
  const colors = useColors();
  const scheme = useScheme();
  const styles = useStyles();
  const [title, setTitle] = useState(renaming?.title ?? "");

  return (
    <Modal
      visible={renaming != null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onCancelRename}
    >
      {/* The keyboard lifts the dialog rather than covering its input. */}
      <KeyboardAvoidingView behavior="padding" style={styles.backdrop}>
        <View accessibilityViewIsModal style={styles.dialog}>
          <Text accessibilityRole="header" style={styles.title}>
            Rename session
          </Text>
          <TextInput
            accessibilityLabel="Session name"
            value={title}
            onChangeText={setTitle}
            autoFocus
            selectTextOnFocus
            keyboardAppearance={scheme}
            cursorColor={colors.accent}
            selectionColor={colors.accent}
            style={styles.input}
          />
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              onPress={onCancelRename}
              style={styles.button}
            >
              <Text style={styles.buttonText}>Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={!title.trim()}
              onPress={() => {
                if (renaming) onSubmitRename(renaming, title.trim());
              }}
              style={styles.button}
            >
              <Text style={[styles.buttonText, { color: colors.accent }]}>
                Rename
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function SessionActionDialogs({
  renaming,
  actionSession,
  onCancelRename,
  onSubmitRename,
  onCloseActions,
  onPickRename,
  onPickDelete,
}: SessionActionDialogsProps) {
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();

  return (
    <>
      <RenameSessionModal
        key={renaming?.id ?? "none"}
        renaming={renaming}
        onCancelRename={onCancelRename}
        onSubmitRename={onSubmitRename}
      />

      <Modal
        visible={actionSession != null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={onCloseActions}
      >
        <View style={styles.sheetOverlay}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close actions"
            onPress={onCloseActions}
            style={styles.scrim}
          />
          <View
            accessibilityViewIsModal
            style={[styles.sheet, { paddingBottom: 28 + insets.bottom }]}
          >
            <Text numberOfLines={1} style={styles.sheetTitle}>
              {actionSession?.title}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (actionSession) onPickRename(actionSession);
              }}
              style={styles.sheetRow}
            >
              <Text style={styles.buttonText}>Rename</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (actionSession) onPickDelete(actionSession);
              }}
              style={styles.sheetRow}
            >
              <Text style={[styles.buttonText, { color: colors.deletions }]}>
                Delete
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={onCloseActions}
              style={styles.sheetRow}
            >
              <Text style={styles.mutedText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </>
  );
}

const useStyles = themedStyles((colors) => ({
  backdrop: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: "rgba(0, 0, 0, 0.45)",
  },
  dialog: {
    borderRadius: 18,
    backgroundColor: colors.sheet,
    padding: 20,
    gap: 14,
  },
  title: {
    color: colors.content,
    fontSize: 17,
    fontWeight: "600",
  },
  input: {
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: withAlpha(colors.content, 0.16),
    backgroundColor: withAlpha(colors.content, 0.06),
    color: colors.content,
    fontSize: 15,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 12,
  },
  button: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  buttonText: {
    color: colors.content,
    fontSize: 15,
    fontWeight: "600",
  },
  mutedText: {
    color: colors.muted,
    fontSize: 15,
    fontWeight: "500",
  },
  sheetOverlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0, 0, 0, 0.45)",
  },
  sheet: {
    backgroundColor: colors.sheet,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 28,
    gap: 6,
  },
  sheetTitle: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: "600",
    marginBottom: 4,
  },
  sheetRow: {
    paddingVertical: 12,
  },
}));
