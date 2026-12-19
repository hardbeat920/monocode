import { useEffect, useState } from "react";
import { CheckCircle, CircleAlert, GitBranch } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { MOD, SHIFT } from "../../../platform/tauri/platform";
import type {
  AttentionItem,
  AttentionPriority,
  AttentionTarget,
} from "../model/attentionQueue";

const PRIORITY_BADGE: Record<
  AttentionPriority,
  { label: string; className: string }
> = {
  awaiting_approval: {
    label: "Approval",
    className: "bg-amber-500/15 text-amber-300 border-amber-400/30",
  },
  awaiting_question: {
    label: "Question",
    className: "bg-accent/15 text-accent border-accent/30",
  },
  ci_failed: {
    label: "CI / Error",
    className: "bg-red-500/15 text-red-300 border-red-400/30",
  },
  completed_unread: {
    label: "Finished",
    className: "bg-emerald-500/15 text-emerald-300 border-emerald-400/30",
  },
};

export function AttentionQueueButton({
  count,
  hasUrgent,
  onClick,
}: {
  count: number;
  hasUrgent: boolean;
  onClick: () => void;
}) {
  if (count <= 0) return null;
  const label = `Attention Queue (${count} waiting · ${MOD}${SHIFT}U)`;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-tauri-drag-region="false"
      onClick={onClick}
      className={`flex h-6 shrink-0 cursor-default items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium transition-colors ${
        hasUrgent
          ? "border-amber-400/35 bg-amber-500/12 text-amber-200 hover:bg-amber-500/20"
          : "border-content/15 bg-content/7 text-content/80 hover:bg-content/12 hover:text-content"
      }`}
    >
      <CircleAlert className="size-3 shrink-0" strokeWidth={2} />
      <span>{count}</span>
    </button>
  );
}

export function AttentionQueueModal({
  items,
  onSelectTarget,
  onClose,
}: {
  items: readonly AttentionItem[];
  onSelectTarget: (target: AttentionTarget) => void;
  onClose: () => void;
}) {
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    setSelectedIndex((current) =>
      items.length === 0 ? 0 : Math.min(current, items.length - 1),
    );
  }, [items.length]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (items.length === 0) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSelectedIndex((idx) => (idx + 1) % items.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setSelectedIndex((idx) => (idx - 1 + items.length) % items.length);
      } else if (event.key === "Enter") {
        event.preventDefault();
        const chosen = items[selectedIndex];
        if (chosen) {
          onSelectTarget(chosen.target);
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [items, onClose, onSelectTarget, selectedIndex]);

  return (
    <Modal
      onClose={onClose}
      title="Attention Queue"
      description={`Jump directly to pending approvals, questions, failed CI, or finished sessions (${MOD}${SHIFT}U).`}
      size="md"
    >
      <div className="max-h-[420px] overflow-y-auto px-3 pb-3">
        {items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-content/55">
            <CheckCircle className="size-5 text-emerald-400/80" />
            <p className="text-[13px] font-medium text-content/80">
              All clear
            </p>
            <p className="text-[12px]">
              No agents are waiting for approval, input, or review.
            </p>
          </div>
        ) : (
          <ul role="listbox" aria-label="Attention items" className="space-y-1">
            {items.map((item, index) => {
              const badge = PRIORITY_BADGE[item.priority];
              const selected = index === selectedIndex;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={() => {
                      onSelectTarget(item.target);
                      onClose();
                    }}
                    className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                      selected
                        ? "border-accent/40 bg-selection text-content"
                        : "border-transparent bg-content/4 text-content/85 hover:bg-content/8"
                    }`}
                  >
                    <span
                      className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium">
                          {item.title}
                        </span>
                        <span className="shrink-0 text-[11px] text-content/45">
                          {item.projectLabel}
                        </span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 truncate text-[12px] text-content/60">
                        {item.target.kind === "ci_pr" ? (
                          <GitBranch className="size-3 shrink-0" />
                        ) : null}
                        <span className="truncate">{item.subtitle}</span>
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}
