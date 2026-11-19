import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures";
import { gapDayAt, gapDomain, gapHalfWidth, gapSeries, gapSeriesList, gapSymmetricDomain, layoutGapPlot, type GapSeries, type PricePath } from "./gap";
import { layoutPanels } from "./GapPath";
import { niceRange } from "./geometry";

/** A hand-made path: days -2..+1, the last close before the report is 100, the reaction day 94. */
const path: PricePath = { report_date: "2026-11-02", reaction_day: "2026-11-03", session: "after_close", sigma20: 0.02, closes: [101, 100, 94, 95] };
const days = [-2, -1, 0, 1];

describe("gapSeries", () => {
  const s = gapSeries(days, path);
  it("reads the move across the break and its size in typical days", () => {
    expect(s.usable).toBe(true);
    expect(s.move).toBeCloseTo(-6, 9);
    expect(s.times).toBeCloseTo(3, 9);
    expect(s.sigma).toBe(0.02);
    expect(s.days).toEqual([
      { offset: -2, close: 101 },
      { offset: -1, close: 100 },
      { offset: 0, close: 94 },
      { offset: 1, close: 95 },
    ]);
  });
  it("has no move while the reaction day's close is missing, and no ratio without a typical day", () => {
    expect(gapSeries(days, { ...path, closes: [101, 100, null, null] }).move).toBeNull();
    expect(gapSeries(days, { ...path, sigma20: null }).times).toBeNull();
    expect(gapSeries(days, { ...path, sigma20: 0 }).sigma).toBeNull();
  });
  it("is not usable when the last close before the report is missing or is not 100", () => {
    expect(gapSeries(days, { ...path, closes: [null, null, null, null] }).usable).toBe(false);
    expect(gapSeries(days, { ...path, closes: [101, 97, 94, 95] }).usable).toBe(false);
    expect(gapSeries(days, { ...path, closes: [101, null, 94, 95] }).days.every((d) => d.close === null)).toBe(true);
  });
  it("equals a recomputation from the real payload: every path of the real company payloads", () => {
    for (const company of Object.values(FIXTURES.companies)) {
      const list = gapSeriesList(company.price_paths.days, company.price_paths.paths);
      expect(list).toHaveLength(company.price_paths.paths.length);
      list.forEach((series, i) => {
        const p = company.price_paths.paths[i];
        const before = p?.closes[company.price_paths.days.indexOf(-1)];
        const after = p?.closes[company.price_paths.days.indexOf(0)];
        expect(series.reactionDay).toBe(p?.reaction_day);
        if (typeof before === "number" && typeof after === "number") expect(series.move).toBeCloseTo((after / before - 1) * 100, 9);
        else expect(series.move).toBeNull();
      });
    }
  });
});

describe("gapDomain", () => {
  it("covers every close and the typical-day band, with a little room, on whole steps", () => {
    // Closes 94 to 101, the band 98 to 102, and the base 100: 94 to 102, padded by 6% of 8 and pushed out to steps of 5.
    expect(gapDomain([gapSeries(days, path)])).toEqual(niceRange(94 - 0.48, 102 + 0.48));
    expect(gapDomain([gapSeries(days, path)])).toMatchObject({ lo: 90, hi: 105, ticks: [90, 95, 100, 105] });
  });
  it("is shared by several series: the window holds them all", () => {
    const low = gapSeries(days, { ...path, closes: [101, 100, 80, 82] });
    const d = gapDomain([gapSeries(days, path), low]);
    expect(d.lo).toBeLessThanOrEqual(80);
    expect(d.hi).toBeGreaterThanOrEqual(102);
  });
  it("has a window around 100 when there is nothing to draw", () => {
    expect(gapDomain([])).toMatchObject({ lo: 99, hi: 101 });
  });
});

describe("layoutGapPlot, one plot to the pixel", () => {
  // Plot box 40..240 by 20..120; a gap of 20px between day -1 and day 0; 90px a day (200 - 20, over 2 steps).
  const box = { x1: 40, x2: 240, y1: 20, y2: 120 };
  const domain = { lo: 90, hi: 110, step: 5, ticks: [90, 95, 100, 105, 110] };
  const plot = layoutGapPlot(gapSeries(days, path), domain, box, 20, [-20, 0, 1], () => 30);
  it("spaces the days evenly on each side of the break", () => {
    expect(plot.x(-2)).toBe(40);
    expect(plot.xBefore).toBe(130);
    expect(plot.xAfter).toBe(150);
    expect(plot.x(0)).toBe(150);
    expect(plot.x(1)).toBe(240);
  });
  it("puts closes on one scale: 90 at the bottom, 110 at the top, 5 px a point", () => {
    expect(plot.y(100)).toBe(70);
    expect(plot.y(94)).toBe(100);
    expect(plot.yTicks.map((t) => [t.value, t.y])).toEqual([
      [90, 120],
      [95, 95],
      [100, 70],
      [105, 45],
      [110, 20],
    ]);
  });
  it("breaks the line at the report: one path before, one after", () => {
    expect(plot.beforePath).toBe("M40 65L130 70");
    expect(plot.afterPath).toBe("M150 100L240 95");
  });
  it("draws the typical-day band one typical day either side of 100, before the report only", () => {
    expect(plot.band).toEqual({ x1: 40, x2: 130, y1: 60, y2: 80 });
  });
  it("draws the bracket across the break, centred in it, labelled with the signed move on the free side", () => {
    expect(plot.bracket?.x).toBe(140);
    expect(plot.bracket?.y1).toBe(70);
    expect(plot.bracket?.y2).toBe(100);
    expect(plot.bracket?.label.text).toBe("−6.0%");
    // Left of the bracket at its middle, where no line is.
    expect(plot.bracket?.label).toMatchObject({ x: 130, y: 85, anchor: "end" });
  });
  it("names only the days that exist on the axis", () => {
    expect(plot.xTicks).toEqual([
      { offset: 0, x: 150, text: "0" },
      { offset: 1, x: 240, text: "+1" },
    ]);
  });
  it("has no bracket, and no band, for a path that is not usable", () => {
    const bad = layoutGapPlot(gapSeries(days, { ...path, closes: [101, 97, 94, 95] }), domain, box, 20, [], () => 30);
    expect(bad.bracket).toBeNull();
    expect(bad.band).toBeNull();
  });
  it("leaves a gap in the line where a bar is missing, never a zero", () => {
    const gappy = layoutGapPlot(gapSeries([-3, -2, -1, 0], { ...path, closes: [99, null, 100, 94] }), domain, box, 20, [], () => 30);
    expect(gappy.beforePath.match(/M/g)).toHaveLength(2);
  });
  it("picks the day nearest in x within 24px, and none beyond", () => {
    expect(gapDayAt(plot, 135, 70)).toBe(1);
    expect(gapDayAt(plot, 190, 70)).toBeNull();
    expect(gapDayAt(plot, 135, 200)).toBeNull();
  });
});

describe("the small multiples' shared window (docs/v1/CHARTS.md, chart 4)", () => {
  const series = (move: number, wander: number[]): GapSeries =>
    gapSeries(DAYS, { report_date: "2026-01-01", reaction_day: "2026-01-02", session: "after_close", sigma20: 0.02, closes: DAYS.map((d) => (d === -1 ? 100 : d === 0 ? 100 + move : 100 + (wander[Math.abs(d) % wander.length] ?? 0))) });
  const DAYS = [-3, -2, -1, 0, 1];

  it("is 1.5 times the largest move when the paths stay near 100", () => {
    const list = [series(4, [1]), series(-6, [1]), series(2, [1])];
    expect(gapHalfWidth(list)).toBeCloseTo(9, 9);
  });

  it("is the 90th percentile of the paths' excursions when that is larger, up to 2.5 times the largest move", () => {
    // Largest move 4: 1.5 x 4 = 6 and the cap 10. Ten paths wander 8 away: the percentile (8) is between them.
    const list = Array.from({ length: 10 }, (_, i) => series(i === 0 ? 4 : 1, [8]));
    expect(gapHalfWidth(list)).toBeCloseTo(8, 9);
    // One path wandering 40 away moves the 90th percentile of ten paths only to its own rank: the cap holds.
    const wanderers = Array.from({ length: 10 }, (_, i) => series(i === 0 ? 4 : 1, [i >= 8 ? 40 : 2]));
    expect(gapHalfWidth(wanderers)).toBeCloseTo(10, 9);
  });

  it("gives the window symmetric about 100 with at most two gridlines each side", () => {
    const domain = gapSymmetricDomain([series(4, [1]), series(-6, [1])]);
    expect(domain.lo).toBeCloseTo(100 - 9, 9);
    expect(domain.hi).toBeCloseTo(100 + 9, 9);
    expect(domain.ticks).toEqual([95, 100, 105]);
    expect(domain.ticks.filter((t) => t < 100).length).toBeLessThanOrEqual(2);
  });

  it("on the PANW fixture: a window of 23.25 points (2.5 x the largest move 9.3), not the 60 to 140 that one wandering path asked for", () => {
    const panw = FIXTURES.companies.PANW;
    const list = gapSeriesList(panw.price_paths.days, panw.price_paths.paths);
    const largest = Math.max(...list.map((s) => Math.abs(s.move ?? 0)));
    expect(largest).toBeCloseTo(9.28, 1);
    const excursion = list.map((s) => Math.max(...s.days.map((d) => (d.close === null ? 0 : Math.abs(d.close - 100))))).sort((a, b) => a - b);
    expect(excursion[excursion.length - 1]).toBeGreaterThan(30);
    const half = gapHalfWidth(list);
    expect(half).toBeLessThanOrEqual(2.5 * largest + 1e-9);
    expect(half).toBeGreaterThanOrEqual(1.5 * largest - 1e-9);
    const domain = gapSymmetricDomain(list);
    expect(domain.hi - 100).toBeCloseTo(100 - domain.lo, 9);
    expect(domain.hi - 100).toBeCloseTo(half, 9);
    expect(domain.hi - 100).toBeLessThan(25);
  });

  it("keeps the break visible: day -1 and day 0 are at least 6px apart in every panel, at every width, and the bracket stands between them", () => {
    const aapl = FIXTURES.companies.AAPL;
    const list = gapSeriesList(aapl.price_paths.days, aapl.price_paths.paths);
    for (const width of [280, 330, 350, 800]) {
      for (const cols of [2, 4]) {
        for (const p of layoutPanels(list, width, cols).panels) {
          expect(p.plot.xAfter - p.plot.xBefore, `${width}px, ${cols} columns`).toBeGreaterThanOrEqual(6);
          if (p.plot.bracket) {
            expect(p.plot.bracket.x - p.plot.bracket.tick).toBeGreaterThan(p.plot.xBefore);
            expect(p.plot.bracket.x + p.plot.bracket.tick).toBeLessThan(p.plot.xAfter);
          }
        }
      }
    }
  });
});
