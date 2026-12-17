import { beforeEach, describe, expect, it } from "vitest";
import {
  loadProviderLaunchArgs,
  parseLaunchArgs,
  resolveProviderLaunchArgs,
  saveProviderLaunchArgs,
} from "./providerLaunchArgs";

const store = new Map<string, string>();
const mockStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    store.set(key, String(value));
  },
  removeItem: (key: string) => {
    store.delete(key);
  },
  clear: () => {
    store.clear();
  },
};

Object.defineProperty(globalThis, "localStorage", {
  value: mockStorage,
  configurable: true,
});

describe("providerLaunchArgs", () => {
  beforeEach(() => {
    store.clear();
  });

  it("splits whitespace-separated flags and values", () => {
    expect(parseLaunchArgs("--verbose --profile dev -c foo=bar")).toEqual({
      args: ["--verbose", "--profile", "dev", "-c", "foo=bar"],
    });
  });

  it("preserves quoted strings and escaped quotes", () => {
    expect(
      parseLaunchArgs(`--system "hello \\"world\\"" --tag 'two words'`),
    ).toEqual({
      args: ["--system", 'hello "world"', "--tag", "two words"],
    });
  });

  it("returns an error for unclosed quotes", () => {
    const result = parseLaunchArgs('--flag "unclosed');
    expect(result.error).toBeTruthy();
    expect(result.args).toEqual([]);
  });

  it("persists and clears per-provider launch arguments", () => {
    expect(loadProviderLaunchArgs("claude")).toBe("");
    expect(saveProviderLaunchArgs("claude", "--effort high --verbose")).toBe(
      true,
    );
    expect(loadProviderLaunchArgs("claude")).toBe("--effort high --verbose");
    expect(resolveProviderLaunchArgs("claude")).toEqual([
      "--effort",
      "high",
      "--verbose",
    ]);
    expect(resolveProviderLaunchArgs("codex")).toEqual([]);

    expect(saveProviderLaunchArgs("claude", "   ")).toBe(true);
    expect(loadProviderLaunchArgs("claude")).toBe("");
    expect(resolveProviderLaunchArgs("claude")).toEqual([]);
  });
});
