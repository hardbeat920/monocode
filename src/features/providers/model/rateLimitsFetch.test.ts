import { beforeEach, describe, expect, it, vi } from "vitest";

const child = vi.hoisted(() => ({
  live: 0,
  maxLive: 0,
  spawned: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../../platform/tauri/fs", () => ({
  homeDir: async () => "/home/test",
}));
vi.mock("../../../integrations/harness/core/child", () => ({
  resolveCodexBinary: async () => ({ path: "/bin/codex" }),
  inspectHarnessBinary: async () => ({
    path: "/bin/devin",
    version: "devin 3000.6.7 (260a97c8)",
  }),
  spawnChild: async (
    _id: string,
    _path: string,
    _args: string[],
    _cwd: string,
    account: { id: string },
  ) => {
    child.live += 1;
    child.maxLive = Math.max(child.maxLive, child.live);
    child.spawned.push(account.id);
  },
  watchChild: () => undefined,
  unwatchChild: () => {
    child.live = Math.max(0, child.live - 1);
  },
  killChild: async () => undefined,
}));
vi.mock("../../../integrations/harness/core/jsonRpc", () => ({
  JsonRpcClient: class {
    close() {}
    pushLine() {}
    respond() {
      return Promise.resolve();
    }
    notify() {
      return Promise.resolve();
    }
    async request(method: string) {
      if (method !== "account/rateLimits/read") return {};
      await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        rateLimits: {
          primary: { usedPercent: 10, windowDurationMins: 300 },
        },
      };
    }
  },
}));

import { invoke } from "@tauri-apps/api/core";
import {
  cachedDevinIdentity,
  fetchAntigravityRateLimits,
  fetchCodexRateLimits,
  fetchDevinRateLimits,
} from "./rateLimitsFetch";

describe("fetchDevinRateLimits", () => {
  const signedIn = {
    status: "ok",
    httpStatus: 200,
    usage: { name: "Ada", email: "ada@example.com", plan: "Pro", weeklyRemainingPercent: 42 },
  };

  it("sends the installed CLI's version and keeps the identity it returns", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(signedIn);
    const limits = await fetchDevinRateLimits();
    expect(invoke).toHaveBeenLastCalledWith("fetch_devin_usage", { cliVersion: "3000.6.7" });
    expect(limits.weekly?.usedPercent).toBe(58);
    expect(cachedDevinIdentity()).toEqual({ name: "Ada", email: "ada@example.com", plan: "Pro" });
  });

  it("forgets the identity when the key is rejected, not on a network failure", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(signedIn);
    await fetchDevinRateLimits();
    vi.mocked(invoke).mockResolvedValueOnce({ status: "error", error: "Devin usage request failed: timeout" });
    await fetchDevinRateLimits();
    expect(cachedDevinIdentity()?.email).toBe("ada@example.com");
    vi.mocked(invoke).mockResolvedValueOnce({
      status: "error",
      httpStatus: 401,
      error: "Devin sign-in expired",
    });
    const limits = await fetchDevinRateLimits();
    expect(limits.status).toBe("error");
    expect(cachedDevinIdentity()).toBeNull();
  });
});

describe("fetchCodexRateLimits", () => {
  beforeEach(() => {
    child.live = 0;
    child.maxLive = 0;
    child.spawned = [];
  });

  it("runs usage probes for different accounts one at a time", async () => {
    const results = await Promise.all([
      fetchCodexRateLimits("default"),
      fetchCodexRateLimits("account-work"),
      fetchCodexRateLimits("account-personal"),
    ]);

    expect(child.maxLive).toBe(1);
    expect(child.spawned).toEqual([
      "default",
      "account-work",
      "account-personal",
    ]);
    expect(results.map((result) => result.session?.usedPercent)).toEqual([
      10, 10, 10,
    ]);
  });
});

describe("fetchAntigravityRateLimits", () => {
  it("parses grouped usage from fetch_antigravity_usage and surfaces unavailable state", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      status: "ok",
      body: JSON.stringify({
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  { window: "5h", remaining_fraction: 0.8, reset_time: "2026-12-09T08:00:00Z" },
                ],
              },
            ],
          },
        },
      }),
    });
    const ok = await fetchAntigravityRateLimits();
    expect(invoke).toHaveBeenLastCalledWith("fetch_antigravity_usage");
    expect(ok.status).toBe("ok");
    expect(ok.groups?.[0].name).toBe("Gemini");
    expect(ok.session?.usedPercent).toBeCloseTo(20, 5);

    vi.mocked(invoke).mockResolvedValueOnce({
      status: "unavailable",
      error: "Antigravity not signed in. Run `agy` in a terminal to sign in.",
    });
    const signedOut = await fetchAntigravityRateLimits();
    expect(signedOut.status).toBe("unavailable");
    expect(signedOut.error).toContain("not signed in");
  });
});
