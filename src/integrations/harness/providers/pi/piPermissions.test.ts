import { describe, expect, it } from "vitest";
import {
  autoApproveExtensionUiRequest,
  extensionUiResponse,
} from "./piProtocol";

const edit = {
  id: "1",
  method: "confirm" as const,
  title: "Edit src/app.ts",
  message: "Write the updated file",
};
const command = {
  id: "2",
  method: "confirm" as const,
  title: "Run command",
  message: "npm test",
};
const ompApproval = (tool: string) => ({
  id: "4",
  method: "select" as const,
  title: `Allow tool: ${tool}\nCommand: npm test`,
  options: [
    "Approve bash for this session",
    "Approve",
    "Deny",
  ],
});

describe("Pi permission requests", () => {
  it("leaves supervised confirmations to the user", () => {
    expect(autoApproveExtensionUiRequest("supervised", edit)).toBeNull();
  });

  it("auto-approves only edits for auto-accept edits", () => {
    expect(autoApproveExtensionUiRequest("auto-accept-edits", edit)).toBe(
      "allow",
    );
    expect(autoApproveExtensionUiRequest("auto-accept-edits", command)).toBeNull();
  });

  it("auto-approves every confirmation in full access", () => {
    expect(autoApproveExtensionUiRequest("full-access", command)).toBe("allow");
  });

  it("auto-approves OMP tool selects only where the mode allows", () => {
    expect(
      autoApproveExtensionUiRequest("supervised", ompApproval("bash")),
    ).toBeNull();
    expect(
      autoApproveExtensionUiRequest("auto-accept-edits", ompApproval("bash")),
    ).toBeNull();
    expect(
      autoApproveExtensionUiRequest("auto-accept-edits", ompApproval("edit")),
    ).toBe("allow");
    expect(
      autoApproveExtensionUiRequest("full-access", ompApproval("bash")),
    ).toBe("allow");
    expect(
      extensionUiResponse(ompApproval("bash"), "allow").value,
    ).toBe("Approve");
  });

  it("never answers a select prompt as a permission", () => {
    expect(
      autoApproveExtensionUiRequest("full-access", {
        id: "3",
        method: "select",
        title: "Choose a model",
        options: ["A", "B"],
      }),
    ).toBeNull();
  });
});
