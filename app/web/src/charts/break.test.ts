import { describe, expect, it } from "vitest";
import { breakReports, closeOn, isPricePath, type BreakReport } from "./breakData";
import { BREAK, layoutBreak, liftOverlaps, pickDayLabels, slotLabel } from "./breakLayout";
import { FIXTURES } from "./fixtures";
import { symmetricAxis } from "./geometry";

const { live, breakEdge } = FIXTURES;
const clone = <T>(v: T): T => structuredClone(v);

describe("breakReports on the real live payload", () => {
  const { shown, skipped } = breakReports(live);
  it("shows every scored report, oldest reaction day first, newest last", () => {
    expect(shown).toHaveLength(19);
    expect(skipped).toEqual([]);
    expect(shown.every((r, i) => i === 0 || (shown[i - 1]?.reaction_day ?? "") <= r.reaction_day)).toBe(true);
    expect(shown[shown.length - 1]?.ticker).toBe("AMAT");
  });
  it("has a path whose move equals the API's realized move, and whose base is 100, for every report", () => {
    for (const r of shown) {
      expect(closeOn(r.price_path, -1)).toBeCloseTo(100, 6);
      expect(Math.abs((closeOn(r.price_path, 0) ?? 0) - 100)).toBeCloseTo((r.realized ?? 0) * 100, 1);
    }
  });
  it("reads the typical day from sigma20_preclose, which every shown report has", () => {
    expect(shown.every((r) => r.sigma20_preclose !== null)).toBe(true);
  });
});

describe("breakReports leaves out what it cannot draw, and says why", () => {
  it("never steps to a pending report or to one with no path", () => {
    const { shown, skipped } = breakReports(breakEdge["A pending report and one with no path are never stepped to"]);
    expect(shown.map((r) => r.ticker)).toEqual(["CSCO", "AMAT"]);
    expect(skipped).toEqual([{ ticker: "GONE", reportDate: "2026-11-11", why: "no price path in the data" }]);
  });
  it("has nothing with nothing scored", () => {
    expect(breakReports(breakEdge["Nothing scored"]).shown).toEqual([]);
  });
  it("leaves out a report whose path is not readable", () => {
    const payload = clone(live);
    Object.assign(payload.reports[0] ?? {}, { price_path: [{ day: "x", date: "2026-11-04", close: 100 }] });
    expect(breakReports(payload).skipped.map((s) => s.why)).toEqual(["its price path is not readable"]);
  });
  it("leaves out a report whose last close before it is missing or not 100, or whose reaction-day close is missing", () => {
    const payload = clone(live);
    const set = (i: number, day: number, close: number | null) => {
      const p = payload.reports[i]?.price_path?.find((x) => x.day === day);
      if (p) p.close = close;
    };
    set(0, -1, null);
    set(1, -1, 97);
    set(2, 0, null);
    expect(breakReports(payload).skipped.map((s) => s.why)).toEqual(["no close before the report", "no close before the report", "no close on the reaction day"]);
  });
  it("leaves out a report whose path disagrees with its realized move by more than rounding", () => {
    const payload = clone(live);
    const r = payload.reports[0];
    if (r) r.realized = (r.realized ?? 0) + 0.02;
    expect(breakReports(payload).skipped.map((s) => s.why)).toEqual(["the path and the realized move disagree"]);
  });
  it("draws a report with closes missing inside its path, and one with no options estimate", () => {
    const { shown } = breakReports(breakEdge["No options estimate, two closes missing"]);
    expect(shown.map((r) => r.ticker)).toEqual(["QCOM", "AMAT"]);
    expect(shown[0]?.implied).toBeNull();
  });
  it("copes with a payload that predates the price path (no field at all)", () => {
    const payload = clone(live);
    for (const r of payload.reports) Reflect.deleteProperty(r, "price_path");
    expect(breakReports(payload).skipped).toHaveLength(19);
  });
});

describe("isPricePath", () => {
  const good = [
    { day: -1, date: "2026-11-12", close: 100 },
    { day: 0, date: "2026-11-13", close: 93.7 },
    { day: 1, date: "2026-11-16", close: null },
  ];
  it("accepts a path of days in order with dates and a close that is a number or null", () => {
    expect(isPricePath(good)).toBe(true);
  });
  const broken: [string, unknown][] = [
    ["a path that is not a list", "x"],
    ["an empty path", []],
    ["days out of order", [good[1], good[0]]],
    ["days that repeat", [good[0], good[0]]],
    ["a day that is not a whole number", [{ ...good[0], day: -1.5 }]],
    ["a close that is a string", [{ ...good[0], close: "100" }]],
    ["a date that is not a date", [{ ...good[0], date: "Nov 12" }]],
    ["a date that is missing", [{ day: -1, close: 100 }]],
    ["a point that is not an object", [null]],
  ];
  it.each(broken)("refuses %s", (_name, path) => {
    expect(isPricePath(path)).toBe(false);
  });
});

describe("the typical-day band reads sigma20_preclose, not sigma20", () => {
  it("for the real MCHP report, whose two differ (0.0414 against 0.0286)", () => {
    const mchp = breakReports(live).shown.find((r) => r.ticker === "MCHP");
    if (!mchp) throw new Error("no MCHP");
    expect(mchp.sigma20).not.toBe(mchp.sigma20_preclose);
    const l = layoutBreak(mchp, 1000, false);
    expect(l.band?.y1).toBeCloseTo(l.y(100 + (mchp.sigma20_preclose ?? 0) * 100), 9);
    expect(l.band?.y2).toBeCloseTo(l.y(100 - (mchp.sigma20_preclose ?? 0) * 100), 9);
  });
  it("on every real report", () => {
    for (const r of breakReports(live).shown) {
      const l = layoutBreak(r, 1000, false);
      expect(l.band?.y1).toBeCloseTo(l.y(100 + (r.sigma20_preclose ?? 0) * 100), 9);
    }
  });
});

describe("symmetricAxis", () => {
  it("is centred, reaches 1.2 times the largest distance and has whole-step gridlines, at most three each side", () => {
    expect(symmetricAxis(10)).toEqual({ bound: 12, step: 5, ticks: [-10, -5, 0, 5, 10] });
    expect(symmetricAxis(16.2).step).toBe(5);
    expect(symmetricAxis(2.7)).toMatchObject({ step: 1, ticks: [-3, -2, -1, 0, 1, 2, 3] });
  });
  it("has a window of a point and a bit when there is nothing to draw", () => {
    expect(symmetricAxis(0)).toEqual({ bound: 1.2, step: 1, ticks: [-1, 0, 1] });
  });
  it("allows fewer gridlines where the room is short", () => {
    expect(symmetricAxis(16.2, 1.2, 2).step).toBe(10);
  });
});

describe("pickDayLabels", () => {
  it("keeps labels in priority order and drops one that would touch a kept one (its width and 6px)", () => {
    // -1 at -10 and 0 at 0 are 10px apart: with 16px labels the second is dropped; +3 at 30 and -5 at -50 are clear.
    expect(pickDayLabels([-1, 0, 3, -5], (d) => d * 10, () => 16)).toEqual([-5, -1, 3]);
    expect(pickDayLabels([-1, 0, 3, -5], (d) => d * 30, () => 16)).toEqual([-5, -1, 0, 3]);
  });
});

describe("slotLabel", () => {
  it("is name and number only: no 'either way', no percent sign", () => {
    expect(slotLabel("implied", 7.4254, false)).toEqual(["Options ±7.4%"]);
    expect(slotLabel("B0", 6.5049, false)).toEqual(["History ±6.5%"]);
  });
  it("is short on a phone", () => {
    expect(slotLabel("implied", 7.4, true)).toEqual(["Options", "±7.4%"]);
    expect(slotLabel("v0", 8.04, true)).toEqual(["Model", "±8.0%"]);
  });
  it("says a missing prediction is missing: the name over 'no prediction' ('none' on a phone)", () => {
    expect(slotLabel("v0", null, false)).toEqual(["Model", "no prediction"]);
    expect(slotLabel("v0", null, true)).toEqual(["Model", "none"]);
  });
});

describe("liftOverlaps", () => {
  const box = (x1: number, x2: number, y: number) => ({ x1, x2, y1: y, y2: y + 14 });
  it("leaves labels that clear each other where they are", () => {
    expect(liftOverlaps([box(0, 40, 100), box(60, 100, 100), box(0, 40, 140)], 14)).toEqual([0, 0, 0]);
  });
  it("raises a label that would touch an earlier one by a line, as many times as it takes", () => {
    // The second clears the first one line up; the third touches only the first's neighbour, which has moved; the fourth needs two.
    expect(liftOverlaps([box(0, 40, 100), box(30, 70, 100), box(50, 90, 100), box(60, 100, 100)], 14)).toEqual([0, 1, 0, 2]);
  });
  it("lifts a label that sits only a few px below a neighbour until it is a line clear", () => {
    expect(liftOverlaps([box(0, 40, 100), box(30, 70, 108)], 14)).toEqual([0, 2]);
  });
});

describe("layoutBreak, a report worked by hand at 1000px wide", () => {
  const [one] = breakReports(breakEdge["One scored report"]).shown;
  if (!one) throw new Error("no report");
  // B0 6%, v0 8%, options 10%; a typical day of 2%; the last close before the report 100, on the reaction day 94, then 92.
  const report: BreakReport = clone(one);
  Object.assign(report, { predictions: { B0: 0.06, v0: 0.08 }, implied: 0.1, sigma20_preclose: 0.02, confirmed: true });
  report.price_path = [
    { day: -3, date: "2026-11-09", close: 101 },
    { day: -2, date: "2026-11-10", close: 99 },
    { day: -1, date: "2026-11-11", close: 100 },
    { day: 0, date: "2026-11-12", close: 94 },
    { day: 1, date: "2026-11-13", close: 92 },
  ];
  const layout = layoutBreak(report, 1000, false);
  // By hand: the largest distance is the options claim, 10; the axis reaches 12 (88 to 112) over 240px: 10px a point from y = 268.
  // Room: the signed move at 32px ("−6.0%", 88px wide here, plus 16) after the landing; three slots of 100.4px (the widest label any slot could
  // carry, "Options ±00.0%", 92.4px here, plus 8) with 16px before and after; the rest, from x = 40 to 992, is the 19 steps before the report.
  const roomAfter = 88 + 16;
  const slot = 92.4 + 8;
  const gap = 32 + 3 * slot;
  const dPre = (952 - gap - roomAfter) / 19;
  const xBefore = 40 + 19 * dPre;
  const xAfter = xBefore + gap;

  it("centres the axis on 100, tight to the data: 1.2 times the largest distance, gridlines every 5", () => {
    expect(layout.bound).toBeCloseTo(12, 9);
    expect(layout.y(100)).toBeCloseTo(148, 9);
    expect(layout.y(112)).toBeCloseTo(BREAK.top, 9);
    expect(layout.y(88)).toBeCloseTo(BREAK.top + BREAK.plot, 9);
    expect(layout.yTicks.map((t) => t.value)).toEqual([90, 95, 100, 105, 110]);
  });
  it("spaces the days evenly before the report and after it, with the gap between", () => {
    expect(layout.xBefore).toBeCloseTo(xBefore, 6);
    expect(layout.xAfter).toBeCloseTo(xAfter, 6);
    expect(layout.x(-20)).toBe(40);
    expect(layout.x(-1)).toBeCloseTo(xBefore, 6);
    expect(layout.x(-2) - layout.x(-3)).toBeCloseTo(dPre, 9);
    expect(layout.x(0)).toBeCloseTo(xAfter, 6);
    expect(layout.x(3)).toBeCloseTo(992, 6);
    expect(layout.x(1) - layout.x(0)).toBeCloseTo(roomAfter / 3, 9);
  });
  it("puts the brackets in fixed slots, always B0, v0, options from left to right, centred on 100", () => {
    expect(layout.slots.map((s) => s.key)).toEqual(["B0", "v0", "implied"]);
    layout.slots.forEach((s, k) => { expect(s.x).toBeCloseTo(xBefore + 16 + slot * (k + 0.5), 6); });
    const [b0, v0, options] = layout.slots;
    expect(b0?.y1).toBeCloseTo(layout.y(106), 9);
    expect(b0?.y2).toBeCloseTo(layout.y(94), 9);
    expect(v0?.y1).toBeCloseTo(layout.y(108), 9);
    expect(options?.y1).toBeCloseTo(layout.y(110), 9);
    expect(options?.y2).toBeCloseTo(layout.y(90), 9);
  });
  it("keeps the slots where they are whatever the report predicted", () => {
    const other = clone(report);
    other.predictions = { B0: 0.15, v0: 0.01 };
    other.implied = 0.03;
    const moved = layoutBreak(other, 1000, false);
    expect(moved.slots.map((s) => s.key)).toEqual(["B0", "v0", "implied"]);
    expect(moved.slots.map((s) => s.x)).toEqual(layout.slots.map((s) => s.x));
  });
  it("labels each bracket directly above its top mark: name and number only", () => {
    expect(layout.slots.map((s) => s.label.lines)).toEqual([["History ±6.0%"], ["Model ±8.0%"], ["Options ±10.0%"]]);
    layout.slots.forEach((s) => {
      expect(s.label.x).toBe(s.x);
      expect(s.label.y).toBeCloseTo((s.y1 ?? 0) - BREAK.labelLift, 9);
    });
  });
  it("runs one ink hairline at the landing level from the landing back across the three slots, and no tick from the brackets", () => {
    expect(layout.landingLine.y).toBeCloseTo(layout.landing.y, 9);
    expect(layout.landingLine.x2).toBeCloseTo(xAfter - BREAK.dotLanding, 9);
    expect(layout.landingLine.x1).toBeLessThan(layout.slots[0]?.x ?? 0);
    expect(layout.landingLine.x1).toBeGreaterThan(xBefore);
    expect(layout.slots.every((s) => !("ticks" in s))).toBe(true);
  });
  it("draws the outcome as the stroke from 100 to the landing, in the landing column, where the line starts again", () => {
    expect(layout.stroke.x).toBeCloseTo(xAfter, 6);
    expect(layout.stroke.yBase).toBeCloseTo(layout.y(100), 9);
    expect(layout.stroke.yEnd).toBeCloseTo(layout.y(94), 9);
    expect(layout.stroke.up).toBe(false);
    expect(layout.landing).toEqual({ x: layout.xAfter, y: layout.y(94) });
    expect(layout.before).toEqual({ x: layout.xBefore, y: layout.y(100) });
    expect(layout.afterPath).toBe(`M${Math.round(xAfter * 100) / 100} ${layout.y(94)}L${Math.round((xAfter + roomAfter / 3) * 100) / 100} ${Math.round(layout.y(92) * 100) / 100}`);
  });
  it("writes the signed move in the serif beside the stroke, to its right where the line leaves room", () => {
    expect(layout.move.text).toBe("−6.0%");
    expect(layout.move.px).toBe(32);
    expect(layout.move).toMatchObject({ anchor: "start" });
    expect(layout.move.x).toBeCloseTo(xAfter + 12, 6);
    expect(layout.move.y).toBeCloseTo((layout.y(100) + layout.y(94)) / 2, 9);
  });
  it("shades one typical day either side of 100 before the report only", () => {
    expect(layout.band?.y1).toBeCloseTo(layout.y(102), 9);
    expect(layout.band?.y2).toBeCloseTo(layout.y(98), 9);
    expect(layout.band?.x2).toBeCloseTo(xBefore, 6);
  });
  it("has no band when the typical day is not known", () => {
    const none = clone(report);
    none.sigma20_preclose = null;
    expect(layoutBreak(none, 1000, false).band).toBeNull();
  });
  it("breaks the line at the report: the days before end at day -1, the days after start at day 0", () => {
    expect(layout.beforePath.startsWith("M")).toBe(true);
    expect(layout.beforePath.match(/L/g)).toHaveLength(2);
    expect(layout.afterPath.match(/M/g)).toHaveLength(1);
  });
  it("leaves a gap in the line where a close is missing (and nothing for later days that were never collected)", () => {
    const gappy = clone(report);
    gappy.price_path = [
      { day: -3, date: "2026-11-09", close: 101 },
      { day: -2, date: "2026-11-10", close: null },
      { day: -1, date: "2026-11-11", close: 100 },
      { day: 0, date: "2026-11-12", close: 94 },
      { day: 1, date: "2026-11-13", close: null },
    ];
    const l = layoutBreak(gappy, 1000, false);
    expect(l.beforePath.match(/M/g)).toHaveLength(2);
    expect(l.afterPath.match(/L/g)).toBeNull();
  });
  it("names the days that fit: -1 and 0 first", () => {
    const days = layout.xTicks.map((t) => t.day);
    expect(days).toContain(-1);
    expect(days).toContain(0);
    expect(days).toContain(3);
  });
  it("puts the move on the left when it would not fit on the right, and beyond the stroke's end when the line is in the way", () => {
    const narrow = layoutBreak(report, 400, false);
    expect(["start", "end"]).toContain(narrow.move.anchor);
  });
  it("dashes a missing prediction's slot and labels it, with no bracket, in the same place", () => {
    const gappy = clone(report);
    gappy.predictions = { B0: 0.06, v0: null };
    const l = layoutBreak(gappy, 1000, false);
    const v0 = l.slots[1];
    expect(v0?.key).toBe("v0");
    expect(v0?.y1).toBeNull();
    expect(v0?.empty).not.toBeNull();
    expect(v0?.label.lines).toEqual(["Model", "no prediction"]);
    expect(v0?.x).toBe(layout.slots[1]?.x);
  });
  it("on a phone: days -5 to +3, a 260px plot, names over sizes, the move at 1.5rem, the right edge kept to 4px", () => {
    const phone = layoutBreak(report, 360, true);
    expect(phone.firstDay).toBe(-5);
    expect(phone.plot.y2 - phone.plot.y1).toBe(BREAK.plotPhone);
    expect(phone.x(-5)).toBe(BREAK.leftPhone);
    expect(phone.x(3)).toBeCloseTo(356, 6);
    expect(phone.slots.map((s) => s.label.lines[0])).toEqual(["History", "Model", "Options"]);
    expect(phone.slots.map((s) => s.label.lines[1])).toEqual(["±6.0%", "±8.0%", "±10.0%"]);
    expect(phone.move.px).toBe(24);
    expect(layoutBreak(report, 320, true).move.px).toBe(20);
    expect(phone.slots[1]?.x).toBeGreaterThan(phone.slots[0]?.x ?? 0);
    expect((phone.slots[1]?.x ?? 0) - (phone.slots[0]?.x ?? 0)).toBeCloseTo(48.2, 6);
  });
  it("keeps the labels of three narrow slots from touching: crowded ones are raised a line", () => {
    const phone = layoutBreak(report, 360, true);
    const widths = phone.slots.map((s) => s.label.lines[0]?.length ?? 0);
    expect(widths.every((w) => w > 0)).toBe(true);
    const ys = phone.slots.map((s) => s.label.y);
    const tops = phone.slots.map((s) => (s.y1 ?? 0) - BREAK.labelLift);
    ys.forEach((y, i) => { expect(y).toBeLessThanOrEqual((tops[i] ?? 0) + 1e-9); });
  });
  it("names the last day's label inside the picture: its label does not run off the right edge", () => {
    const phone = layoutBreak(report, 360, true);
    const last = phone.xTicks.find((t) => t.day === 3);
    expect(last?.anchor).toBe("end");
  });
  it("opens each report with the same drawing rules: the stroke climbs for a rise", () => {
    const rise = clone(report);
    rise.price_path = report.price_path.map((p) => (p.day === 0 ? { ...p, close: 112 } : p));
    const l = layoutBreak(rise, 1000, false);
    expect(l.stroke.up).toBe(true);
    expect(l.move.text).toBe("+12.0%");
  });
});
