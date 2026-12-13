import { describe, expect, it } from "vitest";
import { reminderAppContext } from "./reminderCapability";

describe("reminderAppContext", () => {
  const cli = "C:\\Program Files\\PulseCode\\PulseCode.exe app";

  it("names the capability, the CLI and the current local time", () => {
    // Construct in local time so the assertion does not depend on the test
    // machine's timezone.
    const now = new Date(2026, 11, 13, 10, 15, 0);
    const block = reminderAppContext({ cli, now });
    expect(block.startsWith("<pulsecode_reminders>")).toBe(true);
    expect(block.endsWith("</pulsecode_reminders>")).toBe(true);
    expect(block).toContain(`${cli} reminders.set`);
    expect(block).toContain(`${cli} reminders.list`);
    expect(block).toContain(`${cli} reminders.clear`);
    expect(block).not.toContain("app app");
    expect(block).toContain("Current time: 2026-12-13T10:15:00");
    expect(block).toMatch(/Current time: 2026-12-13T10:15:00[+-]\d{2}:\d{2}/);
    expect(block).toContain("one-time only");
    expect(block).toContain("Automation");
    expect(block).toContain("Never say reminders are unavailable");
    expect(block).not.toMatch(/\bMono\b/i);
  });
});
