import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHibernationTracker } from "./paneHibernation";

describe("createHibernationTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hibernates eligible inactive tabs after idle timeout and wakes on focus", () => {
    const tracker = createHibernationTracker(60_000);
    const changes: number[] = [];
    const unsub = tracker.subscribe(() => changes.push(tracker.getSnapshot().size));

    tracker.reconcile([
      { id: "active-tab", active: true, eligible: true },
      { id: "idle-tab", active: false, eligible: true },
    ]);

    expect(tracker.getSnapshot().has("active-tab")).toBe(false);
    expect(tracker.getSnapshot().has("idle-tab")).toBe(false);

    vi.advanceTimersByTime(59_999);
    expect(tracker.getSnapshot().has("idle-tab")).toBe(false);

    vi.advanceTimersByTime(1);
    expect(tracker.getSnapshot().has("idle-tab")).toBe(true);
    expect(tracker.getSnapshot().has("active-tab")).toBe(false);

    // Becoming active immediately wakes the tab and notifies subscribers.
    tracker.reconcile([
      { id: "active-tab", active: false, eligible: true },
      { id: "idle-tab", active: true, eligible: true },
    ]);
    expect(tracker.getSnapshot().has("idle-tab")).toBe(false);
    expect(changes.length).toBeGreaterThanOrEqual(2);

    unsub();
    tracker.dispose();
  });

  it("never hibernates ineligible tabs and cancels pending timers if a tab becomes dirty", () => {
    const tracker = createHibernationTracker(60_000);

    tracker.reconcile([{ id: "doc-1", active: false, eligible: true }]);
    vi.advanceTimersByTime(30_000);

    // Tab gets unsaved edits before timeout expires.
    tracker.reconcile([{ id: "doc-1", active: false, eligible: false }]);
    vi.advanceTimersByTime(60_000);
    expect(tracker.getSnapshot().has("doc-1")).toBe(false);

    tracker.dispose();
  });

  it("evicts removed tab ids from hibernated state and cancels timers", () => {
    const tracker = createHibernationTracker(10_000);

    tracker.reconcile([{ id: "gone", active: false, eligible: true }]);
    vi.advanceTimersByTime(10_000);
    expect(tracker.getSnapshot().has("gone")).toBe(true);

    tracker.reconcile([]);
    expect(tracker.getSnapshot().has("gone")).toBe(false);

    tracker.dispose();
  });
});
