// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  FREE_STATUS,
  activateLicense,
  claimFounderLicense,
  deactivateLicense,
  getLicenseStatus,
  hasFeature,
  isInGracePeriod,
  normalizeLicenseStatus,
  PLAN_LABEL,
} from "./entitlements";

function withTauriRuntime(run: () => Promise<void>) {
  return async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    try {
      await run();
    } finally {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
      invoke.mockReset();
    }
  };
}

describe("entitlements", () => {
  it("reports Free with no paid features by default", () => {
    expect(FREE_STATUS.plan).toBe("free");
    expect(FREE_STATUS.active).toBe(false);
    expect(hasFeature(FREE_STATUS, "audit_export")).toBe(false);
    expect(PLAN_LABEL.pro).toBe("Pro");
  });

  it("unlocks audit_export only for an active license that grants it", () => {
    const pro = normalizeLicenseStatus({
      plan: "pro",
      active: true,
      valid: true,
      seats: 2,
      expires: "2027-12-15",
      licensee: "Acme",
      features: ["audit_export"],
      source: "license",
      founderCutoff: "2027-01-01",
      founderClaimed: false,
      founderEligible: false,
      hasStoredLicense: true,
    });
    expect(hasFeature(pro, "audit_export")).toBe(true);
    expect(pro.seats).toBe(2);
    expect(pro.expires).toBe("2027-12-15");
    expect(isInGracePeriod(pro)).toBe(false);

    const expired = normalizeLicenseStatus({
      ...pro,
      active: false,
      expired: true,
      features: [],
    });
    expect(hasFeature(expired, "audit_export")).toBe(false);
    expect(expired.expired).toBe(true);
  });

  it("tracks grace days and ignores malformed status values", () => {
    const inGrace = normalizeLicenseStatus({
      plan: "pro",
      active: true,
      seats: -3,
      features: ["audit_export", ""],
      graceDaysRemaining: 4,
      source: "license",
    });
    expect(inGrace.seats).toBe(1);
    expect(inGrace.features).toEqual(["audit_export"]);
    expect(isInGracePeriod(inGrace)).toBe(true);

    const malformed = normalizeLicenseStatus({ plan: "gold", active: "yes" });
    expect(malformed.plan).toBe("free");
    expect(malformed.active).toBe(false);
    expect(malformed.source).toBe("none");
  });

  it(
    "calls the desktop commands for status, activation, founder claim, and deactivation",
    withTauriRuntime(async () => {
      invoke
        .mockResolvedValueOnce({
          plan: "pro",
          active: true,
          seats: 1,
          features: ["audit_export"],
          source: "license",
        })
        .mockResolvedValueOnce({
          plan: "pro",
          active: true,
          seats: 1,
          features: ["audit_export"],
          source: "license",
        })
        .mockResolvedValueOnce({
          plan: "pro",
          active: true,
          seats: 1,
          features: ["audit_export"],
          source: "founder",
          founderClaimed: true,
        })
        .mockResolvedValueOnce({
          plan: "free",
          active: false,
          features: [],
          source: "none",
        });

      const status = await getLicenseStatus();
      expect(status.plan).toBe("pro");
      expect(hasFeature(status, "audit_export")).toBe(true);

      const activated = await activateLicense("  pc1.abc.def  ");
      expect(invoke).toHaveBeenCalledWith("license_activate", {
        license: "pc1.abc.def",
      });
      expect(activated.plan).toBe("pro");

      const founder = await claimFounderLicense();
      expect(invoke).toHaveBeenCalledWith("license_founder_claim");
      expect(founder.source).toBe("founder");
      expect(founder.founderClaimed).toBe(true);

      const deactivated = await deactivateLicense();
      expect(invoke).toHaveBeenCalledWith("license_deactivate");
      expect(deactivated.plan).toBe("free");
    }),
  );

  it("returns Free outside the desktop runtime", async () => {
    expect((await getLicenseStatus()).plan).toBe("free");
    await expect(activateLicense("pc1.abc.def")).rejects.toThrow("desktop app");
  });
});
