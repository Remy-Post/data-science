import { describe, expect, it } from "vitest";
import { breakReports, closeOn, isBreakReport } from "./breakData";
import { BREAK, laneLabel, layoutBreak, pickDayLabels } from "./breakLayout";
import { FIXTURES } from "./fixtures";

const { breakLive, breakEdge } = FIXTURES;
const clone = <T>(v: T): T => structuredClone(v);

describe("breakReports", () => {
  const { shown, skipped } = breakReports(breakLive);
  it("shows every scored report of the provisional payload, oldest reaction day first", () => {
    expect(shown).toHaveLength(19);
    expect(skipped).toEqual([]);
    expect(shown.every((r, i) => i === 0 || (shown[i - 1]?.reaction_day ?? "") <= r.reaction_day)).toBe(true);
    expect(shown[shown.length - 1]?.ticker).toBe("AMAT");
  });
  it("has a path whose move equals the API's realized move, for every report of the payload", () => {
    for (const r of shown) {
      const before = closeOn(r, -1);
      const after = closeOn(r, 0);
      expect(before).toBeCloseTo(100, 6);
      expect(Math.abs((after ?? 0) - 100)).toBeCloseTo((r.realized ?? 0) * 100, 1);
    }
  });
  it("never steps to a report that is not scored", () => {
    expect(breakReports(breakEdge["A pending report is never stepped to"]).shown.map((r) => r.ticker)).toEqual(["CSCO", "AMAT"]);
    expect(breakReports(breakEdge["Nothing scored"]).shown).toEqual([]);
  });
  it("leaves out a scored report with no path, and says why", () => {
    const payload = clone(breakLive);
    delete payload.reports[0]?.price_path;
    const result = breakReports(payload);
    expect(result.shown).toHaveLength(18);
    expect(result.skipped).toEqual([{ ticker: payload.reports[0]?.ticker, reportDate: payload.reports[0]?.report_date, why: "no price path in the data" }]);
  });
  it("leaves out a report whose last close before it is missing, not 100, or whose reaction-day close is missing", () => {
    const payload = clone(breakLive);
    const set = (i: number, offset: number, close: number | null) => {
      const p = payload.reports[i]?.price_path?.find((x) => x.offset === offset);
      if (p) p.close = close;
    };
    set(0, -1, null);
    set(1, -1, 97);
    set(2, 0, null);
    const why = breakReports(payload).skipped.map((s) => s.why);
    expect(why).toEqual(["no close before the report", "no close before the report", "no close on the reaction day"]);
  });
  it("leaves out a report whose path disagrees with its realized move by more than rounding", () => {
    const payload = clone(breakLive);
    const r = payload.reports[0];
    if (r) r.realized = (r.realized ?? 0) + 0.02;
    expect(breakReports(payload).skipped.map((s) => s.why)).toEqual(["the path and the realized move disagree"]);
  });
  it("copes with the gaps edge case: missing closes before the report do not hide the report", () => {
    expect(breakReports(breakEdge["No options estimate, no model, missing closes"]).shown).toHaveLength(2);
  });
});

describe("isBreakReport", () => {
  const good = breakLive.reports[0];
  it("accepts a well-formed path", () => {
    expect(good && isBreakReport(good)).toBe(true);
  });
  const broken: [string, (r: NonNullable<typeof good>) => void][] = [
    ["a path that is not a list", (r) => Object.assign(r, { price_path: "x" })],
    ["an empty path", (r) => Object.assign(r, { price_path: [] })],
    ["days out of order", (r) => Object.assign(r, { price_path: [{ offset: 0, date: null, close: 1 }, { offset: -1, date: null, close: 1 }] })],
    ["a close that is a string", (r) => Object.assign(r, { price_path: [{ offset: -1, date: null, close: "1" }] })],
    ["a day that is not a date", (r) => Object.assign(r, { price_path: [{ offset: -1, date: "Nov 4", close: 1 }] })],
    ["a typical day that is a string", (r) => Object.assign(r, { sigma20: "x" })],
    ["results on a day that is not a date", (r) => Object.assign(r, { results_day: "yesterday" })],
    ["results in a part of the day that does not exist", (r) => Object.assign(r, { results_session: "lunch" })],
  ];
  it.each(broken)("refuses %s", (_name, edit) => {
    const r = clone(good);
    if (!r) throw new Error("no report");
    edit(r);
    expect(isBreakReport(r)).toBe(false);
  });
});

describe("pickDayLabels", () => {
  it("keeps labels in priority order and drops one that would touch a kept one (its width and 6px)", () => {
    const x = (o: number) => o * 10;
    // -1 at -10 and 0 at 0 are 10px apart: with 16px labels the second is dropped; +3 at 30 and -5 at -50 are clear.
    expect(pickDayLabels([-1, 0, 3, -5], x, () => 16)).toEqual([-5, -1, 3]);
    expect(pickDayLabels([-1, 0, 3, -5], (o) => o * 30, () => 16)).toEqual([-5, -1, 0, 3]);
  });
});

describe("laneLabel", () => {
  it("is one line wide and two lines on a phone", () => {
    expect(laneLabel("implied", 8.9254, false)).toEqual(["Options, 8.9% either way"]);
    expect(laneLabel("implied", 8.9254, true)).toEqual(["Options", "8.9% either way"]);
  });
  it("says a missing prediction is missing", () => {
    expect(laneLabel("v0", null, false)).toEqual(["v0, no prediction"]);
    expect(laneLabel("implied", null, true)).toEqual(["Options", "no estimate"]);
  });
});

describe("layoutBreak, a report worked by hand at 1000px wide", () => {
  const [one] = breakReports(breakEdge["One scored report"]).shown;
  if (!one) throw new Error("no report");
  const report = clone(one);
  // B0 6%, v0 8%, options 10%; one typical day 2%; the last close before the report 100, on the reaction day 94.
  Object.assign(report, { predictions: { B0: 0.06, v0: 0.08 }, implied: 0.1, sigma20: 0.02, confirmed: true });
  report.price_path = [
    { offset: -3, date: null, close: 101 },
    { offset: -2, date: null, close: 99 },
    { offset: -1, date: null, close: 100 },
    { offset: 0, date: null, close: 94 },
    { offset: 1, date: null, close: 95 },
  ];
  const layout = layoutBreak(report, 1000, false);
  it("centres the axis on 100 with the next whole bound above the largest of the data and the claims", () => {
    // The largest is the options claim, 10 points; with 8% room it is 10.8, and whole steps of 5 (three a side) end at 15.
    expect(layout.bound).toBe(15);
    expect(layout.y(100)).toBe(BREAK.top + BREAK.plot / 2);
    expect(layout.y(115)).toBe(BREAK.top);
    expect(layout.y(85)).toBe(BREAK.top + BREAK.plot);
    expect(layout.yTicks.map((t) => t.value)).toEqual([85, 90, 95, 100, 105, 110, 115]);
  });
  it("puts the brackets in the break, centred on 100, the tallest at the left, a quarter of the break apart", () => {
    const [first, second, third] = layout.lanes;
    expect([first?.key, second?.key, third?.key]).toEqual(["implied", "v0", "B0"]);
    const gap = layout.xAfter - layout.xBefore;
    expect(first?.x).toBeCloseTo(layout.xBefore + gap / 4, 9);
    expect(second?.x).toBeCloseTo(layout.xBefore + gap / 2, 9);
    expect(third?.x).toBeCloseTo(layout.xBefore + (3 * gap) / 4, 9);
    // 12px a point: options reaches 110 and 90, B0 106 and 94.
    expect(first?.y1).toBeCloseTo(layout.y(110), 9);
    expect(first?.y2).toBeCloseTo(layout.y(90), 9);
    expect(third?.y1).toBeCloseTo(layout.y(106), 9);
    expect(third?.y2).toBeCloseTo(layout.y(94), 9);
    expect(layout.y(90) - layout.y(110)).toBeCloseTo(240, 9);
  });
  it("draws the realized move as the bar from 100 to the first close after, where the line resumes", () => {
    expect(layout.realized.x).toBe(layout.xAfter);
    expect(layout.realized.yBase).toBeCloseTo(layout.y(100), 9);
    expect(layout.realized.yEnd).toBeCloseTo(layout.y(94), 9);
    expect(layout.realized.move).toBeCloseTo(-6, 9);
    expect(layout.realized.up).toBe(false);
    expect(layout.afterPath).toMatch(new RegExp(`^M${Math.round(layout.xAfter * 100) / 100} `));
  });
  it("breaks the line: the days before the report end at the last close, those after start at the reaction day", () => {
    expect(layout.before?.x).toBeCloseTo(layout.xBefore, 9);
    expect(layout.before?.y).toBeCloseTo(layout.y(100), 9);
    expect(layout.after?.x).toBeCloseTo(layout.xAfter, 9);
    expect(layout.x(-1)).toBeCloseTo(layout.xBefore, 9);
    expect(layout.x(0)).toBeCloseTo(layout.xAfter, 9);
  });
  it("spaces the trading days evenly on each side", () => {
    expect(layout.x(-1) - layout.x(-2)).toBeCloseTo(layout.x(-2) - layout.x(-3), 9);
    expect(layout.x(1) - layout.x(0)).toBeCloseTo(layout.x(-1) - layout.x(-2), 9);
    expect(layout.x(-20)).toBe(BREAK.left);
  });
  it("shades one typical day either side of 100 before the report", () => {
    expect(layout.band?.y1).toBeCloseTo(layout.y(102), 9);
    expect(layout.band?.y2).toBeCloseTo(layout.y(98), 9);
    expect(layout.band?.x2).toBeCloseTo(layout.xBefore, 9);
  });
  it("labels the sources in the right margin, spread at least 16px apart, wholly inside the width", () => {
    const ys = layout.lanes.map((l) => l.label.y).sort((a, b) => a - b);
    ys.forEach((y, i) => {
      if (i > 0) expect(y - (ys[i - 1] ?? 0)).toBeGreaterThanOrEqual(16 - 1e-9);
    });
    for (const l of layout.lanes) expect(l.label.x).toBeGreaterThan(layout.plot.x2);
    expect(layout.lanes[0]?.label.lines).toEqual(["Options, 10.0% either way"]);
  });
  it("draws a hairline from each bracket's top to its label, none crossing another bracket (tallest leftmost)", () => {
    for (const l of layout.lanes) {
      expect(l.leader?.x1).toBeCloseTo(l.x + 6, 9);
      expect(l.leader?.y1).toBeCloseTo(l.y1 ?? 0, 9);
    }
    // A leader starts at its bracket's top, which is above every bracket to its right, so it runs over none of them.
    const tops = layout.lanes.map((l) => l.y1 ?? Infinity);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
  });
  it("writes the realized value beside the bar on a wide screen, and names it in the margin on a phone", () => {
    expect(layout.realized.label.inMargin).toBe(false);
    expect(layout.realized.label.lines).toEqual(["−6.0%"]);
    const phone = layoutBreak(report, 360, true);
    expect(phone.realized.label.inMargin).toBe(true);
    expect(phone.realized.label.lines).toEqual(["Realized", "−6.0%"]);
    expect(phone.realized.leader).not.toBeNull();
  });
  it("shows 10 days before the report on a phone, 20 wide, with the days labelled that fit", () => {
    expect(layout.firstDay).toBe(-20);
    const phone = layoutBreak(report, 360, true);
    expect(phone.firstDay).toBe(-10);
    expect(phone.plot.y2 - phone.plot.y1).toBe(BREAK.plotPhone);
    expect(phone.xTicks.map((t) => t.offset)).toContain(-1);
    expect(phone.xTicks.map((t) => t.offset)).toContain(0);
  });
  it("makes room for three brackets even on the narrowest phone", () => {
    const narrow = layoutBreak(report, 280, true);
    const xs = narrow.lanes.map((l) => l.x);
    // A quarter of the break (78px on a phone): 19.5px between brackets, room for marks 10.6px across.
    expect((xs[1] ?? 0) - (xs[0] ?? 0)).toBeGreaterThanOrEqual(19);
    expect((xs[2] ?? 0) - (xs[1] ?? 0)).toBeGreaterThanOrEqual(19);
    expect(narrow.xAfter).toBeGreaterThan(narrow.xBefore);
  });
  it("has no bracket, and a label that says so, for a source that made no prediction (last, in the margin)", () => {
    const gappy = clone(report);
    gappy.predictions = { B0: 0.06, v0: null };
    const l = layoutBreak(gappy, 1000, false);
    const v0 = l.lanes.find((x) => x.key === "v0");
    expect(v0?.y1).toBeNull();
    expect(v0?.leader).toBeNull();
    expect(v0?.label.lines).toEqual(["v0, no prediction"]);
    expect(l.lanes[l.lanes.length - 1]?.key).toBe("v0");
  });
});
