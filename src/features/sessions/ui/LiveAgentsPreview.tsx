import { useEffect, useState } from "react";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { formatLiveElapsed, type LiveAgent } from "../model/liveAgents";
import { projectKey, projectName } from "../../../shared/lib/paths";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupLabels,
  loadTabGroupMascots,
  resolveTabGroupColor,
  resolveTabGroupLabel,
  resolveTabGroupLogo,
  resolveTabGroupMascot,
} from "../../workspace/model/tabGroups";
import { Check, ChevronDown, ChevronUp, CircleAlert } from "../../../shared/ui/icons";
import { useTabGroupLogos } from "../../projects/hooks/useTabGroupLogos";
import { ProjectLogoIcon } from "../../projects/ui/ProjectLogoIcon";
import { HarnessIcon } from "./HarnessIcon";
import { ProjectMascot } from "../../projects/ui/ProjectMascot";
import { TerminalSpinner } from "./TerminalSpinner";

const LIVE_AGENT_MIN = 2;
const LIVE_AGENT_CAP = 4;
const LIVE_AGENT_AREA_ICON_CAP = 3;
const LIVE_AGENTS_COLLAPSED_KEY = "monocode-live-agents-collapsed";

function loadLiveAgentsCollapsed(): boolean {
  try {
    return localStorage.getItem(LIVE_AGENTS_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function saveLiveAgentsCollapsed(collapsed: boolean) {
  try {
    localStorage.setItem(LIVE_AGENTS_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

type WorkingArea = {
  key: string;
  seed: string;
  label: string;
  logoPath: string | null;
  color: string;
  mascot: string | null;
  active: boolean;
};

function uniqueWorkingAreas(
  agents: LiveAgent[],
  groupLabels: Record<string, string>,
  groupColors: Record<string, number>,
  groupCustomColors: Record<string, string>,
  groupLogos: Record<string, string>,
  groupMascots: Record<string, string>,
): WorkingArea[] {
  const byKey = new Map<string, WorkingArea>();
  for (const agent of agents) {
    const key = projectKey(agent.cwd);
    const live = !agent.needsApproval && !agent.done;
    const existing = byKey.get(key);
    if (existing) {
      if (live) existing.active = true;
      continue;
    }
    if (byKey.size >= LIVE_AGENT_AREA_ICON_CAP) continue;
    const seed = projectName(agent.cwd);
    byKey.set(key, {
      key,
      seed,
      label: resolveTabGroupLabel(key, groupLabels, seed),
      logoPath: resolveTabGroupLogo(key, groupLogos),
      color: resolveTabGroupColor(key, groupColors, groupCustomColors, seed),
      mascot: resolveTabGroupMascot(key, groupMascots),
      active: live,
    });
  }
  return Array.from(byKey.values());
}

type Props = {
  agents: LiveAgent[];
  activeSessionId?: string;
  onSelect?: (sessionId: string) => void;
  bottomSpacing?: boolean;
  groupLabels?: Record<string, string>;
  groupColors?: Record<string, number>;
  groupCustomColors?: Record<string, string>;
  groupLogos?: Record<string, string>;
  groupMascots?: Record<string, string>;
};

export function LiveAgentsPreview({
  agents,
  activeSessionId,
  onSelect,
  bottomSpacing = false,
  groupLabels: groupLabelsProp,
  groupColors: groupColorsProp,
  groupCustomColors: groupCustomColorsProp,
  groupLogos: groupLogosProp,
  groupMascots: groupMascotsProp,
}: Props) {
  const [loadedGroupLabels] = useState(loadTabGroupLabels);
  const [loadedGroupColors] = useState(loadTabGroupColors);
  const [loadedGroupCustomColors] = useState(loadTabGroupCustomColors);
  const loadedGroupLogos = useTabGroupLogos();
  const [loadedGroupMascots] = useState(loadTabGroupMascots);
  const groupLabels = groupLabelsProp ?? loadedGroupLabels;
  const groupColors = groupColorsProp ?? loadedGroupColors;
  const groupCustomColors = groupCustomColorsProp ?? loadedGroupCustomColors;
  const groupLogos = groupLogosProp ?? loadedGroupLogos;
  const groupMascots = groupMascotsProp ?? loadedGroupMascots;
  const [collapsed, setCollapsed] = useState(loadLiveAgentsCollapsed);
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const lockList = useLockOverscroll<HTMLDivElement>();
  const ticking =
    !collapsed &&
    agents.length >= LIVE_AGENT_MIN &&
    agents.some((agent) => !agent.done && agent.startedAt != null);

  useEffect(() => {
    if (!ticking) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [ticking]);

  if (agents.length < LIVE_AGENT_MIN) return null;

  const extra = agents.length - LIVE_AGENT_CAP;
  const visible =
    expanded || extra <= 0 ? agents : agents.slice(0, LIVE_AGENT_CAP);
  const workingAreas = collapsed
    ? uniqueWorkingAreas(
        agents,
        groupLabels,
        groupColors,
        groupCustomColors,
        groupLogos,
        groupMascots,
      )
    : [];

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      saveLiveAgentsCollapsed(next);
      return next;
    });
  };

  return (
    <section
      aria-label="Working agents"
      className={`shrink-0 px-2 ${bottomSpacing ? "pb-2" : ""}`}
      data-live-agents-preview={collapsed ? "collapsed" : "full"}
    >
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {agents.length} working agents
      </span>
      <div className="overflow-hidden rounded-lg bg-content/5">
        <button
          type="button"
          data-live-agents-toggle
          aria-expanded={!collapsed}
          aria-label={
            collapsed
              ? `Expand working agents (${agents.length})`
              : `Collapse working agents (${agents.length})`
          }
          onClick={toggleCollapsed}
          className="group/working-header flex h-8 w-full cursor-pointer items-center gap-2 px-3 text-left hover:bg-content/8"
        >
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full bg-accent shadow-[0_0_8px_var(--color-accent)] motion-safe:animate-pulse"
          />
          <span className="min-w-0 flex-1 truncate text-xs text-content/50 group-hover/working-header:text-content/85">
            Working
          </span>
          {workingAreas.length > 0 ? (
            <span
              data-live-agents-areas
              className="flex shrink-0 items-center gap-1"
            >
              {workingAreas.map((area) => (
                <span
                  key={area.key}
                  data-live-agent-area={area.key}
                  title={area.label}
                  className="grid size-3.5 shrink-0 place-items-center"
                >
                  {area.logoPath ? (
                    <ProjectLogoIcon
                      path={area.logoPath}
                      className="size-3.5 rounded-sm"
                      imageClassName="size-3.5"
                    />
                  ) : (
                    <ProjectMascot
                      project={area.seed}
                      color={area.color}
                      name={area.mascot}
                      className="size-2.5 shrink-0"
                      active={area.active}
                    />
                  )}
                </span>
              ))}
            </span>
          ) : null}
          <span className="shrink-0 text-[11px] tabular-nums text-content/45">
            {agents.length}
          </span>
          {collapsed ? (
            <ChevronUp
              className="size-3 shrink-0 text-content/45 group-hover/working-header:text-content/85"
              strokeWidth={1.75}
            />
          ) : (
            <ChevronDown
              className="size-3 shrink-0 text-content/45 group-hover/working-header:text-content/85"
              strokeWidth={1.75}
            />
          )}
        </button>
        {!collapsed ? (
          <>
            <div
              ref={expanded ? lockList : undefined}
              className={`flex flex-col gap-px px-1 ${
                extra > 0 ? "" : "pb-1"
              } ${expanded ? "max-h-[45vh] overflow-y-auto overscroll-none" : ""}`}
            >
              {visible.map((agent) => (
                <LiveAgentCard
                  key={agent.id}
                  agent={agent}
                  now={now}
                  selected={agent.id === activeSessionId}
                  onSelect={onSelect}
                  groupLabels={groupLabels}
                  groupColors={groupColors}
                  groupCustomColors={groupCustomColors}
                  groupMascots={groupMascots}
                />
              ))}
            </div>
            {extra > 0 ? (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded((open) => !open)}
                className="flex w-full items-center justify-center gap-1 px-2 py-1.5 text-[11px] text-content/50 hover:bg-content/8 hover:text-content"
              >
                {expanded ? (
                  <ChevronUp className="size-3" strokeWidth={1.75} />
                ) : (
                  <ChevronDown className="size-3" strokeWidth={1.75} />
                )}
                {expanded ? "Show less" : `${extra} more`}
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

function LiveAgentCard({
  agent,
  now,
  selected,
  onSelect,
  groupLabels,
  groupColors,
  groupCustomColors,
  groupMascots,
}: {
  agent: LiveAgent;
  now: number;
  selected: boolean;
  onSelect?: (sessionId: string) => void;
  groupLabels: Record<string, string>;
  groupColors: Record<string, number>;
  groupCustomColors: Record<string, string>;
  groupMascots: Record<string, string>;
}) {
  const seed = projectName(agent.cwd);
  const key = projectKey(agent.cwd);
  const project = resolveTabGroupLabel(key, groupLabels, seed);
  const color = resolveTabGroupColor(key, groupColors, groupCustomColors, seed);
  const elapsed = agent.done
    ? agent.durationMs != null
      ? formatLiveElapsed(0, agent.durationMs)
      : ""
    : agent.startedAt != null
      ? formatLiveElapsed(agent.startedAt, now)
      : "";
  const activity = agent.needsApproval
    ? "Need approval"
    : agent.done
      ? "Done"
      : agent.activity;
  const live = !agent.needsApproval && !agent.done;
  const title = [agent.title, project, activity, elapsed]
    .filter(Boolean)
    .join("\n");

  return (
    <button
      type="button"
      title={title}
      aria-label={[agent.title, project, activity, elapsed]
        .filter(Boolean)
        .join(", ")}
      aria-current={selected ? "true" : undefined}
      data-live-agent-card={agent.id}
      onClick={() => onSelect?.(agent.id)}
      className={`relative flex w-full flex-col rounded-md px-2 py-1.5 text-left ${
        selected ? "bg-selection" : "hover:bg-content/8"
      }`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <ProjectMascot
          project={seed}
          color={color}
          name={resolveTabGroupMascot(key, groupMascots)}
          className="size-2 shrink-0"
          active={live}
        />
        {live ? (
          <p className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-snug">
            {agent.title}
          </p>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-snug">
            {agent.title}
          </span>
        )}
      </span>
      <span
        className={`mt-1 flex min-w-0 items-center gap-1.5 pl-4 text-[11px] leading-tight ${
          agent.needsApproval
            ? "text-amber-400"
            : agent.done
              ? "text-emerald-400"
              : "text-content/50"
        }`}
      >
        {agent.needsApproval ? (
          <CircleAlert className="size-3 shrink-0" strokeWidth={1.75} />
        ) : agent.done ? (
          <Check className="size-3 shrink-0" strokeWidth={2.25} />
        ) : (
          <TerminalSpinner className="inline-block w-3 select-none text-center text-[11px] leading-none" />
        )}
        <span className="min-w-0 truncate">{activity}</span>
      </span>
      <span className="mt-1 flex min-w-0 items-center gap-1.5 pl-4 text-[11px] leading-tight text-content/45">
        <HarnessIcon harness={agent.harness} className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{project}</span>
        {elapsed ? (
          <span className="shrink-0 tabular-nums">{elapsed}</span>
        ) : null}
      </span>
    </button>
  );
}
