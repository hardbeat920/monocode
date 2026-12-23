import { beforeEach, describe, expect, it } from "vitest";
import {
  parseLaunchArgs,
  providerLaunchArgs,
  saveProviderLaunchArgs,
} from "./providerLaunchArgs";

function installLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    },
  });
}

describe("parseLaunchArgs", () => {
  it("returns no args for empty or blank input", () => {
    expect(parseLaunchArgs("")).toEqual([]);
    expect(parseLaunchArgs("  \t ")).toEqual([]);
  });

  it("splits on any whitespace run", () => {
    expect(parseLaunchArgs("  --chrome   --foo=1\t-x ")).toEqual([
      "--chrome",
      "--foo=1",
      "-x",
    ]);
  });

  it("keeps spaces inside double or single quotes and drops the quotes", () => {
    expect(parseLaunchArgs(`--name "my agent" --dir='a b'`)).toEqual([
      "--name",
      "my agent",
      "--dir=a b",
    ]);
  });

  it("keeps an explicitly empty quoted argument and does not expand variables", () => {
    expect(parseLaunchArgs(`"" $HOME`)).toEqual(["", "$HOME"]);
  });
});

describe("parseLaunchArgs smart dashes", () => {
  // macOS autocorrects "--chrome" to "—chrome" while typing; the CLI then
  // ignores the flag silently (seen in a real session).
  it("turns a leading em or en dash back into --", () => {
    expect(parseLaunchArgs("—chrome –verbose")).toEqual(["--chrome", "--verbose"]);
    expect(parseLaunchArgs("--title 'a — b'")).toEqual(["--title", "a — b"]);
  });
});

describe("providerLaunchArgs", () => {
  beforeEach(installLocalStorage);

  it("reads the latest saved value per provider, without a restart", () => {
    expect(providerLaunchArgs("claude")).toEqual([]);
    saveProviderLaunchArgs("claude", "--chrome");
    expect(providerLaunchArgs("claude")).toEqual(["--chrome"]);
    expect(providerLaunchArgs("codex")).toEqual([]);
    saveProviderLaunchArgs("claude", "");
    expect(providerLaunchArgs("claude")).toEqual([]);
  });
});
