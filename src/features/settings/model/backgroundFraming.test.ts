import { describe, expect, it } from "vitest";
import {
  backgroundFramingCssVars,
  canPanBackground,
  DEFAULT_BACKGROUND_FRAMING,
  framedImageRect,
  normalizeBackgroundFraming,
  panBackgroundFraming,
  zoomBackgroundFraming,
} from "./backgroundFraming";

describe("backgroundFraming", () => {
  it("normalizes and clamps out-of-range framing values", () => {
    expect(normalizeBackgroundFraming()).toEqual(DEFAULT_BACKGROUND_FRAMING);
    expect(
      normalizeBackgroundFraming({
        positionX: -1,
        positionY: 2.5,
        zoom: 9,
      }),
    ).toEqual({
      positionX: 0,
      positionY: 1,
      zoom: 3,
    });
    expect(
      normalizeBackgroundFraming({
        positionX: Number.NaN,
        positionY: Number.POSITIVE_INFINITY,
        zoom: 0.2,
      }),
    ).toEqual({
      positionX: 0.5,
      positionY: 0.5,
      zoom: 1,
    });
  });

  it("covers, pans 1:1 with drag deltas, and zooms around an anchor point", () => {
    const cover = framedImageRect(400, 200, 1000, 1000, DEFAULT_BACKGROUND_FRAMING);
    expect(cover.width).toBe(400);
    expect(cover.height).toBe(400);
    expect(cover.left).toBeCloseTo(0);
    expect(cover.top).toBeCloseTo(-100);
    expect(canPanBackground(400, 200, 1000, 1000, DEFAULT_BACKGROUND_FRAMING)).toBe(
      true,
    );
    expect(canPanBackground(400, 200, 800, 400, DEFAULT_BACKGROUND_FRAMING)).toBe(
      false,
    );

    const panned = panBackgroundFraming(
      400,
      200,
      1000,
      1000,
      DEFAULT_BACKGROUND_FRAMING,
      0,
      50,
    );
    expect(panned.positionY).toBeCloseTo(0.25);

    const anchorX = 120;
    const anchorY = 60;
    const before = framedImageRect(400, 200, 1000, 1000, panned);
    const zoomed = zoomBackgroundFraming(
      400,
      200,
      1000,
      1000,
      panned,
      2,
      anchorX,
      anchorY,
    );
    const after = framedImageRect(400, 200, 1000, 1000, zoomed);
    const uBefore = (anchorX - before.left) / before.width;
    const vBefore = (anchorY - before.top) / before.height;
    const uAfter = (anchorX - after.left) / after.width;
    const vAfter = (anchorY - after.top) / after.height;
    expect(uAfter).toBeCloseTo(uBefore, 3);
    expect(vAfter).toBeCloseTo(vBefore, 3);
  });

  it("emits CSS variables matching the normalized framing", () => {
    expect(
      backgroundFramingCssVars({ positionX: 0.25, positionY: 0.75, zoom: 1.5 }),
    ).toEqual({
      "--chat-background-position-x": "25%",
      "--chat-background-position-y": "75%",
      "--chat-background-zoom": "1.5",
    });
  });
});
