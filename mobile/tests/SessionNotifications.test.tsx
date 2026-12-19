import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  SessionNotifications,
  useNotificationsBlocked,
} from "@/features/notifications/SessionNotifications";

const state = vi.hoisted(() => ({
  os: "android",
  appState: "active",
  paired: true,
  enabled: true,
  push: false,
  sessions: [] as {
    id: string;
    projectId: string;
    busy: boolean;
    waiting: string | null;
    monoId?: string;
    approval?: {
      requestId: number;
      title?: string;
      taskId?: string;
      command?: string;
      expiresAt?: number;
    };
    approvals?: {
      requestId: number;
      title?: string;
      taskId?: string;
      command?: string;
      expiresAt?: number;
    }[];
  }[],
  settings: { status: "undetermined", canAskAgain: true } as {
    status: string;
    canAskAgain: boolean;
    granted?: boolean;
    ios?: { status: number };
  },
  onAppState: undefined as ((next: string) => void) | undefined,
  response: null as unknown,
  getPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  setChannel: vi.fn(),
  schedule: vi.fn(),
  pushToken: vi.fn(),
  command: vi.fn(),
  pushRoute: vi.fn(),
}));

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Platform: { get OS() { return state.os; } },
  AppState: {
    get currentState() { return state.appState; },
    addEventListener: (_event: string, listener: (next: string) => void) => {
      state.onAppState = listener;
      return { remove: vi.fn() };
    },
  },
}));
vi.mock("expo-notifications", () => ({
  setNotificationHandler: vi.fn(),
  setNotificationCategoryAsync: vi.fn().mockResolvedValue(null),
  dismissNotificationAsync: vi.fn().mockResolvedValue(undefined),
  clearLastNotificationResponseAsync: vi.fn().mockResolvedValue(undefined),
  getPermissionsAsync: state.getPermissions,
  requestPermissionsAsync: state.requestPermissions,
  setNotificationChannelAsync: state.setChannel,
  scheduleNotificationAsync: state.schedule,
  getExpoPushTokenAsync: state.pushToken,
  useLastNotificationResponse: () => state.response,
  DEFAULT_ACTION_IDENTIFIER: "default",
  AndroidImportance: { DEFAULT: 3, HIGH: 4 },
  IosAuthorizationStatus: { NOT_DETERMINED: 0 },
}));
vi.mock("expo-router", () => ({ router: { push: state.pushRoute } }));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: { eas: { projectId: "project-id" } } } },
}));
vi.mock("@/features/connection/ConnectionProvider", () => ({
  useConnection: () => ({
    pairing: state.paired ? "desktop" : null,
    connected: state.paired,
    catalog: { sessions: state.sessions, projects: [], push: state.push },
    command: state.command,
  }),
}));
vi.mock("@/features/settings/notifications", () => ({
  NOTIFICATION_CATEGORIES: [{ id: "agentFinished" }, { id: "monoMessages" }],
  useNotificationPreferences: () => ({ enabled: () => state.enabled }),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot>;
const render = () => act(async () => root.render(<SessionNotifications />));

const approvalResponse = (
  actionIdentifier: string,
  data: Record<string, unknown>,
  notificationId = "notification-1",
) => ({
  actionIdentifier,
  notification: {
    request: {
      identifier: notificationId,
      content: { data },
    },
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  state.os = "android";
  state.appState = "active";
  state.paired = true;
  state.enabled = true;
  state.push = false;
  state.sessions = [];
  state.response = null;
  state.settings = { status: "undetermined", canAskAgain: true };
  state.getPermissions.mockImplementation(async () => state.settings);
  state.requestPermissions.mockResolvedValue({ status: "granted" });
  state.setChannel.mockResolvedValue(null);
  state.schedule.mockResolvedValue("notification");
  state.pushToken.mockResolvedValue({ data: "ExponentPushToken[phone]" });
  state.command.mockResolvedValue(null);
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

it("creates the Android channel before requesting notification permission", async () => {
  // Expo may report denied before the first Android prompt, with canAskAgain true.
  state.settings.status = "denied";
  await render();
  expect(state.setChannel).toHaveBeenCalledWith("sessions", {
    name: "Session alerts", importance: 4,
  });
  expect(state.requestPermissions).toHaveBeenCalledOnce();
  expect(state.setChannel.mock.invocationCallOrder[0]).toBeLessThan(
    state.requestPermissions.mock.invocationCallOrder[0],
  );
});

it.each([
  ["unpaired", false, true],
  ["alerts disabled", true, false],
])("does not prompt when %s", async (_name, paired, enabled) => {
  state.paired = paired;
  state.enabled = enabled;
  await render();
  expect(state.setChannel).not.toHaveBeenCalled();
  expect(state.requestPermissions).not.toHaveBeenCalled();
});

it.each([
  ["granted", true],
  ["denied", false],
])("does not prompt when permission is %s and canAskAgain is %s", async (status, canAskAgain) => {
  state.settings = { status, canAskAgain };
  await render();
  expect(state.requestPermissions).not.toHaveBeenCalled();
});

it("keeps the iOS permission request without creating an Android channel", async () => {
  state.os = "ios";
  state.settings.ios = { status: 0 };
  await render();
  expect(state.requestPermissions).toHaveBeenCalledOnce();
  expect(state.setChannel).not.toHaveBeenCalled();
});

it("does not prompt again for provisional iOS authorization", async () => {
  state.os = "ios";
  state.settings.ios = { status: 3 };
  await render();
  expect(state.requestPermissions).not.toHaveBeenCalled();
});

it.each(["android", "ios"])("routes immediate session alerts on %s", async (os) => {
  state.os = os;
  state.sessions = [{ id: "session", projectId: "project", busy: true, waiting: null }];
  await render();
  state.appState = "background";
  state.sessions = [{ ...state.sessions[0], busy: false }];
  await render();
  expect(state.schedule).toHaveBeenCalledWith(expect.objectContaining({
    content: expect.objectContaining({ body: "Finished" }),
    trigger: os === "android" ? { channelId: "sessions" } : null,
  }));
});

it.each([true, false])("reflects Android notification denial with canAskAgain %s and updates after returning from Settings", async (canAskAgain) => {
  let blocked = false;
  function Probe() {
    blocked = useNotificationsBlocked();
    return null;
  }
  state.settings = { status: "denied", canAskAgain };
  await act(async () => root.render(<Probe />));
  expect(blocked).toBe(!canAskAgain);
  state.settings.status = "granted";
  await act(async () => state.onAppState?.("active"));
  expect(blocked).toBe(false);
});

it("registers its push token and turned-off categories with a desktop that pushes", async () => {
  state.push = true;
  state.os = "ios";
  state.enabled = false;
  state.settings = { status: "granted", canAskAgain: true, granted: true };
  await render();
  expect(state.pushToken).toHaveBeenCalledWith({ projectId: "project-id" });
  expect(state.command).toHaveBeenCalledWith("device.push", {
    token: "ExponentPushToken[phone]",
    disabled: ["agentFinished", "monoMessages"],
  });
});

it("tells a pushing desktop it can't notify without permission", async () => {
  state.push = true;
  state.os = "ios";
  state.settings = { status: "denied", canAskAgain: false, granted: false };
  state.sessions = [{ id: "session", projectId: "project", busy: true, waiting: null }];
  await render();
  state.appState = "background";
  state.sessions = [{ ...state.sessions[0], busy: false }];
  await render();
  expect(state.pushToken).not.toHaveBeenCalled();
  expect(state.command).toHaveBeenCalledWith("device.push", { token: null, disabled: [] });
});

it("keeps local alerts on Android, which has no push credentials yet", async () => {
  state.push = true;
  state.settings = { status: "granted", canAskAgain: true, granted: true };
  state.sessions = [{ id: "session", projectId: "project", busy: true, waiting: null }];
  await render();
  state.appState = "background";
  state.sessions = [{ ...state.sessions[0], busy: false }];
  await render();
  expect(state.command).not.toHaveBeenCalled();
  expect(state.schedule).toHaveBeenCalledOnce();
});

it("routes an approval tap to the approval screen with the payload fields", async () => {
  const data = {
    categoryId: "approval",
    projectId: "project",
    sessionId: "session-1",
    monoId: "mono-1",
    conversationId: "mono:mono-1",
    requestId: 7,
    taskId: "task-7",
    command: "rm -rf build",
    expiresAt: 1_700_000_000_000,
  };
  state.response = approvalResponse("default", data);
  await render();
  expect(state.pushRoute).toHaveBeenCalledWith({
    pathname: "/approval",
    params: {
      projectId: "project",
      sessionId: "session-1",
      monoId: "mono-1",
      conversationId: "mono:mono-1",
      requestId: 7,
      taskId: "task-7",
      command: "rm -rf build",
      expiresAt: 1_700_000_000_000,
    },
  });
});

it("routes an approval Allow action to the approval screen without answering directly", async () => {
  const data = {
    categoryId: "approval",
    projectId: "project",
    sessionId: "session-1",
    conversationId: "session-1",
    requestId: 9,
    taskId: "task-9",
    command: "npm publish",
    expiresAt: 1_700_000_000_000,
  };
  state.response = approvalResponse("ALLOW", data);
  await render();
  expect(state.command).not.toHaveBeenCalledWith(
    "session.respondApproval",
    expect.anything(),
  );
  expect(state.pushRoute).toHaveBeenCalledWith({
    pathname: "/approval",
    params: {
      projectId: "project",
      sessionId: "session-1",
      conversationId: "session-1",
      requestId: 9,
      taskId: "task-9",
      command: "npm publish",
      expiresAt: 1_700_000_000_000,
      intent: "allow",
    },
  });
});

it("denies directly from a notification action while the approval is unexpired", async () => {
  const data = {
    categoryId: "approval",
    projectId: "project",
    sessionId: "session-1",
    conversationId: "session-1",
    requestId: 11,
    taskId: "task-11",
    command: "npm test",
    expiresAt: Date.now() + 60_000,
  };
  state.response = approvalResponse("DENY", data);
  await render();
  await act(async () => {
    await Promise.resolve();
  });
  expect(state.command).toHaveBeenCalledWith("session.respondApproval", {
    conversationId: "session-1",
    requestId: 11,
    decision: "deny",
  });
});

it("does not send a deny action after the payload expiry", async () => {
  const data = {
    categoryId: "approval",
    projectId: "project",
    sessionId: "session-1",
    conversationId: "session-1",
    requestId: 12,
    taskId: "task-12",
    command: "npm test",
    expiresAt: Date.now() - 1_000,
  };
  state.response = approvalResponse("DENY", data);
  await render();
  await act(async () => {
    await Promise.resolve();
  });
  expect(state.command).not.toHaveBeenCalledWith(
    "session.respondApproval",
    expect.anything(),
  );
  expect(state.pushRoute).toHaveBeenCalledWith(
    expect.objectContaining({ pathname: "/approval" }),
  );
});

it("includes task, command and expiry in a scheduled approval alert", async () => {
  const expiresAt = Date.now() + 5 * 60_000;
  state.sessions = [
    { id: "session-1", projectId: "project", busy: false, waiting: null },
  ];
  await render();
  state.appState = "background";
  state.sessions = [
    {
      id: "session-1",
      projectId: "project",
      busy: false,
      waiting: "approval",
      approval: {
        requestId: 5,
        title: "Run tests",
        taskId: "task-5",
        command: "npm test",
        expiresAt,
      },
    },
  ];
  await render();
  expect(state.schedule).toHaveBeenCalledWith(
    expect.objectContaining({
      content: expect.objectContaining({
        data: expect.objectContaining({
          categoryId: "approval",
          conversationId: "session-1",
          requestId: 5,
          taskId: "task-5",
          command: "npm test",
          expiresAt,
        }),
      }),
    }),
  );
});

it("schedules an alert for each newly pending approval without repeating resolved ones", async () => {
  state.sessions = [
    { id: "session-1", projectId: "project", busy: false, waiting: null },
  ];
  await render();
  state.appState = "background";
  const approval = (requestId: number, command: string) => ({
    requestId,
    title: command,
    taskId: `task-${requestId}`,
    command,
    expiresAt: Date.now() + 5 * 60_000,
  });
  const first = approval(1, "first run");
  const second = approval(2, "second run");
  state.sessions = [
    {
      id: "session-1",
      projectId: "project",
      busy: false,
      waiting: "approval",
      approval: first,
      approvals: [first, second],
    },
  ];
  await render();
  expect(state.schedule).toHaveBeenCalledTimes(2);
  expect(
    state.schedule.mock.calls
      .map(([arg]) => arg.content.data.requestId)
      .sort(),
  ).toEqual([1, 2]);

  const third = approval(3, "third run");
  state.sessions = [
    {
      id: "session-1",
      projectId: "project",
      busy: false,
      waiting: "approval",
      approval: third,
      approvals: [third, second, first],
    },
  ];
  await render();
  expect(state.schedule).toHaveBeenCalledTimes(3);
  expect(state.schedule.mock.calls[2][0].content.data.requestId).toBe(3);
});

it("retries a push token that failed to come, and posts its own alerts meanwhile", async () => {
  vi.useFakeTimers();
  try {
    state.os = "ios";
    state.push = true;
    state.settings = { status: "granted", canAskAgain: true, granted: true };
    let offline = true;
    state.pushToken.mockImplementation(async () => {
      if (offline) throw new Error("offline");
      return { data: "ExponentPushToken[phone]" };
    });
    state.sessions = [{ id: "session", projectId: "project", busy: true, waiting: null }];
    await render();
    expect(state.command).not.toHaveBeenCalled();
    state.appState = "background";
    state.sessions = [{ ...state.sessions[0], busy: false }];
    await render();
    expect(state.schedule).toHaveBeenCalledOnce();
    offline = false;
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(state.command).toHaveBeenCalledWith("device.push", {
      token: "ExponentPushToken[phone]",
      disabled: [],
    });
  } finally {
    vi.useRealTimers();
  }
});
