import { afterEach, describe, expect, it, vi } from "vitest";
import {
  newAppPreviewTab,
  newEditorWorkspaceTab,
} from "../../workspace/model/layout";
import { appendPreviewError } from "./errorCapture";
import {
  buildAutoQaFixPrompt,
  completeAutoQaRequest,
  findMatchingAutoQaPreview,
  MAX_AUTO_QA_RETRIES,
  nextAutoQaDecision,
  normalizeWorkspacePath,
  publishAutoQaRunStatus,
  requestAbortAutoQaSession,
  requestAutoQaCheck,
  resetAutoQaCoordinatorForTests,
  shouldTriggerAutoQaTurn,
  subscribeAutoQaRequests,
  subscribeAutoQaRunStatus,
  subscribeAutoQaSessionAbort,
} from "./autoQa";

afterEach(() => {
  resetAutoQaCoordinatorForTests();
  vi.useRealTimers();
});

describe("preview autoQa model", () => {
  it("normalizes Windows and POSIX workspace paths consistently", () => {
    expect(normalizeWorkspacePath("C:\\Repo\\WT-A\\")).toBe("c:/repo/wt-a");
    expect(normalizeWorkspacePath("c:/repo/wt-a/")).toBe("c:/repo/wt-a");
    expect(normalizeWorkspacePath("/Users/dev/app/")).toBe("/Users/dev/app");
  });

  it("finds active-tab autoQa previews with worktree affinity", () => {
    const bgPreview = newAppPreviewTab("http://localhost:4101/", "/repo", {
      id: "bg",
      worktreeCwd: "/repo/wt-b",
      autoQa: true,
    });
    const bgTab = newEditorWorkspaceTab(bgPreview);

    const offPreview = newAppPreviewTab("http://localhost:4100/", "/repo", {
      id: "off",
      worktreeCwd: "C:\\Repo\\WT-A",
      autoQa: false,
    });
    const onPreview = newAppPreviewTab("http://localhost:4102/", "/repo", {
      id: "on",
      worktreeCwd: "c:/repo/wt-a/",
      autoQa: true,
    });
    const activeTab = newEditorWorkspaceTab(offPreview);
    activeTab.editorPanes.push({
      id: "pane-2",
      files: [onPreview],
      activeFileId: onPreview.id,
    });

    const matchA = findMatchingAutoQaPreview(
      [bgTab, activeTab],
      activeTab.id,
      "C:\\Repo\\WT-A",
    );
    expect(matchA?.previewId).toBe("on");

    const matchB = findMatchingAutoQaPreview(
      [bgTab, activeTab],
      activeTab.id,
      "/repo/wt-b",
    );
    expect(matchB?.previewId).toBe("bg");

    const none = findMatchingAutoQaPreview(
      [bgTab, activeTab],
      activeTab.id,
      "/repo/wt-c",
    );
    expect(none).toBeNull();
  });

  it("gates Auto-QA strictly on completed edited non-habit non-worker turns", () => {
    expect(
      shouldTriggerAutoQaTurn({
        status: "completed",
        editedFiles: true,
        isHabit: false,
        isChildWorker: false,
      }),
    ).toBe(true);
    expect(
      shouldTriggerAutoQaTurn({
        status: "completed",
        editedFiles: false,
        isHabit: false,
        isChildWorker: false,
      }),
    ).toBe(false);
    expect(
      shouldTriggerAutoQaTurn({
        status: "failed",
        editedFiles: true,
        isHabit: false,
        isChildWorker: false,
      }),
    ).toBe(false);
    expect(
      shouldTriggerAutoQaTurn({
        status: "completed",
        editedFiles: true,
        isHabit: true,
        isChildWorker: false,
      }),
    ).toBe(false);
    expect(
      shouldTriggerAutoQaTurn({
        status: "completed",
        editedFiles: true,
        isHabit: false,
        isChildWorker: true,
      }),
    ).toBe(false);
  });

  it("enforces max retry budget and transitions cleanly", () => {
    expect(
      nextAutoQaDecision({
        checkStatus: "clean",
        errorCount: 0,
        attempt: 0,
      }),
    ).toEqual({ action: "done_clean" });

    expect(
      nextAutoQaDecision({
        checkStatus: "issues",
        errorCount: 2,
        attempt: 0,
      }),
    ).toEqual({ action: "fix", nextAttempt: 1 });

    expect(
      nextAutoQaDecision({
        checkStatus: "issues",
        errorCount: 1,
        attempt: 1,
      }),
    ).toEqual({ action: "fix", nextAttempt: 2 });

    expect(
      nextAutoQaDecision({
        checkStatus: "issues",
        errorCount: 1,
        attempt: MAX_AUTO_QA_RETRIES,
      }),
    ).toEqual({ action: "done_exhausted" });

    expect(
      nextAutoQaDecision({
        checkStatus: "cancelled",
        errorCount: 3,
        attempt: 0,
      }),
    ).toEqual({ action: "stop" });
  });

  it("formats Auto-QA fix prompt with attempt count and error lines", () => {
    const entries = appendPreviewError([], {
      previewId: "p1",
      kind: "network",
      method: "GET",
      status: 500,
      requestUrl: "http://localhost:3000/api/items",
      message: "GET 500 Internal Server Error",
    });
    const prompt = buildAutoQaFixPrompt("http://localhost:3000", entries, 1, 2);
    expect(prompt).toContain("[Auto-QA 1/2]");
    expect(prompt).toContain("caught 1 error");
    expect(prompt).toContain("[NET GET 500 http://localhost:3000/api/items]");
  });

  it("bridges requests, completions, timeouts, status updates, and session aborts", async () => {
    const unmounted = await requestAutoQaCheck({
      requestId: "r-unmounted",
      previewId: "missing",
      sessionId: "s1",
      attempt: 0,
      maxRetries: 2,
    });
    expect(unmounted.status).toBe("cancelled");

    const received: string[] = [];
    const unsubReq = subscribeAutoQaRequests("prev-1", (req) => {
      received.push(req.requestId);
      completeAutoQaRequest({
        requestId: req.requestId,
        previewId: req.previewId,
        url: "http://localhost:3000",
        status: "clean",
        errors: [],
      });
    });

    const ok = await requestAutoQaCheck({
      requestId: "r-ok",
      previewId: "prev-1",
      sessionId: "s1",
      attempt: 0,
      maxRetries: 2,
    });
    expect(received).toEqual(["r-ok"]);
    expect(ok.status).toBe("clean");
    unsubReq();

    const abortSpy = vi.fn();
    const unsubAbort = subscribeAutoQaSessionAbort("s1", abortSpy);
    const unsubNoop = subscribeAutoQaRequests("prev-1", () => undefined);
    const pendingAbort = requestAutoQaCheck({
      requestId: "r-abort",
      previewId: "prev-1",
      sessionId: "s1",
      attempt: 1,
      maxRetries: 2,
    });
    requestAbortAutoQaSession("s1");
    const aborted = await pendingAbort;
    expect(aborted.status).toBe("cancelled");
    expect(abortSpy).toHaveBeenCalledTimes(1);
    unsubAbort();
    unsubNoop();

    vi.useFakeTimers();
    const unsubTimeout = subscribeAutoQaRequests("prev-1", () => undefined);
    const pendingTimeout = requestAutoQaCheck(
      {
        requestId: "r-timeout",
        previewId: "prev-1",
        sessionId: "s2",
        attempt: 0,
        maxRetries: 2,
      },
      { timeoutMs: 250 },
    );
    await vi.advanceTimersByTimeAsync(260);
    const timedOut = await pendingTimeout;
    expect(timedOut.status).toBe("error");
    expect(timedOut.errorMessage).toContain("Timed out");
    unsubTimeout();

    const statuses: string[] = [];
    const unsubStatus = subscribeAutoQaRunStatus("prev-1", (st) => {
      statuses.push(st ? st.phase : "cleared");
    });
    publishAutoQaRunStatus("prev-1", {
      active: true,
      previewId: "prev-1",
      sessionId: "s1",
      phase: "checking",
      attempt: 0,
      maxRetries: 2,
    });
    publishAutoQaRunStatus("prev-1", null);
    expect(statuses).toEqual(["checking", "cleared"]);
    unsubStatus();
  });
});
