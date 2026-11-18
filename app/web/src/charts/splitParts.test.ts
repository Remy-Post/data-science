import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures";
import { eventRows, type EventRow } from "./events";
import { SPLIT, layoutTimeSplit, reportsText, timeDomain, timeParts, timeSplitFinding, yearTicksOf, yearsText } from "./splitParts";

const row = (i: number, year: number, split: EventRow["split"]): EventRow => ({ i, date: `${year}-06-15`, year, ticker: "AAA", move: 3, tech: false, split, session: "after_close" });
// Three reports in 2010 and 2011 (train), two in 2022 (val), one in 2024 and one in 2026 (test).
const small = [row(0, 2010, "train"), row(1, 2010, "train"), row(2, 2011, "train"), row(3, 2022, "val"), row(4, 2022, "val"), row(5, 2024, "test"), row(6, 2026, "test")];

describe("timeParts", () => {
  it("cuts the bar where each part begins, from the data", () => {
    const parts = timeParts(small);
    expect(parts.map((p) => [p.split, p.n, p.from, p.to, p.firstYear, p.lastYear])).toEqual([
      ["train", 3, 2010, 2022, 2010, 2011],
      ["val", 2, 2022, 2024, 2022, 2022],
      ["test", 2, 2024, 2027, 2024, 2026],
    ]);
    expect(parts.reduce((a, p) => a + p.share, 0)).toBeCloseTo(100, 9);
    expect(parts[0]?.share).toBeCloseTo((3 / 7) * 100, 9);
  });

  it("runs training to the first test year when there are no validation years", () => {
    const parts = timeParts([row(0, 2015, "train"), row(1, 2025, "test")]);
    expect(parts.map((p) => [p.split, p.from, p.to])).toEqual([
      ["train", 2015, 2025],
      ["test", 2025, 2026],
    ]);
  });

  it("has no parts for no reports", () => {
    expect(timeParts([])).toEqual([]);
  });

  it("counts the real events payload as the plan splits it: 5,129 / 752 / 1,137 from 2004 to 2026", () => {
    const parts = timeParts(eventRows(FIXTURES.events));
    expect(parts.map((p) => [p.split, p.n, p.firstYear, p.lastYear])).toEqual([
      ["train", 5129, 2004, 2021],
      ["val", 752, 2022, 2023],
      ["test", 1137, 2024, 2026],
    ]);
    expect(timeDomain(eventRows(FIXTURES.events))).toEqual([2004, 2027]);
  });
});

describe("timeSplitFinding", () => {
  const part = (split: "train" | "val" | "test", n: number) => ({ split, n });
  it("says what each part is for, with the counts", () => {
    expect(timeSplitFinding([part("train", 5129), part("val", 752), part("test", 1137)])).toBe("Models learn from 5,129 reports, are compared on 752, and 1,137 are held back for the final test.");
  });
  it("says so when nothing is held back", () => {
    expect(timeSplitFinding([part("train", 100), part("val", 20)])).toBe("Models learn from 100 reports and are compared on 20; none are held back for a final test.");
  });
  it("says so when nothing is set aside for comparison", () => {
    expect(timeSplitFinding([part("train", 100), part("test", 1)])).toBe("Models learn from 100 reports; none are set aside for comparison, and 1 is held back for the final test.");
  });
  it("handles training years only, and no training years", () => {
    expect(timeSplitFinding([part("train", 1)])).toBe("All 1 report are in the training years: none are set aside for comparison or a final test.".replace("1 report are", "1 report is"));
    expect(timeSplitFinding([part("val", 3), part("test", 2)])).toBe("No reports fall in the training years. 5 reports are left for comparison and the final test.");
  });
  it("says there is nothing to split with no reports", () => {
    expect(timeSplitFinding([])).toBe("There are no earnings reports to split.");
  });
});

describe("words", () => {
  it("writes years and counts", () => {
    expect(yearsText({ firstYear: 2004, lastYear: 2021 })).toBe("2004 to 2021");
    expect(yearsText({ firstYear: 2022, lastYear: 2022 })).toBe("2022");
    expect(reportsText(1)).toBe("1 report");
    expect(reportsText(7018)).toBe("7,018 reports");
  });
});

describe("layoutTimeSplit", () => {
  it("puts every edge through one scale from the first year to the end of the last, to the pixel", () => {
    // 2010 to 2027 is 17 years across 340px: 20px a year.
    const layout = layoutTimeSplit(small, 340);
    expect(layout.x(2010)).toBe(0);
    expect(layout.x(2027)).toBe(340);
    const edges = layout.segments.map((s) => [s.part.split, s.x1, s.x2] as const);
    expect(edges.map((e) => e[0])).toEqual(["train", "val", "test"]);
    [0, 240, 240, 280, 280, 340].forEach((px, k) => {
      expect(edges[Math.floor(k / 2)]?.[(k % 2) + 1]).toBeCloseTo(px, 9);
    });
    // The parts tile the bar: each starts where the one before ends.
    expect(layout.segments[1]?.x1).toBe(layout.segments[0]?.x2);
    expect(layout.segments[2]?.x1).toBe(layout.segments[1]?.x2);
    expect(layout.plot).toEqual({ x1: 0, x2: 340, y1: SPLIT.top, y2: SPLIT.top + SPLIT.bar });
    expect(layout.height).toBe(SPLIT.top + SPLIT.bar + SPLIT.tick + SPLIT.below);
  });

  it("ticks every five years inside the axis, labels at the edges anchored inwards", () => {
    expect(yearTicksOf([2004, 2027])).toEqual([2005, 2010, 2015, 2020, 2025]);
    const layout = layoutTimeSplit(small, 340);
    expect(layout.ticks.map((t) => t.year)).toEqual([2010, 2015, 2020, 2025]);
    [0, 100, 200, 300].forEach((px, k) => {
      expect(layout.ticks[k]?.x).toBeCloseTo(px, 9);
    });
    expect(layout.ticks[0]?.anchor).toBe("start");
    expect(layout.ticks[3]?.anchor).toBe("middle");
  });

  it("draws nothing until the container is measured", () => {
    const layout = layoutTimeSplit(small, 0);
    expect(layout.segments.every((s) => s.x1 === 0 && s.x2 === 0)).toBe(true);
  });
});
