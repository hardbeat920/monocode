import { invoke } from "@tauri-apps/api/core";

export type PlanId = "free" | "pro" | "team" | "enterprise";
export type LicenseSource = "none" | "license" | "founder";
export type EntitlementFeature = "audit_export";

export type LicenseStatus = {
  plan: PlanId;
  active: boolean;
  valid: boolean;
  seats: number;
  expires?: string;
  licensee?: string;
  keyId?: string;
  features: string[];
  graceDaysRemaining: number;
  expired: boolean;
  source: LicenseSource;
  error?: string;
  founderCutoff: string;
  founderClaimed: boolean;
  founderExpires?: string;
  founderEligible: boolean;
  hasStoredLicense: boolean;
};

export const PLAN_LABEL: Record<PlanId, string> = {
  free: "Free",
  pro: "Pro",
  team: "Team",
  enterprise: "Enterprise",
};

export const LICENSE_SOURCE_LABEL: Record<LicenseSource, string> = {
  none: "No license",
  license: "Signed license",
  founder: "Founder claim",
};

const PLANS: readonly PlanId[] = ["free", "pro", "team", "enterprise"];
const SOURCES: readonly LicenseSource[] = ["none", "license", "founder"];

export const FREE_STATUS: LicenseStatus = {
  plan: "free",
  active: false,
  valid: true,
  seats: 1,
  features: [],
  graceDaysRemaining: 0,
  expired: false,
  source: "none",
  founderCutoff: "2027-01-01",
  founderClaimed: false,
  founderEligible: false,
  hasStoredLicense: false,
};

function isPlan(value: unknown): value is PlanId {
  return (
    typeof value === "string" && (PLANS as readonly string[]).includes(value)
  );
}

function isSource(value: unknown): value is LicenseSource {
  return (
    typeof value === "string" && (SOURCES as readonly string[]).includes(value)
  );
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function normalizeLicenseStatus(raw: unknown): LicenseStatus {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...FREE_STATUS, features: [] };
  }
  const value = raw as Record<string, unknown>;
  const seats =
    typeof value.seats === "number" &&
    Number.isFinite(value.seats) &&
    value.seats >= 1
      ? Math.floor(value.seats)
      : 1;
  const features = Array.isArray(value.features)
    ? value.features.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      )
    : [];
  const graceDaysRemaining =
    typeof value.graceDaysRemaining === "number" &&
    Number.isFinite(value.graceDaysRemaining)
      ? Math.max(0, Math.floor(value.graceDaysRemaining))
      : 0;
  const expires = optionalString(value.expires);
  const licensee = optionalString(value.licensee);
  const keyId = optionalString(value.keyId);
  const error = optionalString(value.error);
  const founderExpires = optionalString(value.founderExpires);
  return {
    plan: isPlan(value.plan) ? value.plan : "free",
    active: value.active === true,
    valid: value.valid !== false,
    seats,
    ...(expires ? { expires } : {}),
    ...(licensee ? { licensee } : {}),
    ...(keyId ? { keyId } : {}),
    features,
    graceDaysRemaining,
    expired: value.expired === true,
    source: isSource(value.source) ? value.source : "none",
    ...(error ? { error } : {}),
    founderCutoff:
      optionalString(value.founderCutoff) ?? FREE_STATUS.founderCutoff,
    founderClaimed: value.founderClaimed === true,
    ...(founderExpires ? { founderExpires } : {}),
    founderEligible: value.founderEligible === true,
    hasStoredLicense: value.hasStoredLicense === true,
  };
}

/** Paid feature lookup. Existing shipped Free features are not gated here. */
export function hasFeature(
  status: LicenseStatus,
  feature: EntitlementFeature,
): boolean {
  return status.active && status.features.includes(feature);
}

export function isPaidPlan(status: LicenseStatus): boolean {
  return status.plan !== "free";
}

export function isInGracePeriod(status: LicenseStatus): boolean {
  return status.active && status.graceDaysRemaining > 0;
}

function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

export async function getLicenseStatus(): Promise<LicenseStatus> {
  if (!isTauriRuntime()) return { ...FREE_STATUS, features: [] };
  return normalizeLicenseStatus(await invoke("license_status"));
}

export async function activateLicense(license: string): Promise<LicenseStatus> {
  if (!isTauriRuntime()) {
    throw new Error("License activation is available in the desktop app");
  }
  return normalizeLicenseStatus(
    await invoke("license_activate", { license: license.trim() }),
  );
}

export async function deactivateLicense(): Promise<LicenseStatus> {
  if (!isTauriRuntime()) {
    throw new Error("License deactivation is available in the desktop app");
  }
  return normalizeLicenseStatus(await invoke("license_deactivate"));
}

export async function claimFounderLicense(): Promise<LicenseStatus> {
  if (!isTauriRuntime()) {
    throw new Error("Founder claim is available in the desktop app");
  }
  return normalizeLicenseStatus(await invoke("license_founder_claim"));
}
