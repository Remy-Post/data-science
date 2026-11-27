import { describe, expect, it } from "vitest";
import type { EventRow } from "./events";
import { eventRows } from "./events";
import { FIXTURES } from "./fixtures";
import { TECH, TECH_ROW, layoutTech, techGroups, techHit, techStats, techUpper } from "./tech";

const row = (move: number, tech: boolean, i = 0): EventRow => ({ i, date: "2020-01-01", year: 2020, ticker: "AAA", move, tech, split: "train", session: "after_close" });
const real = eventRows(FIXTURES.events);

describe("a small case worked by hand", () => {
  // Non-technology: 0.5 1.5 1.7 2.2 4.9; technology: 1.2 1.4 3.3 7. The 99th percentile (position 0.99 * 8 = 7.92 of the sorted nine) is about 6.9: the axis ends at 10.
  const rows = [0.5, 1.5, 1.7, 2.2, 4.9].map((m, i) => row(m, false, i)).concat([1.2, 1.4, 3.3, 7].map((m, i) => row(m, true, 5 + i)));
  const upper = techUpper(rows);
  it("ends the axis at the 99th percentile, rounded up to 5 points", () => {
    expect(upper).toBe(10);
  });
  const [tech, non] = techGroups(rows, upper);
  it("counts reports in 1-point bins from zero", () => {
    expect(tech?.counts).toEqual([0, 2, 0, 1, 0, 0, 0, 1, 0, 0]);
    expect(non?.counts).toEqual([1, 2, 1, 0, 1, 0, 0, 0, 0, 0]);
  });
  it("puts a move on an edge in the bin above it", () => {
    expect(techGroups([row(3, true)], 5)[0]?.counts).toEqual([0, 0, 0, 1, 0]);
  });
  it("gives each bin's share of its own group, in percent", () => {
    expect(tech?.shares).toEqual([0, 50, 0, 25, 0, 0, 0, 25, 0, 0]);
    expect(non?.shares[0]).toBe(20);
  });
  it("counts what is at or beyond the axis's end separately", () => {
    const g = techGroups([row(12, true), row(10, true), row(3, true)], 10)[0];
    expect(g?.over).toBe(2);
    expect(g?.n).toBe(3);
    expect(g?.shares[3]).toBeCloseTo(100 / 3, 9);
  });
  const layout = layoutTech(rows, 400, () => 40);
  it("draws a bar per bin on one x axis and one share axis", () => {
    // Axis 0 to 10 over x = 32 to 392: 36px a bin.
    expect(layout.upper).toBe(10);
    expect(layout.x(0)).toBe(32);
    expect(layout.x(10)).toBe(392);
    expect(layout.shareMax).toBe(50);
    const techRow = layout.rows[0];
    // The 50% bin (bin 1) reaches the top of the bars, 88px; the 25% bins half of it.
    expect(techRow?.bars[1]?.height).toBeCloseTo(TECH.bars, 9);
    expect(techRow?.bars[3]?.height).toBeCloseTo(TECH.bars / 2, 9);
    expect(techRow?.bars[1]?.x).toBeCloseTo(68 + 0.75, 9);
    expect(techRow?.bars[1]?.width).toBeCloseTo(36 - 1.5, 9);
  });
  it("stacks the two rows, the same height, one gap apart, and puts the axis under the second", () => {
    expect(layout.rows[0]?.top).toBe(TECH.top);
    expect(layout.rows[1]?.top).toBe(TECH.top + TECH_ROW + TECH.gap);
    expect(layout.axisY).toBe(TECH.top + 2 * TECH_ROW + TECH.gap);
  });
  it("puts the median tick at its value and the 90th percentile at its", () => {
    expect(layout.rows[0]?.median?.x).toBeCloseTo(32 + 36 * (tech?.median ?? 0), 9);
    expect(layout.rows[1]?.p90?.x).toBeCloseTo(32 + 36 * (non?.p90 ?? 0), 9);
    expect(layout.rows[0]?.median?.text).toBe("Median 2.3%");
  });
  it("picks a bin: the row by the band y is in, the bin by x", () => {
    const first = layout.rows[0];
    const second = layout.rows[1];
    expect(techHit(layout, 32 + 36 * 1.5, (first?.barsTop ?? 0) + 10)).toBe(1);
    expect(techHit(layout, 32 + 36 * 3.5, (second?.barsTop ?? 0) + 10)).toBe(10 + 3);
    expect(techHit(layout, 32 + 36 * 3.5, 4000)).toBeNull();
    expect(techHit(layout, 900, (first?.barsTop ?? 0) + 10)).toBeNull();
  });
});

describe("the real payload equals a recomputation", () => {
  const groups = techGroups(real, techUpper(real));
  it("has every report in a bar or in the count beyond the axis", () => {
    for (const g of groups) expect(g.counts.reduce((a, b) => a + b, 0) + g.over).toBe(g.n);
    expect(groups.map((g) => g.n)).toEqual([FIXTURES.events.tech.filter((t) => t === 1).length, FIXTURES.events.tech.filter((t) => t === 0).length]);
  });
  it("has shares that add up with the part beyond the axis to 100%", () => {
    for (const g of groups) expect(g.shares.reduce((a, b) => a + b, 0) + (g.over / g.n) * 100).toBeCloseTo(100, 9);
  });
  it("ends the axis at 25 points: the 99th percentile of all moves, rounded up", () => {
    const moves = real.map((r) => r.move).sort((a, b) => a - b);
    const pos = 0.99 * (moves.length - 1);
    const p99 = (moves[Math.floor(pos)] ?? 0) + ((moves[Math.ceil(pos)] ?? 0) - (moves[Math.floor(pos)] ?? 0)) * (pos - Math.floor(pos));
    expect(techUpper(real)).toBe(Math.ceil(p99 / 5) * 5);
  });
  it("states each group's median as the title does", () => {
    const stats = techStats(real);
    expect(stats.tech.n).toBe(groups[0]?.n);
    expect(stats.tech.median).toBeCloseTo(groups[0]?.median ?? -1, 12);
    expect(stats.non.median).toBeCloseTo(groups[1]?.median ?? -1, 12);
  });
});

describe("labels", () => {
  it("writes the 90th percentile in full where it fits, short where it does not, and to the left of its tick when neither fits", () => {
    const rows = real;
    const wide = layoutTech(rows, 1000, (t) => t.length * 6);
    expect(wide.rows[0]?.p90?.text).toMatch(/^90th percentile /);
    expect(wide.rows[0]?.p90?.anchor).toBe("start");
    const narrow = layoutTech(rows, 300, (t) => t.length * 7);
    expect(narrow.rows[0]?.p90?.text).toMatch(/^90th \d/);
  });
});
