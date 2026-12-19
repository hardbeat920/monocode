import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

describe("appCliPath", () => {
  beforeEach(() => {
    vi.resetModules();
    invoke.mockReset();
  });

  it("invokes once across calls", async () => {
    invoke.mockResolvedValue("C:/PulseCode/PulseCode.exe");
    const { appCliPath } = await import("./appCliPath");
    expect(await appCliPath()).toBe("C:/PulseCode/PulseCode.exe");
    expect(await appCliPath()).toBe("C:/PulseCode/PulseCode.exe");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("retries after a rejection", async () => {
    invoke.mockRejectedValueOnce(new Error("not ready")).mockResolvedValue("C:/x.exe");
    const { appCliPath } = await import("./appCliPath");
    await expect(appCliPath()).rejects.toThrow("not ready");
    expect(await appCliPath()).toBe("C:/x.exe");
  });
});
