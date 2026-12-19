import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getActive: vi.fn(),
  connect: vi.fn(),
  setActive: vi.fn(),
  tauri: false,
  call: vi.fn(),
}));

vi.mock("../../../platform/daemon", () => ({
  getActiveDaemonClient: (...args: unknown[]) => mocks.getActive(...args),
  connectDaemonFromTauri: (...args: unknown[]) => mocks.connect(...args),
  setActiveDaemonClient: (...args: unknown[]) => mocks.setActive(...args),
  isTauriRuntime: () => mocks.tauri,
}));

import {
  generateTeamsSecret,
  getTeamsConfig,
  saveTeamsConfig,
  testTeams,
} from "./teams";

describe("Teams settings client", () => {
  it("uses the active daemon RPC client", async () => {
    mocks.getActive.mockReturnValue({ call: mocks.call });
    mocks.call.mockResolvedValueOnce({
      enabled: false,
      webhookUrl: "",
      secretSet: false,
      callbackBaseUrl: "",
    });
    await expect(getTeamsConfig()).resolves.toMatchObject({
      secretSet: false,
    });
    expect(mocks.call).toHaveBeenCalledWith("teams.getConfig");

    mocks.call.mockResolvedValueOnce({
      enabled: true,
      webhookUrl: "https://example.com/hook",
      secretSet: true,
      callbackBaseUrl: "https://pulsecode.example.com",
    });
    await saveTeamsConfig({
      enabled: true,
      webhookUrl: "https://example.com/hook",
      sharedSecret: "tsec_test_secret_value",
      callbackBaseUrl: "https://pulsecode.example.com",
    });
    expect(mocks.call).toHaveBeenLastCalledWith("teams.save", {
      enabled: true,
      webhookUrl: "https://example.com/hook",
      sharedSecret: "tsec_test_secret_value",
      callbackBaseUrl: "https://pulsecode.example.com",
    });

    mocks.call.mockResolvedValueOnce("tsec_generated");
    await expect(generateTeamsSecret()).resolves.toBe("tsec_generated");
    expect(mocks.call).toHaveBeenLastCalledWith("teams.generateSecret");

    mocks.call.mockResolvedValueOnce({
      status: "delivered",
      statusCode: 200,
      attempts: 1,
      error: null,
    });
    await expect(testTeams()).resolves.toMatchObject({ status: "delivered" });
    expect(mocks.call).toHaveBeenLastCalledWith("teams.test");
  });

  it("connects through Tauri when no daemon client is active", async () => {
    mocks.getActive.mockReturnValue(null);
    mocks.tauri = true;
    mocks.connect.mockResolvedValue({ call: mocks.call });
    mocks.call.mockResolvedValueOnce({
      enabled: false,
      webhookUrl: "",
      secretSet: false,
      callbackBaseUrl: "",
    });
    await getTeamsConfig();
    expect(mocks.connect).toHaveBeenCalled();
    expect(mocks.setActive).toHaveBeenCalled();
    mocks.tauri = false;
  });

  it("reports when the daemon is unavailable", async () => {
    mocks.getActive.mockReturnValue(null);
    mocks.tauri = false;
    await expect(getTeamsConfig()).rejects.toThrow(
      "PulseCode daemon is not connected",
    );
  });
});
