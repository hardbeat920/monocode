// @vitest-environment happy-dom
import { createElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { newSession } from "../model/session";
import { SubagentTabView } from "./SubagentTabView";

describe("SubagentTabView", () => {
  it("renders a subagent's brief, model, tasks, and report", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const session = {
      ...newSession("omp", "/project"),
      title: "Audit API",
      busy: false,
      blocks: [
        {
          id: "sub-1",
          role: "tool" as const,
          text: "Inspect route guards. Verify every handler.",
          tool: {
            kind: "agent",
            status: "completed",
            detail: "Checked all 10 routes.",
          },
          agentRun: {
            name: "Inspect route guards",
            model: "claude-haiku-4-5",
            steps: [
              {
                id: "step-1",
                kind: "tool" as const,
                text: "Read app/api/admin/route.ts",
                status: "completed",
              },
            ],
          },
        },
      ],
    };
    try {
      act(() =>
        root.render(
          createElement(SubagentTabView, {
            blockId: "sub-1",
            session,
            visible: true,
          }),
        ),
      );
      expect(container.textContent).toContain("Inspect route guards");
      expect(container.textContent).toContain("Haiku 4.5");
      expect(container.textContent).toContain("1 task");
      expect(container.textContent).toContain("Checked all 10 routes.");
    } finally {
      act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });

  it("shows a fallback message when the subagent block is missing", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(SubagentTabView, {
            blockId: "missing",
            session: newSession("omp", "/project"),
            visible: true,
          }),
        ),
      );
      expect(container.textContent).toContain(
        "This subagent run is no longer in the session.",
      );
    } finally {
      act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
});
