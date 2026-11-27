import { describe, expect, it } from "vitest";
import { formatDay } from "../lib/format";
import { FIXTURES } from "./fixtures";
import { LEDGER, daysLater, layoutLedger, ledgerHit, ledgerRows, resultsLate, resultsMoment } from "./ledger";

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
    expect(row.dayLabel).toEqual({ text: "Fri,\u00A0Nov\u00A06", y: LEDGER.top + LEDGER.dayRow - 8, top: LEDGER.top });
    expect(row.top).toBe(40 + 28);
    expect(row.cy).toBe(68 + 18);
  });
  it("puts each claim in its own lane: B0 8px above the centre line, v0 on it, options 8px below", () => {
    expect(row.claims.map((c) => c.key)).toEqual(["B0", "v0", "implied"]);
    expect(row.claims.map((c) => c.y)).toEqual([86 - 8, 86, 86 + 8]);
    expect(row.claims[0]!.x).toBeCloseTo(x(5), 8);
    expect(row.claims[1]!.x).toBeCloseTo(x(6), 8);
    expect(row.claims[2]!.x).toBeCloseTo(x(7), 8);
  });
  it("draws the hairline from the smallest to the largest value present", () => {
    expect(row.range!.x1).toBeCloseTo(x(5), 8);
    expect(row.range!.x2).toBeCloseTo(x(7), 8);
    expect(row.range!.y).toBe(86);
  });
  it("draws the realized bar over the three lanes, and its value in bold at the right edge", () => {
    expect(row.bar!.x).toBeCloseTo(x(6.5), 8);
    expect([row.bar!.y1, row.bar!.y2, row.bar!.confirmed]).toEqual([86 - 12, 86 + 12, true]);
    expect(row.value).toEqual({ text: "6.5", x: 300, y: 86 });
  });
  it("is as tall as its rows, its day label and its margins, with one axis (the top) for six rows or fewer", () => {
    expect(l.bottomAxis).toBe(false);
    expect(l.height).toBe(LEDGER.top + LEDGER.dayRow + LEDGER.row + LEDGER.bottomPlain);
    expect(l.plot.top).toBe(LEDGER.axisY);
  });
  it("keeps the gridlines out of the day label row: a group starts below it", () => {
    expect(l.groups).toEqual([{ day: "2026-11-06", labelTop: 40, top: 68, bottom: 104 }]);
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
    expect(l.bottomAxis).toBe(true);
    expect(l.height).toBe(LEDGER.top + labelled.length * LEDGER.dayRow + FIXTURES.live.reports.length * LEDGER.row + LEDGER.bottomWithAxis);
    expect(l.groups).toHaveLength(labelled.length);
    for (const g of l.groups) expect(g.top - g.labelTop).toBe(LEDGER.dayRow);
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

describe("ledgerHit (a pick needs the pointer within 24px of a mark)", () => {
  const l = layout(FIXTURES.liveEdge["One report"].reports);
  const row = l.rows[0]!;
  it("picks the row from a point on a mark and within 24px of one", () => {
    expect(ledgerHit(l, row.claims[1]!.x, row.claims[1]!.y)).toBe(0);
    expect(ledgerHit(l, row.claims[1]!.x + 20, row.claims[1]!.y)).toBe(0);
  });
  it("picks nothing farther than 24px from every mark, or on a day label", () => {
    expect(ledgerHit(l, row.claims[2]!.x + 40, row.cy)).toBeNull();
    expect(ledgerHit(l, l.plot.left + 1, row.cy)).toBeNull();
    expect(ledgerHit(l, 150, 50)).toBeNull();
  });
  it("picks the row from its own ticker text, and nothing from its value or the room beside it", () => {
    expect(ledgerHit(l, 10, row.cy)).toBe(0);
    expect(ledgerHit(l, 10, row.cy + 14)).toBeNull();
    expect(ledgerHit(l, 290, row.cy)).toBeNull();
  });
});

describe("resultsMoment: the day and part of day the results came, in New York time", () => {
  it("reads Cisco's filing (21:06 UTC on Nov 12) as Thu Nov 12, after close", () => {
    expect(resultsMoment("2026-11-12T21:06:24Z")).toEqual({ day: "2026-11-12", part: "after close" });
  });
  it("puts the edges where the market does: before 09:30, from 16:00", () => {
    expect(resultsMoment("2026-11-12T14:29:00Z")?.part).toBe("before open"); // 09:29 EST
    expect(resultsMoment("2026-11-12T14:30:00Z")?.part).toBe("during trading hours"); // 09:30 EST
    expect(resultsMoment("2026-11-12T20:59:00Z")?.part).toBe("during trading hours"); // 15:59 EST
    expect(resultsMoment("2026-11-12T21:00:00Z")?.part).toBe("after close"); // 16:00 EST
  });
  it("takes the New York day, not the UTC day", () => {
    expect(resultsMoment("2026-11-13T02:30:00Z")).toEqual({ day: "2026-11-12", part: "after close" }); // 21:30 on Nov 12
    expect(resultsMoment("2026-11-12T03:00:00Z")).toEqual({ day: "2026-11-11", part: "after close" }); // 22:00 on Nov 11
  });
  it("follows daylight saving time", () => {
    expect(resultsMoment("2026-07-01T13:29:00Z")?.part).toBe("before open"); // 09:29 EDT
    expect(resultsMoment("2026-07-01T20:00:00Z")?.part).toBe("after close"); // 16:00 EDT
  });
  it("is null without a usable time", () => {
    expect(resultsMoment(null)).toBeNull();
    expect(resultsMoment("")).toBeNull();
    expect(resultsMoment("soon")).toBeNull();
  });
});

describe("daysLater counts trading days, not calendar days", () => {
  const sessions = FIXTURES.meta.live_window.session_dates;
  it("is null for the same day", () => {
    expect(daysLater("2026-11-12", "2026-11-12", sessions)).toBeNull();
  });
  it("says a day later for the next calendar day", () => {
    expect(daysLater("2026-11-11", "2026-11-12", sessions)).toBe("a day later");
  });
  it("says a trading day later across a weekend (Friday to Monday is one, not three days)", () => {
    expect(daysLater("2026-11-13", "2026-11-16", sessions)).toBe("a trading day later");
  });
  it("says a trading day later across Thanksgiving (Wed Nov 25 to Fri Nov 27 is one, not two days)", () => {
    expect(daysLater("2026-11-25", "2026-11-27", sessions)).toBe("a trading day later");
  });
  it("counts several, and earlier ones", () => {
    expect(daysLater("2026-11-12", "2026-11-17", sessions)).toBe("3 trading days later");
    expect(daysLater("2026-11-13", "2026-11-11", sessions)).toBe("2 trading days earlier");
    expect(daysLater("2026-11-13", "2026-11-12", sessions)).toBe("a day earlier");
  });
  it("falls back to plain words when a day is outside the session list", () => {
    expect(daysLater("2026-11-12", "2026-11-13", [])).toBe("later than scheduled");
    expect(daysLater("2026-11-13", "2026-11-12", [])).toBe("earlier than scheduled");
    expect(daysLater("2026-11-12", "2026-12-30", sessions)).toBe("later than scheduled");
  });
});

describe("resultsLate: the plain-word note for results that came on another day", () => {
  const sessions = FIXTURES.meta.live_window.session_dates;
  const find = (t: string) => FIXTURES.live.reports.find((r) => r.ticker === t)!;
  it("explains Cisco in words a reader outside finance knows", () => {
    const late = resultsLate(find("CSCO"), sessions)!;
    expect(late.note).toBe("Scheduled to report after close on Wed,\u00A0Nov\u00A011; the results came a day later, so the move is measured on Fri,\u00A0Nov\u00A013.");
    expect(late.flag).toBe("results a day later");
    // The "when" line shows the day the results actually came.
    expect(late.when).toBe("Thu,\u00A0Nov\u00A012, after close");
    for (const text of [late.note, late.flag]) expect(text).not.toMatch(/8-K|filed|calendar/i);
  });
  it("is null when the results came as scheduled (Applied Materials, after close on the day) or no filing is on file (Nebius)", () => {
    expect(resultsLate(find("AMAT"), sessions)).toBeNull();
    expect(resultsLate(find("NBIS"), sessions)).toBeNull();
  });
  it("says so when the results came the same day but in another part of it", () => {
    const report = { ...find("AMAT"), report_date: "2026-11-12", session: "pre_market" as const, reaction_day: "2026-11-13", reaction_day_expected: "2026-11-12", reaction_day_filed: "2026-11-13", filing_accepted_utc: "2026-11-12T21:00:00Z" };
    const late = resultsLate(report, sessions)!;
    expect(late.note).toBe("Scheduled to report before open on Thu,\u00A0Nov\u00A012; the results came after close the same day, so the move is measured on Fri,\u00A0Nov\u00A013.");
    expect(late.flag).toBe("results after close");
    expect(late.when).toBe("Thu,\u00A0Nov\u00A012, after close");
  });
  it("counts trading days when the delay crosses a weekend", () => {
    const report = { ...find("CSCO"), report_date: "2026-11-13", session: "after_close" as const, reaction_day_expected: "2026-11-16", reaction_day_filed: "2026-11-17", reaction_day: "2026-11-17", filing_accepted_utc: "2026-11-16T21:30:00Z" };
    const late = resultsLate(report, sessions)!;
    expect(late.flag).toBe("results a trading day later");
    expect(late.note).toContain("the results came a trading day later, so the move is measured on Tue,\u00A0Nov\u00A017");
    expect(late.when).toBe("Mon,\u00A0Nov\u00A016, after close");
  });
});
