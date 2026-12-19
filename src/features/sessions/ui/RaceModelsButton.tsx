import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  getHarnessAvailabilitySnapshot,
  hasProbedHarnessAvailability,
  isHarnessAvailable,
  probeHarnessAvailability,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { Check, GitCompare, Play } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import {
  availableRaceHarnesses,
  type RaceCandidateTarget,
} from "../model/abRace";
import {
  getModelSnapshot,
  getPickerVisibilitySnapshot,
  isPickerProviderVisible,
  modelsFor,
  preferredModelId,
  subscribeModels,
  subscribePickerVisibility,
} from "../model/models";
import { HARNESS_TITLE, type HarnessId } from "../model/session";
import { HarnessIcon } from "./HarnessIcon";

type Props = {
  currentHarness: HarnessId;
  currentModel: string;
  hasPrompt: boolean;
  disabled?: boolean;
  onStartRace: (targets: RaceCandidateTarget[]) => void;
};

const MAX_CANDIDATES = 3;
const MIN_CANDIDATES = 2;

export function RaceModelsButton({
  currentHarness,
  currentModel,
  hasPrompt,
  disabled = false,
  onStartRace,
}: Props) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const availability = useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
  );
  const visibility = useSyncExternalStore(
    subscribePickerVisibility,
    getPickerVisibilitySnapshot,
  );
  const modelSnapshot = useSyncExternalStore(subscribeModels, getModelSnapshot);

  const harnesses = useMemo(
    () =>
      availableRaceHarnesses({
        installed: isHarnessAvailable,
        visible: isPickerProviderVisible,
        probed: hasProbedHarnessAvailability(),
      }),
    [availability, visibility],
  );

  useEffect(() => {
    if (!open) return;
    void probeHarnessAvailability();
    if (harnesses.length > 0) void refreshHarnessCatalogs(harnesses);
  }, [open, harnesses]);

  const [selected, setSelected] = useState<RaceCandidateTarget[]>(() => [
    { harness: currentHarness, model: currentModel },
  ]);

  useEffect(() => {
    if (!open) return;
    // Seed with current model + first other available harness when opened.
    setSelected((prev) => {
      if (prev.length >= MIN_CANDIDATES) return prev;
      const next: RaceCandidateTarget[] = [
        { harness: currentHarness, model: currentModel },
      ];
      for (const harness of harnesses) {
        if (next.length >= MIN_CANDIDATES) break;
        if (harness === currentHarness) continue;
        next.push({
          harness,
          model: preferredModelId(harness) || modelsFor(harness)[0]?.id || "",
        });
      }
      return next;
    });
  }, [open, currentHarness, currentModel, harnesses, modelSnapshot]);

  const isSelected = (harness: HarnessId, model: string) =>
    selected.some((item) => item.harness === harness && item.model === model);

  const toggleTarget = (harness: HarnessId, model: string) => {
    setSelected((prev) => {
      const exists = prev.some(
        (item) => item.harness === harness && item.model === model,
      );
      if (exists) {
        return prev.filter(
          (item) => !(item.harness === harness && item.model === model),
        );
      }
      if (prev.length >= MAX_CANDIDATES) return prev;
      return [...prev, { harness, model }];
    });
  };

  const canLaunch =
    hasPrompt &&
    selected.length >= MIN_CANDIDATES &&
    selected.length <= MAX_CANDIDATES;

  return (
    <div className="relative flex shrink-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label="Race Models"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Race 2-3 models side-by-side in isolated worktrees"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
        className={`flex h-6.5 items-center gap-1 rounded-md px-1.5 text-[11px] transition-colors ${
          open
            ? "bg-selection text-content"
            : "text-content/55 hover:bg-content/10 hover:text-content"
        } disabled:opacity-35`}
      >
        <GitCompare className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span className="hidden sm:inline">Race</span>
      </button>

      {open ? (
        <Popover
          anchor={triggerRef}
          width={296}
          align="end"
          side="top"
          onDismiss={() => setOpen(false)}
          className="rounded-xl border border-stroke bg-surface p-2.5 shadow-xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <div>
              <div className="text-[12px] font-medium text-content">
                Race Models (A/B)
              </div>
              <div className="text-[10px] text-content/50">
                Pick 2–3 models to run in isolated worktrees
              </div>
            </div>
            <span className="rounded bg-content/10 px-1.5 py-0.5 text-[10px] tabular-nums text-content/70">
              {selected.length}/{MAX_CANDIDATES}
            </span>
          </div>

          <div className="max-h-60 space-y-2 overflow-y-auto pr-0.5">
            {harnesses.map((harness) => {
              const models = modelsFor(harness).slice(0, 4);
              const fallbackModel = preferredModelId(harness) || harness;
              const list =
                models.length > 0
                  ? models.map((m) => ({ id: m.id, label: m.name || m.id }))
                  : [{ id: fallbackModel, label: fallbackModel }];

              return (
                <div key={harness} className="space-y-1">
                  <div className="flex items-center gap-1.5 px-1 text-[11px] font-medium text-content/65">
                    <HarnessIcon harness={harness} className="size-3.5" />
                    <span>{HARNESS_TITLE[harness]}</span>
                  </div>
                  <div className="space-y-0.5">
                    {list.map((model) => {
                      const active = isSelected(harness, model.id);
                      const atLimit =
                        !active && selected.length >= MAX_CANDIDATES;
                      return (
                        <button
                          key={`${harness}:${model.id}`}
                          type="button"
                          disabled={atLimit}
                          onClick={() => toggleTarget(harness, model.id)}
                          className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[11px] transition-colors ${
                            active
                              ? "bg-accent/15 text-content"
                              : "text-content/75 hover:bg-content/5 hover:text-content"
                          } disabled:opacity-35`}
                        >
                          <span className="truncate">{model.label}</span>
                          {active ? (
                            <Check
                              className="size-3 shrink-0 text-accent"
                              strokeWidth={2}
                            />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-stroke pt-2">
            <span className="text-[10px] text-content/50">
              {hasPrompt
                ? "Uses current composer prompt"
                : "Type a prompt first"}
            </span>
            <button
              type="button"
              disabled={!canLaunch}
              onClick={() => {
                setOpen(false);
                onStartRace(selected);
              }}
              className="flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-35"
            >
              <Play className="size-3" strokeWidth={2} />
              <span>Start Race ({selected.length})</span>
            </button>
          </div>
        </Popover>
      ) : null}
    </div>
  );
}
