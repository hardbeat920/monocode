import type {
  FilePaneTab,
  WorkspaceTab,
} from "../../workspace/model/layout";
import {
  formatPreviewErrorsPrompt,
  type PreviewErrorEntry,
} from "./errorCapture";

export const MAX_AUTO_QA_RETRIES = 2;
export const AUTO_QA_CHECK_TIMEOUT_MS = 8500;

export type AutoQaRequest = {
  requestId: string;
  previewId: string;
  sessionId: string;
  attempt: number;
  maxRetries: number;
};

export type AutoQaResult = {
  requestId: string;
  previewId: string;
  url: string;
  status: "clean" | "issues" | "cancelled" | "error";
  errors: PreviewErrorEntry[];
  errorMessage?: string;
};

export type AutoQaRunStatus = {
  active: boolean;
  previewId: string;
  sessionId: string;
  phase: "checking" | "fixing" | "clean" | "exhausted" | "stopped";
  attempt: number;
  maxRetries: number;
  lastErrorCount?: number;
  message?: string;
};

export type MatchedAutoQaPreview = {
  previewId: string;
  url: string;
  title?: string;
  tabId: string;
  paneId: string;
  fileId: string;
};

export type AutoQaDecision =
  | { action: "done_clean" }
  | { action: "fix"; nextAttempt: number }
  | { action: "done_exhausted" }
  | { action: "stop" };

export function normalizeWorkspacePath(path?: string): string {
  if (!path) return "";
  const slashNormalized = path.trim().replace(/\\/g, "/");
  if (slashNormalized === "/") return "/";
  const trimmed = slashNormalized.replace(/\/+$/, "");
  return /^[a-zA-Z]:\//.test(trimmed) || /^\/\//.test(trimmed)
    ? trimmed.toLowerCase()
    : trimmed;
}

function previewMatchesSessionWorktree(
  previewWorktreeCwd: string | undefined,
  sessionWorkCwd: string | undefined,
): boolean {
  if (!previewWorktreeCwd || !sessionWorkCwd || sessionWorkCwd.trim() === "~") {
    return true;
  }
  return (
    normalizeWorkspacePath(previewWorktreeCwd) ===
    normalizeWorkspacePath(sessionWorkCwd)
  );
}

export function findMatchingAutoQaPreview(
  tabs: readonly WorkspaceTab[],
  activeTabId: string,
  sessionWorkCwd?: string,
): MatchedAutoQaPreview | null {
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const orderedTabs = activeTab
    ? [activeTab, ...tabs.filter((tab) => tab.id !== activeTabId)]
    : [...tabs];

  for (const tab of orderedTabs) {
    const activeFiles: Array<{ paneId: string; file: FilePaneTab }> = [];
    const inactiveFiles: Array<{ paneId: string; file: FilePaneTab }> = [];
    for (const pane of tab.editorPanes) {
      for (const file of pane.files) {
        if (file.id === pane.activeFileId) {
          activeFiles.push({ paneId: pane.id, file });
        } else {
          inactiveFiles.push({ paneId: pane.id, file });
        }
      }
    }
    for (const { paneId, file } of [...activeFiles, ...inactiveFiles]) {
      const preview = file.appPreview;
      if (!preview?.autoQa) continue;
      if (!previewMatchesSessionWorktree(preview.worktreeCwd, sessionWorkCwd)) {
        continue;
      }
      return {
        previewId: preview.id,
        url: preview.url,
        title: preview.title,
        tabId: tab.id,
        paneId,
        fileId: file.id,
      };
    }
  }
  return null;
}

export function shouldTriggerAutoQaTurn(input: {
  status: "completed" | "failed" | "cancelled";
  editedFiles: boolean;
  isHabit: boolean;
  isChildWorker: boolean;
}): boolean {
  return (
    input.status === "completed" &&
    input.editedFiles &&
    !input.isHabit &&
    !input.isChildWorker
  );
}

export function nextAutoQaDecision(input: {
  checkStatus: AutoQaResult["status"];
  errorCount: number;
  attempt: number;
  maxRetries?: number;
}): AutoQaDecision {
  const maxRetries = input.maxRetries ?? MAX_AUTO_QA_RETRIES;
  if (input.checkStatus === "cancelled" || input.checkStatus === "error") {
    return { action: "stop" };
  }
  if (input.checkStatus === "clean" || input.errorCount === 0) {
    return { action: "done_clean" };
  }
  if (input.attempt < maxRetries) {
    return { action: "fix", nextAttempt: input.attempt + 1 };
  }
  return { action: "done_exhausted" };
}

export function buildAutoQaFixPrompt(
  url: string,
  errors: readonly PreviewErrorEntry[],
  attempt: number,
  maxRetries: number = MAX_AUTO_QA_RETRIES,
): string {
  const noun = errors.length === 1 ? "error" : "errors";
  return `[Auto-QA ${attempt}/${maxRetries}] Reloaded ${url} after your edit and caught ${errors.length} ${noun}:\n\n${formatPreviewErrorsPrompt(url, errors)}`;
}

type PendingCheck = {
  previewId: string;
  sessionId: string;
  resolve: (result: AutoQaResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingChecks = new Map<string, PendingCheck>();
const requestSubscribers = new Map<
  string,
  Set<(request: AutoQaRequest) => void>
>();
const statusByPreview = new Map<string, AutoQaRunStatus | null>();
const statusSubscribers = new Map<
  string,
  Set<(status: AutoQaRunStatus | null) => void>
>();
const sessionAbortSubscribers = new Map<string, Set<() => void>>();

export function subscribeAutoQaRequests(
  previewId: string,
  listener: (request: AutoQaRequest) => void,
): () => void {
  let set = requestSubscribers.get(previewId);
  if (!set) {
    set = new Set();
    requestSubscribers.set(previewId, set);
  }
  set.add(listener);
  return () => {
    const current = requestSubscribers.get(previewId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      requestSubscribers.delete(previewId);
    }
  };
}

export function completeAutoQaRequest(result: AutoQaResult): boolean {
  const pending = pendingChecks.get(result.requestId);
  if (!pending) return false;
  clearTimeout(pending.timer);
  pendingChecks.delete(result.requestId);
  pending.resolve(result);
  return true;
}

export function abortAutoQaChecksForPreview(
  previewId: string,
  errorMessage = "Preview Auto-QA check cancelled.",
): void {
  for (const [requestId, pending] of Array.from(pendingChecks.entries())) {
    if (pending.previewId !== previewId) continue;
    clearTimeout(pending.timer);
    pendingChecks.delete(requestId);
    pending.resolve({
      requestId,
      previewId,
      url: "",
      status: "cancelled",
      errors: [],
      errorMessage,
    });
  }
}

export function abortAutoQaChecksForSession(
  sessionId: string,
  errorMessage = "Session Auto-QA check cancelled.",
): void {
  for (const [requestId, pending] of Array.from(pendingChecks.entries())) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingChecks.delete(requestId);
    pending.resolve({
      requestId,
      previewId: pending.previewId,
      url: "",
      status: "cancelled",
      errors: [],
      errorMessage,
    });
  }
}

export function requestAutoQaCheck(
  request: AutoQaRequest,
  options?: { timeoutMs?: number },
): Promise<AutoQaResult> {
  const listeners = requestSubscribers.get(request.previewId);
  if (!listeners || listeners.size === 0) {
    return Promise.resolve({
      requestId: request.requestId,
      previewId: request.previewId,
      url: "",
      status: "cancelled",
      errors: [],
      errorMessage: "Preview pane is not mounted.",
    });
  }

  const timeoutMs = options?.timeoutMs ?? AUTO_QA_CHECK_TIMEOUT_MS;
  return new Promise<AutoQaResult>((resolve) => {
    const timer = setTimeout(() => {
      const pending = pendingChecks.get(request.requestId);
      if (!pending) return;
      pendingChecks.delete(request.requestId);
      resolve({
        requestId: request.requestId,
        previewId: request.previewId,
        url: "",
        status: "error",
        errors: [],
        errorMessage: "Timed out waiting for preview Auto-QA check.",
      });
    }, timeoutMs);

    pendingChecks.set(request.requestId, {
      previewId: request.previewId,
      sessionId: request.sessionId,
      resolve,
      timer,
    });

    for (const listener of Array.from(listeners)) {
      listener(request);
    }
  });
}

export function getAutoQaRunStatus(previewId: string): AutoQaRunStatus | null {
  return statusByPreview.get(previewId) ?? null;
}

export function publishAutoQaRunStatus(
  previewId: string,
  status: AutoQaRunStatus | null,
): void {
  if (status) {
    statusByPreview.set(previewId, status);
  } else {
    statusByPreview.delete(previewId);
  }
  const listeners = statusSubscribers.get(previewId);
  if (!listeners) return;
  for (const listener of Array.from(listeners)) {
    listener(status);
  }
}

export function subscribeAutoQaRunStatus(
  previewId: string,
  listener: (status: AutoQaRunStatus | null) => void,
): () => void {
  let set = statusSubscribers.get(previewId);
  if (!set) {
    set = new Set();
    statusSubscribers.set(previewId, set);
  }
  set.add(listener);
  return () => {
    const current = statusSubscribers.get(previewId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      statusSubscribers.delete(previewId);
    }
  };
}

export function subscribeAutoQaSessionAbort(
  sessionId: string,
  listener: () => void,
): () => void {
  let set = sessionAbortSubscribers.get(sessionId);
  if (!set) {
    set = new Set();
    sessionAbortSubscribers.set(sessionId, set);
  }
  set.add(listener);
  return () => {
    const current = sessionAbortSubscribers.get(sessionId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      sessionAbortSubscribers.delete(sessionId);
    }
  };
}

export function requestAbortAutoQaSession(sessionId: string): void {
  abortAutoQaChecksForSession(sessionId, "Auto-QA stopped by user.");
  const listeners = sessionAbortSubscribers.get(sessionId);
  if (!listeners) return;
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

export function resetAutoQaCoordinatorForTests(): void {
  for (const pending of pendingChecks.values()) {
    clearTimeout(pending.timer);
  }
  pendingChecks.clear();
  requestSubscribers.clear();
  statusByPreview.clear();
  statusSubscribers.clear();
  sessionAbortSubscribers.clear();
}
