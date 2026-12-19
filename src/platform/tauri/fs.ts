import { invoke as invokeLocal } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { joinPath, slash } from "../../shared/lib/paths";
import { REMOTE_PATH_PREFIX } from "../../shared/lib/remotePaths";
import type { InterjectionMeta } from "../../features/sessions/model/session";
import * as daemonFs from "../daemon/fs";
import { isDaemonTransportActive } from "../daemon/transport";

export { REMOTE_PATH_PREFIX } from "../../shared/lib/remotePaths";

type RemoteCommandRunner = (
  command: string,
  args: Record<string, unknown>,
) => Promise<unknown>;
let remoteRunner: RemoteCommandRunner | undefined;

/** Set once by the connections feature, which knows the connected machines. */
export function setRemoteCommandRunner(runner: RemoteCommandRunner) {
  remoteRunner = runner;
}

const isRemotePath = (value: unknown): boolean =>
  typeof value === "string"
    ? value.startsWith(REMOTE_PATH_PREFIX)
    : Array.isArray(value) && value.some(isRemotePath);
const PATH_ARGS = ["path", "cwd", "parent", "from", "destParent", "paths"];

/** Runs a command on the machine that owns its paths, so the same file and
 * Git UI works for a local project and one on a connected machine. */
export function invokeWorkspace<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const options = args?.options;
  const remoteOptions =
    options && typeof options === "object" && !Array.isArray(options)
      ? isRemotePath((options as Record<string, unknown>).cwd)
      : false;
  if (args && (PATH_ARGS.some((key) => isRemotePath(args[key])) || remoteOptions)) {
    if (!remoteRunner)
      return Promise.reject(
        new Error("Connect this project’s machine to open its files."),
      );
    return remoteRunner(command, args) as Promise<T>;
  }
  return invokeLocal<T>(command, args);
}

const invoke = invokeWorkspace;

export type OmpInterjectionAnchor = InterjectionMeta & {
  id: string;
  afterAssistantText: string;
  /** One-based occurrence among assistant messages with exactly this text. */
  afterOccurrence: number;
  /** Direct-concat live representation, with its own exact-text occurrence. */
  afterAssistantTextConcat?: string;
  afterConcatOccurrence?: number;
  text: string;
  /** Full text of a directly following text-only answer, if present. */
  followingAssistantText?: string | null;
  followingAssistantTextConcat?: string | null;
};

export function ompSessionInterjections(
  providerSessionId: string,
): Promise<OmpInterjectionAnchor[]> {
  return invoke<OmpInterjectionAnchor[]>("omp_session_interjections", {
    providerSessionId,
  });
}

/** One active-path assistant message in source order. Its newline and concat
 * representations are alternative forms of the same message, not two messages.
 */
export interface OmpAssistantText {
  text: string;
  concat: string;
}

export function ompActiveAssistantTexts(providerSessionId: string): Promise<OmpAssistantText[]> {
  return invoke<OmpAssistantText[]>("omp_active_assistant_texts", { providerSessionId });
}

export function claudeShellCommands(
  providerSessionId: string,
  providerAccountId: string | undefined,
  toolIds: string[],
): Promise<Record<string, string>> {
  return invoke<Record<string, string>>("claude_shell_commands", {
    providerSessionId,
    providerAccountId,
    toolIds,
  });
}

export type FsEntry = {
  name: string;
  path: string;
  isDir: boolean;
  ignored: boolean;
};

export type ProjectLocation = {
  path: string;
  identity: string;
};

export function resolveProjectLocation(
  path: string,
  identity?: string,
): Promise<ProjectLocation | null> {
  return invoke<ProjectLocation | null>("resolve_project_location", {
    path,
    identity: identity ?? null,
  });
}

export type ExternalEditor = {
  id: string;
  name: string;
};

export function listExternalEditors(): Promise<ExternalEditor[]> {
  return invoke<ExternalEditor[]>("list_external_editors");
}

export function openInExternalEditor(
  editorId: string,
  cwd: string,
): Promise<void> {
  return invoke<void>("open_in_external_editor", { editorId, cwd });
}

export type ProjectFile = {
  name: string;
  path: string;
  relative: string;
  isDir?: boolean;
};

export function listDir(path: string): Promise<FsEntry[]> {
  if (isDaemonTransportActive()) return daemonFs.listDir(path);
  return invoke<FsEntry[]>("list_dir", { path });
}

export type DiscoveredSkill = {
  name: string;
  description: string;
  path: string;
  scope: "project" | "user" | "builtin";
  source:
    | "agents"
    | "claude"
    | "cursor"
    | "codex"
    | "opencode"
    | "pi"
    | "omp"
    | "fx"
    | "grok"
    | "hermes"
    | "antigravity"
    | "devin"
    | "monocode";
};

export function listSkills(
  cwd: string,
  disabledPaths?: readonly string[] | null,
): Promise<DiscoveredSkill[]> {
  return invoke<DiscoveredSkill[]>("list_skills", {
    cwd,
    disabledPaths: disabledPaths ?? null,
  });
}

export function listProjectFiles(cwd: string): Promise<ProjectFile[]> {
  return invoke<ProjectFile[]>("list_project_files", { cwd });
}

export type GitDiffStats = {
  files: number;
  additions: number;
  deletions: number;
};

export function gitDiffStats(cwd: string): Promise<GitDiffStats> {
  return readGit<GitDiffStats>("git_diff_stats", cwd);
}

export type GitChangedFile = {
  path: string;
  relative: string;
  status: "modified" | "added" | "deleted" | "untracked" | string;
  additions: number;
  deletions: number;
  staged: boolean;
  unstaged: boolean;
};

export type GitDiffIndex = {
  branch: string | null;
  head: string | null;
  files: GitChangedFile[];
  additions: number;
  deletions: number;
  remote: string | null;
  upstream: string | null;
  defaultBranch: string | null;
  ahead: number;
  behind: number;
  aheadOfDefault: number;
  headPushed: boolean;
};

const pendingGitReads = new Map<string, Promise<unknown>>();
let gitMutationSeq = 0;
let globalGitReadEpoch = 0;
const scopedGitReadEpochs = new Map<string, number>();

function normalizeGitScope(cwd?: string): string | undefined {
  if (!cwd) return undefined;
  const normalized = slash(cwd).replace(/\/+$/, "");
  return normalized || "/";
}

function foldGitScope(path: string): string {
  return /^[A-Za-z]:(?:\/|$)/.test(path) ? path.toLowerCase() : path;
}

export function gitScopeMatches(
  changedCwd: string | undefined,
  targetCwd: string | undefined,
): boolean {
  if (!changedCwd || !targetCwd) return true;
  const a = normalizeGitScope(changedCwd);
  const b = normalizeGitScope(targetCwd);
  if (!a || !b) return true;
  const fa = foldGitScope(a);
  const fb = foldGitScope(b);
  if (fa === fb || fa === "/" || fb === "/") return true;
  return fa.startsWith(`${fb}/`) || fb.startsWith(`${fa}/`);
}

function gitReadEpochFor(cwd: string): number {
  let latest = globalGitReadEpoch;
  for (const [scope, seq] of scopedGitReadEpochs) {
    if (seq > latest && gitScopeMatches(scope, cwd)) {
      latest = seq;
    }
  }
  return latest;
}

/** Share concurrent reads, and never resolve with a pre-mutation snapshot. */
function readGit<T>(command: string, cwd: string): Promise<T> {
  const key = `${command}\0${cwd}`;
  const pending = pendingGitReads.get(key);
  if (pending) return pending as Promise<T>;
  const epoch = gitReadEpochFor(cwd);
  const request = invoke<T>(command, { cwd })
    .then(
      (result) =>
        epoch === gitReadEpochFor(cwd) ? result : readGit<T>(command, cwd),
      (error) => {
        if (epoch !== gitReadEpochFor(cwd)) return readGit<T>(command, cwd);
        throw error;
      },
    )
    .finally(() => {
      if (pendingGitReads.get(key) === request) pendingGitReads.delete(key);
    });
  pendingGitReads.set(key, request);
  return request;
}

export function gitDiffIndex(cwd: string): Promise<GitDiffIndex> {
  return readGit<GitDiffIndex>("git_diff_index", cwd);
}

/** File list and counts only, for diff content views that do not need sync data. */
export function gitDiffFiles(cwd: string): Promise<GitDiffIndex> {
  return readGit<GitDiffIndex>("git_diff_files", cwd);
}

export type GitFileDiff = {
  path: string;
  relative: string;
  status: string;
  original: string;
  current: string;
  binary: boolean;
  tooLarge: boolean;
};

export type GitFileDiffKind = "staged" | "unstaged";

export function gitFileDiff(
  cwd: string,
  relative: string,
  kind: GitFileDiffKind = "unstaged",
): Promise<GitFileDiff> {
  return invoke<GitFileDiff>("git_file_diff", {
    cwd,
    relative,
    staged: kind === "staged",
  });
}

export type GitHistoryRef = {
  name: string;
  kind: "local" | "remote" | "tag" | string;
};

export type GitHistoryCommit = {
  sha: string;
  shortSha: string;
  parents: string[];
  author: string;
  timestamp: number;
  subject: string;
  refs: GitHistoryRef[];
  head: boolean;
};

export type GitHistory = {
  head: string | null;
  commits: GitHistoryCommit[];
};

export function gitHistory(cwd: string, limit = 200): Promise<GitHistory> {
  return invoke<GitHistory>("git_history", { cwd, limit });
}

export function gitCommitFiles(
  cwd: string,
  sha: string,
): Promise<GitChangedFile[]> {
  return invoke<GitChangedFile[]>("git_commit_files", { cwd, sha });
}

export function gitCommitFileDiff(
  cwd: string,
  sha: string,
  relative: string,
): Promise<GitFileDiff> {
  return invoke<GitFileDiff>("git_commit_file_diff", { cwd, sha, relative });
}

export function gitStageContents(
  cwd: string,
  relative: string,
  contents: string,
): Promise<void> {
  return invoke<void>("git_stage_contents", { cwd, relative, contents });
}

export function gitStageFile(cwd: string, relative: string): Promise<void> {
  return invoke<void>("git_stage_file", { cwd, relative });
}

export function gitUnstageFile(cwd: string, relative: string): Promise<void> {
  return invoke<void>("git_unstage_file", { cwd, relative });
}

export function gitDiscardFile(cwd: string, relative: string): Promise<void> {
  return invoke<void>("git_discard_file", { cwd, relative });
}

export function gitWriteWorktreeFile(
  cwd: string,
  relative: string,
  contents: string,
): Promise<void> {
  return invoke<void>("git_write_worktree_file", { cwd, relative, contents });
}

export function gitDiscardAll(cwd: string): Promise<void> {
  return invoke<void>("git_discard_all", { cwd });
}

export function gitStageAll(cwd: string): Promise<void> {
  return invoke<void>("git_stage_all", { cwd });
}

export function gitUnstageAll(cwd: string): Promise<void> {
  return invoke<void>("git_unstage_all", { cwd });
}

export type GitFileLocation = { root: string; relative: string };

/** Each path's repository root and repo-relative path, or null outside git. */
export function gitLocateFiles(
  paths: string[],
): Promise<(GitFileLocation | null)[]> {
  return invoke<(GitFileLocation | null)[]>("git_locate_files", { paths });
}

/** Commit the index, or only `paths` (staging them first) when given. */
export function gitCommit(
  cwd: string,
  message: string,
  amend = false,
  paths?: string[],
): Promise<void> {
  return invoke<void>("git_commit", {
    cwd, message, amend, ...(paths === undefined ? {} : { paths }),
  });
}

export function gitHeadMessage(cwd: string): Promise<string> {
  return invoke<string>("git_head_message", { cwd });
}

export type GitStagedContext = {
  branch: string | null;
  summary: string;
  patch: string;
};

export function gitStagedContext(cwd: string, paths?: readonly string[]): Promise<GitStagedContext> {
  return invoke<GitStagedContext>("git_staged_context", {
    cwd, ...(paths === undefined ? {} : { paths }),
  });
}

export function gitPush(cwd: string): Promise<void> {
  return invoke<void>("git_push", { cwd });
}

export function gitPull(cwd: string): Promise<void> {
  return invoke<void>("git_pull", { cwd });
}

export function gitSync(cwd: string): Promise<void> {
  return invoke<void>("git_sync", { cwd });
}

export type GitRangeContext = {
  base: string;
  head: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
};

export function gitRangeContext(cwd: string): Promise<GitRangeContext> {
  return invoke<GitRangeContext>("git_range_context", { cwd });
}

export type GitPr = {
  number: number;
  title: string;
  url: string;
  state: string;
};

export function gitPrStatus(cwd: string): Promise<GitPr | null> {
  return invoke<GitPr | null>("git_pr_status", { cwd });
}

export function gitPrCreate(
  cwd: string,
  title: string,
  body: string,
  base: string,
  head: string,
): Promise<string> {
  return invoke<string>("git_pr_create", { cwd, title, body, base, head });
}

export type GitBranchInfo = {
  name: string;
  current: boolean;
  remote: string | null;
};

export type GitBranches = {
  current: string | null;
  detached: boolean;
  branches: GitBranchInfo[];
};

export function gitBranches(cwd: string): Promise<GitBranches> {
  return invoke<GitBranches>("git_branches", { cwd });
}

export function gitCheckout(
  cwd: string,
  name: string,
  remote?: string | null,
): Promise<string> {
  return invoke<string>("git_checkout", { cwd, name, remote: remote ?? null });
}

export function gitCreateBranch(cwd: string, name: string): Promise<string> {
  return invoke<string>("git_create_branch", { cwd, name });
}

export function gitStash(cwd: string, message?: string): Promise<void> {
  return invoke<void>("git_stash", { cwd, message: message ?? null });
}

/** Git refused a checkout because the working tree would be overwritten. */
export function isCheckoutBlockedByChanges(message: string): boolean {
  const text = message.toLowerCase();
  return (
    text.includes("would be overwritten") ||
    text.includes("commit your changes or stash") ||
    text.includes("please move or remove them before")
  );
}

const GIT_CHANGED = "monocode-git-changed";

export type GitChangedDetail = { cwd?: string };

/** Tell git UIs (diff pane, branch picker) to reload after a local git mutation. */
export function notifyGitChanged({
  invalidatePending = true,
  cwd,
}: { invalidatePending?: boolean; cwd?: string } = {}) {
  const scope = normalizeGitScope(cwd);
  // Publishing an already-read index is not a mutation. All actual mutations
  // invalidate both new readers and original callers still awaiting old data.
  if (invalidatePending) {
    gitMutationSeq += 1;
    if (scope) {
      scopedGitReadEpochs.set(scope, gitMutationSeq);
      if (scopedGitReadEpochs.size > 200) {
        const oldest = scopedGitReadEpochs.keys().next().value;
        if (oldest !== undefined) scopedGitReadEpochs.delete(oldest);
      }
      for (const key of [...pendingGitReads.keys()]) {
        const sepIndex = key.indexOf("\0");
        const keyCwd = sepIndex >= 0 ? key.slice(sepIndex + 1) : "";
        if (gitScopeMatches(scope, keyCwd)) pendingGitReads.delete(key);
      }
    } else {
      globalGitReadEpoch = gitMutationSeq;
      scopedGitReadEpochs.clear();
      pendingGitReads.clear();
    }
  }
  const detail: GitChangedDetail = scope ? { cwd: scope } : {};
  const event =
    typeof CustomEvent === "function"
      ? new CustomEvent<GitChangedDetail>(GIT_CHANGED, { detail })
      : Object.assign(new Event(GIT_CHANGED), { detail });
  window.dispatchEvent(event);
}

export function subscribeGitChanged(
  listener: (detail: GitChangedDetail) => void,
  cwd?: string,
): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<GitChangedDetail | undefined>).detail ?? {};
    if (cwd && !gitScopeMatches(detail.cwd, cwd)) return;
    listener(detail);
  };
  window.addEventListener(GIT_CHANGED, handler);
  return () => window.removeEventListener(GIT_CHANGED, handler);
}

export function createPath(
  parent: string,
  name: string,
  isDir: boolean,
): Promise<string> {
  if (isDaemonTransportActive()) return daemonFs.createPath(parent, name, isDir);
  return invoke<string>("create_path", { parent, name, isDir }).then(slash);
}

export function renamePath(path: string, name: string): Promise<string> {
  if (isDaemonTransportActive()) return daemonFs.renamePath(path, name);
  return invoke<string>("rename_path", { path, name }).then(slash);
}

export function deletePath(path: string): Promise<void> {
  if (isDaemonTransportActive()) return daemonFs.deletePath(path);
  return invoke<void>("delete_path", { path });
}

export function copyPath(from: string, destParent: string): Promise<string> {
  return invoke<string>("copy_path", { from, destParent }).then(slash);
}

export function movePath(from: string, destParent: string): Promise<string> {
  return invoke<string>("move_path", { from, destParent }).then(slash);
}

/**
 * Paths for files copied in a file manager, on macOS, Linux and Windows.
 * Rejects when the clipboard cannot be read; an empty list means it holds no
 * files.
 */
export function clipboardFilePaths(): Promise<string[]> {
  return invoke<string[]>("clipboard_file_paths").then((paths) =>
    paths.map(slash),
  );
}

/** Put the original file on the macOS clipboard, preserving its name and type. */
export function copyFileToClipboard(path: string): Promise<void> {
  return invoke<void>("copy_file_to_clipboard", { path });
}

export function revealPath(path: string): Promise<void> {
  return invoke<void>("reveal_path", { path });
}

export function openPathWithDefaultApp(path: string): Promise<void> {
  return invoke<void>("open_path_with_default_app", { path });
}

export function homeDir(): Promise<string> {
  return invoke<string>("home_dir");
}

/**
 * Folders chosen from the system picker. Multi-select is on, so several
 * projects can be opened in one pass; the dialog still returns a bare string
 * when only one was taken.
 */
export async function pickFolders(title = "Open projects"): Promise<string[]> {
  const selected = await open({
    directory: true,
    multiple: true,
    title,
  });
  if (Array.isArray(selected)) {
    return selected.filter((path) => !!path).map(slash);
  }
  return typeof selected === "string" && selected ? [slash(selected)] : [];
}

/** Single-folder system picker (e.g. relinking a moved project folder). */
export async function pickFolder(
  title = "Choose project folder",
): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    title,
  });
  if (Array.isArray(selected)) {
    const first = selected.find((path) => !!path);
    return first ? slash(first) : null;
  }
  return typeof selected === "string" && selected ? slash(selected) : null;
}

export async function pickFiles(title = "Attach files"): Promise<string[] | null> {
  const selected = await open({
    multiple: true,
    directory: false,
    title,
  });
  if (Array.isArray(selected)) {
    const paths = selected
      .filter((path): path is string => Boolean(path))
      .map(slash);
    return paths.length > 0 ? paths : null;
  }
  if (typeof selected === "string" && selected) return [slash(selected)];
  return null;
}

export function cloneRepo(url: string, parent: string): Promise<string> {
  return invoke<string>("clone_repo", { url, parent }).then(slash);
}

export function readFilePreview(
  path: string,
  maxLines = 6,
  startLine?: number,
): Promise<string[]> {
  return invoke<string[]>("read_file_preview", {
    path,
    maxLines,
    startLine,
  });
}

export type FileMtime = {
  path: string;
  mtimeMs: number | null;
};

export function statFiles(paths: string[]): Promise<FileMtime[]> {
  if (paths.length === 0) return Promise.resolve([]);
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    const machine = path.startsWith(REMOTE_PATH_PREFIX)
      ? path.slice(REMOTE_PATH_PREFIX.length).split("/", 1)[0]
      : "";
    const group = groups.get(machine) ?? [];
    group.push(path);
    groups.set(machine, group);
  }
  return Promise.all(
    [...groups.values()].map((group) => invoke<FileMtime[]>("stat_files", { paths: group })),
  ).then((results) => {
    const byPath = new Map(results.flat().map((entry) => [entry.path, entry]));
    return paths.map((path) => byPath.get(path) ?? { path, mtimeMs: null });
  });
}

export function readTextFile(path: string): Promise<string> {
  if (isDaemonTransportActive()) return daemonFs.readTextFile(path);
  return invoke<string>("read_text_file", { path });
}

/** Raw bytes for media previews. Arrives as an ArrayBuffer, not base64. */
export async function readBinaryFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
  if (isDaemonTransportActive()) return daemonFs.readBinaryFile(path);
  const buffer = await invoke<ArrayBuffer | string>("read_binary_file", {
    path,
  });
  // A connected machine sends the bytes as base64 inside its JSON reply.
  return typeof buffer === "string"
    ? Uint8Array.from(atob(buffer), (char) => char.charCodeAt(0))
    : new Uint8Array(buffer);
}

/**
 * Bytes of an image a project's Markdown document shows. `path` is relative to
 * `root`, and the file is read only if it resolves inside `root`, symlinks
 * included. A connected machine already keeps every read inside its projects.
 */
export function readProjectImage(
  root: string,
  path: string,
): Promise<Uint8Array<ArrayBuffer>> {
  if (root.startsWith(REMOTE_PATH_PREFIX))
    return readBinaryFile(joinPath(root, path));
  return invokeLocal<ArrayBuffer>("read_project_image", { root, path }).then(
    (buffer) => new Uint8Array(buffer),
  );
}

export type GeneratedImageAsset = {
  path: string;
  mimeType: string;
  size: number;
};

export function saveGeneratedImage(input: {
  data: string;
  name: string;
}): Promise<GeneratedImageAsset> {
  return invoke<GeneratedImageAsset>("save_generated_image", input);
}

export function deleteGeneratedImages(paths: string[]): Promise<void> {
  return invoke<void>("delete_generated_images", { paths });
}

export type RaceCandidateFile = {
  relative: string;
  status: "added" | "deleted" | "modified" | string;
  additions: number;
  deletions: number;
  binary: boolean;
};

export type RaceCandidateSummary = {
  baseSha: string;
  files: RaceCandidateFile[];
  totalAdditions: number;
  totalDeletions: number;
};

export type RaceMergeOverride = {
  relative: string;
  worktreeCwd: string;
  label: string;
};

export type RaceApplyMode = "working_tree" | "stage" | "commit";

export type RaceMergeInput = {
  raceId: string;
  baseCwd: string;
  baseSha: string;
  winnerWorktreeCwd: string;
  winnerLabel: string;
  overrides: RaceMergeOverride[];
  mode: RaceApplyMode;
  commitMessage?: string;
};

export type RaceMergeConflict = {
  relative: string;
  kind: "content" | "delete_modify" | "binary" | string;
  sourceLabel: string;
  conflictCount: number;
  oursPreview: string;
  basePreview: string;
  theirsPreview: string;
};

export type RaceMergePreview = {
  cleanFiles: string[];
  conflictedFiles: RaceMergeConflict[];
  unchangedCount: number;
};

export type RaceMergeApplyResult = {
  appliedFiles: string[];
  conflictedFiles: RaceMergeConflict[];
  unchangedCount: number;
  rollbackRef: string;
  stagedOrCommitted: boolean;
};

export type RaceCheckResult = {
  exitCode: number;
  passed: boolean;
  durationMs: number;
  output: string;
  timedOut: boolean;
};

export function gitRaceCandidateSummary(
  baseCwd: string,
  worktreeCwd: string,
  baseSha: string,
): Promise<RaceCandidateSummary> {
  return invoke<RaceCandidateSummary>("git_race_candidate_summary", {
    baseCwd,
    worktreeCwd,
    baseSha,
  });
}

export function gitRaceCandidateFileDiff(
  worktreeCwd: string,
  baseSha: string,
  relative: string,
): Promise<GitFileDiff> {
  return invoke<GitFileDiff>("git_race_candidate_file_diff", {
    worktreeCwd,
    baseSha,
    relative,
  });
}

export function gitRacePreviewMerge(
  input: RaceMergeInput,
): Promise<RaceMergePreview> {
  return invoke<RaceMergePreview>("git_race_preview_merge", { input });
}

export async function gitRaceApplyMerge(
  input: RaceMergeInput,
): Promise<RaceMergeApplyResult> {
  const result = await invoke<RaceMergeApplyResult>("git_race_apply_merge", {
    input,
  });
  notifyGitChanged({ cwd: input.baseCwd });
  return result;
}

export async function gitRaceRollback(
  baseCwd: string,
  raceId: string,
): Promise<void> {
  await invoke<void>("git_race_rollback", { baseCwd, raceId });
  notifyGitChanged({ cwd: baseCwd });
}

export function gitRaceForgetRollback(
  baseCwd: string,
  raceId: string,
): Promise<void> {
  return invoke<void>("git_race_forget_rollback", { baseCwd, raceId });
}

export function gitRaceRunCheck(
  cwd: string,
  command: string,
): Promise<RaceCheckResult> {
  return invoke<RaceCheckResult>("git_race_run_check", { cwd, command });
}

export function writeTextFile(path: string, content: string): Promise<void> {
  if (isDaemonTransportActive()) return daemonFs.writeTextFile(path, content);
  return invoke<void>("write_text_file", { path, content });
}

/** Last path segment, or `/` for the filesystem root. */
export function basename(path: string): string {
  const trimmed = slash(path).replace(/\/+$/, "") || "/";
  if (/^[A-Za-z]:$/.test(trimmed)) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}
