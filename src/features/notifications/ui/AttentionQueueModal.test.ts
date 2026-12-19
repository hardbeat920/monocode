// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem, AttentionTarget } from "../model/attentionQueue";
import { AttentionQueueModal } from "./AttentionQueueModal";

const SAMPLE_ITEMS: AttentionItem[] = [
  {
    id: "approval:s1:1",
    priority: "awaiting_approval",
    title: "Fix tests",
    subtitle: "Approve: Run npm test",
    projectLabel: "monocode",
    timestamp: 200,
    target: { kind: "session", sessionId: "s1", projectCwd: "/repo/monocode" },
  },
  {
    id: "unread:s2",
    priority: "completed_unread",
    title: "Refactor API",
    subtitle: "Turn completed · Ready to review",
    projectLabel: "monocode",
    timestamp: 100,
    target: { kind: "session", sessionId: "s2", projectCwd: "/repo/monocode" },
  },
];

describe("AttentionQueueModal", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("navigates items with ArrowDown and jumps to target on Enter", async () => {
    const onSelectTarget = vi.fn<(target: AttentionTarget) => void>();
    const onClose = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(AttentionQueueModal, {
            items: SAMPLE_ITEMS,
            onSelectTarget,
            onClose,
          }),
        );
      });

      const options = [...document.querySelectorAll('[role="option"]')];
      expect(options).toHaveLength(2);
      expect(options[0].getAttribute("aria-selected")).toBe("true");

      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
        );
      });
      expect(options[1].getAttribute("aria-selected")).toBe("true");

      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
      });
      expect(onSelectTarget).toHaveBeenCalledWith(SAMPLE_ITEMS[1].target);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});
