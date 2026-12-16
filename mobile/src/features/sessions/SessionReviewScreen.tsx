import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";

import { useProjectChanges } from "@/features/connection/useProjectChanges";
import { buildDiffHunks, diffSideLines } from "@/features/changes/diffHunks";
import {
  MONO,
  STATUS_LETTER,
  useDiffTheme,
} from "@/features/changes/diffTheme";
import { useSessionLayout } from "@/features/sessions/SessionScreen";
import type { ChangedFile } from "@/features/workspace/types";
import { useWorkspace } from "@/features/workspace/WorkspaceProvider";
import { showAlert } from "@/ui/alert";
import { themedStyles, useColors } from "@/ui/theme";

type ReviewComment = { file: string; text: string };

const formatComments = (comments: ReviewComment[]) =>
  `Review comments:\n${comments
    .map((comment) => `- ${comment.file}: ${comment.text}`)
    .join("\n")}`;

/**
 * Read-only review of a session's working copy: its changed files, each file's
 * unified diff inline, and comments gathered into one message for the session.
 * Nothing here stages, commits, or opens a terminal.
 */
export function SessionReviewScreen({
  projectId,
  sessionId,
  worktreePath,
}: {
  projectId: string;
  sessionId?: string;
  worktreePath?: string;
  harness?: string;
}) {
  const changes = useProjectChanges(projectId, true, worktreePath);
  const { sessions, sendMessage } = useWorkspace();
  const styles = useStyles();
  const colors = useColors();
  const diff = useDiffTheme();
  const { pageTop: top, bareBottom } = useSessionLayout();

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [sending, setSending] = useState(false);

  const files = changes.result?.files ?? [];
  const loading = !changes.result && !changes.error;
  const selected: ChangedFile | undefined =
    files.find((file) => file.relative === selectedPath) ?? files[0];
  const sessionTitle = sessionId
    ? sessions.find((session) => session.id === sessionId)?.title
    : undefined;

  // A purely staged file shows its staged diff; everything else its working diff.
  const purelyStaged = Boolean(selected?.staged && !selected?.unstaged);
  const sideData = useMemo(
    () => diffSideLines(selected, purelyStaged ? "staged" : "unstaged"),
    [selected, purelyStaged],
  );
  const hunks = useMemo(
    () => (selected ? buildDiffHunks(selected.relative, sideData.lines) : []),
    [selected, sideData.lines],
  );

  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);

  const addComment = () => {
    if (!selected || !draft.trim()) return;
    setComments((current) => [
      ...current,
      { file: selected.relative, text: draft.trim() },
    ]);
    setDraft("");
  };

  const sendComments = async () => {
    if (!sessionId || comments.length === 0 || sending) return;
    setSending(true);
    try {
      await sendMessage(sessionId, formatComments(comments));
      setComments([]);
    } catch (reason) {
      showAlert(
        "Couldn't send review comments",
        reason instanceof Error ? reason.message : String(reason),
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[
        styles.content,
        { paddingTop: top, paddingBottom: bareBottom },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.summary}>
        <Text accessibilityRole="header" style={styles.branch}>
          {changes.result?.branch || "Working tree"}
        </Text>
        {sessionTitle ? (
          <Text style={styles.session} numberOfLines={1} ellipsizeMode="tail">
            {sessionTitle}
          </Text>
        ) : null}
        {!loading && !changes.error ? (
          <Text style={styles.meta}>
            {`${files.length} ${files.length === 1 ? "changed file" : "changed files"} · +${additions} −${deletions}`}
          </Text>
        ) : null}
      </View>

      {loading ? (
        <View style={styles.state}>
          <ActivityIndicator />
          <Text style={styles.stateText}>Reading changes…</Text>
        </View>
      ) : changes.error ? (
        <View style={styles.state}>
          <Text accessibilityRole="alert" style={styles.error}>
            {changes.error}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry"
            onPress={changes.reload}
            style={styles.secondaryButton}
          >
            <Text style={styles.buttonText}>Retry</Text>
          </Pressable>
        </View>
      ) : files.length === 0 ? (
        <View style={styles.state}>
          <Text style={styles.emptyTitle}>No changes to review</Text>
          <Text style={styles.stateText}>This working copy is clean.</Text>
        </View>
      ) : (
        <>
          <Text accessibilityRole="header" style={styles.sectionTitle}>
            Files
          </Text>
          <View style={styles.fileList}>
            {files.map((file, index) => {
              const active = selected?.relative === file.relative;
              return (
                <Pressable
                  key={file.relative}
                  accessibilityRole="button"
                  accessibilityLabel={`${file.relative}, ${STATUS_LETTER[file.status]}, ${file.additions} additions, ${file.deletions} deletions`}
                  accessibilityState={{ selected: active }}
                  onPress={() => setSelectedPath(file.relative)}
                  style={[
                    styles.fileRow,
                    index > 0 && styles.rowDivider,
                    active && styles.fileRowActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.status,
                      { color: diff.status[file.status] },
                    ]}
                  >
                    {STATUS_LETTER[file.status]}
                  </Text>
                  <Text
                    style={styles.filePath}
                    numberOfLines={1}
                    ellipsizeMode="middle"
                  >
                    {file.relative}
                  </Text>
                  <Text style={styles.statAdd}>{`+${file.additions}`}</Text>
                  <Text style={styles.statDel}>{`−${file.deletions}`}</Text>
                </Pressable>
              );
            })}
          </View>

          {selected ? (
            <>
              <Text accessibilityRole="header" style={styles.sectionTitle}>
                {selected.relative}
              </Text>
              <View style={styles.diffCard}>
                {hunks.length === 0 ? (
                  <Text style={styles.stateText}>
                    No diff available for this file.
                  </Text>
                ) : (
                  hunks.map((hunk) => (
                    <View key={hunk.id}>
                      <View style={styles.hunkRow}>
                        <Text style={styles.hunkText}>{hunk.header}</Text>
                      </View>
                      {hunk.lines.map((line, index) => {
                        const sign =
                          line.kind === "add"
                            ? "+"
                            : line.kind === "del"
                              ? "−"
                              : " ";
                        const tone =
                          line.kind === "add"
                            ? diff.add
                            : line.kind === "del"
                              ? diff.del
                              : undefined;
                        return (
                          <View
                            key={`${hunk.id}:${index}`}
                            style={[
                              styles.diffRow,
                              tone && { backgroundColor: tone.row },
                            ]}
                          >
                            <Text style={styles.lineNumber}>
                              {line.oldNumber ?? ""}
                            </Text>
                            <Text style={styles.lineNumber}>
                              {line.newNumber ?? ""}
                            </Text>
                            <Text
                              style={[
                                styles.sign,
                                tone && { color: tone.fg },
                              ]}
                            >
                              {sign}
                            </Text>
                            <Text
                              style={[
                                styles.code,
                                line.kind === "context" && styles.context,
                              ]}
                            >
                              {line.text}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  ))
                )}
              </View>

              <Text accessibilityRole="header" style={styles.sectionTitle}>
                Review comments
              </Text>
              <View style={styles.commentCard}>
                <Text style={styles.commentTarget}>
                  {`Comment on ${selected.relative}`}
                </Text>
                <TextInput
                  accessibilityLabel="Review comment"
                  placeholder="Add a review comment"
                  placeholderTextColor={colors.faint}
                  value={draft}
                  onChangeText={setDraft}
                  multiline
                  style={styles.input}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Add comment"
                  disabled={!draft.trim()}
                  onPress={addComment}
                  style={[
                    styles.secondaryButton,
                    !draft.trim() && styles.buttonDisabled,
                  ]}
                >
                  <Text style={styles.buttonText}>Add comment</Text>
                </Pressable>

                {comments.length > 0 ? (
                  <View style={styles.commentList}>
                    {comments.map((comment, index) => (
                      <View
                        key={`${comment.file}:${index}`}
                        style={styles.commentRow}
                      >
                        <Text style={styles.commentFile}>
                          {comment.file}
                        </Text>
                        <Text style={styles.commentText}>{comment.text}</Text>
                      </View>
                    ))}
                  </View>
                ) : (
                  <Text style={styles.stateText}>No comments yet.</Text>
                )}

                {sessionId ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Send to session"
                    disabled={comments.length === 0 || sending}
                    onPress={() => void sendComments()}
                    style={[
                      styles.primaryButton,
                      (comments.length === 0 || sending) &&
                        styles.buttonDisabled,
                    ]}
                  >
                    <Text style={styles.primaryButtonText}>
                      {sending ? "Sending…" : "Send to session"}
                    </Text>
                  </Pressable>
                ) : (
                  <Text style={styles.stateText}>
                    Comments stay local until this review is opened from a
                    session.
                  </Text>
                )}
              </View>
            </>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

const useStyles = themedStyles((colors) => ({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    paddingHorizontal: 16,
    gap: 12,
  },
  summary: {
    gap: 4,
    paddingTop: 4,
  },
  branch: {
    color: colors.content,
    fontSize: 18,
    fontWeight: "700",
  },
  session: {
    color: colors.muted,
    fontSize: 14,
  },
  meta: {
    color: colors.muted,
    fontSize: 13,
  },
  sectionTitle: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    marginTop: 8,
  },
  state: {
    alignItems: "center",
    gap: 10,
    paddingVertical: 32,
  },
  stateText: {
    color: colors.muted,
    fontSize: 14,
  },
  emptyTitle: {
    color: colors.content,
    fontSize: 16,
    fontWeight: "600",
  },
  error: {
    color: colors.deletions,
    fontSize: 14,
    textAlign: "center",
  },
  fileList: {
    backgroundColor: colors.listCard,
    borderRadius: 12,
    overflow: "hidden",
  },
  fileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  fileRowActive: {
    backgroundColor: colors.selection,
  },
  rowDivider: {
    borderTopWidth: 1,
    borderTopColor: colors.listDivider,
  },
  status: {
    width: 16,
    fontSize: 13,
    fontWeight: "700",
    fontFamily: MONO,
  },
  filePath: {
    flex: 1,
    color: colors.content,
    fontSize: 14,
  },
  statAdd: {
    color: colors.additions,
    fontSize: 12,
    fontWeight: "600",
    fontFamily: MONO,
  },
  statDel: {
    color: colors.deletions,
    fontSize: 12,
    fontWeight: "600",
    fontFamily: MONO,
  },
  diffCard: {
    backgroundColor: colors.listCard,
    borderRadius: 12,
    paddingVertical: 6,
    overflow: "hidden",
  },
  hunkRow: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: colors.surface,
  },
  hunkText: {
    color: colors.muted,
    fontSize: 12,
    fontFamily: MONO,
  },
  diffRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  lineNumber: {
    width: 32,
    color: colors.faint,
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
    fontFamily: MONO,
  },
  sign: {
    width: 18,
    color: colors.muted,
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
    fontFamily: MONO,
  },
  code: {
    flex: 1,
    color: colors.content,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: MONO,
  },
  context: {
    color: colors.muted,
  },
  commentCard: {
    backgroundColor: colors.sheet,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.stroke,
    padding: 12,
    gap: 10,
  },
  commentTarget: {
    color: colors.muted,
    fontSize: 13,
  },
  input: {
    minHeight: 72,
    color: colors.content,
    backgroundColor: colors.fill,
    borderRadius: 8,
    padding: 10,
    fontSize: 15,
    textAlignVertical: "top",
  },
  commentList: {
    gap: 8,
  },
  commentRow: {
    backgroundColor: colors.surface,
    borderRadius: 8,
    padding: 10,
    gap: 2,
  },
  commentFile: {
    color: colors.muted,
    fontSize: 12,
    fontFamily: MONO,
  },
  commentText: {
    color: colors.content,
    fontSize: 14,
  },
  primaryButton: {
    alignItems: "center",
    backgroundColor: colors.accent,
    borderRadius: 10,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
  primaryButtonText: {
    color: colors.inverse,
    fontSize: 15,
    fontWeight: "600",
  },
  secondaryButton: {
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: colors.fill,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 14,
  },
  buttonText: {
    color: colors.content,
    fontSize: 14,
    fontWeight: "600",
  },
  buttonDisabled: {
    opacity: 0.5,
  },
}));
