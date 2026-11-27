import { describe, expect, it } from "vitest";
import { baselineRows, beatsBaseline, modelLabel } from "./baseline";
import { BASELINE, baselineHit, layoutBaseline, tickDecimals } from "./baselineLayout";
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

describe("layoutBaseline, stacked at 300px (below 768px)", () => {
  const rows = baselineRows(FIXTURES.validation);
  const l = layoutBaseline(rows, 300, false);
  it("centres the axis on zero with a symmetric bound that holds every interval", () => {
    // The widest interval end is mlp_full's, 0.2164 points: the bound is the gridline step (0.1) above it.
    expect(l.bound).toBeCloseTo(0.3, 10);
    expect(l.zero).toBe((16 + 284) / 2);
    expect(l.x(-l.bound)).toBe(16);
    expect(l.x(l.bound)).toBe(284);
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
      expect(row.dot.x).toBeCloseTo(150 + (r.diff / 0.3) * 134, 8);
      expect(row.interval!.x1).toBeCloseTo(150 + (r.low! / 0.3) * 134, 8);
      expect(row.interval!.x2).toBeCloseTo(150 + (r.high! / 0.3) * 134, 8);
      expect(row.dot.y).toBe(row.cy);
    });
  });
  it("puts each name 6px or more above its own dot, with rows at least 20px apart", () => {
    for (const r of l.rows) {
      expect(r.cy - r.nameY).toBeGreaterThanOrEqual(6 + 4 + 3);
      if (r.noteY !== null) expect(r.cy - r.noteY).toBeGreaterThanOrEqual(6 + 4 + 3);
    }
    for (let i = 1; i < l.rows.length; i += 1) expect(l.rows[i]!.cy - l.rows[i - 1]!.cy).toBeGreaterThanOrEqual(20);
  });
  it("gives the frozen row a second line for 'frozen for the live test', on its own line under the name", () => {
    const frozen = l.rows.find((r) => r.row.frozen)!;
    expect(frozen.noteY).toBe(frozen.nameY + 16);
    expect(frozen.height).toBe(BASELINE.stackedRow + BASELINE.frozenExtra);
    expect(l.rows.filter((r) => r.noteY !== null)).toHaveLength(1);
  });
  it("writes the p-value at the right edge on the name's line", () => {
    for (const r of l.rows) expect(r.p).toEqual({ x: 300 - BASELINE.inset, y: r.nameY });
  });
  it("stacks the rows under the top margin and ends with room for the axis", () => {
    // The stacked form has a header line of its own for the p column, so its rows start one line lower.
    const top = BASELINE.top + BASELINE.stackedHeader;
    expect(l.rows[0]!.top).toBe(top);
    expect(l.rows[1]!.top).toBe(top + l.rows[0]!.height);
    expect(l.height).toBe(top + rows.length * BASELINE.stackedRow + BASELINE.frozenExtra + BASELINE.bottom);
  });
  it("draws the dot alone when there is no interval", () => {
    const rs = baselineRows(FIXTURES.validationEdge["No interval from the API"]);
    for (const r of layoutBaseline(rs, 300, false).rows) expect(r.interval).toBeNull();
  });
  it("copes with no rows", () => {
    const empty = layoutBaseline([], 300, false);
    expect(empty.rows).toEqual([]);
    expect(empty.bound).toBe(1);
  });
});

describe("layoutBaseline, forest at 720px (768px and wider)", () => {
  const rows = baselineRows(FIXTURES.validation);
  const l = layoutBaseline(rows, 720, true);
  // Name column 208 + gap 20 on the left, gap 20 + p-value column 88 on the right: the axis runs 228 to 612.
  it("keeps the axis between the name column and the p-value column", () => {
    expect(l.plot.left).toBe(228);
    expect(l.plot.right).toBe(612);
    expect(l.zero).toBe(420);
  });
  it("puts the dot and its interval on the name's own line, rows 40px apart", () => {
    l.rows.forEach((r, i) => {
      expect(r.dot.y).toBe(r.top + 20);
      expect(r.dot.x).toBeCloseTo(420 + (rows[i]!.diff / 0.3) * 192, 8);
      expect(r.interval!.y).toBe(r.cy);
      if (r.noteY === null) expect(r.nameY).toBe(r.cy);
    });
    expect(l.rows[1]!.top - l.rows[0]!.top).toBe(BASELINE.row);
  });
  it("sets the frozen note under its name, both inside the name column", () => {
    const frozen = l.rows.find((r) => r.row.frozen)!;
    expect(frozen.nameY).toBe(frozen.cy - 6);
    expect(frozen.noteY).toBe(frozen.cy + 10);
  });
  it("writes each p-value at the right edge, on the dot's line", () => {
    for (const r of l.rows) expect(r.p).toEqual({ x: 720, y: r.cy });
  });
  it("leaves room for the outer tick labels, centred on their gridlines, inside the columns' gaps", () => {
    expect(l.plot.left).toBeGreaterThanOrEqual(BASELINE.nameCol + 15);
    expect(720 - l.plot.right).toBeGreaterThanOrEqual(BASELINE.pCol + 15);
  });
});

describe("baselineHit (within 24px of a dot or interval, or on a row's own name)", () => {
  const rows = baselineRows(FIXTURES.validation);
  for (const forest of [false, true]) {
    const l = layoutBaseline(rows, forest ? 720 : 300, forest);
    const r1 = l.rows[1]!;
    it(`picks the row from its dot and from within 24px of its interval (${forest ? "forest" : "stacked"})`, () => {
      expect(baselineHit(l, r1.dot.x, r1.cy)).toBe(1);
      expect(baselineHit(l, r1.interval!.x2 + 20, r1.cy)).toBe(1);
    });
    it(`picks nothing in empty room (${forest ? "forest" : "stacked"})`, () => {
      expect(baselineHit(l, l.zero, l.plot.bottom + 30)).toBeNull();
      expect(baselineHit(l, l.x(-l.bound), r1.cy + (forest ? 0 : 8))).toBeNull();
    });
  }
  it("picks the row from its own name text, and nothing from its p-value", () => {
    const l = layoutBaseline(rows, 720, true);
    expect(baselineHit(l, 20, l.rows[2]!.cy)).toBe(2);
    expect(baselineHit(l, 715, l.rows[3]!.cy)).toBeNull();
    expect(baselineHit(l, 190, l.rows[2]!.cy + 14)).toBeNull();
  });
});
