import { useEffect, useState } from "react";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  AGENT_POLICY_HINT,
  AGENT_POLICY_LABEL,
  AGENT_POLICY_PROFILES,
  loadAgentPolicy,
  saveAgentPolicy,
  subscribeAgentPolicy,
  type AgentPolicyProfile,
} from "../model/agentPolicy";

const PROVIDERS = Object.keys(HARNESS_TITLE) as HarnessId[];

export function AgentPolicySettings() {
  const [, setVersion] = useState(0);

  useEffect(
    () => subscribeAgentPolicy(() => setVersion((value) => value + 1)),
    [],
  );

  return (
    <section
      id="setting-agent-policy"
      data-setting-id="agent-policy"
      className="pt-8 first:pt-0"
    >
      <div className="flex items-end gap-4 pb-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13px] font-semibold text-content">
            Permission policies
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-content/45">
            Set the access ceiling for each agent CLI. A session can still
            choose a stricter mode, but it cannot exceed the policy here. Aider
            and generic custom CLIs run as a single process without per-action
            approval, so they run only with Full.
          </p>
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
        {PROVIDERS.map((harness) => {
          const policy = loadAgentPolicy(harness);
          const title = HARNESS_TITLE[harness];
          return (
            <PolicyRow
              key={harness}
              harness={harness}
              title={title}
              policy={policy}
              onSelect={(next) => saveAgentPolicy(harness, next)}
            />
          );
        })}
      </div>
    </section>
  );
}

function PolicyRow({
  harness,
  title,
  policy,
  onSelect,
}: {
  harness: HarnessId;
  title: string;
  policy: AgentPolicyProfile;
  onSelect: (profile: AgentPolicyProfile) => void;
}) {
  return (
    <div
      className="settings-row flex items-start gap-6 border-b border-content/5 px-4 py-3.5 last:border-b-0"
      data-harness={harness}
    >
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-content">{title}</div>
        <p className="mt-1 text-[12px] leading-relaxed text-content/45">
          {AGENT_POLICY_HINT[policy]}
        </p>
      </div>
      <div
        role="radiogroup"
        aria-label={`Permission policy for ${title}`}
        className="inline-grid shrink-0 gap-0.5 rounded-md border border-content/10 p-0.5 text-[12px]"
        style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}
      >
        {AGENT_POLICY_PROFILES.map((profile) => {
          const selected = policy === profile;
          return (
            <button
              key={profile}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`${title}: ${AGENT_POLICY_LABEL[profile]}`}
              onClick={() => onSelect(profile)}
              className={`min-w-[68px] rounded px-2.5 py-1 text-center font-medium transition-colors ${
                selected
                  ? "bg-accent/18 text-content"
                  : "text-content/50 hover:bg-content/5 hover:text-content"
              }`}
            >
              {AGENT_POLICY_LABEL[profile]}
            </button>
          );
        })}
      </div>
    </div>
  );
}
