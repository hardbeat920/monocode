// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
}));

vi.mock("../../platform/tauri/clipboard", () => ({
  copyText: vi.fn(async () => undefined),
}));

vi.mock("streamdown", () => ({
  CodeBlock: ({ code, language }: { code: string; language: string }) =>
    createElement("pre", { "data-mock-code": language }, code),
}));

import { OpenUiBlock } from "./OpenUiBlock";
import { OpenUiHostContext, type OpenUiActionRequest } from "./openuiContext";

describe("OpenUiBlock", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders cards, metrics, charts, tables, tabs, and dispatches form/button actions", async () => {
    const actions: OpenUiActionRequest[] = [];
    const source = `
      root = Card("Deploy Pipeline", [metrics, tabs, actionsRow, cfgForm])
      metrics = Grid([Metric("Checks", "12/12", "+2", "up"), Progress("Coverage", 88, 100)], 2)
      tabs = Tabs([
        Tab("Summary", [BarChart("Latency", [{ label: "API", value: 42 }, { label: "DB", value: 18 }])]),
        Tab("Data", [Table(["Service", "Latency"], [["API", 42], ["DB", 18]])])
      ])
      actionsRow = Stack([Button("Approve Rollout", "Approve rollout and tag release", "accent")], direction: "row")
      cfgForm = Form("Rollout Settings", [
        Input("target", "Environment", "prod", "staging"),
        Select("strategy", "Strategy", ["canary", "blue-green"], "canary"),
        Checkbox("notify", "Notify team", true)
      ], "Apply Settings")
    `;

    await act(async () => {
      root.render(
        createElement(
          OpenUiHostContext.Provider,
          {
            value: {
              onAction: (req) => {
                actions.push(req);
                return "sent";
              },
            },
          },
          createElement(OpenUiBlock, { code: source, incomplete: false }),
        ),
      );
    });

    expect(container.textContent).toContain("Deploy Pipeline");
    expect(container.textContent).toContain("12/12");
    expect(container.textContent).toContain("88%");

    // Switch tab
    const dataTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
      (el) => el.textContent === "Data",
    ) as HTMLButtonElement | undefined;
    expect(dataTab).toBeDefined();
    await act(async () => {
      dataTab?.click();
    });
    expect(container.textContent).toContain("Service");
    expect(container.textContent).toContain("42");

    // Trigger Button action
    const approveBtn = Array.from(container.querySelectorAll("button")).find(
      (el) => el.textContent === "Approve Rollout",
    );
    expect(approveBtn).toBeDefined();
    await act(async () => {
      approveBtn?.click();
    });
    expect(actions[0]).toEqual({
      kind: "prompt",
      label: "Approve Rollout",
      prompt: "Approve rollout and tag release",
    });

    // Trigger Form submission
    const input = container.querySelector("input[type='text']") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(input, "production");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = container.querySelector("form");
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(actions[1]?.kind).toBe("form");
    expect(actions[1]?.prompt).toContain("production");

    // Toggle Code view
    const codeBtn = Array.from(container.querySelectorAll("button")).find(
      (el) => el.textContent === "Code",
    );
    await act(async () => {
      codeBtn?.click();
    });
    expect(container.querySelector("[data-mock-code='openui']")).not.toBeNull();
  });

  it("falls back cleanly to code block while streaming incomplete syntax without root", async () => {
    await act(async () => {
      root.render(
        createElement(OpenUiBlock, {
          code: 'm1 = Metric("Tests",',
          incomplete: true,
        }),
      );
    });
    expect(container.querySelector("[data-mock-code='openui']")).not.toBeNull();
  });
});
