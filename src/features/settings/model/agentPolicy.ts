import type { RuntimeMode } from "../../sessions/model/session";
import { appendAuditEvent } from "./audit";
import { schedulePreferencesMirror } from "./kvPreferences";

export const AGENT_POLICY_PROFILES = ["safe", "standard", "full"] as const;
export type AgentPolicyProfile = (typeof AGENT_POLICY_PROFILES)[number];

export const AGENT_POLICY_DEFAULT: AgentPolicyProfile = "standard";

export const AGENT_POLICY_LABEL: Record<AgentPolicyProfile, string> = {
  safe: "Safe",
  standard: "Standard",
  full: "Full",
};

export const AGENT_POLICY_HINT: Record<AgentPolicyProfile, string> = {
  safe: "Ask before file changes, shell commands, and network access.",
  standard: "Allow project file edits; ask before shell and network access.",
  full: "Allow all actions and record every permission decision.",
};

export type AgentPolicyAction =
  "read" | "write" | "shell" | "network" | "other";

export type AgentPolicyDecision = "allow" | "requires_approval" | "deny";

export type AgentPolicyRequest = {
  kind?: string;
  title?: string;
  path?: string;
  cwd?: string;
};

export type AgentPolicyAuditEvent = {
  ts: number;
  harness: string;
  sessionId?: string;
  profile: AgentPolicyProfile;
  runtimeMode: RuntimeMode;
  action: AgentPolicyAction;
  decision: AgentPolicyDecision;
  source: "auto" | "user" | "plan" | "policy";
  kind?: string;
  title?: string;
  callId?: string;
};

const PROFILES_KEY = "pulsecode.agentPolicy.profiles";
const POLICY_CHANGE_EVENT = "pulsecode:agent-policy-change";
export const AGENT_POLICY_AUDIT_EVENT = "pulsecode:agent-policy-audit";

const RUNTIME_MODE_RANK: Record<RuntimeMode, number> = {
  supervised: 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

const POLICY_RUNTIME_MODE: Record<AgentPolicyProfile, RuntimeMode> = {
  safe: "supervised",
  standard: "auto-accept-edits",
  full: "full-access",
};

function isAgentPolicyProfile(value: unknown): value is AgentPolicyProfile {
  return (AGENT_POLICY_PROFILES as readonly unknown[]).includes(value);
}

function readProfiles(): Record<string, AgentPolicyProfile> {
  try {
    const raw = localStorage.getItem(PROFILES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const profiles: Record<string, AgentPolicyProfile> = {};
    for (const [harness, profile] of Object.entries(parsed)) {
      if (isAgentPolicyProfile(profile)) profiles[harness] = profile;
    }
    return profiles;
  } catch {
    return {};
  }
}

export function loadAgentPolicy(harness: string): AgentPolicyProfile {
  return readProfiles()[harness] ?? AGENT_POLICY_DEFAULT;
}

export function loadAgentPolicies(): Record<string, AgentPolicyProfile> {
  return readProfiles();
}

export function saveAgentPolicy(
  harness: string,
  profile: AgentPolicyProfile,
): void {
  const profiles = readProfiles();
  profiles[harness] = profile;
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
    schedulePreferencesMirror();
  } catch {
    // Private mode or a full storage quota keeps the in-memory session usable.
  }
  void appendAuditEvent({
    actor: "user",
    event: "permission.changed",
    payload: { harness, profile },
  });
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(POLICY_CHANGE_EVENT, {
        detail: { harness, profile },
      }),
    );
  }
}

export function subscribeAgentPolicy(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(POLICY_CHANGE_EVENT, onStoreChange);
  return () => window.removeEventListener(POLICY_CHANGE_EVENT, onStoreChange);
}

const KIND_ACTIONS: Record<string, AgentPolicyAction> = {
  read: "read",
  search: "read",
  list: "read",
  edit: "write",
  write: "write",
  create: "write",
  delete: "write",
  move: "write",
  apply_patch: "write",
  execute: "shell",
  shell: "shell",
  bash: "shell",
  command: "shell",
  run: "shell",
  terminal: "shell",
  fetch: "network",
  network: "network",
  web: "network",
  websearch: "network",
  webfetch: "network",
  http: "network",
  browser: "network",
  external_directory: "other",
};

/** Classify a provider tool request into the action a policy evaluates. */
export function policyActionForTool(
  kind: string | undefined,
  title?: string,
): AgentPolicyAction {
  const normalizedKind = (kind ?? "").trim().toLowerCase();
  const fromKind = KIND_ACTIONS[normalizedKind];
  if (fromKind) return fromKind;

  const normalizedTitle = (title ?? "").trim().toLowerCase();
  if (!normalizedTitle) return "other";
  if (/^(run|exec|shell|bash|terminal)\b/.test(normalizedTitle)) {
    return "shell";
  }
  if (/^(fetch|web|http|browse)\b/.test(normalizedTitle)) {
    return "network";
  }
  if (/^(read|search|list|find|grep)\b/.test(normalizedTitle)) {
    return "read";
  }
  if (/^(edit|write|create|delete|move|patch|apply)\b/.test(normalizedTitle)) {
    return "write";
  }
  return "other";
}

function resolveSegments(path: string): string {
  const parts = path.split("/");
  const out: string[] = [];
  const hasLeadingSlash = path.startsWith("/");
  const drivePrefix = /^[A-Za-z]:$/.test(parts[0] ?? "") ? parts.shift()! : "";
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(part);
  }
  if (drivePrefix) return `${drivePrefix}/${out.join("/")}`;
  return `${hasLeadingSlash ? "/" : ""}${out.join("/")}`;
}

function isOutsideProject(
  path: string | undefined,
  cwd: string | undefined,
): boolean {
  if (!path || !cwd) return false;
  const rawPath = path.replace(/\\/g, "/");
  const rawCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const isWindowsPath =
    /^[A-Za-z]:\//.test(rawPath) || /^[A-Za-z]:\//.test(rawCwd);
  const absolute = rawPath.startsWith("/") || /^[A-Za-z]:\//.test(rawPath);
  if (!absolute) return false;
  let normalizedPath = resolveSegments(rawPath).replace(/\/+$/, "");
  let normalizedCwd = resolveSegments(rawCwd).replace(/\/+$/, "");
  if (isWindowsPath) {
    normalizedPath = normalizedPath.toLowerCase();
    normalizedCwd = normalizedCwd.toLowerCase();
  }
  return (
    normalizedPath !== normalizedCwd &&
    !normalizedPath.startsWith(`${normalizedCwd}/`)
  );
}

/** Pure policy mapping used by tests and the harness permission boundary. */
export function evaluateAgentPolicy(
  profile: AgentPolicyProfile,
  request: AgentPolicyRequest | string,
): AgentPolicyDecision {
  if (profile === "full") return "allow";
  const input = typeof request === "string" ? { kind: request } : request;
  const action = policyActionForTool(input.kind, input.title);
  if (action === "read") return "allow";
  if (action === "write") {
    if (profile === "standard" && !isOutsideProject(input.path, input.cwd)) {
      return "allow";
    }
    return "requires_approval";
  }
  if (profile === "standard" && action === "other") {
    return "requires_approval";
  }
  return "requires_approval";
}

/**
 * Map a provider policy to the most permissive runtime mode it allows.
 * Session runtime modes can still be stricter; clamping happens in the
 * harness registry before a turn starts.
 */
/**
 * Provider-side policy check for a permission request.
 *
 * `sendHarnessTurn` already clamps the runtime mode to the provider policy
 * ceiling before the adapter starts, so `full-access` reaching an adapter
 * means the Full policy admitted it. Non-full modes are evaluated against the
 * current policy so auto-approval lists can never widen it.
 */
export function evaluateAgentPolicyForRuntime(
  harness: string,
  runtimeMode: RuntimeMode,
  request: AgentPolicyRequest,
): AgentPolicyDecision {
  if (runtimeMode === "full-access") return "allow";
  return evaluateAgentPolicy(loadAgentPolicy(harness), request);
}

export function agentPolicyRuntimeCap(
  profile: AgentPolicyProfile,
): RuntimeMode {
  return POLICY_RUNTIME_MODE[profile];
}

export function effectiveRuntimeModeForAgentPolicy(
  harness: string,
  requestedMode: RuntimeMode,
): RuntimeMode {
  const cap = agentPolicyRuntimeCap(loadAgentPolicy(harness));
  return RUNTIME_MODE_RANK[requestedMode] > RUNTIME_MODE_RANK[cap]
    ? cap
    : requestedMode;
}

/** Filter a session picker's modes down to what the provider policy allows. */
export function runtimeModesForAgentPolicy(
  harness: string,
  modes: readonly RuntimeMode[],
): RuntimeMode[] {
  const ceiling =
    RUNTIME_MODE_RANK[agentPolicyRuntimeCap(loadAgentPolicy(harness))];
  return modes.filter((mode) => RUNTIME_MODE_RANK[mode] <= ceiling);
}

const auditListeners = new Set<(event: AgentPolicyAuditEvent) => void>();

export function subscribeAgentPolicyAudit(
  listener: (event: AgentPolicyAuditEvent) => void,
): () => void {
  auditListeners.add(listener);
  return () => auditListeners.delete(listener);
}

export function recordAgentPolicyAudit(event: AgentPolicyAuditEvent): void {
  void appendAuditEvent({
    actor: event.source === "user" ? "user" : "system",
    sessionId: event.sessionId,
    event:
      event.decision === "requires_approval"
        ? "approval.requested"
        : "approval.resolved",
    payload: {
      harness: event.harness,
      profile: event.profile,
      runtimeMode: event.runtimeMode,
      action: event.action,
      decision: event.decision,
      source: event.source,
      kind: event.kind,
      title: event.title,
      callId: event.callId,
    },
  });
  for (const listener of auditListeners) {
    try {
      listener(event);
    } catch {
      // One audit consumer must not break a provider's permission handling.
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<AgentPolicyAuditEvent>(AGENT_POLICY_AUDIT_EVENT, {
        detail: event,
      }),
    );
  }
}

export function auditPermissionDecision(input: {
  harness: string;
  sessionId?: string;
  runtimeMode: RuntimeMode;
  decision: AgentPolicyDecision;
  source: AgentPolicyAuditEvent["source"];
  kind?: string;
  title?: string;
  callId?: string;
}): void {
  recordAgentPolicyAudit({
    ts: Date.now(),
    harness: input.harness,
    sessionId: input.sessionId,
    profile: loadAgentPolicy(input.harness),
    runtimeMode: input.runtimeMode,
    action: policyActionForTool(input.kind, input.title),
    decision: input.decision,
    source: input.source,
    kind: input.kind,
    title: input.title,
    callId: input.callId,
  });
}
