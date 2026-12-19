import { useRef, useState } from "react";
import { Crosshair, X } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import {
  elementPillLabel,
  type UiElementContext,
} from "../../preview/model/elementContext";

type Props = {
  element: UiElementContext;
  onRemove: () => void;
};

export function ElementContextPill({ element, onRemove }: Props) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="group/chip flex max-w-full items-center gap-1 rounded-md border border-accent/35 bg-accent/10 px-2 py-0.5 text-[11.5px] text-content">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          title={`${element.selector} — click to inspect styles & HTML`}
          className="flex min-w-0 items-center gap-1.5 text-left hover:text-accent"
        >
          <Crosshair className="size-3 shrink-0 text-accent" strokeWidth={1.75} />
          <span className="max-w-52 truncate font-mono font-medium">
            {elementPillLabel(element)}
          </span>
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove element ${element.selector}`}
          className="ml-0.5 grid size-4 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content"
        >
          <X className="size-3" strokeWidth={1.75} />
        </button>
      </div>

      {open ? (
        <Popover
          anchor={triggerRef}
          side="top"
          align="start"
          width={380}
          onDismiss={() => setOpen(false)}
          className="p-2.5 text-[11.5px]"
        >
          <div className="flex items-center justify-between border-b border-stroke pb-1.5">
            <span className="truncate font-mono font-semibold text-content">
              {element.selector}
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="ml-2 text-content/45 hover:text-content"
              aria-label="Close element details"
            >
              <X className="size-3.5" strokeWidth={1.75} />
            </button>
          </div>
          <div className="mt-1.5 space-y-2">
            <div className="truncate text-[11px] text-content/55">
              {element.url}
            </div>
            {Object.keys(element.styles).length > 0 ? (
              <div>
                <div className="mb-1 text-[10.5px] font-medium uppercase tracking-wider text-content/45">
                  Computed Styles
                </div>
                <pre className="max-h-36 overflow-auto rounded border border-stroke bg-background p-2 font-mono text-[11px] leading-relaxed text-content/80">
                  {Object.entries(element.styles)
                    .map(([k, v]) => `${k}: ${v};`)
                    .join("\n")}
                </pre>
              </div>
            ) : null}
            {element.outerHtml ? (
              <div>
                <div className="mb-1 text-[10.5px] font-medium uppercase tracking-wider text-content/45">
                  HTML
                </div>
                <pre className="max-h-32 overflow-auto rounded border border-stroke bg-background p-2 font-mono text-[11px] leading-relaxed text-content/75">
                  {element.outerHtml}
                </pre>
              </div>
            ) : null}
          </div>
        </Popover>
      ) : null}
    </>
  );
}
