import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures";
import { HEAT, STEP_LABELS, THRESHOLDS, heatHit, heatRows, heatStat, layoutHeat, stepOf, visibleRows } from "./heatmap";

const { surface, surfaceEdge } = FIXTURES;
const small = surfaceEdge["A small grid"];

describe("stepOf, the fixed thresholds", () => {
  it("has the thresholds 2, 4, 6 and 9 percent a day, and five labelled steps", () => {
    expect(THRESHOLDS).toEqual([2, 4, 6, 9]);
    expect(STEP_LABELS).toHaveLength(5);
  });
  it("puts a value on an edge in the step above it", () => {
    expect([0, 1.99, 2, 3.99, 4, 5.99, 6, 8.99, 9, 40].map(stepOf)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });
});

describe("heatRows", () => {
  const rows = heatRows(surface);
  it("keeps the payload's order and one cell per session", () => {
    expect(rows.map((r) => r.ticker)).toEqual(surface.tickers.map((t) => t.ticker));
    expect(rows.every((r) => r.cells.length === surface.meta.sessions.length)).toBe(true);
  });
  it("turns each value into percent a day and a step, null into no step, and marks theoretical cells", () => {
    surface.tickers.forEach((t, i) => {
      t.h_norm.forEach((v, j) => {
        const cell = rows[i]?.cells[j];
        if (v === null) {
          expect(cell?.value).toBeNull();
          expect(cell?.step).toBeNull();
        } else {
          expect(cell?.value).toBeCloseTo(v * 100, 9);
          expect(cell?.step).toBe(stepOf(v * 100));
        }
        expect(cell?.theo).toBe(t.quality[j] === "theo");
      });
    });
  });
  it("counts the cells the payload counts: quotes, theoretical and null", () => {
    const cells = rows.flatMap((r) => r.cells);
    expect(cells.filter((c) => c.value === null)).toHaveLength(surface.meta.cells["null"] ?? -1);
    expect(cells.filter((c) => c.theo)).toHaveLength(surface.meta.cells["theo"] ?? -1);
    expect(cells).toHaveLength(surface.meta.cells["total"] ?? -1);
  });
});

describe("heatStat", () => {
  it("by hand on the small grid: three companies can be compared, one stood highest", () => {
    // AAA 0.082 before and 0.021 after (its peak); BBB 0.041 and 0.012 (its peak 0.05 was a session earlier); CCC 0.04 and 0.03
    // (its peak 0.09 was earlier still); DDD has no value after; EEE has no cell after. Median of 3.905, 3.417 and 1.333 is 3.417.
    const s = heatStat(small);
    expect(s.n).toBe(3);
    expect(s.highest).toBe(1);
    expect(s.ratio).toBeCloseTo(0.041 / 0.012, 9);
    expect(s.skipped).toBe(2);
  });
  it("recomputes on the real payload", () => {
    let n = 0;
    let highest = 0;
    const ratios: number[] = [];
    for (const t of surface.tickers.filter((x) => x.group === "reported")) {
      const pre = t.last_pre_session_index === null ? null : t.h_norm[t.last_pre_session_index];
      const post = t.reaction_session_index === null ? null : t.h_norm[t.reaction_session_index];
      if (typeof pre !== "number" || typeof post !== "number") continue;
      n += 1;
      if (t.h_norm.every((v) => v === null || v <= pre)) highest += 1;
      ratios.push(pre / post);
    }
    ratios.sort((a, b) => a - b);
    const mid = ratios.length % 2 ? (ratios[(ratios.length - 1) / 2] ?? 0) : ((ratios[ratios.length / 2 - 1] ?? 0) + (ratios[ratios.length / 2] ?? 0)) / 2;
    const s = heatStat(surface);
    expect(s.n).toBe(n);
    expect(s.highest).toBe(highest);
    expect(s.ratio).toBeCloseTo(mid, 9);
    expect(s.n).toBe(19);
  });
  it("has nothing to count when nobody has reported", () => {
    expect(heatStat(surfaceEdge["Nobody has reported"])).toMatchObject({ n: 0, highest: 0, ratio: null, skipped: 0 });
  });
});

describe("layoutHeat, to the pixel", () => {
  const rows = heatRows(small);
  const layout = layoutHeat(rows, small.meta.sessions, 300);
  it("fits the cells to the room, up to 64px wide, after the ticker column", () => {
    // 52px of tickers and 8px beside them; 5 sessions share the other 240px: 48px each.
    expect(layout.gridLeft).toBe(60);
    expect(layout.cellWidth).toBe(48);
    expect(layout.x(0)).toBe(84);
    expect(layout.x(4)).toBe(276);
    expect(layoutHeat(rows, small.meta.sessions, 1000).cellWidth).toBe(HEAT.cellMax);
  });
  it("stacks the rows in the payload's order, group headings between, 20px a row", () => {
    expect(layout.headings.map((h) => [h.text, h.top])).toEqual([
      ["Reported, 5", 28],
      ["Reporting soon, 2", 160],
      ["The rest, 2", 232],
    ]);
    expect(layout.rows.map((r) => r.top)).toEqual([60, 80, 100, 120, 140, 192, 212, 264, 284]);
    expect(layout.height).toBe(284 + 20 + HEAT.below);
  });
  it("labels every session when there is room for each", () => {
    expect(layout.xLabels.map((l) => l.text)).toEqual(["Nov 4", "Nov 5", "Nov 6", "Nov 9", "Nov 10"]);
    expect(layout.xLabels[0]?.x).toBe(84);
  });
  it("picks the cell under a point, with a thumb's reach: row by its centre, column by its band", () => {
    expect(heatHit(layout, 84, 70)).toBe(0);
    expect(heatHit(layout, 180, 110)).toBe(2 * 5 + 2);
    expect(heatHit(layout, 276, 294)).toBe(8 * 5 + 4);
    expect(heatHit(layout, 84, 2000)).toBeNull();
    expect(heatHit(layout, 900, 70)).toBeNull();
  });
});

describe("visibleRows", () => {
  const rows = heatRows(surface);
  it("shows everything wide, and on a phone only the reported and reporting-soon groups until the reader asks for the rest", () => {
    expect(visibleRows(rows, false, false)).toHaveLength(110);
    expect(visibleRows(rows, true, false)).toHaveLength(36);
    expect(visibleRows(rows, true, true)).toHaveLength(110);
    expect(visibleRows(rows, true, false).some((r) => r.group === "rest")).toBe(false);
  });
});
