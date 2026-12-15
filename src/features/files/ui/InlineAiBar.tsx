import { useEffect, useRef, useState } from "react";
import { Check, Loader, Sparkles, X } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";

export type InlineAiSession = {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  originalText: string;
  anchor: DOMRect;
};

export function InlineAiBar({
  session,
  loading,
  hasPreview,
  error,
  onSubmit,
  onCancelRequest,
  onAccept,
  onReject,
}: {
  session: InlineAiSession | null;
  loading: boolean;
  hasPreview: boolean;
  error: string | null;
  onSubmit: (instruction: string) => void;
  onCancelRequest: () => void;
  onAccept: () => void;
  onReject: () => void;
}) {
  const [instruction, setInstruction] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!session) {
      setInstruction("");
      return;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [session?.from, session?.to, session !== null]);

  if (!session) return null;

  const lineLabel =
    session.startLine === session.endLine
      ? `L${session.startLine}`
      : `L${session.startLine}–L${session.endLine}`;

  return (
    <Popover
      anchor={session.anchor}
      side="top"
      align="start"
      gap={8}
      onDismiss={onReject}
      role="dialog"
      aria-label="Inline AI edit"
      className="w-[420px] max-w-[calc(100vw-32px)] p-2"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = instruction.trim();
          if (!trimmed || loading) return;
          onSubmit(trimmed);
        }}
        className="flex flex-col gap-1.5"
      >
        <div className="flex items-center gap-1.5">
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-accent/12 px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent">
            <Sparkles aria-hidden="true" className="size-3" />
            {lineLabel}
          </span>
          <input
            ref={inputRef}
            type="text"
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (loading) {
                  onCancelRequest();
                } else {
                  onReject();
                }
                return;
              }
              if (
                event.key === "Enter" &&
                (event.ctrlKey || event.metaKey) &&
                hasPreview &&
                !loading
              ) {
                event.preventDefault();
                event.stopPropagation();
                onAccept();
              }
            }}
            placeholder={
              hasPreview
                ? "Follow-up edit… or Ctrl+Enter to accept"
                : "Describe edit… (Enter to generate)"
            }
            className="h-7 min-w-0 flex-1 rounded-md border border-content/15 bg-surface px-2 font-sans text-[12.5px] text-content placeholder:text-content/45 focus:border-accent focus:outline-none"
          />
          {loading ? (
            <button
              type="button"
              onClick={onCancelRequest}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-content/15 px-2 font-sans text-[12px] text-content/80 hover:bg-content/5"
            >
              <Loader aria-hidden="true" className="size-3.5 animate-spin" />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={!instruction.trim()}
              className="inline-flex h-7 shrink-0 items-center rounded-md bg-accent px-2.5 font-sans text-[12px] font-medium text-white transition-opacity disabled:opacity-40"
            >
              {hasPreview ? "Refine" : "Edit"}
            </button>
          )}
        </div>

        {error ? (
          <div className="rounded-md bg-red-500/10 px-2 py-1 font-sans text-[11.5px] text-red-500">
            {error}
          </div>
        ) : null}

        {hasPreview ? (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="font-sans text-[11px] text-content/55">
              Previewing inline diff
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onReject}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-content/15 px-2 font-sans text-[11.5px] text-content/80 hover:bg-content/5"
              >
                <X aria-hidden="true" className="size-3" />
                Reject <kbd className="text-[10px] opacity-65">Esc</kbd>
              </button>
              <button
                type="button"
                onClick={onAccept}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-emerald-600 px-2 font-sans text-[11.5px] font-medium text-white hover:bg-emerald-500"
              >
                <Check aria-hidden="true" className="size-3" />
                Accept <kbd className="text-[10px] opacity-80">Ctrl+↵</kbd>
              </button>
            </div>
          </div>
        ) : null}
      </form>
    </Popover>
  );
}
