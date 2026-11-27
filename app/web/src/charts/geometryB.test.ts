import { describe, expect, it } from "vitest";
import { niceRange, polylineNear, textBox } from "./geometry";

describe("niceRange", () => {
  it("pushes the window out to whole steps, with the smallest step that keeps four intervals", () => {
    expect(niceRange(93.52, 102.48)).toEqual({ lo: 90, hi: 105, step: 5, ticks: [90, 95, 100, 105] });
    // 97.1 to 102.8: a step of 1 needs six intervals, 2 needs four (96 to 104).
    expect(niceRange(97.1, 102.8)).toEqual({ lo: 96, hi: 104, step: 2, ticks: [96, 98, 100, 102, 104] });
  });
  it("uses whole numbers of the step, not drifting decimals", () => {
    const r = niceRange(0.12, 0.31);
    expect(r).toEqual({ lo: 0.1, hi: 0.4, step: 0.1, ticks: [0.1, 0.2, 0.3, 0.4] });
  });
  it("copes with a flat window", () => {
    const r = niceRange(100, 100);
    expect(r.lo).toBeLessThanOrEqual(100);
    expect(r.hi).toBeGreaterThan(100);
  });
});

describe("polylineNear", () => {
  const line = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ];
  it("is true for a box that a segment passes through, between its points", () => {
    expect(polylineNear(line, { x1: 40, y1: -3, x2: 60, y2: 3 }, 0)).toBe(true);
  });
  it("is false for a box clear of the line by more than `clear`", () => {
    expect(polylineNear(line, { x1: 40, y1: 10, x2: 60, y2: 20 }, 3)).toBe(false);
    expect(polylineNear(line, { x1: 40, y1: 10, x2: 60, y2: 20 }, 10)).toBe(true);
  });
});

describe("textBox", () => {
  it("anchors at the start, the middle or the end of the text, centred on y", () => {
    expect(textBox(100, 50, 40, 12, "start")).toEqual({ x1: 100, x2: 140, y1: 44, y2: 56 });
    expect(textBox(100, 50, 40, 12, "middle")).toEqual({ x1: 80, x2: 120, y1: 44, y2: 56 });
    expect(textBox(100, 50, 40, 12, "end")).toEqual({ x1: 60, x2: 100, y1: 44, y2: 56 });
  });
});
