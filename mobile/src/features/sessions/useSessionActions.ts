import * as Haptics from "expo-haptics";
import { createElement, useEffect, useRef, useState } from "react";
import { ActionSheetIOS, Alert, Platform } from "react-native";
import { showAlert } from "@/ui/alert";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import type { SessionSummary } from "@/features/workspace/types";
import { useWorkspace } from "@/features/workspace/WorkspaceProvider";
import { useScheme } from "@/ui/theme";
import { SessionActionDialogs } from "./SessionActionDialogs";

/** How long a deleted row takes to leave and the rows below to close up. */
export const REMOVE_MS = 240;

const failed = (title: string) => (reason: unknown) =>
  showAlert(title, reason instanceof Error ? reason.message : String(reason));

/**
 * What the desktop sidebar's menu does for a session, from a swipe or a long
 * press on a row of a session list: rename and delete, each asked first. Also
 * keeps one row's swipe actions out at a time.
 */
export function useSessionActions(
  onDeleted: (session: SessionSummary) => void,
) {
  const scheme = useScheme();
  const { renameSession, deleteSession } = useWorkspace();

  const openRow = useRef<SwipeableMethods | null>(null);
  const swipeOpened = (row: SwipeableMethods) => {
    if (openRow.current !== row) openRow.current?.close();
    openRow.current = row;
  };
  const closeOpenRow = () => {
    openRow.current?.close();
    openRow.current = null;
  };

  // A deleted row fades out and the rows below slide up into its place. The
  // animations are on only while it goes, so switching projects, searching and
  // paging stay instant; the delete waits a render for them to be in place.
  const [removing, setRemoving] = useState<SessionSummary | null>(null);
  const [renamingTarget, setRenamingTarget] = useState<SessionSummary | null>(
    null,
  );
  const [actionTarget, setActionTarget] = useState<SessionSummary | null>(null);
  useEffect(() => {
    if (!removing) return;
    deleteSession(removing.id)
      .then(() => onDeleted(removing), failed("Could not delete the session"))
      .finally(() => setTimeout(() => setRemoving(null), REMOVE_MS));
    // Runs once per delete, with the rest as it was when it was asked for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removing]);

  const submitRename = (session: SessionSummary, nextTitle: string) => {
    const trimmed = nextTitle.trim();
    if (trimmed && trimmed !== session.title) {
      renameSession(session, trimmed).catch(
        failed("Could not rename the session"),
      );
    }
  };

  const rename = (session: SessionSummary) => {
    if (Platform.OS !== "ios") {
      setRenamingTarget(session);
      return;
    }
    Alert.prompt(
      "Rename session",
      undefined,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Rename",
          isPreferred: true,
          onPress: (title?: string) => {
            if (title) submitRename(session, title);
          },
        },
      ],
      "plain-text",
      session.title,
    );
  };
  const remove = (session: SessionSummary) => {
    showAlert(`Delete “${session.title}”?`, "This can’t be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => setRemoving(session),
      },
    ]);
  };
  const showActions = (session: SessionSummary) => {
    if (Platform.OS !== "web") {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    }
    if (Platform.OS !== "ios") {
      setActionTarget(session);
      return;
    }
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: session.title,
        options: ["Rename", "Delete", "Cancel"],
        destructiveButtonIndex: 1,
        cancelButtonIndex: 2,
        userInterfaceStyle: scheme,
      },
      (index) => {
        if (index === 0) rename(session);
        else if (index === 1) remove(session);
      },
    );
  };

  const dialogs = createElement(SessionActionDialogs, {
    renaming: renamingTarget,
    actionSession: actionTarget,
    onCancelRename: () => setRenamingTarget(null),
    onSubmitRename: (session, nextTitle) => {
      setRenamingTarget(null);
      submitRename(session, nextTitle);
    },
    onCloseActions: () => setActionTarget(null),
    onPickRename: (session) => {
      setActionTarget(null);
      rename(session);
    },
    onPickDelete: (session) => {
      setActionTarget(null);
      remove(session);
    },
  });

  return { removing, rename, remove, showActions, swipeOpened, closeOpenRow, dialogs };
}
