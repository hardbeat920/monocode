import { createContext, useContext } from "react";

export type OpenWorkItemRequest = {
  repo?: string;
  kind?: "pr" | "issue";
  number: number;
  url?: string;
  cwd?: string;
  /** True when the user held Cmd/Ctrl to open externally on GitHub. */
  external?: boolean;
};

/** The item's page on GitHub, when its repository is known. */
export function workItemUrl(
  request: OpenWorkItemRequest,
  resolvedRepo?: string,
): string | undefined {
  const url = request.url?.trim();
  if (url) return url;
  const repo = request.repo?.trim() || resolvedRepo?.trim();
  if (!repo) return undefined;
  const segment = request.kind === "issue" ? "issues" : "pull";
  return `https://github.com/${repo}/${segment}/${request.number}`;
}

export type OpenWorkItemFn = (request: OpenWorkItemRequest) => void;

export const OpenWorkItemContext = createContext<OpenWorkItemFn | undefined>(
  undefined,
);

export function useOpenWorkItem(): OpenWorkItemFn | undefined {
  return useContext(OpenWorkItemContext);
}
