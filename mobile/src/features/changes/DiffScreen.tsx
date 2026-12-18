import { router, Stack } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useOptionalConnection } from "@/features/connection/ConnectionProvider";
import { CodeView, type CodeRow } from "@/features/files/CodeView";
import {
  CodeHeaderTitle,
  HeaderBlur,
  HeaderButton,
  useWrapPreference,
} from "@/features/files/codeScreen";
import type { ChangedFile, DiffLine } from "@/features/workspace/types";
import { showAlert } from "@/ui/alert";
import { Icon } from "@/ui/Icon";
import { themedStyles, useColors, useScheme, withAlpha } from "@/ui/theme";

import {
  buildDiffHunks,
  diffSideLines,
  type DiffHunkSection,
} from "./diffHunks";
import {
  diffPromptTargetKey,
  queueDiffPrompt,
} from "./pendingDiffPrompt";
import {
  formatCount,
  MONO,
  splitPath,
  STATUS_LETTER,
  useDiffTheme,
} from "./diffTheme";
import { updateShownDiff, type DiffContext } from "./shownDiffs";

const GITHUB_LIGHT: Record<string, string> = {
  "#e1e4e8": "#24292e",
  "#6a737d": "#6a737d",
  "#79b8ff": "#005cc5",
  "#b392f0": "#6f42c1",
  "#85e89d": "#22863a",
  "#f97583": "#d73a49",
  "#9ecbff": "#032f62",
  "#ffab70": "#e36209",
  "#fdaeb7": "#b31d28",
  "#dbedff": "#032f62",
  "#d1d5da": "#586069",
};

type ChangesResponse = { files?: ChangedFile[] };

function paintRun(
  hex: string | undefined,
  scheme: "light" | "dark",
  fallback: string,
) {
  if (!hex) return fallback;
  return scheme === "light" ? (GITHUB_LIGHT[hex] ?? hex) : hex;
}

/**
 * One file's diff: shows `Unstaged | Staged` on partly-staged files, groups
 * lines into interactive hunk cards with per-hunk Stage / Unstage / Discard /
 * Ask agent actions, and keeps `CodeView` fallback when no hunk sections exist.
 */
export function DiffScreen({
  diffId,
  file,
  context,
}: {
  diffId?: string;
  file: ChangedFile | undefined;
  context?: DiffContext;
}) {
  const colors = useColors();
  const scheme = useScheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const contentTop = Platform.OS !== "ios" ? headerHeight + 12 : undefined;
  const connection = useOptionalConnection();
  const diff = useDiffTheme();
  const [wrap, toggleWrap] = useWrapPreference();
  const [activeFile, setActiveFile] = useState<ChangedFile | undefined>(file);
  const [side, setSide] = useState<"unstaged" | "staged">("unstaged");
  const [busyHunkId, setBusyHunkId] = useState<string | null>(null);
  const [previousFile, setPreviousFile] = useState(file);

  // Reset to the incoming file and its unstaged side when the route hands
  // DiffScreen a different file, without an effect that sets state after paint.
  if (file !== previousFile) {
    setPreviousFile(file);
    setActiveFile(file);
    setSide("unstaged");
  }

  const purelyStaged = Boolean(activeFile?.staged && !activeFile?.unstaged);
  const partlyStaged = Boolean(
    activeFile?.staged &&
      activeFile?.unstaged &&
      (activeFile?.stagedLines?.length ?? 0) > 0,
  );
  const effectiveSide: "unstaged" | "staged" = purelyStaged
    ? "staged"
    : partlyStaged
      ? side
      : "unstaged";

  const sideData = useMemo(
    () => diffSideLines(activeFile, partlyStaged ? side : "unstaged"),
    [activeFile, partlyStaged, side],
  );

  const hunks = useMemo(
    () =>
      activeFile ? buildDiffHunks(activeFile.relative, sideData.lines) : [],
    [activeFile, sideData.lines],
  );

  const { name, dir } = splitPath(activeFile?.relative ?? "");

  const fallbackRows = useMemo<CodeRow[]>(
    () =>
      sideData.lines.map((line) =>
        line.kind === "hunk"
          ? { number: null, text: line.text, hunk: true }
          : {
              number: line.kind === "del" ? line.oldNumber : line.newNumber,
              text: line.text,
              runs: line.runs,
              sign: line.kind === "add" ? "+" : line.kind === "del" ? "−" : " ",
              tone: line.kind === "context" ? null : diff[line.kind],
              dim: line.kind === "context",
            },
      ),
    [sideData.lines, diff],
  );

  const mutateHunk = useCallback(
    async (
      hunk: DiffHunkSection,
      action: "stageHunk" | "unstageHunk" | "discardHunk",
    ) => {
      if (
        !activeFile ||
        !context?.projectId ||
        !connection ||
        hunk.pos === undefined
      ) {
        return;
      }
      setBusyHunkId(hunk.id);
      try {
        await connection.command("project.gitAction", {
          projectId: context.projectId,
          ...(context.worktreePath ? { worktreePath: context.worktreePath } : {}),
          ...(context.harness ? { harness: context.harness } : {}),
          action,
          relative: activeFile.relative,
          pos: hunk.pos,
        });
        const refreshed = await connection.command<ChangesResponse>(
          "project.changes",
          {
            projectId: context.projectId,
            ...(context.worktreePath ? { worktreePath: context.worktreePath } : {}),
          },
        );
        context.onChanged?.();
        const nextFile = refreshed.files?.find(
          (entry) => entry.relative === activeFile.relative,
        );
        if (
          !nextFile ||
          (nextFile.lines.length === 0 && (nextFile.stagedLines?.length ?? 0) === 0)
        ) {
          router.back();
          return;
        }
        if (diffId) updateShownDiff(diffId, nextFile);
        setActiveFile(nextFile);
        if (
          action === "unstageHunk" &&
          nextFile.unstaged &&
          !nextFile.staged
        ) {
          setSide("unstaged");
        }
      } catch (reason) {
        showAlert(
          "Could not update hunk",
          reason instanceof Error ? reason.message : String(reason),
        );
      } finally {
        setBusyHunkId(null);
      }
    },
    [activeFile, context, connection, diffId],
  );

  const confirmDiscard = (hunk: DiffHunkSection) => {
    showAlert("Discard hunk?", "Unstaged changes in this hunk will be reverted.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Discard",
        style: "destructive",
        onPress: () => void mutateHunk(hunk, "discardHunk"),
      },
    ]);
  };

  const askAgent = (hunk: DiffHunkSection) => {
    if (!context?.projectId) return;
    const key = diffPromptTargetKey(context.projectId, context.sessionId);
    queueDiffPrompt(key, hunk.promptSnippet);
    router.back();
    setTimeout(() => {
      if (router.canGoBack()) router.back();
    }, 60);
  };

  return (
    <GestureHandlerRootView style={styles.root}>
      <Stack.Screen
        options={{
          headerTitle: () => (
            <CodeHeaderTitle name={name}>
              {activeFile ? (
                <Text style={{ color: diff.status[activeFile.status] }}>
                  {STATUS_LETTER[activeFile.status]}{" "}
                </Text>
              ) : null}
              {dir || "/"}
              {"  "}
              {activeFile?.additions ? (
                <Text style={{ color: diff.add.fg }}>
                  +{formatCount(activeFile.additions)}{" "}
                </Text>
              ) : null}
              {activeFile?.deletions ? (
                <Text style={{ color: diff.del.fg }}>
                  -{formatCount(activeFile.deletions)}
                </Text>
              ) : null}
            </CodeHeaderTitle>
          ),
          headerLeft: () => (
            <HeaderButton icon="close" label="Close" onPress={() => router.back()} />
          ),
          headerRight: () => (
            <HeaderButton
              icon="wrap"
              label={wrap ? "Don't wrap lines" : "Wrap lines"}
              on={wrap}
              onPress={toggleWrap}
            />
          ),
        }}
      />
      {!activeFile ? (
        <ScrollView
          style={styles.root}
          contentInsetAdjustmentBehavior={contentTop === undefined ? "automatic" : "never"}
          contentContainerStyle={contentTop === undefined ? undefined : { paddingTop: contentTop }}
        >
          <Text style={styles.note}>
            This diff is no longer available. Open it again from Changes.
          </Text>
        </ScrollView>
      ) : hunks.length === 0 ? (
        <CodeView
          rows={fallbackRows}
          palette={sideData.palette}
          wrap={wrap}
          resetKey={`${activeFile.relative}:${effectiveSide}`}
        />
      ) : (
        <ScrollView
          style={styles.root}
          contentInsetAdjustmentBehavior={contentTop === undefined ? "automatic" : "never"}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: Math.max(24, insets.bottom + 16) },
            contentTop !== undefined ? { paddingTop: contentTop } : undefined,
          ]}
        >
          {partlyStaged ? (
            <View style={styles.segmentWrap}>
              {(["unstaged", "staged"] as const).map((tab) => {
                const selected = side === tab;
                return (
                  <Pressable
                    key={tab}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    onPress={() => setSide(tab)}
                    style={[
                      styles.segmentBtn,
                      selected && styles.segmentBtnActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.segmentLabel,
                        selected && styles.segmentLabelActive,
                      ]}
                    >
                      {tab === "unstaged" ? "Unstaged" : "Staged"}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {hunks.map((hunk) => {
            const hunkBusy = busyHunkId === hunk.id;
            const canGitMutate = Boolean(
              context?.projectId &&
                connection &&
                hunk.pos !== undefined &&
                !busyHunkId,
            );
            return (
              <View key={hunk.id} style={styles.hunkCard}>
                <View style={styles.hunkHeader}>
                  <Text style={styles.hunkTitle} numberOfLines={1}>
                    {hunk.header}
                  </Text>
                  <View style={styles.hunkActions}>
                    {effectiveSide === "unstaged" && hunk.pos !== undefined ? (
                      <>
                        <Pressable
                          accessibilityRole="button"
                          disabled={!canGitMutate}
                          onPress={() => void mutateHunk(hunk, "stageHunk")}
                          style={({ pressed }) => [
                            styles.actionPill,
                            pressed && styles.pressed,
                            !canGitMutate && styles.disabledPill,
                          ]}
                        >
                          <Text style={styles.actionText}>
                            {hunkBusy ? "…" : "Stage"}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          disabled={!canGitMutate}
                          onPress={() => confirmDiscard(hunk)}
                          style={({ pressed }) => [
                            styles.actionPill,
                            styles.discardPill,
                            pressed && styles.pressed,
                            !canGitMutate && styles.disabledPill,
                          ]}
                        >
                          <Text style={styles.discardText}>Discard</Text>
                        </Pressable>
                      </>
                    ) : null}
                    {effectiveSide === "staged" && hunk.pos !== undefined ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={!canGitMutate}
                        onPress={() => void mutateHunk(hunk, "unstageHunk")}
                        style={({ pressed }) => [
                          styles.actionPill,
                          pressed && styles.pressed,
                          !canGitMutate && styles.disabledPill,
                        ]}
                      >
                        <Text style={styles.actionText}>
                          {hunkBusy ? "…" : "Unstage"}
                        </Text>
                      </Pressable>
                    ) : null}
                    {context?.projectId ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => askAgent(hunk)}
                        style={({ pressed }) => [
                          styles.actionPill,
                          styles.askPill,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Icon name="chat" size={12} color={colors.accent} />
                        <Text style={styles.askText}>Ask</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>

                <HunkCodeLines
                  lines={hunk.lines}
                  palette={sideData.palette}
                  wrap={wrap}
                  scheme={scheme}
                />
              </View>
            );
          })}
        </ScrollView>
      )}
      <HeaderBlur color={colors.sheet} />
    </GestureHandlerRootView>
  );
}

function HunkCodeLines({
  lines,
  palette,
  wrap,
  scheme,
}: {
  lines: DiffLine[];
  palette?: string[];
  wrap: boolean;
  scheme: "light" | "dark";
}) {
  const colors = useColors();
  const styles = useStyles();
  const diff = useDiffTheme();

  const content = (
    <View style={wrap ? styles.codeWrap : styles.codeNoWrap}>
      {lines.map((line, index) => {
        const tone = line.kind === "context" || line.kind === "hunk" ? null : diff[line.kind];
        const lineNum = line.kind === "del" ? line.oldNumber : line.newNumber;
        const sign = line.kind === "add" ? "+" : line.kind === "del" ? "−" : " ";
        return (
          <View
            key={`${index}:${line.oldNumber ?? ""}:${line.newNumber ?? ""}`}
            style={[
              styles.codeRow,
              tone ? { backgroundColor: tone.row } : undefined,
            ]}
          >
            <View
              style={[
                styles.gutter,
                tone ? { backgroundColor: tone.gutter } : undefined,
              ]}
            >
              <Text style={styles.lineNum}>
                {lineNum === null ? "" : String(lineNum)}
              </Text>
              <Text style={[styles.sign, tone ? { color: tone.fg } : undefined]}>
                {sign}
              </Text>
            </View>
            <Text
              style={[
                styles.codeText,
                !wrap && styles.codeTextSingle,
                line.kind === "context" && styles.dimText,
              ]}
              numberOfLines={wrap ? undefined : 1}
            >
              {line.runs?.length
                ? line.runs.map(([seg, idx], segIndex) => (
                    <Text
                      key={segIndex}
                      style={{
                        color: paintRun(
                          palette?.[idx],
                          scheme,
                          colors.content,
                        ),
                      }}
                    >
                      {seg}
                    </Text>
                  ))
                : line.text}
            </Text>
          </View>
        );
      })}
    </View>
  );

  if (wrap) return content;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      {content}
    </ScrollView>
  );
}

const useStyles = themedStyles((colors) => ({
  root: {
    flex: 1,
  },
  note: {
    paddingHorizontal: 20,
    paddingTop: 12,
    color: colors.muted,
    fontSize: 15,
  },
  scrollContent: {
    paddingHorizontal: 12,
    gap: 12,
  },
  segmentWrap: {
    flexDirection: "row",
    alignSelf: "center",
    backgroundColor: withAlpha(colors.content, 0.06),
    borderRadius: 10,
    padding: 3,
    gap: 4,
  },
  segmentBtn: {
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 8,
  },
  segmentBtnActive: {
    backgroundColor: colors.surfaceRaised,
  },
  segmentLabel: {
    fontSize: 13,
    fontWeight: "500",
    color: colors.muted,
  },
  segmentLabelActive: {
    color: colors.content,
    fontWeight: "600",
  },
  hunkCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.stroke,
    backgroundColor: colors.surface,
    overflow: "hidden",
  },
  hunkHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.stroke,
    backgroundColor: withAlpha(colors.content, 0.03),
  },
  hunkTitle: {
    flex: 1,
    fontFamily: MONO,
    fontSize: 11,
    color: colors.muted,
  },
  hunkActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  actionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.stroke,
    backgroundColor: withAlpha(colors.content, 0.04),
  },
  askPill: {
    borderColor: withAlpha(colors.accent, 0.35),
    backgroundColor: withAlpha(colors.accent, 0.1),
  },
  discardPill: {
    borderColor: withAlpha(colors.deletions, 0.35),
  },
  pressed: {
    opacity: 0.7,
  },
  disabledPill: {
    opacity: 0.4,
  },
  actionText: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.content,
  },
  discardText: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.deletions,
  },
  askText: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.accent,
  },
  codeWrap: {
    width: "100%",
  },
  codeNoWrap: {
    minWidth: "100%",
  },
  codeRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    minHeight: 20,
  },
  gutter: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 8,
    paddingRight: 6,
    gap: 4,
    minHeight: 20,
  },
  lineNum: {
    minWidth: 28,
    textAlign: "right",
    fontFamily: MONO,
    fontSize: 11,
    lineHeight: 20,
    color: colors.muted,
  },
  sign: {
    width: 10,
    textAlign: "center",
    fontFamily: MONO,
    fontSize: 12,
    lineHeight: 20,
    color: colors.muted,
  },
  codeText: {
    flex: 1,
    fontFamily: MONO,
    fontSize: 12,
    lineHeight: 20,
    color: colors.content,
    paddingRight: 10,
  },
  codeTextSingle: {
    flex: 0,
  },
  dimText: {
    opacity: 0.78,
  },
}));
