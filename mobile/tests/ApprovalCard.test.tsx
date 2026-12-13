import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApprovalCard } from "@/features/sessions/ApprovalCard";

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onAllow = vi.fn();
const onDeny = vi.fn();

const render = (props: { title?: string; busy?: boolean } = {}) =>
  act(() =>
    root.render(
      <ApprovalCard
        title={props.title}
        busy={props.busy ?? false}
        onAllow={onAllow}
        onDeny={onDeny}
      />,
    ),
  );
const buttons = () => Array.from(container.querySelectorAll("button"));

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ApprovalCard", () => {
  it("names the tool, or falls back to the call itself", () => {
    render({ title: "Run tests" });
    expect(container.textContent).toContain("Run tests");
    expect(container.textContent).toContain("This session is waiting for your approval.");
    expect(buttons()).toHaveLength(2);
    act(() => root.render(<ApprovalCard busy={false} onAllow={onAllow} onDeny={onDeny} />));
    expect(container.textContent).toContain("Tool call");
  });

  it("allows the tool call", () => {
    render({ title: "Run tests" });
    act(() => buttons()[1].click());
    expect(onAllow).toHaveBeenCalledTimes(1);
    expect(onDeny).not.toHaveBeenCalled();
  });

  it("denies the tool call", () => {
    render({ title: "Run tests" });
    act(() => buttons()[0].click());
    expect(onDeny).toHaveBeenCalledTimes(1);
    expect(onAllow).not.toHaveBeenCalled();
  });

  it("disables both buttons while the answer is in flight", () => {
    render({ busy: true });
    expect(buttons().every((button) => button.disabled)).toBe(true);
    act(() => buttons()[0].click());
    act(() => buttons()[1].click());
    expect(onAllow).not.toHaveBeenCalled();
    expect(onDeny).not.toHaveBeenCalled();
  });

  it("locks both buttons and marks the pressed one while sending", () => {
    render({ title: "Run tests" });
    act(() => buttons()[1].click());
    expect(onAllow).toHaveBeenCalledTimes(1);
    expect(buttons().every((button) => button.disabled)).toBe(true);
    expect(container.querySelectorAll("[data-spinner]")).toHaveLength(1);
    act(() => buttons()[1].click());
    expect(onAllow).toHaveBeenCalledTimes(1);
  });
});
