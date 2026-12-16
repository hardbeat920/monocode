// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getTeamsConfig: vi.fn(),
  saveTeamsConfig: vi.fn(),
  generateTeamsSecret: vi.fn(),
  testTeams: vi.fn(),
}));

vi.mock("../model/teams", () => mocks);

import { TeamsSettings } from "./TeamsSettings";

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let tick = 0; tick < 4; tick += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.getTeamsConfig.mockResolvedValue({
    enabled: false,
    webhookUrl: "",
    secretSet: false,
    callbackBaseUrl: "",
  });
  mocks.saveTeamsConfig.mockResolvedValue({
    enabled: true,
    webhookUrl: "https://example.com/hook",
    secretSet: true,
    callbackBaseUrl: "https://pulsecode.example.com",
  });
  mocks.generateTeamsSecret.mockResolvedValue("tsec_generated_secret");
  mocks.testTeams.mockResolvedValue({
    status: "delivered",
    statusCode: 200,
    attempts: 1,
    error: null,
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("TeamsSettings", () => {
  it("loads config and generates a shared secret", async () => {
    await act(async () => {
      root.render(createElement(TeamsSettings));
    });
    await flush();
    expect(mocks.getTeamsConfig).toHaveBeenCalled();

    const generate = Array.from(
      container.querySelectorAll("button"),
    ).find((button) => button.textContent?.includes("Generate secret"))!;
    await act(async () => {
      generate.click();
    });
    await flush();
    expect(mocks.generateTeamsSecret).toHaveBeenCalled();
    expect(container.textContent).toContain("New Teams shared secret generated");
  });

  it("saves webhook settings and sends a test card", async () => {
    await act(async () => {
      root.render(createElement(TeamsSettings));
    });
    await flush();

    const fields = container.querySelectorAll<HTMLInputElement>("input");
    const enabled = fields[0];
    const webhook = fields[1];
    const callback = fields[2];
    await act(async () => {
      enabled.click();
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setValue.call(webhook, "https://example.com/hook");
      webhook.dispatchEvent(new Event("input", { bubbles: true }));
      setValue.call(callback, "https://pulsecode.example.com");
      callback.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sendTest = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Send test"),
    )!;
    await act(async () => {
      sendTest.click();
    });
    await flush();
    expect(mocks.saveTeamsConfig).toHaveBeenCalledWith({
      enabled: true,
      webhookUrl: "https://example.com/hook",
      sharedSecret: undefined,
      callbackBaseUrl: "https://pulsecode.example.com",
    });
    expect(mocks.testTeams).toHaveBeenCalled();
    expect(container.textContent).toContain("Teams test card delivered");
  });
});
