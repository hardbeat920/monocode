// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  GithubStarPrompt,
  resetGithubStarPromptCacheForTest,
} from "./GithubStarPrompt";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetGithubStarPromptCacheForTest();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("stays hidden and never exposes repository links in closed-source mode", async () => {
  await act(async () => root.render(createElement(GithubStarPrompt)));
  expect(container.querySelector("[data-github-star-prompt]")).toBeNull();
  expect(container.innerHTML).not.toContain("github.com");
});
