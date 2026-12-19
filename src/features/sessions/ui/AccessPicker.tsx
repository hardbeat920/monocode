import {
  ChevronDown,
  Lock,
  Pencil,
  Shield,
  Sparkles,
} from "../../../shared/ui/icons";
import {
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  HARNESS_TITLE,
  RUNTIME_MODE_HINT,
  RUNTIME_MODE_LABEL,
  RUNTIME_MODES,
  type HarnessId,
  type RuntimeMode,
} from "../model/session";
import {
  effectiveRuntimeModeForAgentPolicy,
  loadAgentPolicy,
  runtimeModesForAgentPolicy,
  subscribeAgentPolicy,
} from "../../settings/model/agentPolicy";
import { Popover } from "../../../shared/ui/Popover";

type Props = {
  value: RuntimeMode;
  onChange: (mode: RuntimeMode) => void;
  onClose?: () => void;
  busy?: boolean;
  side?: "top" | "bottom";
  variant?: "pill" | "plain";
  modes?: readonly RuntimeMode[];
  harness: HarnessId;
};

const MENU_WIDTH = 288;

const ICONS: Record<RuntimeMode, typeof Lock> = {
  supervised: Lock,
  "auto-accept-edits": Pencil,
  auto: Sparkles,
  "full-access": Shield,
};

export function AccessPicker({
  value,
  onChange,
  onClose,
  busy = false,
  side = "top",
  variant = "pill",
  modes = RUNTIME_MODES,
  harness,
}: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const policyProfile = useSyncExternalStore(
    subscribeAgentPolicy,
    () => loadAgentPolicy(harness),
    () => "standard" as const,
  );
  const allowedModes = useMemo(
    () => runtimeModesForAgentPolicy(harness, modes),
    [harness, modes, policyProfile],
  );
  const effectiveValue = policyProfile
    ? effectiveRuntimeModeForAgentPolicy(harness, value)
    : value;
  const [active, setActive] = useState(() =>
    Math.max(0, allowedModes.indexOf(effectiveValue)),
  );
  const isCapped = effectiveValue !== value;
  const cappedHint = isCapped
    ? ` Requested ${RUNTIME_MODE_LABEL[value]}, capped to ${RUNTIME_MODE_LABEL[effectiveValue]} by ${HARNESS_TITLE[harness]} permission policy (Settings → Permission policies).`
    : "";
  const Icon = ICONS[effectiveValue];

  const dismiss = (restore: boolean) => {
    setOpen(false);
    if (restore) onCloseRef.current?.();
  };

  const openMenu = () => {
    const selectedIndex = allowedModes.indexOf(effectiveValue);
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  };

  const pick = (mode: RuntimeMode) => {
    if (!allowedModes.includes(mode)) return;
    onChange(mode);
    dismiss(true);
  };

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(allowedModes.length - 1, i + 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const mode = allowedModes[active];
      if (mode) pick(mode);
    }
  };

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        data-access-picker-trigger
        title={`${RUNTIME_MODE_HINT[effectiveValue]}${cappedHint}${busy ? " Changes apply to the next turn." : ""}`}
        aria-label={RUNTIME_MODE_LABEL[effectiveValue]}
        aria-expanded={open}
        aria-haspopup="listbox"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (open) {
            dismiss(true);
            return;
          }
          openMenu();
        }}
        className={
          variant === "plain"
            ? `-mx-1.5 flex h-7 max-w-52 items-center gap-2 rounded-md px-1.5 text-[12px] text-content/85 ${
                open ? "bg-content/8" : "hover:bg-content/6"
              }`
            : `flex h-6.5 max-w-52 items-center gap-1 rounded-md px-1.5 ${
                open
                  ? "bg-selection text-content"
                  : "bg-selection text-content hover:bg-selection-hover"
              }`
        }
      >
        <Icon
          className={`size-3.5 shrink-0 ${effectiveValue === "full-access" ? "text-amber-400/90" : ""}`}
          strokeWidth={1.75}
        />
        <span
          className={`min-w-0 truncate ${variant === "plain" ? "" : "text-[11px]"}`}
        >
          {RUNTIME_MODE_LABEL[effectiveValue]}
        </span>
        {isCapped ? (
          <span
            className="shrink-0 rounded bg-amber-400/15 px-1 text-[10px] font-medium text-amber-300"
            data-policy-capped=""
          >
            capped
          </span>
        ) : null}
        <ChevronDown
          className={`size-3 shrink-0 text-content/50 ${open ? "rotate-180" : ""}`}
          strokeWidth={1.75}
        />
      </button>
      {open ? (
        <Popover
          anchor={root}
          side={side}
          width={MENU_WIDTH}
          autoFocus
          onDismiss={(reason) => dismiss(reason === "escape")}
          role="listbox"
          aria-label="Access"
          data-access-picker
          tabIndex={-1}
          onKeyDown={onMenuKey}
          className="p-1"
        >
          {allowedModes.map((mode, index) => {
            const ModeIcon = ICONS[mode];
            const selected = mode === effectiveValue;
            const highlighted = index === active;
            return (
              <button
                key={mode}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => pick(mode)}
                className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left ${
                  highlighted || selected
                    ? "bg-selection text-content"
                    : "text-content hover:bg-content/5"
                }`}
              >
                <ModeIcon
                  className={`mt-0.5 size-3.5 shrink-0 ${mode === "full-access" ? "text-amber-400/90" : "text-content/70"}`}
                  strokeWidth={1.75}
                />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium leading-5">
                    {RUNTIME_MODE_LABEL[mode]}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-content/50">
                    {RUNTIME_MODE_HINT[mode]}
                  </span>
                </span>
              </button>
            );
          })}
          {allowedModes.length < modes.length ? (
            <p className="px-2 py-1.5 text-[11px] leading-4 text-content/50">
              Higher access modes are blocked by {HARNESS_TITLE[harness]}{" "}
              permission policy. Change it in Settings → Permission policies.
            </p>
          ) : null}
          {busy ? (
            <p className="px-2 py-1.5 text-[11px] leading-4 text-content/50">
              Access changes apply to the next turn. Stop and resend to apply
              them now.
            </p>
          ) : null}
        </Popover>
      ) : null}
    </div>
  );
}
