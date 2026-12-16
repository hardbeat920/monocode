import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApprovalsScreen,
  type ApprovalParams,
} from "@/features/approvals/ApprovalsScreen";

const state = vi.hoisted(() => ({
  sessions: [] as {
    id: string;
    monoId?: string;
    title: string;
    approval?: {
      requestId: number;
      title?: string;
      taskId?: string;
      command?: string;
      expiresAt?: number;
    };
  }[],
  respondApproval: vi.fn(),
  biometrics: vi.fn(),
  alert: vi.fn(),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
  ActivityIndicator: () => <span data-spinner />,
  StyleSheet: { hairlineWidth: 1 },
}));
vi.mock("@/ui/theme", () => ({
  themedStyles: () => () => new Proxy({}, { get: () => ({}) }),
  useColors: () => new Proxy({}, { get: () => "#000" }),
}));
vi.mock("@/ui/alert", () => ({ showAlert: state.alert }));
vi.mock("@/features/approvals/biometrics", () => ({
  confirmAllowWithBiometrics: state.biometrics,
}));
vi.mock("@/features/workspace/WorkspaceProvider", () => ({
  useWorkspace: () => ({
    sessions: state.sessions,
    respondApproval: state.respondApproval,
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const baseApproval = () => ({
  requestId: 42,
  taskId: "task-77",
  command: "npm test",
  expiresAt: Date.now() + 5 * 60_000,
});

const baseSession = () => ({
  id: "session-1",
  title: "Fix the build",
  approval: {
    requestId: 42,
    taskId: "task-77",
    command: "npm test",
    expiresAt: Date.now() + 5 * 60_000,
  },
});

const baseParams = (): ApprovalParams => {
  const approval = baseApproval();
  return {
    sessionId: "session-1",
    conversationId: "session-1",
    requestId: approval.requestId,
    taskId: approval.taskId,
    command: approval.command,
    expiresAt: approval.expiresAt,
  };
};

const render = (params: ApprovalParams) =>
  act(() => root.render(<ApprovalsScreen params={params} />));

const buttons = () => Array.from(container.querySelectorAll("button"));
const button = (label: string) =>
  buttons().find((entry) => entry.getAttribute("aria-label") === label)!;

beforeEach(() => {
  vi.clearAllMocks();
  state.sessions = [baseSession()];
  state.respondApproval.mockResolvedValue(undefined);
  state.biometrics.mockResolvedValue(true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ApprovalsScreen", () => {
  it("shows the request details", () => {
    render(baseParams());
    const text = container.textContent ?? "";
    expect(text).toContain("Fix the build");
    expect(text).toContain("task-77");
    expect(text).toContain("#42");
    expect(text).toContain("npm test");
    expect(text).toContain("Expires");
    expect(button("Allow").disabled).toBe(false);
    expect(button("Deny").disabled).toBe(false);
  });

  it("asks for biometrics before allowing", async () => {
    render(baseParams());
    await act(async () => {
      button("Allow").click();
    });
    expect(state.biometrics).toHaveBeenCalledOnce();
    expect(state.respondApproval).toHaveBeenCalledWith("session-1", 42, "allow");
    expect(state.biometrics.mock.invocationCallOrder[0]).toBeLessThan(
      state.respondApproval.mock.invocationCallOrder[0],
    );
    expect(container.textContent).toContain("Approval sent");
    expect(button("Allow").disabled).toBe(true);
  });

  it("never allows when biometric confirmation fails", async () => {
    state.biometrics.mockResolvedValue(false);
    render(baseParams());
    await act(async () => {
      button("Allow").click();
    });
    expect(state.biometrics).toHaveBeenCalledOnce();
    expect(state.respondApproval).not.toHaveBeenCalled();
    expect(state.alert).toHaveBeenCalled();
    expect(button("Allow").disabled).toBe(false);
  });

  it("denies directly without biometrics", async () => {
    render(baseParams());
    await act(async () => {
      button("Deny").click();
    });
    expect(state.biometrics).not.toHaveBeenCalled();
    expect(state.respondApproval).toHaveBeenCalledWith("session-1", 42, "deny");
    expect(container.textContent).toContain("Approval sent");
  });

  it("disables actions when the approval has expired", async () => {
    const params = baseParams();
    const expiresAt = Date.now() - 1_000;
    params.expiresAt = expiresAt;
    state.sessions[0].approval = { ...baseApproval(), expiresAt };
    render(params);
    expect(container.textContent).toContain("Approval expired");
    expect(button("Allow").disabled).toBe(true);
    expect(button("Deny").disabled).toBe(true);
  });

  it("disables actions when the session no longer waits on this request", async () => {
    render({ ...baseParams(), requestId: 99 });
    expect(container.textContent).toContain("Approval resolved");
    expect(button("Allow").disabled).toBe(true);
    expect(button("Deny").disabled).toBe(true);
  });

  it("disables actions when the approval payload is incomplete", () => {
    state.sessions = [];
    render({ requestId: 42 });
    expect(container.textContent).toContain("Approval unavailable");
    expect(button("Allow").disabled).toBe(true);
    expect(button("Deny").disabled).toBe(true);
  });

  it("answers from the notification payload before the catalog catches up", async () => {
    state.sessions = [];
    render(baseParams());
    const text = container.textContent ?? "";
    expect(text).toContain("task-77");
    expect(text).toContain("npm test");
    expect(button("Allow").disabled).toBe(false);
    await act(async () => {
      button("Allow").click();
    });
    expect(state.biometrics).toHaveBeenCalledOnce();
    expect(state.respondApproval).toHaveBeenCalledWith(
      "session-1",
      42,
      "allow",
    );
  });

  it("keeps a cached session without its approval answerable from the payload", async () => {
    state.sessions = [{ id: "session-1", title: "Fix the build" }];
    render(baseParams());
    expect(container.textContent).not.toContain("Approval resolved");
    expect(button("Deny").disabled).toBe(false);
    await act(async () => {
      button("Deny").click();
    });
    expect(state.respondApproval).toHaveBeenCalledWith("session-1", 42, "deny");
  });

  it("resolves a Pulse session through the mono conversation", async () => {
    state.sessions = [
      {
        ...baseSession(),
        id: "underlying-session",
        monoId: "mono-1",
      },
    ];
    await act(async () => {
      root.render(
        <ApprovalsScreen
          params={{
            sessionId: "underlying-session",
            monoId: "mono-1",
            conversationId: "mono:mono-1",
            requestId: "42",
          }}
        />,
      );
    });
    await act(async () => {
      button("Deny").click();
    });
    expect(state.respondApproval).toHaveBeenCalledWith("mono:mono-1", 42, "deny");
  });

  it("auto-triggers the allow flow once for an allow intent", async () => {
    await act(async () => {
      root.render(<ApprovalsScreen params={{ ...baseParams(), intent: "allow" }} />);
      await Promise.resolve();
    });
    expect(state.biometrics).toHaveBeenCalledOnce();
    expect(state.respondApproval).toHaveBeenCalledWith("session-1", 42, "allow");
    expect(state.respondApproval).toHaveBeenCalledOnce();
  });

  it("auto-triggers deny for a deny intent", async () => {
    await act(async () => {
      root.render(<ApprovalsScreen params={{ ...baseParams(), intent: "deny" }} />);
      await Promise.resolve();
    });
    expect(state.biometrics).not.toHaveBeenCalled();
    expect(state.respondApproval).toHaveBeenCalledWith("session-1", 42, "deny");
  });

  it("does not auto-trigger an expired intent", async () => {
    const params = baseParams();
    const expiresAt = Date.now() - 1_000;
    params.expiresAt = expiresAt;
    params.intent = "allow";
    state.sessions[0].approval = { ...baseApproval(), expiresAt };
    await act(async () => {
      root.render(<ApprovalsScreen params={params} />);
      await Promise.resolve();
    });
    expect(state.biometrics).not.toHaveBeenCalled();
    expect(state.respondApproval).not.toHaveBeenCalled();
  });
});
