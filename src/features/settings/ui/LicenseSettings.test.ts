// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getLicenseStatus: vi.fn(),
  activateLicense: vi.fn(),
  deactivateLicense: vi.fn(),
  claimFounderLicense: vi.fn(),
}));

vi.mock("../model/entitlements", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, ...mocks };
});

import { FREE_STATUS, type LicenseStatus } from "../model/entitlements";
import { LicenseSettings } from "./LicenseSettings";

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let tick = 0; tick < 4; tick += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function proStatus(overrides: Partial<LicenseStatus> = {}): LicenseStatus {
  return {
    ...FREE_STATUS,
    plan: "pro",
    active: true,
    valid: true,
    seats: 3,
    expires: "2027-12-15",
    licensee: "Acme",
    keyId: "k_test01",
    features: ["audit_export"],
    source: "license",
    founderCutoff: "2027-01-01",
    founderClaimed: false,
    founderEligible: false,
    hasStoredLicense: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.getLicenseStatus.mockResolvedValue(proStatus());
  mocks.activateLicense.mockResolvedValue(proStatus({ licensee: "Beta" }));
  mocks.deactivateLicense.mockResolvedValue({ ...FREE_STATUS });
  mocks.claimFounderLicense.mockResolvedValue(
    proStatus({
      source: "founder",
      licensee: "Founder",
      founderClaimed: true,
      founderEligible: false,
      hasStoredLicense: false,
      expires: "2027-12-16",
      founderExpires: "2027-12-16",
    }),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("LicenseSettings", () => {
  it("shows plan, seats, expiry, and deactivates the stored license", async () => {
    await act(async () => root.render(createElement(LicenseSettings)));
    await flush();
    expect(mocks.getLicenseStatus).toHaveBeenCalled();
    expect(container.textContent).toContain("Pro");
    expect(container.textContent).toContain("Signed license");
    expect(container.textContent).toContain("3");
    expect(container.textContent).toContain("2027-12-15");
    expect(container.textContent).toContain("Acme");
    expect(container.textContent).toContain("Audit export");

    const deactivate = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Deactivate this device"),
    )!;
    await act(async () => deactivate.click());
    await flush();
    expect(mocks.deactivateLicense).toHaveBeenCalled();
    expect(container.textContent).toContain("License removed from this device");
  });

  it("activates a pasted license key and shows the result", async () => {
    await act(async () => root.render(createElement(LicenseSettings)));
    await flush();
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="License key"]',
    )!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setValue.call(textarea, "pc1.valid.signature");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const activate = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Activate license"),
    )!;
    await act(async () => {
      activate.click();
    });
    await flush();
    expect(mocks.activateLicense).toHaveBeenCalledWith("pc1.valid.signature");
    expect(container.textContent).toContain("License activated");
    expect(container.textContent).toContain("Beta");
  });

  it("claims the founder entitlement when eligible", async () => {
    mocks.getLicenseStatus.mockResolvedValue({
      ...FREE_STATUS,
      founderEligible: true,
    });
    await act(async () => root.render(createElement(LicenseSettings)));
    await flush();
    const claim = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Claim founder Pro"),
    )!;
    expect(claim.disabled).toBe(false);
    await act(async () => claim.click());
    await flush();
    expect(mocks.claimFounderLicense).toHaveBeenCalled();
    expect(container.textContent).toContain("Founder Pro claimed");
    expect(container.textContent).toContain("Founder Pro");
  });

  it("shows an error when activation fails and keeps the key", async () => {
    mocks.activateLicense.mockRejectedValue(
      new Error("License signature is invalid"),
    );
    await act(async () => root.render(createElement(LicenseSettings)));
    await flush();
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="License key"]',
    )!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setValue.call(textarea, "pc1.tampered.signature");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const activate = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Activate license"),
    )!;
    await act(async () => {
      activate.click();
    });
    await flush();
    expect(container.textContent).toContain("License signature is invalid");
    expect(
      Array.from(container.querySelectorAll('[role="alert"]')).some((node) =>
        node.textContent?.includes("License signature is invalid"),
      ),
    ).toBe(true);
  });
});
