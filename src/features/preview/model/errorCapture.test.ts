import { describe, expect, it } from "vitest";
import {
  appendPreviewError,
  countPreviewErrors,
  filterPreviewErrors,
  formatPreviewErrorCountsSummary,
  formatPreviewErrorsPrompt,
  normalizePreviewErrorPayload,
} from "./errorCapture";

describe("preview errorCapture model", () => {
  it("normalizes unknown kinds to runtime and preserves network metadata", () => {
    const fallback = normalizePreviewErrorPayload({
      previewId: "p1",
      message: "  Boom  ",
      kind: "something_else",
    });
    expect(fallback.kind).toBe("runtime");
    expect(fallback.message).toBe("Boom");

    const network = normalizePreviewErrorPayload({
      previewId: "p1",
      message: "POST 500 Internal Server Error",
      kind: "network",
      method: " post ",
      status: 500,
      durationMs: 42.6,
      requestUrl: "https://localhost:3000/api/users",
    });
    expect(network.kind).toBe("network");
    expect(network.method).toBe("POST");
    expect(network.status).toBe(500);
    expect(network.durationMs).toBe(43);
    expect(network.requestUrl).toBe("https://localhost:3000/api/users");
  });

  it("collapses identical errors, increments count, moves to latest, and caps ring buffer", () => {
    let entries = appendPreviewError(
      [],
      { previewId: "p1", kind: "network", method: "GET", status: 500, requestUrl: "/api/a", message: "GET 500" },
      { now: 100, id: "e1" },
    );
    entries = appendPreviewError(
      entries,
      { previewId: "p1", kind: "console", message: "Hydration warning" },
      { now: 200, id: "e2" },
    );
    entries = appendPreviewError(
      entries,
      { previewId: "p1", kind: "network", method: "GET", status: 500, requestUrl: "/api/a", message: "GET 500", durationMs: 88 },
      { now: 300, id: "e3" },
    );

    expect(entries).toHaveLength(2);
    expect(entries[0].id).toBe("e2");
    expect(entries[1].id).toBe("e1");
    expect(entries[1].count).toBe(2);
    expect(entries[1].at).toBe(300);
    expect(entries[1].durationMs).toBe(88);

    let capped = entries;
    for (let i = 0; i < 60; i += 1) {
      capped = appendPreviewError(
        capped,
        { previewId: "p1", kind: "runtime", message: `Err ${i}` },
        { now: 400 + i, id: `cap-${i}`, maxEntries: 50 },
      );
    }
    expect(capped).toHaveLength(50);
    expect(capped[0].message).toBe("Err 10");
    expect(capped[49].message).toBe("Err 59");
  });

  it("counts and filters entries cleanly across all four kinds", () => {
    let entries = appendPreviewError([], { previewId: "p1", message: "Uncaught ref" }, { id: "1" });
    entries = appendPreviewError(entries, { previewId: "p1", kind: "console", message: "Logged error" }, { id: "2" });
    entries = appendPreviewError(entries, { previewId: "p1", kind: "network", method: "GET", status: 404, requestUrl: "/x", message: "GET 404" }, { id: "3" });
    entries = appendPreviewError(entries, { previewId: "p1", kind: "resource", requestUrl: "/logo.png", message: "Failed to load <img>" }, { id: "4" });

    const counts = countPreviewErrors(entries);
    expect(counts).toEqual({
      total: 4,
      runtime: 1,
      console: 1,
      network: 1,
      resource: 1,
    });
    expect(formatPreviewErrorCountsSummary(counts)).toBe(
      "1 runtime, 1 console, 1 network, 1 asset",
    );
    expect(filterPreviewErrors(entries, "all")).toHaveLength(4);
    expect(filterPreviewErrors(entries, "network").map((e) => e.id)).toEqual(["3"]);
    expect(filterPreviewErrors(entries, "resource").map((e) => e.id)).toEqual(["4"]);
  });

  it("formats network, asset, console, and runtime entries with counts for chat", () => {
    let entries = appendPreviewError(
      [],
      {
        previewId: "p1",
        kind: "network",
        method: "POST",
        status: 500,
        durationMs: 42,
        requestUrl: "http://localhost:3000/api/users",
        message: "POST 500 Internal Server Error",
      },
      { id: "1" },
    );
    entries = appendPreviewError(
      entries,
      {
        previewId: "p1",
        kind: "network",
        method: "POST",
        status: 500,
        durationMs: 42,
        requestUrl: "http://localhost:3000/api/users",
        message: "POST 500 Internal Server Error",
      },
      { id: "1b" },
    );
    entries = appendPreviewError(
      entries,
      {
        previewId: "p1",
        kind: "resource",
        requestUrl: "http://localhost:3000/broken.png",
        message: "Failed to load <img>",
      },
      { id: "2" },
    );
    entries = appendPreviewError(
      entries,
      {
        previewId: "p1",
        kind: "console",
        source: "http://localhost:3000/app.tsx",
        line: 24,
        message: "Cannot read properties of undefined",
      },
      { id: "3" },
    );
    entries = appendPreviewError(
      entries,
      {
        previewId: "p1",
        kind: "runtime",
        source: "http://localhost:3000/main.tsx",
        line: 8,
        message: "ReferenceError: x is not defined",
      },
      { id: "4" },
    );

    const prompt = formatPreviewErrorsPrompt("http://localhost:3000", entries);
    expect(prompt).toContain("Fix these preview errors on http://localhost:3000:");
    expect(prompt).toContain(
      "- [NET POST 500 http://localhost:3000/api/users (42ms)] POST 500 Internal Server Error (x2)",
    );
    expect(prompt).toContain(
      "- [ASSET src=http://localhost:3000/broken.png] Failed to load <img>",
    );
    expect(prompt).toContain(
      "- [CONSOLE] Cannot read properties of undefined (http://localhost:3000/app.tsx:24)",
    );
    expect(prompt).toContain(
      "- [RUNTIME] ReferenceError: x is not defined (http://localhost:3000/main.tsx:8)",
    );
  });
});
