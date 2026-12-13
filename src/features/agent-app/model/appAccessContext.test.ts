import { describe, expect, it } from "vitest";
import { appAccessContext } from "./appAccessContext";

describe("appAccessContext", () => {
  it("uses the PulseCode tag and the given CLI", () => {
    const block = appAccessContext({ cli: "C:/PulseCode.exe app", always: true });
    expect(block.startsWith("<pulsecode_app>")).toBe(true);
    expect(block.endsWith("</pulsecode_app>")).toBe(true);
    expect(block).toContain("C:/PulseCode.exe app");
    expect(block).toContain("App access is always enabled in this thread.");
    expect(block).not.toContain("monocode_app");
    expect(block).not.toMatch(/\bMono\b/);
  });

  it("explains the Operator command when access is not always on", () => {
    const block = appAccessContext({ cli: "C:/PulseCode.exe app", always: false });
    expect(block).toContain("Operator command enables app access");
  });
});
