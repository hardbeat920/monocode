import { describe, expect, it } from "vitest";

import {
  DEFAULT_FRAMING,
  framedImageRect,
  framingKey,
  isDefaultFraming,
  normalizeFraming,
  panFraming,
  sourceCropRect,
  zoomFraming,
} from "@/features/background/framing";

describe("mobile background framing", () => {
  it("normalizes and clamps pan and zoom values", () => {
    expect(normalizeFraming()).toEqual(DEFAULT_FRAMING);
    expect(isDefaultFraming(DEFAULT_FRAMING)).toBe(true);
    expect(
      normalizeFraming({ positionX: -0.5, positionY: 3, zoom: 8 }),
    ).toEqual({
      positionX: 0,
      positionY: 1,
      zoom: 3,
    });
    expect(framingKey({ positionX: 0.25, positionY: 0.75, zoom: 1.5 })).toBe(
      "x250y750z150",
    );
  });

  it("matches live viewport framing with exact source crop coordinates", () => {
    // Landscape photo (2000x1000) framed into a 1:2 portrait phone screen
    const aspect = 0.5;
    const vw = 200;
    const vh = 400;
    const iw = 2000;
    const ih = 1000;

    // Centered at 1x zoom: base crop is 500x1000 centered at x=750
    const centered = sourceCropRect(iw, ih, aspect, DEFAULT_FRAMING);
    expect(centered).toEqual({ originX: 750, originY: 0, width: 500, height: 1000 });

    // Panned all the way right (positionX = 1) and zoomed 2x: crop is 250x500 at right edge
    const framing = { positionX: 1, positionY: 0.2, zoom: 2 };
    const crop = sourceCropRect(iw, ih, aspect, framing);
    expect(crop).toEqual({ originX: 1750, originY: 100, width: 250, height: 500 });

    // Verify framedImageRect maps the exact same region into the viewport
    const rect = framedImageRect(vw, vh, iw, ih, framing);
    const scale = rect.width / iw;
    expect(-rect.left / scale).toBeCloseTo(crop.originX, 2);
    expect(-rect.top / scale).toBeCloseTo(crop.originY, 2);
    expect(vw / scale).toBeCloseTo(crop.width, 2);
    expect(vh / scale).toBeCloseTo(crop.height, 2);
  });

  it("pans 1:1 and zooms around an anchor point", () => {
    const panned = panFraming(200, 400, 2000, 1000, DEFAULT_FRAMING, 150, 0);
    // Cover width is 800, excessX is 600, dragging right by 150 moves positionX from 0.5 -> 0.25
    expect(panned.positionX).toBeCloseTo(0.25, 3);

    const anchorX = 60;
    const anchorY = 120;
    const before = framedImageRect(200, 400, 2000, 1000, panned);
    const zoomed = zoomFraming(200, 400, 2000, 1000, panned, 2, anchorX, anchorY);
    const after = framedImageRect(200, 400, 2000, 1000, zoomed);
    expect((anchorX - after.left) / after.width).toBeCloseTo(
      (anchorX - before.left) / before.width,
      3,
    );
    expect((anchorY - after.top) / after.height).toBeCloseTo(
      (anchorY - before.top) / before.height,
      3,
    );
  });
});
