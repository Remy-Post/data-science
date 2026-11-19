import { describe, expect, it } from "vitest";
import { median, quantile, sorted } from "./stats";

describe("quantile", () => {
  it("is null with no values", () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(median([])).toBeNull();
  });
  it("interpolates between the two nearest ranks (position q * (n - 1))", () => {
    // Ranks 0..4 hold 10, 20, 30, 40, 50.
    const v = [10, 20, 30, 40, 50];
    expect(quantile(v, 0)).toBe(10);
    expect(quantile(v, 0.5)).toBe(30);
    expect(quantile(v, 0.9)).toBeCloseTo(46, 12); // position 3.6: 40 + 0.6 * 10
    expect(quantile(v, 0.995)).toBeCloseTo(49.8, 12); // position 3.98
    expect(quantile(v, 1)).toBe(50);
  });
  it("takes the mean of the two middle values as the median of an even count", () => {
    expect(median([1, 2, 3, 10])).toBe(2.5);
  });
  it("sorts a copy and leaves its input alone", () => {
    const input = [3, 1, 2];
    expect(sorted(input)).toEqual([1, 2, 3]);
    expect(input).toEqual([3, 1, 2]);
  });
});
