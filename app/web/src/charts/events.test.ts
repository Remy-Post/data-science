import { describe, expect, it } from "vitest";
import { FIELD, MarkGrid, eventRows, hash01, inLens, layoutField, moveStats, placeSpanLabels, splitSpans, yearStats, yearTicks, type EventRow } from "./events";
import { FIXTURES } from "./fixtures";

const { events, eventsEdge } = FIXTURES;
const rows = eventRows(events);

/** A straight count-and-sort recomputation of a quantile, independent of stats.ts. */
function reference(values: number[], q: number): number {
  const v = [...values].sort((a, b) => a - b);
  const pos = q * (v.length - 1);
  const below = v[Math.floor(pos)] ?? 0;
  const above = v[Math.ceil(pos)] ?? 0;
  return below + (above - below) * (pos - Math.floor(pos));
}

describe("eventRows", () => {
  it("has one row per report of the payload, in date order, moves in percentage points", () => {
    expect(rows).toHaveLength(events.n);
    expect(rows.every((r, i) => i === 0 || (rows[i - 1]?.date ?? "") <= r.date)).toBe(true);
    // Every row of the payload is in the list: same multiset of (date, ticker, move).
    const key = (d: string, t: string, m: number) => `${d}|${t}|${m.toFixed(6)}`;
    const fromPayload = events.date.map((d, k) => key(d, events.tickers[events.ticker_index[k] ?? 0] ?? "", (events.abs_move[k] ?? 0) * 100)).sort();
    expect(rows.map((r) => key(r.date, r.ticker, r.move)).sort()).toEqual(fromPayload);
  });
  it("reads the technology flag and the split from the payload", () => {
    expect(rows.filter((r) => r.tech)).toHaveLength(events.tech.filter((t) => t === 1).length);
    for (const split of ["train", "val", "test"] as const) expect(rows.filter((r) => r.split === split)).toHaveLength(events.split.filter((s) => s === split).length);
  });
  it("numbers the rows in the order the arrow keys walk", () => {
    expect(rows.every((r, i) => r.i === i)).toBe(true);
  });
});

describe("moveStats equals a recomputation from the fixture", () => {
  it("the median and the 90th percentile of the real payload", () => {
    const moves = events.abs_move.map((m) => m * 100);
    const s = moveStats(rows);
    expect(s.n).toBe(7018);
    expect(s.median).toBeCloseTo(reference(moves, 0.5), 9);
    expect(s.p90).toBeCloseTo(reference(moves, 0.9), 9);
  });
  it("by hand for six reports: 1, 2, 3, 4, 5 and 50", () => {
    const six: EventRow[] = [1, 2, 3, 4, 5, 50].map((move, i) => ({ i, date: `2020-0${i + 1}-01`, year: 2020, ticker: "AAA", move, tech: false, split: "train", session: "after_close" }));
    const s = moveStats(six);
    expect(s.median).toBe(3.5);
    expect(s.p90).toBe(27.5); // position 4.5: halfway from 5 to 50
  });
});

describe("yearStats equals a recomputation per year", () => {
  const stats = yearStats(rows);
  it("has a row for each year with reports, oldest first, counts adding up", () => {
    expect(stats.map((y) => y.year)).toEqual([...new Set(rows.map((r) => r.year))].sort());
    expect(stats.reduce((n, y) => n + y.n, 0)).toBe(rows.length);
  });
  it("each year's median, 90th percentile and largest", () => {
    for (const y of stats) {
      const moves = rows.filter((r) => r.year === y.year).map((r) => r.move);
      expect(y.median).toBeCloseTo(reference(moves, 0.5), 9);
      expect(y.p90).toBeCloseTo(reference(moves, 0.9), 9);
      expect(y.max).toBe(Math.max(...moves));
    }
  });
});

describe("hash01, the seeded jitter", () => {
  it("is the same every time and stays in [0, 1)", () => {
    expect(hash01(17)).toBe(hash01(17));
    expect(hash01(17, 1)).not.toBe(hash01(17, 2));
    for (let i = 0; i < 7018; i += 1) {
      const v = hash01(i);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
  it("spreads evenly: the mean of 7,018 values is near a half and every tenth is used", () => {
    const values = Array.from({ length: 7018 }, (_, i) => hash01(i));
    expect(values.reduce((a, b) => a + b, 0) / values.length).toBeGreaterThan(0.49);
    expect(values.reduce((a, b) => a + b, 0) / values.length).toBeLessThan(0.51);
    const tenths = new Set(values.map((v) => Math.floor(v * 10)));
    expect(tenths.size).toBe(10);
  });
});

describe("splitSpans", () => {
  it("reads where each split begins and ends from the reports themselves", () => {
    expect(splitSpans(rows)).toEqual([
      { split: "train", first: 2004, last: 2021 },
      { split: "val", first: 2022, last: 2023 },
      { split: "test", first: 2024, last: 2026 },
    ]);
  });
});

describe("placeSpanLabels", () => {
  const measure = (t: string) => t.length * 6;
  it("centres each label on its span in the first row", () => {
    const labels = placeSpanLabels(
      [
        { split: "train", x1: 32, x2: 232 },
        { split: "val", x1: 232, x2: 332 },
      ],
      32,
      400,
      measure,
    );
    expect(labels.map((l) => [l.text, l.row, l.lx])).toEqual([
      ["Train", 0, 132],
      ["Validation", 0, 282],
    ]);
  });
  it("keeps every label on one row: where the full names would touch they are shortened", () => {
    const labels = placeSpanLabels(
      [
        { split: "train", x1: 32, x2: 200 },
        { split: "val", x1: 200, x2: 226 },
        { split: "test", x1: 226, x2: 266 },
      ],
      32,
      400,
      measure,
    );
    expect(labels.every((l) => l.row === 0)).toBe(true);
    expect(labels.map((l) => l.text)).toEqual(["Train", "Valid.", "Test"]);
    for (let i = 1; i < labels.length; i += 1) expect(Math.abs((labels[i]?.lx ?? 0) - (labels[i - 1]?.lx ?? 0))).toBeGreaterThanOrEqual(((labels[i]?.w ?? 0) + (labels[i - 1]?.w ?? 0)) / 2 + 8);
  });
  it("keeps a label inside the plot", () => {
    const [label] = placeSpanLabels([{ split: "test", x1: 380, x2: 400 }], 32, 400, measure);
    expect(label?.lx).toBe(400 - 24 / 2);
  });
});

describe("yearTicks", () => {
  it("names every year when each slot has room, every second or every fifth when not, only multiples of the step", () => {
    const measure = () => 28;
    expect(yearTicks(2004, 2026, 50, measure)).toHaveLength(23);
    expect(yearTicks(2004, 2026, 20, measure)).toEqual([2004, 2006, 2008, 2010, 2012, 2014, 2016, 2018, 2020, 2022, 2024, 2026]);
    expect(yearTicks(2004, 2026, 8, measure)).toEqual([2005, 2010, 2015, 2020, 2025]);
  });
});

describe("layoutField, to the pixel", () => {
  const small = eventRows(eventsEdge["A small history"]);
  const layout = layoutField(small, 800, false);
  it("gives each year an equal slot between 32px and the right margin", () => {
    // 2019 to 2025: seven slots between x = 32 and x = 800 - 104.
    expect(layout.first).toBe(2019);
    expect(layout.last).toBe(2025);
    expect(layout.slot).toBeCloseTo((696 - 32) / 7, 9);
    expect(layout.x(2019)).toBe(32);
    expect(layout.x(2026)).toBeCloseTo(696, 9);
  });
  it("puts every dot inside its year's slot, at the height of its move", () => {
    layout.marks.forEach((m, i) => {
      const r = small[i];
      if (!r) throw new Error("missing row");
      const left = layout.x(r.year);
      expect(m.x).toBeGreaterThanOrEqual(left + FIELD.radius - 1e-9);
      expect(m.x).toBeLessThanOrEqual(left + layout.slot - FIELD.radius + 1e-9);
      if (!m.rail) expect(m.y).toBeCloseTo(layout.y(r.move), 9);
    });
  });
  it("runs the move axis from zero at the bottom to its top at the top of the plot", () => {
    expect(layout.y(0)).toBe(layout.plot.bottom);
    expect(layout.y(layout.upper)).toBe(layout.plot.top);
    expect(layout.plot.bottom - layout.plot.top).toBe(FIELD.plot);
  });
  it("draws the same dots on every draw", () => {
    expect(layoutField(small, 800, false).marks).toEqual(layout.marks);
  });
  it("takes the top of the axis from the 99.5th percentile, rounded up to 5 points", () => {
    const upper = Math.ceil(reference(small.map((r) => r.move), 0.995) / 5) * 5;
    expect(layout.upper).toBe(upper);
  });
  it("puts a dot per report: none missing and none twice", () => {
    expect(layout.marks).toHaveLength(small.length);
  });
});

describe("layoutField on the real payload", () => {
  const layout = layoutField(rows, 1152, false);
  it("ends the axis at the 99.5th percentile rounded up to 5 points, 30", () => {
    const p995 = reference(rows.map((r) => r.move), 0.995);
    expect(layout.upper).toBe(Math.ceil(p995 / 5) * 5);
    expect(layout.upper).toBe(30);
  });
  it("counts the reports above it as the top rail, and puts those dots in the rail", () => {
    const above = rows.filter((r) => r.move > layout.upper);
    expect(layout.railCount).toBe(above.length);
    expect(layout.railMax).toBe(Math.max(...above.map((r) => r.move)));
    layout.marks.forEach((m, i) => {
      expect(m.rail).toBe((rows[i]?.move ?? 0) > layout.upper);
      if (m.rail) {
        expect(m.y).toBeGreaterThanOrEqual(layout.rail.top);
        expect(m.y).toBeLessThanOrEqual(layout.rail.bottom);
      }
    });
  });
  it("draws the median and the 90th percentile of every year at the middle of its slot", () => {
    const stats = yearStats(rows);
    expect(layout.medianLine).toHaveLength(stats.length);
    stats.forEach((s, i) => {
      expect(layout.medianLine[i]?.x).toBeCloseTo(layout.x(s.year) + layout.slot / 2, 9);
      expect(layout.medianLine[i]?.y).toBeCloseTo(layout.y(s.median), 9);
      expect(layout.p90Line[i]?.y).toBeCloseTo(layout.y(Math.min(s.p90, layout.upper)), 9);
    });
  });
  it("labels the two lines at the right, 14px apart at least, and inside the plot's height", () => {
    const [p90, median] = layout.lineLabels;
    expect(median?.text).toBe("Median");
    expect(p90?.text).toBe("90th percentile");
    expect((median?.y ?? 0) - (p90?.y ?? 0)).toBeGreaterThanOrEqual(14);
    expect(median?.x).toBeGreaterThan(layout.plot.right);
  });
  it("names the three splits above the rail, each in its own place", () => {
    expect(layout.spans.map((s) => s.text)).toEqual(["Train", "Validation", "Test"]);
    expect(layout.spans[0]?.x1).toBe(layout.x(2004));
    expect(layout.spans[2]?.x2).toBeCloseTo(layout.x(2027), 9);
  });
  it("takes less room on a phone, still every year in its own slot", () => {
    const phone = layoutField(rows, 360, true);
    expect(phone.plot.bottom - phone.plot.top).toBe(FIELD.plotPhone);
    expect(phone.plot.right).toBe(360 - FIELD.rightPhone);
    expect(phone.xTicks.map((t) => t.year)).toEqual([2005, 2010, 2015, 2020, 2025]);
  });
});

describe("MarkGrid", () => {
  const marks = [
    { x: 10, y: 10 },
    { x: 20, y: 10 },
    { x: 200, y: 200 },
    { x: 11, y: 10 },
  ];
  const all = [0, 1, 2, 3];
  it("finds the marks within a radius of a point, nearest first", () => {
    const grid = new MarkGrid(marks, all, 300);
    expect(grid.near(12, 10, 24)).toEqual([3, 0, 1]);
    expect(grid.near(200, 205, 24)).toEqual([2]);
    expect(grid.near(100, 100, 24)).toEqual([]);
  });
  it("leaves out the marks that are not of the chosen group", () => {
    expect(new MarkGrid(marks, [1, 2], 300).near(12, 10, 24)).toEqual([1]);
  });
  it("agrees with looking at every mark", () => {
    const layout = layoutField(rows, 800, false);
    const visible = rows.filter((r) => inLens(r, "tech")).map((r) => r.i);
    const grid = new MarkGrid(layout.marks, visible, 800);
    for (const [px, py] of [
      [120, 300],
      [400, 250],
      [600, 380],
    ] as const) {
      const brute = visible.filter((i) => Math.hypot((layout.marks[i]?.x ?? 0) - px, (layout.marks[i]?.y ?? 0) - py) <= 24);
      expect(new Set(grid.near(px, py, 24))).toEqual(new Set(brute));
    }
  });
});

describe("inLens", () => {
  it("shows all, the technology names, or the others", () => {
    expect(rows.filter((r) => inLens(r, "all"))).toHaveLength(rows.length);
    expect(rows.filter((r) => inLens(r, "tech")).length + rows.filter((r) => inLens(r, "non-tech")).length).toBe(rows.length);
  });
});
