import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Check,
  Lock,
  Pencil,
  Shield,
  Sparkles,
} from "../../../shared/ui/icons";
import {
  HARNESS_TITLE,
  RUNTIME_MODES,
  RUNTIME_MODE_HINT,
  RUNTIME_MODE_LABEL,
  type HarnessId,
  type RuntimeMode,
} from "../../sessions/model/session";
import {
  effectiveRuntimeModeForAgentPolicy,
  loadAgentPolicy,
  runtimeModesForAgentPolicy,
  subscribeAgentPolicy,
} from "../../settings/model/agentPolicy";

const ICONS = {
  supervised: Lock,
  "auto-accept-edits": Pencil,
  auto: Sparkles,
  "full-access": Shield,
};

export function QuickPermissionIcon({
  mode,
  className,
}: {
  mode: RuntimeMode;
  className?: string;
}) {
  const Icon = ICONS[mode];
  return (
    <Icon
      className={`${className ?? ""} ${mode === "full-access" ? "text-amber-400/90" : ""}`}
      strokeWidth={1.75}
    />
  );
}

export function QuickPermissions({
  value,
  onChange,
  onClose,
  harness,
}: {
  value: RuntimeMode;
  onChange: (mode: RuntimeMode) => void;
  onClose: () => void;
  harness: HarnessId;
}) {
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const policyProfile = useSyncExternalStore(
    subscribeAgentPolicy,
    () => loadAgentPolicy(harness),
    () => "standard" as const,
  );
  const allowedModes = useMemo(
    () => runtimeModesForAgentPolicy(harness, RUNTIME_MODES),
    [harness, policyProfile],
  );
  const effectiveValue = policyProfile
    ? effectiveRuntimeModeForAgentPolicy(harness, value)
    : value;
  const [active, setActive] = useState(() =>
    Math.max(0, allowedModes.indexOf(effectiveValue)),
  );
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const selectedIndex = allowedModes.indexOf(effectiveValue);
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
  }, [allowedModes, effectiveValue]);
  const pick = (mode: RuntimeMode) => {
    if (!allowedModes.includes(mode)) return;
    onChange(mode);
    onClose();
  };

  return (
    <div
      ref={root}
      role="listbox"
      aria-label="Permissions"
      aria-activedescendant={`${id}-${active}`}
      tabIndex={-1}
      className="min-h-0 overflow-y-auto overscroll-none border-t border-stroke p-2 outline-none"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActive(
            (index) =>
              (index + step + allowedModes.length) % allowedModes.length,
          );
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          const mode = allowedModes[active];
          if (mode) pick(mode);
        }
      }}
    >
      {allowedModes.map((mode, index) => {
        const selected = mode === effectiveValue;
        return (
          <button
            key={mode}
            id={`${id}-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={selected}
            onMouseDown={(event) => {
              event.preventDefault();
              root.current?.focus({ preventScroll: true });
            }}
            onMouseEnter={() => setActive(index)}
            onClick={() => pick(mode)}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${active === index ? "bg-selection-emphasis text-content" : "text-content/75 hover:bg-selection-hover"}`}
          >
            <QuickPermissionIcon mode={mode} className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">
                {RUNTIME_MODE_LABEL[mode]}
              </span>
              <span className="mt-0.5 block text-[11px] text-content/45">
                {RUNTIME_MODE_HINT[mode]}
              </span>
            </span>
            {selected ? (
              <Check className="size-3.5 shrink-0 text-accent" />
            ) : null}
          </button>
        );
      })}
      {allowedModes.length < RUNTIME_MODES.length ? (
        <p className="px-3 pb-1 pt-2 text-[11px] leading-4 text-content/45">
          Higher modes are blocked by {HARNESS_TITLE[harness]} permission policy
          (Settings → Permission policies).
        </p>
      ) : null}
    </div>
  );
}
