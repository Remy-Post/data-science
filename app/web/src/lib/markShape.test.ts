import { describe, expect, it } from "vitest";
import { BAR_HOLLOW_WIDTH, BAR_WIDTH, claimArea, claimGeometry } from "./markShape";

describe("claim marks", () => {
  it("have equal area, about 56 square px", () => {
    const areas = (["b0", "v0", "implied"] as const).map(claimArea);
    for (const a of areas) {
      expect(a).toBeGreaterThan(56);
      expect(a).toBeLessThan(57);
    }
    expect(Math.max(...areas) - Math.min(...areas)).toBeLessThan(1);
  });
  it("are a circle 8.5px across, a square 7.5px and a diamond 10.6px corner to corner", () => {
    expect(claimGeometry("b0", 10, 10)).toEqual({ shape: "circle", cx: 10, cy: 10, r: 4.25 });
    expect(claimGeometry("v0", 10, 10)).toEqual({ shape: "rect", x: 6.25, y: 6.25, width: 7.5, height: 7.5 });
    expect(claimGeometry("implied", 10, 10)).toEqual({ shape: "path", d: "M10 4.7L15.3 10L10 15.3L4.7 10Z" });
  });
  it("sit beside a 2px realized bar and a 5px hollow one", () => {
    expect(BAR_WIDTH).toBe(2);
    expect(BAR_HOLLOW_WIDTH).toBe(5);
  });
});
