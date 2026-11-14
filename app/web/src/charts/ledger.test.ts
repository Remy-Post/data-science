import { describe, expect, it } from "vitest";
import { formatDay } from "../lib/format";
import { FIXTURES } from "./fixtures";
import { LEDGER, layoutLedger, ledgerRowAt, ledgerRows } from "./ledger";

const layout = (reports: Parameters<typeof ledgerRows>[0], width = 300) => layoutLedger(ledgerRows(reports), width, formatDay);

describe("ledgerRows", () => {
  it("puts the newest reaction day first and breaks ties by ticker", () => {
    const rows = ledgerRows(FIXTURES.live.reports);
    const days = rows.map((r) => r.report.reaction_day);
    expect(days).toEqual([...days].sort().reverse());
    // CSCO and AMAT share the reaction day Nov 13: AMAT first.
    expect(rows.slice(0, 2).map((r) => r.report.ticker)).toEqual(["AMAT", "CSCO"]);
  });
  it("turns fractions into percentage points and keeps missing predictions missing", () => {
    const rows = ledgerRows(FIXTURES.liveEdge["A missing model prediction"].reports);
    const aaa = rows.find((r) => r.report.ticker === "AAA")!;
    expect(aaa.values.B0).toBeCloseTo(5, 10);
    expect(aaa.values.v0).toBeNull();
    expect(aaa.values.implied).toBeCloseTo(7, 10);
    expect(aaa.realized).toBeCloseTo(6.5, 10);
  });
  it("has no realized value for a pending report", () => {
    for (const r of ledgerRows(FIXTURES.liveEdge["Nothing scored yet"].reports)) {
      expect(r.scored).toBe(false);
      expect(r.realized).toBeNull();
    }
  });
});

describe("layoutLedger, one report at 300px (every coordinate worked out by hand)", () => {
  // AAA: B0 5.0, v0 6.0, options 7.0, realized 6.5 points; the largest value is 7, so the axis runs 0 to 10.
  const l = layout(FIXTURES.liveEdge["One report"].reports);
  const row = l.rows[0]!;
  // Plot: ticker column 52 + gap 8 = 60 on the left; width 300 - value column 44 - gap 8 = 248 on the right.
  const x = (v: number) => 60 + (v / 10) * (248 - 60);

  it("runs the axis from zero to the next multiple of five above the largest value", () => {
    expect(l.xMax).toBe(10);
    expect(l.plot.left).toBe(60);
    expect(l.plot.right).toBe(248);
    expect(l.x(0)).toBe(60);
    expect(l.x(10)).toBe(248);
    expect(l.ticks).toEqual([2, 4, 6, 8, 10]);
  });
  it("starts the first row under a day label", () => {
    expect(row.dayLabel).toEqual({ text: "Fri, Nov 6", y: LEDGER.top + LEDGER.dayRow - 8 });
    expect(row.top).toBe(24 + 28);
    expect(row.cy).toBe(52 + 18);
  });
  it("puts each claim in its own lane: B0 8px above the centre line, v0 on it, options 8px below", () => {
    expect(row.claims.map((c) => c.key)).toEqual(["B0", "v0", "implied"]);
    expect(row.claims.map((c) => c.y)).toEqual([70 - 8, 70, 70 + 8]);
    expect(row.claims[0]!.x).toBeCloseTo(x(5), 8);
    expect(row.claims[1]!.x).toBeCloseTo(x(6), 8);
    expect(row.claims[2]!.x).toBeCloseTo(x(7), 8);
  });
  it("draws the hairline from the smallest to the largest value present", () => {
    expect(row.range!.x1).toBeCloseTo(x(5), 8);
    expect(row.range!.x2).toBeCloseTo(x(7), 8);
    expect(row.range!.y).toBe(70);
  });
  it("draws the realized bar over the three lanes, and its value in bold at the right edge", () => {
    expect(row.bar!.x).toBeCloseTo(x(6.5), 8);
    expect([row.bar!.y1, row.bar!.y2, row.bar!.confirmed]).toEqual([70 - 12, 70 + 12, true]);
    expect(row.value).toEqual({ text: "6.5", x: 300, y: 70 });
  });
  it("is as tall as its rows, its day label and its margins", () => {
    expect(l.height).toBe(LEDGER.top + LEDGER.dayRow + LEDGER.row + LEDGER.bottom);
  });
});

describe("layoutLedger, edge cases", () => {
  it("shows a pending prediction: claims only, a dash for the value, no bar", () => {
    const l = layout(FIXTURES.liveEdge["Nothing scored yet"].reports);
    for (const r of l.rows) {
      expect(r.bar).toBeNull();
      expect(r.value.text).toBe("–");
      expect(r.claims.length).toBeGreaterThan(0);
    }
  });
  it("starts a new day label only where the day changes", () => {
    const l = layout(FIXTURES.live.reports);
    const labelled = l.rows.filter((r) => r.dayLabel).map((r) => r.row.report.reaction_day);
    expect(labelled).toEqual([...new Set(FIXTURES.live.reports.map((r) => r.reaction_day))].sort().reverse());
    expect(l.height).toBe(LEDGER.top + labelled.length * LEDGER.dayRow + FIXTURES.live.reports.length * LEDGER.row + LEDGER.bottom);
  });
  it("leaves a lane empty for a missing model prediction", () => {
    const l = layout(FIXTURES.liveEdge["A missing model prediction"].reports);
    const aaa = l.rows.find((r) => r.row.report.ticker === "AAA")!;
    expect(aaa.claims.map((c) => c.key)).toEqual(["B0", "implied"]);
  });
  it("keeps tied values at the same x in their own lanes, with the bar over them", () => {
    const l = layout(FIXTURES.liveEdge.Ties.reports);
    const aaa = l.rows.find((r) => r.row.report.ticker === "AAA")!;
    // B0, v0, options and realized are all 5.0.
    const xs = new Set([...aaa.claims.map((c) => c.x), aaa.bar!.x]);
    expect(xs.size).toBe(1);
    expect(new Set(aaa.claims.map((c) => c.y)).size).toBe(3);
    expect(aaa.range).toEqual({ x1: aaa.bar!.x, x2: aaa.bar!.x, y: aaa.cy });
  });
  it("marks an unconfirmed report's bar as unconfirmed", () => {
    const l = layout(FIXTURES.liveEdge["An unconfirmed report"].reports);
    expect(l.rows.map((r) => [r.row.report.ticker, r.bar?.confirmed])).toEqual(expect.arrayContaining([["BBB", false], ["AAA", true]]));
  });
  it("on the real payload, the axis runs to 35 (the largest value, APP at 31.0, rounded up to a multiple of 5)", () => {
    const l = layout(FIXTURES.live.reports);
    expect(l.xMax).toBe(35);
    expect(l.ticks).toEqual([10, 20, 30]);
    const app = l.rows.find((r) => r.row.report.ticker === "APP")!;
    expect(app.bar!.x).toBeCloseTo(60 + (31.0395584 / 35) * 188, 4);
    expect(app.value.text).toBe("31.0");
  });
  it("puts every mark of every row inside the plot", () => {
    for (const width of [280, 300, 360, 700, 1152]) {
      const l = layout(FIXTURES.live.reports, width);
      for (const r of l.rows) {
        for (const c of r.claims) {
          expect(c.x).toBeGreaterThanOrEqual(l.plot.left);
          expect(c.x).toBeLessThanOrEqual(l.plot.right);
        }
      }
    }
  });
});

describe("ledgerRowAt", () => {
  it("finds the row under a y coordinate, and none on a day label", () => {
    const l = layout(FIXTURES.liveEdge["One report"].reports);
    expect(ledgerRowAt(l, 60)).toBe(0);
    expect(ledgerRowAt(l, 51)).toBeNull();
    expect(ledgerRowAt(l, 52 + 36)).toBeNull();
  });
});
