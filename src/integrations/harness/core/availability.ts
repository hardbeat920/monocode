import type { HarnessId } from "../../../features/sessions/model/session";
import { HARNESSES } from "../../../features/sessions/model/session";
import {
  resolveAntigravityBinary,
  resolveClaudeBinary,
  resolveCodexBinary,
  resolveCursorBinary,
  resolveDevinBinary,
  resolveFxBinary,
  resolveGrokBinary,
  resolveHermesBinary,
  resolveOmpBinary,
  resolveOpenCodeBinary,
  resolvePiBinary,
  resolveSimpleProviderBinary,
} from "./child";
import { probeCustomClisAvailability } from "../../../features/providers/model/customClis";
import { isLiveHarness } from "./registry";
import { IS_WIN } from "../../../platform/tauri/platform";
import {
  emitHarnessAvailability,
  harnessAvailabilityProbedAt,
  markHarnessAvailabilityProbed,
  setHarnessAvailability,
  type HarnessAvailability,
} from "./availabilityState";

export type { HarnessAvailability } from "./availabilityState";
export {
  getHarnessAvailabilitySnapshot,
  hasProbedHarnessAvailability,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "./availabilityState";

/**
 * We only ever check whether the binary exists, never whether it is
 * authenticated, so the hint must not blame a login.
 */
const CLI: Record<HarnessId, { name: string; install?: string }> = {
  claude: { name: "Claude Code CLI" },
  codex: { name: "Codex CLI" },
  cursor: { name: "Cursor CLI" },
  grok: {
    name: "Grok Build CLI",
    install: "curl -fsSL https://x.ai/cli/install.sh | bash",
  },
  opencode: { name: "OpenCode CLI" },
  pi: { name: "Pi CLI", install: "npm i -g @earendil-works/pi-coding-agent" },
  omp: { name: "omp CLI", install: "curl -fsSL https://omp.sh/install | sh" },
  fx: { name: "fx CLI", install: "curl -fsSL https://fx.sh/setup.sh | bash" },
  hermes: {
    name: "Hermes Agent CLI",
    install:
      "Install from hermes-agent.nousresearch.com, then run hermes model",
  },
  antigravity: {
    name: IS_WIN
      ? "Antigravity CLI (agy)"
      : "Antigravity ACP server (agy_acp_server.par)",
  },
  devin: {
    name: "Devin CLI",
    install: IS_WIN
      ? "irm https://static.devin.ai/cli/setup.ps1 | iex"
      : "curl -fsSL https://cli.devin.ai/install.sh | bash",
  },
  gemini: { name: "Gemini CLI", install: "npm i -g @google/gemini-cli" },
  copilot: { name: "GitHub Copilot CLI", install: "npm i -g @github/copilot" },
  aider: { name: "Aider CLI", install: "pip install aider-chat" },
  goose: { name: "Goose CLI" },
  qwen: { name: "Qwen Code CLI", install: "npm i -g @qwen-code/qwen-code" },
  amp: { name: "Amp CLI", install: "npm i -g @sourcegraph/amp" },
  cline: { name: "Cline CLI", install: "npm i -g cline" },
  kiro: { name: "Kiro CLI" },
  roo: { name: "Roo Code CLI" },
  crush: { name: "Crush CLI" },
  vibe: { name: "Mistral Vibe CLI" },
  kimi: { name: "Kimi CLI" },
  junie: { name: "Junie CLI" },
  auggie: { name: "Auggie CLI", install: "npm i -g @augmentcode/auggie" },
  qoder: { name: "Qoder CLI" },
  custom: { name: "Custom CLI" },
};

const BUILTIN_RESOLVERS: Record<HarnessId, () => Promise<unknown>> = {
  cursor: resolveCursorBinary,
  claude: resolveClaudeBinary,
  codex: resolveCodexBinary,
  opencode: resolveOpenCodeBinary,
  pi: resolvePiBinary,
  omp: resolveOmpBinary,
  fx: resolveFxBinary,
  grok: resolveGrokBinary,
  hermes: resolveHermesBinary,
  antigravity: resolveAntigravityBinary,
  devin: resolveDevinBinary,
  gemini: () => resolveSimpleProviderBinary("gemini"),
  copilot: () => resolveSimpleProviderBinary("copilot"),
  aider: () => resolveSimpleProviderBinary("aider"),
  goose: () => resolveSimpleProviderBinary("goose"),
  qwen: () => resolveSimpleProviderBinary("qwen"),
  amp: () => resolveSimpleProviderBinary("amp"),
  cline: () => resolveSimpleProviderBinary("cline"),
  kiro: () => resolveSimpleProviderBinary("kiro"),
  roo: () => resolveSimpleProviderBinary("roo"),
  crush: () => resolveSimpleProviderBinary("crush"),
  vibe: () => resolveSimpleProviderBinary("vibe"),
  kimi: () => resolveSimpleProviderBinary("kimi"),
  junie: () => resolveSimpleProviderBinary("junie"),
  auggie: () => resolveSimpleProviderBinary("auggie"),
  qoder: () => resolveSimpleProviderBinary("qoder"),
  custom: async () => {
    const ok = await probeCustomClisAvailability();
    if (!ok) {
      throw new Error("No available custom CLIs");
    }
  },
};

let inflight: Promise<void> | null = null;

/**
 * A probe stats ~100 paths across the resolvers. The model picker and the
 * providers pane both probe on open, so without a TTL every open pays for it
 * again to learn what it already knows. Installing a CLI mid-session is rare,
 * and `force` covers it.
 */
const PROBE_TTL_MS = 30_000;

export function harnessUnavailableHint(id: HarnessId): string {
  const { name, install } = CLI[id];
  const how = install ? ` (\`${install}\`)` : "";
  return `${name} not found${how}. Install it, or restart PulseCode if it is already installed.`;
}

export function probeHarnessAvailability(
  options?: { force?: boolean },
): Promise<void> {
  if (inflight) return inflight;
  const lastProbe = harnessAvailabilityProbedAt();
  if (!options?.force && lastProbe > 0 && Date.now() - lastProbe < PROBE_TTL_MS) {
    return Promise.resolve();
  }
  inflight = Promise.all(
    [...HARNESSES, "custom" as HarnessId].map(async (id) => {
      if (id !== "custom" && !isLiveHarness(id)) return [id, false] as const;
      try {
        await BUILTIN_RESOLVERS[id]();
        return [id, true] as const;
      } catch {
        return [id, false] as const;
      }
    }),
  )
    .then((entries) => {
      const next = {} as HarnessAvailability;
      for (const [id, ok] of entries) next[id] = ok;
      setHarnessAvailability(next);
      emitHarnessAvailability();
    })
    .finally(() => {
      markHarnessAvailabilityProbed();
      inflight = null;
    });
  return inflight;
}
