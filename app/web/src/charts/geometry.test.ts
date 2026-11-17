import { describe, expect, it } from "vitest";
import { tickDecimalsOf, tickText, HIT, ROW_CHART_MAX, axisTicks, capWidth, divergingTicks, dodge, gridStep, linear, nearestByX, nearestIndex, niceBound, niceUpper, rowAt, toPoints } from "./geometry";

describe("toPoints", () => {
  it("turns a fraction into percentage points", () => {
    expect(toPoints(0.062)).toBeCloseTo(6.2, 10);
    expect(toPoints(0)).toBe(0);
  });
});

describe("niceUpper", () => {
  it("is the next multiple of the step at or above the value", () => {
    expect(niceUpper(31.04, 5)).toBe(35);
    expect(niceUpper(30, 5)).toBe(30);
    expect(niceUpper(30.0001, 5)).toBe(35);
    expect(niceUpper(0.2, 5)).toBe(5);
  });
  it("never goes below one step, and survives nothing", () => {
    expect(niceUpper(0, 5)).toBe(5);
    expect(niceUpper(Number.NaN, 5)).toBe(5);
    expect(niceUpper(-3, 1)).toBe(1);
  });
  it("is not fooled by floating-point error (0.1 + 0.2 over a step of 0.1)", () => {
    expect(niceUpper(0.1 + 0.2, 0.1)).toBeCloseTo(0.3, 10);
  });
});

describe("gridlines", () => {
  it("gives three to five gridlines above zero across the ranges the charts use", () => {
    const cases: [number, number[]][] = [
      [35, [10, 20, 30]],
      [30, [10, 20, 30]],
      [25, [5, 10, 15, 20, 25]],
      [20, [5, 10, 15, 20]],
      [15, [5, 10, 15]],
      [10, [2, 4, 6, 8, 10]],
      [5, [1, 2, 3, 4, 5]],
      [4, [1, 2, 3, 4]],
      [3, [1, 2, 3]],
      [2, [0.5, 1, 1.5, 2]],
    ];
    for (const [upper, ticks] of cases) {
      expect(axisTicks(upper), String(upper)).toEqual(ticks);
      expect(ticks.length).toBeGreaterThanOrEqual(3);
      expect(ticks.length).toBeLessThanOrEqual(5);
    }
  });
  it("never has more than five gridlines, however large the range", () => {
    for (const upper of [0.15, 1, 7, 40, 123, 900]) expect(axisTicks(upper).length).toBeLessThanOrEqual(5);
  });
  it("picks the smallest sensible step", () => {
    expect(gridStep(35)).toBe(10);
    expect(gridStep(4)).toBe(1);
  });
});

describe("diverging axis", () => {
  it("has a symmetric set of ticks around zero", () => {
    expect(divergingTicks(0.15)).toEqual([-0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15]);
    const t = divergingTicks(1);
    expect(t).toEqual([-1, -0.5, 0, 0.5, 1]);
    expect(t.map((x) => 0 - x).reverse()).toEqual(t);
  });
  it("keeps three ticks a side at most, so labels fit on a phone", () => {
    for (const bound of [0.3, 1, 5, 40]) expect(divergingTicks(bound).length).toBeLessThanOrEqual(7);
    expect(niceBound(0.2164)).toBeCloseTo(0.3, 10);
  });
  it("finds a bound that holds the largest value on a gridline step", () => {
    expect(niceBound(0.115)).toBeCloseTo(0.15, 10);
    expect(niceBound(0.05)).toBeCloseTo(0.06, 10);
    expect(niceBound(0)).toBe(1);
    expect(niceBound(0.115)).toBeGreaterThanOrEqual(0.115);
  });
});

describe("linear scale", () => {
  const x = linear([0, 35], [56, 232]);
  it("maps the domain ends to the range ends and the middle to the middle", () => {
    expect(x(0)).toBe(56);
    expect(x(35)).toBe(232);
    expect(x(17.5)).toBe(144);
  });
  it("positions a value exactly (6.2 of 35 over 176px)", () => {
    expect(x(6.2)).toBeCloseTo(56 + (6.2 / 35) * 176, 10);
  });
  it("can run backwards (a y axis)", () => {
    const y = linear([0, 4], [200, 0]);
    expect([y(0), y(2), y(4)]).toEqual([200, 100, 0]);
  });
});

describe("dodge", () => {
  it("leaves labels that already clear each other where they are", () => {
    expect(dodge([10, 40, 80], 14, 0, 100)).toEqual([10, 40, 80]);
  });
  it("spreads labels that are too close, keeping their order and mean", () => {
    const out = dodge([50, 52, 54], 14, 0, 100);
    expect(out[1]! - out[0]!).toBeGreaterThanOrEqual(14);
    expect(out[2]! - out[1]!).toBeGreaterThanOrEqual(14);
    expect(out[0]).toBeLessThan(out[1]!);
  });
  it("returns positions in the order they were given", () => {
    const out = dodge([80, 10, 12], 14, 0, 100);
    expect(out[0]).toBe(80);
    expect(out[1]).toBe(10);
    expect(out[2]! - out[1]!).toBeGreaterThanOrEqual(14);
  });
  it("stays inside its bounds", () => {
    const out = dodge([98, 99, 100], 14, 0, 100);
    for (const v of out) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
    expect(Math.max(...out)).toBe(100);
    expect(out[1]! - out[0]!).toBeGreaterThanOrEqual(14);
  });
});

describe("picking", () => {
  const points = [
    { x: 10, y: 10 },
    { x: 100, y: 10 },
    { x: 100, y: 46 },
  ];
  it("has a 24px minimum hit size", () => {
    expect(HIT).toBe(24);
  });
  it("finds the nearest mark", () => {
    expect(nearestIndex(points, 12, 12)).toBe(0);
    expect(nearestIndex(points, 99, 40)).toBe(2);
  });
  it("gives up beyond the maximum distance, and on no points", () => {
    expect(nearestIndex(points, 50, 200, HIT / 2)).toBeNull();
    expect(nearestIndex([], 1, 1)).toBeNull();
  });
  it("breaks ties to the earlier point", () => {
    expect(nearestIndex([{ x: 0, y: 0 }, { x: 10, y: 0 }], 5, 0)).toBe(0);
  });
  it("picks by x alone", () => {
    expect(nearestByX([10, 40, 70], 52)).toBe(1);
    expect(nearestByX([], 3)).toBeNull();
  });
  it("finds the row containing y", () => {
    const tops = [0, 36, 72];
    expect(rowAt(0, tops, 36)).toBe(0);
    expect(rowAt(35.9, tops, 36)).toBe(0);
    expect(rowAt(36, tops, 36)).toBe(1);
    expect(rowAt(107, tops, 36)).toBe(2);
    expect(rowAt(108, tops, 36)).toBeNull();
    expect(rowAt(-1, tops, 36)).toBeNull();
  });
});

describe("capWidth", () => {
  it("draws at the container's width up to the cap", () => {
    expect(capWidth(280, ROW_CHART_MAX)).toBe(280);
    expect(capWidth(720, ROW_CHART_MAX)).toBe(720);
    expect(capWidth(1152, ROW_CHART_MAX)).toBe(720);
  });
  it("is zero until the container is measured, and never negative", () => {
    expect(capWidth(0, ROW_CHART_MAX)).toBe(0);
    expect(capWidth(-5, ROW_CHART_MAX)).toBe(0);
  });
});

describe("tick labels with consistent decimals", () => {
  it("uses as many decimals as the finest tick needs, for every label", () => {
    expect(tickDecimalsOf([1, 2, 3, 4])).toBe(0);
    expect(tickDecimalsOf([0.5, 1])).toBe(1);
    expect(tickDecimalsOf([0.25, 0.5, 0.75, 1])).toBe(2);
    expect([0, 0.5, 1].map((t) => tickText(t, tickDecimalsOf([0.5, 1])))).toEqual(["0.0", "0.5", "1.0"]);
    expect([0, 1, 2].map((t) => tickText(t, tickDecimalsOf([1, 2])))).toEqual(["0", "1", "2"]);
  });
});
