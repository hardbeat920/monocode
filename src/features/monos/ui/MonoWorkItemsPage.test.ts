// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addMonoWorkItem, type MonoWorkItems } from "../model/monoWorkItems";
import { MonoWorkItemsPage } from "./MonoWorkItemsPage";

vi.mock("../../inbox/ui/PullRequestPane", () => ({
  PullRequestPane: ({
    source,
    visible,
  }: {
    source: { number: number };
    visible: boolean;
  }) =>
    createElement("p", { "data-pr": source.number, "data-visible": visible }),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(items: MonoWorkItems) {
  const props = {
    items,
    visible: true,
    onSelect: vi.fn(),
    onCloseTab: vi.fn(),
    onCloseOtherTabs: vi.fn(),
    onReorder: vi.fn(),
    onUpdateTab: vi.fn(),
    onOpenInWorkspace: vi.fn(),
    onBack: vi.fn(),
    onClose: vi.fn(),
  };
  await act(async () => root.render(createElement(MonoWorkItemsPage, props)));
  return props;
}
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

it("shows each item in a tab, with only the selected one running", async () => {
  let all = addMonoWorkItem(new Map(), "m", "/api", {
    repo: "acme/api",
    number: 6,
  });
  all = addMonoWorkItem(all, "m", "/web", { repo: "acme/web", number: 7 });
  const items = all.get("m")!;
  const props = await render(items);
  await vi.waitFor(() =>
    expect(
      [...container.querySelectorAll<HTMLElement>("[data-pr]")].map((pane) => [
        pane.dataset.pr,
        pane.dataset.visible,
      ]),
    ).toEqual([
      ["6", "false"],
      ["7", "true"],
    ]),
  );
  act(() => button("Open in workspace")!.click());
  expect(props.onOpenInWorkspace).toHaveBeenCalledWith(items.files[1]);
  act(() => button("Back")!.click());
  expect(props.onBack).toHaveBeenCalledOnce();
});

it("waits with a way back while the first item is looked up", async () => {
  const props = await render({ files: [], activeFileId: "", shown: true });
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  expect(button("Open in workspace")).toBeNull();
  act(() => button("Back")!.click());
  expect(props.onBack).toHaveBeenCalledOnce();
});
