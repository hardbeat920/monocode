import { createContext, useContext } from "react";
import type { OpenFileFn } from "../search/model/search";

export type OpenUiActionRequest = {
  kind: "prompt" | "form";
  label: string;
  prompt: string;
  values?: Record<string, string | boolean>;
};

export type OpenUiActionDispatchResult = "sent" | "drafted" | "unavailable";

export type OpenUiActionHandler = (
  request: OpenUiActionRequest,
) => OpenUiActionDispatchResult;

export type OpenUiHostValue = {
  onAction?: OpenUiActionHandler;
  busy?: boolean;
  cwd?: string;
  onOpenFile?: OpenFileFn;
};

export const OpenUiHostContext = createContext<OpenUiHostValue>({});

export function useOpenUiHost(): OpenUiHostValue {
  return useContext(OpenUiHostContext);
}
