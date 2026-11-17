import { describe, expect, it } from "vitest";
import { FIXTURES } from "../charts/fixtures";
import { liveLede, splitUpcoming, upcomingByDay } from "./liveStatus";

const NB = "\u00A0";
const window = (over: Record<string, unknown> = {}) => ({
  live_window: { start: "2026-11-04", end: "2026-12-11", today: "2026-11-17", sessions: 27, sessions_done: 9, session_dates: [], ...over },
});
const report = (status: "scored" | "pending", realized: number | null = 0.05) => ({ status, realized }) as never;

describe("liveLede", () => {
  const nineteen = { reports: Array.from({ length: 19 }, () => report("scored")) };

  it("counts locked and scored reports and the trading days done, inside the window", () => {
    expect(liveLede(nineteen, window())).toBe(`19${NB}predictions locked, 19 scored, 9${NB}of${NB}27 trading${NB}days${NB}done.`);
  });

  it("says one prediction, singular, and none scored", () => {
    expect(liveLede({ reports: [report("pending", null)] }, window({ sessions_done: 0 }))).toBe(`1${NB}prediction locked, none scored, 0${NB}of${NB}27 trading${NB}days${NB}done.`);
  });

  it("does not count a pending report, or a scored one without an outcome, as scored", () => {
    const reports = [report("scored"), report("pending", null), { status: "scored", realized: null } as never];
    expect(liveLede({ reports }, window())).toBe(`3${NB}predictions locked, 1 scored, 9${NB}of${NB}27 trading${NB}days${NB}done.`);
  });

  it("says nothing is locked yet when the window is open and the list is empty", () => {
    expect(liveLede({ reports: [] }, window({ sessions_done: 1 }))).toBe(`No predictions locked yet, 1${NB}of${NB}27 trading${NB}days${NB}done.`);
  });

  it("names the first day before the window", () => {
    expect(liveLede({ reports: [] }, window({ today: "2026-11-02" }))).toBe("Starts Wed, Nov 4.");
  });

  it("counts the window's first and last day as inside it", () => {
    expect(liveLede(nineteen, window({ today: "2026-11-04", sessions_done: 0 }))).toMatch(/^19.predictions locked/);
    expect(liveLede(nineteen, window({ today: "2026-12-11", sessions_done: 26 }))).toMatch(/26.of.27.trading.days.done\.$/);
  });

  it("says it has finished, with the scored count, after the window", () => {
    expect(liveLede(nineteen, window({ today: "2026-12-12", sessions_done: 27 }))).toBe(`Finished: 19${NB}reports scored.`);
    expect(liveLede({ reports: [report("scored")] }, window({ today: "2026-12-14" }))).toBe(`Finished: 1${NB}report scored.`);
  });

  it("gives the counts alone when the window is unknown", () => {
    expect(liveLede(nineteen, null)).toBe(`19${NB}predictions locked, 19 scored.`);
    expect(liveLede({ reports: [] }, null)).toBe("No predictions locked yet.");
  });

  it("reads the real payloads", () => {
    const text = liveLede(FIXTURES.live, FIXTURES.meta);
    expect(text).toMatch(/^\d+.predictions? locked, (\d+|none) scored, \d+.of.27.trading.days.done\.$/);
  });
});

const up = (ticker: string, report_date: string, session: "pre_market" | "intraday" | "after_close", registered = false) =>
  ({ ticker, company: `${ticker} Inc`, report_date, session, session_source: "x", reaction_day_expected: report_date, registered }) as never;

describe("upcomingByDay", () => {
  it("groups by report day in date order, and inside a day by session then ticker", () => {
    const days = upcomingByDay(
      [up("ZZZ", "2026-11-19", "after_close"), up("AAA", "2026-11-18", "after_close"), up("MMM", "2026-11-18", "pre_market"), up("BBB", "2026-11-18", "after_close"), up("III", "2026-11-18", "intraday")],
      [],
    );
    expect(days.map((d) => d.day)).toEqual(["2026-11-18", "2026-11-19"]);
    expect(days[0]?.rows.map((r) => r.ticker)).toEqual(["MMM", "III", "AAA", "BBB"]);
  });

  it("carries the lock time of a locked report, found by ticker and report day", () => {
    const [day] = upcomingByDay([up("AAA", "2026-11-18", "after_close", true), up("BBB", "2026-11-18", "after_close", true), up("CCC", "2026-11-18", "after_close")], [
      { ticker: "AAA", report_date: "2026-11-18", locked_at_utc: "2026-11-17T21:30:00Z" },
      { ticker: "AAA", report_date: "2026-11-11", locked_at_utc: "2026-11-10T21:30:00Z" },
    ]);
    expect(day?.rows.map((r) => [r.ticker, r.locked, r.lockedAt])).toEqual([
      ["AAA", true, "2026-11-17T21:30:00Z"],
      ["BBB", true, null],
      ["CCC", false, null],
    ]);
  });

  it("gives no lock time to a report the API does not call locked, even when the ticker has an older row", () => {
    const [day] = upcomingByDay([up("AAA", "2026-11-18", "after_close")], [{ ticker: "AAA", report_date: "2026-11-18", locked_at_utc: "2026-11-17T21:30:00Z" }]);
    expect(day?.rows[0]).toMatchObject({ locked: false, lockedAt: null });
  });

  it("is empty for nothing to come, or for a list the payload left out", () => {
    expect(upcomingByDay([], [])).toEqual([]);
    expect(upcomingByDay(null, [])).toEqual([]);
    expect(upcomingByDay(undefined, [])).toEqual([]);
  });

  it("reads the real payload: every report appears once", () => {
    const days = upcomingByDay(FIXTURES.live.upcoming, FIXTURES.live.reports);
    expect(days.reduce((n, d) => n + d.rows.length, 0)).toBe(FIXTURES.live.upcoming.length);
  });
});

describe("splitUpcoming", () => {
  const days = ["a", "b", "c", "d", "e"].map((day, i) => ({ day, rows: Array.from({ length: i + 1 }, () => ({}) as never) }));
  it("opens three days and counts the reports behind the disclosure", () => {
    const s = splitUpcoming(days);
    expect(s.open.map((d) => d.day)).toEqual(["a", "b", "c"]);
    expect(s.later.map((d) => d.day)).toEqual(["d", "e"]);
    expect(s.laterReports).toBe(9);
  });
  it("has nothing later when three days or fewer remain", () => {
    expect(splitUpcoming(days.slice(0, 3))).toMatchObject({ later: [], laterReports: 0 });
    expect(splitUpcoming([])).toEqual({ open: [], later: [], laterReports: 0 });
  });
});
