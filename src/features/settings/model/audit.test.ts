// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  appendAuditEvent,
  exportAuditJsonl,
  listAuditEvents,
  verifyAuditLog,
} from "./audit";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function setTauriRuntime(present: boolean) {
  const win = window as unknown as { __TAURI_INTERNALS__?: unknown };
  if (present) win.__TAURI_INTERNALS__ = {};
  else delete win.__TAURI_INTERNALS__;
}

describe("audit client model", () => {
  afterEach(() => {
    vi.mocked(invoke).mockReset();
    setTauriRuntime(false);
  });

  it("does not call Tauri outside the desktop runtime", async () => {
    setTauriRuntime(false);
    await appendAuditEvent({ actor: "user", event: "session.created" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("appends events through the audit command inside Tauri", async () => {
    setTauriRuntime(true);
    vi.mocked(invoke).mockResolvedValue({});
    await appendAuditEvent({
      actor: "user",
      sessionId: "s1",
      event: "permission.changed",
      payload: { profile: "safe" },
    });
    expect(invoke).toHaveBeenCalledWith("audit_append", {
      input: {
        actor: "user",
        sessionId: "s1",
        event: "permission.changed",
        payload: { profile: "safe" },
      },
    });
  });

  it("swallows audit append failures", async () => {
    setTauriRuntime(true);
    vi.mocked(invoke).mockRejectedValue(new Error("database busy"));
    await expect(
      appendAuditEvent({ actor: "system", event: "run.finished" }),
    ).resolves.toBeUndefined();
  });

  it("lists, verifies, and exports through Tauri", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce({ valid: true, count: 0 })
      .mockResolvedValueOnce({
        path: "D:/audit.jsonl",
        count: 0,
        verification: { valid: true, count: 0 },
      });
    await listAuditEvents({ event: "session.created", limit: 50 });
    await verifyAuditLog();
    await exportAuditJsonl("D:/audit.jsonl");
    expect(invoke).toHaveBeenNthCalledWith(1, "audit_list", {
      filter: { event: "session.created", limit: 50 },
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "audit_verify");
    expect(invoke).toHaveBeenNthCalledWith(3, "audit_export", {
      path: "D:/audit.jsonl",
    });
  });
});
