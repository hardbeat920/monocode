// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { AuditLog } from "./AuditLog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(async () => null) }));

const events = [
  {
    id: 2,
    ts: 1_700_000_000_000,
    actor: "user",
    sessionId: "s1",
    event: "permission.changed",
    payload: { harness: "claude", profile: "safe" },
    prevHash: "a".repeat(64),
    hash: "b".repeat(64),
  },
  {
    id: 1,
    ts: 1_699_999_000_000,
    actor: "system",
    event: "session.created",
    payload: { harness: "codex" },
    prevHash: "0".repeat(64),
    hash: "a".repeat(64),
  },
];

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
  vi.mocked(invoke).mockReset();
  vi.mocked(save).mockReset();
  vi.mocked(save).mockResolvedValue(null);
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "audit_list") return events;
    if (command === "audit_verify") return { valid: true, count: 2 };
    if (command === "audit_export") {
      return {
        path: "D:/audit.jsonl",
        count: 2,
        verification: { valid: true, count: 2 },
      };
    }
    throw new Error(`Unexpected command: ${command}`);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("AuditLog settings", () => {
  it("lists events and shows the chain verification status", async () => {
    await act(async () => root.render(createElement(AuditLog)));
    await flush();
    expect(invoke).toHaveBeenCalledWith("audit_list", {
      filter: { event: undefined, query: undefined, limit: 200 },
    });
    expect(invoke).toHaveBeenCalledWith("audit_verify");
    expect(container.textContent).toContain("permission.changed");
    expect(container.textContent).toContain("session.created");
    expect(container.textContent).toContain("Chain valid · 2 event(s)");
    expect(container.textContent).toContain("s1");
  });

  it("shows a broken chain result and can verify again", async () => {
    await act(async () => root.render(createElement(AuditLog)));
    await flush();
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "audit_verify") {
        return {
          valid: false,
          count: 1,
          brokenAt: 2,
          reason: "event hash mismatch",
        };
      }
      return events;
    });
    const verify = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Verify chain",
    )!;
    await act(async () => verify.click());
    await flush();
    expect(container.textContent).toContain(
      "Chain broken at event #2 · event hash mismatch",
    );
  });

  it("exports JSONL to the selected path", async () => {
    vi.mocked(save).mockResolvedValue("D:/audit.jsonl");
    await act(async () => root.render(createElement(AuditLog)));
    await flush();
    const exportButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Export JSONL",
    )!;
    await act(async () => exportButton.click());
    await flush();
    expect(save).toHaveBeenCalledWith({
      defaultPath: "pulsecode-audit.jsonl",
      filters: [{ name: "JSONL", extensions: ["jsonl"] }],
    });
    expect(invoke).toHaveBeenCalledWith("audit_export", {
      path: "D:/audit.jsonl",
    });
    expect(container.textContent).toContain("Exported 2 event(s)");
  });
});
