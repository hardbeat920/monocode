import { describe, expect, it } from "vitest";
import { formatWorktreeError } from "./useProjectWorktrees";

describe("formatWorktreeError", () => {
  it("maps git's non-repository stderr to a plain user-facing message", () => {
    expect(
      formatWorktreeError(
        "fatal: not a git repository (or any of the parent directories): .git",
      ),
    ).toBe("This folder isn’t a Git repository");
    expect(
      formatWorktreeError(new Error("git failed: Not a git repository")),
    ).toBe("This folder isn’t a Git repository");
  });

  it("keeps other errors unchanged", () => {
    expect(formatWorktreeError("Permission denied")).toBe("Permission denied");
    expect(formatWorktreeError(new Error("SSH connection lost"))).toBe(
      "SSH connection lost",
    );
  });
});
