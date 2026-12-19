/** A desktop's agents, under the new `pulses` key or the release-old `monos`. */
export type AgentCatalog<Agent> = { pulses?: Agent[]; monos?: Agent[] };

/** The roster a desktop sent, preferring the new key over the legacy one. */
export function catalogAgents<Agent>(catalog: AgentCatalog<Agent>): Agent[] {
  return catalog.pulses ?? catalog.monos ?? [];
}
