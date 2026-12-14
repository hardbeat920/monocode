import { describe, expect, it } from "vitest";
import { catalogAgents } from "@/features/connection/catalog";
import {
  normalizeSelection,
  selectedWorkspace,
} from "@/features/connection/selection";
import { parseInvitation } from "@/features/connection/invitation";
const catalog = {
  projects: [{ id: "a" }, { id: "b" }],
  monos: [{ id: "m" }, { id: "n" }],
  sessions: [
    { id: "s1", projectId: "a" },
    { id: "s2", projectId: "b" },
    { id: "s3", projectId: "b", monoId: "m" },
  ],
};
describe("mobile workspace choices", () => {
  it("reads the agents from pulses, falling back to monos", () => {
    expect(
      catalogAgents({ pulses: [{ id: "p" }], monos: [{ id: "m" }] }),
    ).toEqual([{ id: "p" }]);
    expect(catalogAgents({ monos: [{ id: "m" }] })).toEqual([{ id: "m" }]);
    expect(catalogAgents({})).toEqual([]);
  });
  it("shows the picked projects and monos, with their sessions", () => {
    const selected = selectedWorkspace(catalog, {
      projectIds: ["a"],
      monoIds: ["m"],
    });
    expect(selected.projects).toEqual([{ id: "a" }]);
    expect(selected.monos).toEqual([{ id: "m" }]);
    // A mono's session counts even in a project left out.
    expect(selected.sessions.map((session) => session.id)).toEqual(["s1", "s3"]);
  });
  it("preserves an explicit empty choice on restore", () => {
    const restored = normalizeSelection(
      JSON.parse(JSON.stringify({ projectIds: [], monoIds: [] })),
    );
    expect(restored).toEqual({ projectIds: [], monoIds: [] });
    expect(selectedWorkspace(catalog, restored).projects).toEqual([]);
    expect(normalizeSelection({ projectIds: "all", monoIds: [] })).toBeNull();
  });
  it("retains unavailable choices so they can reappear when a desktop project returns", () => {
    const chosen = normalizeSelection({
      projectIds: ["a", "a", 5, "later"],
      monoIds: ["m"],
    });
    expect(chosen?.projectIds).toEqual(["a", "later"]);
    expect(chosen?.monoIds).toEqual(["m"]);
    expect(
      selectedWorkspace(
        { ...catalog, projects: [...catalog.projects, { id: "later" }] },
        chosen,
      ).projects,
    ).toEqual([{ id: "a" }, { id: "later" }]);
  });
});
const invitation = {
  version: 1,
  name: "Desktop 🖥",
  fingerprint: "a".repeat(64),
  addresses: [{ host: "desktop.example", port: 38416 }],
  identity: { certificate: "certificate", privateKey: "temporary-key" },
  expires: Date.now() / 1000 + 900,
};
function link(value: unknown, scheme = "monocode") {
  return (
    `${scheme}://pair?i=` +
    Buffer.from(JSON.stringify(value)).toString("base64url")
  );
}
describe("QR invitation", () => {
  it("accepts pulsecode://, monocode://, hybrid LAN+relay, and standalone relay links", () => {
    expect(parseInvitation(link(invitation, "monocode"))).toEqual(invitation);
    expect(parseInvitation(link(invitation, "pulsecode"))).toEqual(invitation);

    const hybrid = {
      ...invitation,
      relay: {
        url: "wss://relay.usemono.dev/ws",
        room: "room-42",
        secret: "0123456789abcdef0123456789abcdef",
      },
    };
    expect(parseInvitation(link(hybrid, "pulsecode"))).toEqual(hybrid);

    const relayOnly = parseInvitation(
      "pulsecode://relay?url=wss%3A%2F%2Frelay.usemono.dev%2Fws&room=room-9&secret=super-secret-token-123&name=Work+PC",
    );
    expect(relayOnly.relay).toEqual({
      url: "wss://relay.usemono.dev/ws",
      room: "room-9",
      secret: "super-secret-token-123",
    });
    expect(relayOnly.name).toBe("Work PC");
  });
  it("rejects expired codes, foreign links and invalid endpoints before pairing", () => {
    expect(() => parseInvitation(link({ ...invitation, expires: 1 }))).toThrow(
      "expired",
    );
    expect(() => parseInvitation("https://example.com/?i=abc")).toThrow();
    expect(() =>
      parseInvitation("pulsecode://relay?url=http://insecure&room=r&secret=1234567890123456"),
    ).toThrow();
    expect(() =>
      parseInvitation(
        link({ ...invitation, addresses: [{ host: "host", port: 0 }] }),
      ),
    ).toThrow();
    expect(() =>
      parseInvitation(link({ ...invitation, fingerprint: "bad" })),
    ).toThrow();
  });
});
