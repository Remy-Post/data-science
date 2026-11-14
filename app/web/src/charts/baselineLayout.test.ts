import { describe, expect, it } from "vitest";
import { baselineRows, beatsBaseline, modelLabel } from "./baseline";
import { BASELINE, baselineRowAt, layoutBaseline, tickDecimals } from "./baselineLayout";
import { FIXTURES } from "./fixtures";

describe("baselineRows", () => {
  const rows = baselineRows(FIXTURES.validation);
  it("has one row per model, the baseline itself being the zero line", () => {
    expect(rows).toHaveLength(FIXTURES.validation.regression.length - 1);
    expect(rows.some((r) => r.model === "b0")).toBe(false);
  });
  it("is sorted by error, best first", () => {
    const diffs = rows.map((r) => r.diff);
    expect(diffs).toEqual([...diffs].sort((a, b) => a - b));
    expect(rows[0]!.model).toBe("linear_v0");
  });
  it("recomputes: the difference is the model's mean error minus the baseline's, in points", () => {
    const base = FIXTURES.validation.regression.find((r) => r.model === "b0")!.mae!;
    for (const row of rows) {
      const reg = FIXTURES.validation.regression.find((r) => r.model === row.model)!;
      expect(row.diff).toBeCloseTo((reg.mae! - base) * 100, 4);
      expect(row.mae).toBeCloseTo(reg.mae! * 100, 8);
    }
  });
  it("takes the 95% interval from the paired t-test row, in points", () => {
    const v0 = rows.find((r) => r.model === "linear_v0")!;
    const t = FIXTURES.validation.tests.find((x) => x.test.startsWith("paired t-test") && x.comparison.startsWith("linear_v0 vs b0"))!;
    expect(v0.low).toBeCloseTo(t.ci95_low! * 100, 10);
    expect(v0.high).toBeCloseTo(t.ci95_high! * 100, 10);
    expect(v0.p).toBe(t.p_value);
  });
  it("leaves the interval out when the API supplies none, and keeps the p-value", () => {
    const none = baselineRows(FIXTURES.validationEdge["No interval from the API"]);
    for (const r of none) {
      expect(r.low).toBeNull();
      expect(r.high).toBeNull();
      expect(r.p).not.toBeNull();
    }
  });
  it("labels the frozen model's row", () => {
    expect(rows.filter((r) => r.frozen).map((r) => r.model)).toEqual(["linear_v0"]);
  });
  it("has no rows when only the baseline was run", () => {
    expect(baselineRows(FIXTURES.validationEdge["No models yet"])).toEqual([]);
  });
  it("tells a model whose interval lies left of zero from one whose interval crosses it", () => {
    expect(rows.some(beatsBaseline)).toBe(false);
    const rs = baselineRows(FIXTURES.validationEdge["One model beats the baseline"]);
    expect(rs.filter(beatsBaseline).map((r) => r.model)).toEqual(["linear_v0"]);
  });
});

describe("modelLabel", () => {
  it("writes a plain name", () => {
    expect(modelLabel("linear_v0", "linear", "v0")).toBe("Linear, v0 features");
    expect(modelLabel("linear_full+pca", "linear", "full")).toBe("Linear, all features and PCA");
    expect(modelLabel("knn_full", "knn", "full")).toBe("Nearest neighbours, all features");
    expect(modelLabel("mlp_v0", "mlp", "v0")).toBe("Neural network, v0 features");
    expect(modelLabel("x", "other", "v0")).toBe("other, v0 features");
  });
});

describe("layoutBaseline at 300px", () => {
  const rows = baselineRows(FIXTURES.validation);
  const l = layoutBaseline(rows, 300);
  it("centres the axis on zero with a symmetric bound that holds every interval", () => {
    // The widest interval end is mlp_full's, 0.2164 points: the bound is the gridline step (0.1) above it.
    expect(l.bound).toBeCloseTo(0.3, 10);
    expect(l.zero).toBe((12 + 288) / 2);
    expect(l.x(-l.bound)).toBe(12);
    expect(l.x(l.bound)).toBe(288);
    for (const r of rows) {
      expect(Math.abs(r.diff)).toBeLessThanOrEqual(l.bound);
      expect(Math.abs(r.low ?? 0)).toBeLessThanOrEqual(l.bound);
      expect(Math.abs(r.high ?? 0)).toBeLessThanOrEqual(l.bound);
    }
  });
  it("has three ticks a side and zero", () => {
    expect(l.ticks).toEqual([-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3]);
    expect(tickDecimals(l.bound)).toBe(1);
  });
  it("puts each dot at its difference and each interval at its ends, on one scale", () => {
    rows.forEach((r, i) => {
      const row = l.rows[i]!;
      expect(row.dot.x).toBeCloseTo(150 + (r.diff / 0.3) * 138, 8);
      expect(row.interval!.x1).toBeCloseTo(150 + (r.low! / 0.3) * 138, 8);
      expect(row.interval!.x2).toBeCloseTo(150 + (r.high! / 0.3) * 138, 8);
      expect(row.dot.y).toBe(row.cy);
    });
  });
  it("stacks rows 60px apart under the top margin", () => {
    expect(l.rows[0]!.top).toBe(BASELINE.top);
    expect(l.rows[1]!.top - l.rows[0]!.top).toBe(BASELINE.row);
    expect(l.height).toBe(BASELINE.top + rows.length * BASELINE.row + BASELINE.bottom);
  });
  it("finds the row under a y coordinate", () => {
    expect(baselineRowAt(l, BASELINE.top + 5)).toBe(0);
    expect(baselineRowAt(l, BASELINE.top + BASELINE.row + 5)).toBe(1);
    expect(baselineRowAt(l, 3)).toBeNull();
  });
  it("draws the dot alone when there is no interval", () => {
    const rs = baselineRows(FIXTURES.validationEdge["No interval from the API"]);
    for (const r of layoutBaseline(rs, 300).rows) expect(r.interval).toBeNull();
  });
  it("copes with no rows", () => {
    const empty = layoutBaseline([], 300);
    expect(empty.rows).toEqual([]);
    expect(empty.bound).toBe(1);
  });
});
