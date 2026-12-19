import { useRef, useState } from "react";
import { Loader, Settings, Sparkles, Undo2 } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import type { PromptOptimizerModelMode } from "../model/promptOptimizerPrefs";

type Props = {
  optimizing: boolean;
  canOptimize: boolean;
  canUndo: boolean;
  disabled?: boolean;
  currentModelName: string;
  shortcutLabel?: string | null;
  onOptimize: (modeOverride?: PromptOptimizerModelMode) => void;
  onCancel: () => void;
  onUndo: () => void;
  onOpenSettings?: () => void;
};

export function OptimizePromptButton({
  optimizing,
  canOptimize,
  canUndo,
  disabled = false,
  currentModelName,
  shortcutLabel,
  onOptimize,
  onCancel,
  onUndo,
  onOpenSettings,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const shortcutHint = shortcutLabel ? ` (${shortcutLabel})` : "";
  const buttonTitle = optimizing
    ? "Optimizing… Click or press Esc to cancel"
    : `Optimize your input${shortcutHint} · Alt+click or right-click for current model`;

  return (
    <div className="relative flex shrink-0 items-center gap-1">
      {canUndo && !optimizing ? (
        <button
          type="button"
          title="Restore original prompt"
          aria-label="Undo prompt optimization"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onUndo}
          className="flex h-6.5 items-center gap-1 rounded-md border border-content/15 px-1.5 text-[11px] font-medium text-content/75 transition-colors hover:border-content/30 hover:bg-content/10 hover:text-content"
        >
          <Undo2 className="size-3 shrink-0" strokeWidth={1.8} />
          <span>Undo</span>
        </button>
      ) : null}

      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || (!optimizing && !canOptimize)}
        aria-label={optimizing ? "Cancel prompt optimization" : "Optimize your input"}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={buttonTitle}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          setMenuOpen(false);
          if (optimizing) {
            onCancel();
            return;
          }
          onOptimize(event.altKey ? "current" : undefined);
        }}
        onContextMenu={(event) => {
          if (optimizing || disabled || !canOptimize) return;
          event.preventDefault();
          setMenuOpen((value) => !value);
        }}
        className={`flex size-6.5 items-center justify-center rounded-md transition-colors ${
          optimizing
            ? "bg-accent/15 text-accent hover:bg-accent/25"
            : menuOpen
              ? "bg-selection text-content"
              : "text-content/55 hover:bg-content/10 hover:text-content"
        } disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-content/55`}
      >
        {optimizing ? (
          <Loader className="size-3.5 shrink-0 animate-spin" strokeWidth={2} />
        ) : (
          <Sparkles className="size-3.5 shrink-0" strokeWidth={1.75} />
        )}
      </button>

      {menuOpen ? (
        <Popover
          anchor={triggerRef}
          width={252}
          align="end"
          side="top"
          constrainHeight={false}
          onDismiss={() => setMenuOpen(false)}
          role="menu"
          className="p-1.5 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setMenuOpen(false);
              onOptimize("smart");
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-content hover:bg-content/10"
          >
            <Sparkles className="size-3.5 shrink-0 text-accent" strokeWidth={1.75} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Optimize (Fast default)</span>
              <span className="block truncate text-[10.5px] text-content/50">
                Low-latency model with codebase context
              </span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setMenuOpen(false);
              onOptimize("current");
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-content hover:bg-content/10"
          >
            <Sparkles className="size-3.5 shrink-0 text-content/70" strokeWidth={1.75} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Optimize with current model</span>
              <span className="block truncate text-[10.5px] text-content/50">
                {currentModelName} (minimal thinking)
              </span>
            </span>
          </button>
          {onOpenSettings ? (
            <>
              <div className="my-1 border-t border-content/10" />
              <button
                type="button"
                role="menuitem"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setMenuOpen(false);
                  onOpenSettings();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-content/80 hover:bg-content/10 hover:text-content"
              >
                <Settings className="size-3.5 shrink-0" strokeWidth={1.75} />
                <span>Optimizer settings…</span>
              </button>
            </>
          ) : null}
        </Popover>
      ) : null}
    </div>
  );
}
