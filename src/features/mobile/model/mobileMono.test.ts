import { describe, expect, it, vi } from "vitest";

type Agent = {
  id: string;
  name: string;
  mascot: string;
  color: string;
  projects: string[];
};

const state = vi.hoisted(() => ({ pulseAgents: new Map<string, Agent>() }));

vi.mock("../../pulses/model/mono", () => ({
  PULSE_AGENT_COLORS: [],
  PULSE_AGENT_STATUS_LABEL: {},
  addPulseAgentProject: vi.fn(),
  createPulseAgent: () => ({ id: "new-pulse" }),
  findPulseAgent: (id: string) => state.pulseAgents.get(id),
  listPulseAgents: () => [...state.pulseAgents.values()],
  pulseAgentLook: (pulseAgent: Agent) => ({
    name: pulseAgent.name,
    mascot: pulseAgent.mascot,
    color: pulseAgent.color,
  }),
  pulseAgentState: () => ({ status: "idle" }),
  removePulseAgentProject: vi.fn(),
  updatePulseAgent: (id: string, change: (pulseAgent: Agent) => Agent) => {
    const pulseAgent = state.pulseAgents.get(id);
    if (pulseAgent) state.pulseAgents.set(id, change(pulseAgent));
  },
}));

import {
  handleMobilePulseAgentCreate,
  handleMobilePulseAgentUpdate,
} from "./mobileMono";

describe("mobile mono command wire shape", () => {
  it("answers mono.create with the phone's monoId and the internal id", () => {
    expect(handleMobilePulseAgentCreate()).toEqual({
      monoId: "new-pulse",
      pulseAgentId: "new-pulse",
    });
  });

  it("reads the phone's monoId and answers with both keys", () => {
    state.pulseAgents.set("m1", {
      id: "m1",
      name: "Old",
      mascot: "crab",
      color: "#aaf",
      projects: [],
    });
    expect(
      handleMobilePulseAgentUpdate({ monoId: "m1", name: "New" }),
    ).toMatchObject({
      monoId: "m1",
      pulseAgentId: "m1",
      name: "New",
    });
  });
});
