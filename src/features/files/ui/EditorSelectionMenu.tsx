import { useEffect, useRef } from "react";
import { MessageSquarePlus, Sparkles } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import {
  formatEditorSelectionReference,
  type EditorCodeSelection,
} from "../model/editorSelection";
import { requestAddToChat } from "../../sessions/model/quoteDraft";

export type EditorSelectionTarget = EditorCodeSelection & {
  anchor: DOMRect;
};

export function EditorSelectionMenu({
  selection,
  onEditWithAi,
  onDismiss,
}: {
  selection: EditorSelectionTarget | null;
  onEditWithAi?: (selection: EditorSelectionTarget) => void;
  onDismiss: () => void;
}) {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  // A rect captured from CodeMirror is in viewport coordinates. Once the
  // editor moves, dismiss the action instead of leaving it over stale text.
  useEffect(() => {
    if (!selection) return;
    const dismiss = () => onDismissRef.current();
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [selection]);

  if (!selection) return null;

  return (
    <Popover
      anchor={selection.anchor}
      side="top"
      align="center"
      gap={6}
      onDismiss={onDismiss}
      role="toolbar"
      aria-label="Selected code actions"
      className="flex items-center gap-0.5 p-1"
    >
      {onEditWithAi ? (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onEditWithAi(selection);
            onDismiss();
          }}
          className="flex h-7 items-center gap-1.5 rounded-lg px-2 font-sans text-[13px] leading-none text-content outline-none ring-accent/40 hover:bg-content/5 focus-visible:ring-2"
        >
          <Sparkles
            aria-hidden="true"
            className="size-3.5 text-accent"
            strokeWidth={1.75}
          />
          Edit
          <kbd className="ml-0.5 text-[11px] text-content/50">Ctrl+K</kbd>
        </button>
      ) : null}
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          requestAddToChat(formatEditorSelectionReference(selection), "plain");
          onDismiss();
        }}
        className="flex h-7 items-center gap-1.5 rounded-lg px-2 font-sans text-[13px] leading-none text-content outline-none ring-accent/40 hover:bg-content/5 focus-visible:ring-2"
      >
        <MessageSquarePlus
          aria-hidden="true"
          className="size-3.5"
          strokeWidth={1.75}
        />
        Add to chat
      </button>
    </Popover>
  );
}
