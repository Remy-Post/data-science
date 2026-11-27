import { describe, expect, it } from "vitest";
import { FIXTURES } from "../charts/fixtures";
import { liveLede, outLines, partitionUpcoming, releasePassed, splitUpcoming, upcomingByDay } from "./liveStatus";

const NB = "\u00A0";
const window = (over: Record<string, unknown> = {}) => ({
  live_window: { start: "2026-11-04", end: "2026-12-11", today: "2026-11-17", sessions: 27, sessions_done: 9, session_dates: [], ...over },
});
const report = (status: "scored" | "pending", realized: number | null = 0.05) => ({ status, realized }) as never;

const WHAT = "Predictions of how far Nasdaq\u2011100 stocks move on earnings day, each locked before its report.";
const board = (n: number, b0 = 0.034, v0 = 0.038, implied = 0.039) => ({ scoreboard: { common: { n, mae: { B0: b0, v0, implied } } } }) as never;
const live = (reports: unknown[], n = 15, ...mae: number[]) => ({ reports, ...(board(n, ...mae) as object) }) as never;

describe("liveLede", () => {
  const nineteen = Array.from({ length: 19 }, () => report("scored"));

  it("says what is tested, then how many are scored after how many trading days, and that it is too early to rank, under twenty common reports", () => {
    expect(liveLede(live(nineteen), window())).toBe(`${WHAT} 19${NB}of${NB}19 are scored after 9${NB}of${NB}27 trading${NB}days; it is too early to rank the three sources.`);
  });

  it("names the leader from twenty common reports on", () => {
    expect(liveLede(live(nineteen, 22, 0.04, 0.05, 0.03), window())).toBe(`${WHAT} 19${NB}of${NB}19 are scored after 9${NB}of${NB}27 trading${NB}days; the options market is closest so far.`);
    expect(liveLede(live(nineteen, 20, 0.03, 0.03, 0.05), window())).toMatch(/each stock’s own history \(B0\) and the linear model \(v0\) are level and closest so far\.$/);
  });

  it("counts scored out of locked, one prediction in the singular, none scored", () => {
    expect(liveLede(live([report("pending", null)], 0), window({ sessions_done: 0 }))).toBe(`${WHAT} 0${NB}of${NB}1 is scored after 0${NB}of${NB}27 trading${NB}days; it is too early to rank the three sources.`);
  });

  it("does not count a pending report, or a scored one without an outcome, as scored", () => {
    const reports = [report("scored"), report("pending", null), { status: "scored", realized: null } as never];
    expect(liveLede(live(reports), window())).toMatch(/ 1\u00A0of\u00A03 are scored after /);
  });

  it("says nothing is locked yet when the window is open and the list is empty", () => {
    expect(liveLede(live([], 0), window({ sessions_done: 1 }))).toBe(`${WHAT} None is locked yet; 1${NB}of${NB}27 trading${NB}days have passed.`);
  });

  it("names the first day before the window", () => {
    expect(liveLede(live([], 0), window({ today: "2026-11-02" }))).toBe(`${WHAT} The test starts Wed,${NB}Nov${NB}4.`);
  });

  it("counts the window's first and last day as inside it", () => {
    expect(liveLede(live(nineteen), window({ today: "2026-11-04", sessions_done: 0 }))).toMatch(/are scored after 0/);
    expect(liveLede(live(nineteen), window({ today: "2026-12-11", sessions_done: 26 }))).toMatch(/after 26.of.27 trading.days;/);
  });

  it("says it has finished, with the scored count and who was closest, after the window", () => {
    expect(liveLede(live(nineteen, 31, 0.04, 0.05, 0.06), window({ today: "2026-12-12", sessions_done: 27 }))).toBe(`${WHAT} The test is finished: 19${NB}reports scored; each stock’s own history (B0) was closest.`);
    expect(liveLede(live([report("scored")]), window({ today: "2026-12-14" }))).toBe(`${WHAT} The test is finished: 1${NB}report scored.`);
    expect(liveLede(live(nineteen, 25, 0.03, 0.03, 0.06), window({ today: "2026-12-14" }))).toMatch(/; each stock’s own history \(B0\) and the linear model \(v0\) were level and closest\.$/);
  });

  it("leaves the window out when it is unknown", () => {
    expect(liveLede(live(nineteen), null)).toBe(`${WHAT} 19${NB}of${NB}19 are scored; it is too early to rank the three sources.`);
    expect(liveLede(live([], 0), null)).toBe(`${WHAT} None is locked yet.`);
  });

  it("never says 'closest so far' when nobody has a score", () => {
    expect(liveLede({ reports: nineteen, scoreboard: { common: { n: 25, mae: { B0: null, v0: null, implied: null } } } } as never, window())).toMatch(/too early to rank/);
  });

  it("reads the real payloads: 19 of 19 scored, too early to rank", () => {
    expect(liveLede(FIXTURES.live, FIXTURES.meta)).toBe(`${WHAT} 19${NB}of${NB}19 are scored after 10${NB}of${NB}27 trading${NB}days; it is too early to rank the three sources.`);
  });
});

describe("releasePassed", () => {
  const at = (iso: string) => new Date(iso);
  const row = (report_date: string, session: "pre_market" | "intraday" | "after_close") => ({ report_date, session }) as never;
  it("counts a before-open report as out from 06:00 New York on its day (the project's own rule), not before", () => {
    expect(releasePassed(row("2026-11-17", "pre_market"), at("2026-11-17T10:59:00Z"))).toBe(false);
    expect(releasePassed(row("2026-11-17", "pre_market"), at("2026-11-17T11:00:00Z"))).toBe(true);
  });
  it("counts an intraday report as out from 09:30, and an after-close report from 16:00 New York on its day, not before", () => {
    expect(releasePassed(row("2026-11-17", "intraday"), at("2026-11-17T14:29:00Z"))).toBe(false);
    expect(releasePassed(row("2026-11-17", "intraday"), at("2026-11-17T14:30:00Z"))).toBe(true);
    expect(releasePassed(row("2026-11-17", "after_close"), at("2026-11-17T20:59:00Z"))).toBe(false);
    expect(releasePassed(row("2026-11-17", "after_close"), at("2026-11-17T21:00:00Z"))).toBe(true);
  });
  it("counts anything dated before today as out, and anything later as still to come", () => {
    expect(releasePassed(row("2026-11-16", "after_close"), at("2026-11-17T13:00:00Z"))).toBe(true);
    expect(releasePassed(row("2026-11-18", "pre_market"), at("2026-11-17T23:00:00Z"))).toBe(false);
  });
  it("reads the day in New York, not UTC: 02:00 UTC is still the evening before", () => {
    expect(releasePassed(row("2026-11-17", "pre_market"), at("2026-11-18T02:00:00Z"))).toBe(true);
    expect(releasePassed(row("2026-11-18", "pre_market"), at("2026-11-18T02:00:00Z"))).toBe(false);
  });
  const flagged = (passed: boolean, date: string, session: "pre_market" | "after_close" = "pre_market") => ({ report_date: date, session, expected_release_passed: passed }) as never;
  it("uses the API's flag as it is for live data", () => {
    expect(releasePassed(flagged(true, "2026-12-01"), at("2026-11-17T12:00:00Z"), true)).toBe(true);
    expect(releasePassed(flagged(false, "2026-11-16"), at("2026-11-17T12:00:00Z"), true)).toBe(false);
  });
  it("trusts a flag that says passed in a copy, but checks a flag that says not yet against the clock: it was computed when the copy was built", () => {
    expect(releasePassed(flagged(true, "2026-12-01"), at("2026-11-17T12:00:00Z"), false)).toBe(true);
    expect(releasePassed(flagged(false, "2026-11-16"), at("2026-11-17T12:00:00Z"), false)).toBe(true);
    expect(releasePassed(flagged(false, "2026-11-20"), at("2026-11-17T12:00:00Z"), false)).toBe(false);
  });
});

describe("partitionUpcoming and outLines", () => {
  const now = new Date("2026-11-17T16:48:00Z");
  const u = (ticker: string, report_date: string, session: "pre_market" | "intraday" | "after_close", registered = false) =>
    ({ ticker, company: ticker, report_date, session, session_source: "x", reaction_day_expected: report_date, registered }) as never;
  const list = [u("PDD", "2026-11-17", "pre_market"), u("NVDA", "2026-11-17", "after_close"), u("PANW", "2026-11-18", "after_close"), u("OLD", "2026-11-14", "after_close")];

  it("splits what is still to come from what has come out, so the count sentence stays true", () => {
    const { coming, out } = partitionUpcoming(list, [], now);
    expect(coming.map((x) => x.ticker)).toEqual(["NVDA", "PANW"]);
    expect(out.map((x) => x.ticker)).toEqual(["PDD", "OLD"]);
  });
  it("leaves out a report that already has a scored row in the ledger", () => {
    const { out } = partitionUpcoming(list, [{ ticker: "PDD", report_date: "2026-11-17", status: "scored", realized: 0.05 }], now);
    expect(out.map((x) => x.ticker)).toEqual(["OLD"]);
  });
  it("does not leave out one whose ledger row is pending", () => {
    const { out } = partitionUpcoming(list, [{ ticker: "PDD", report_date: "2026-11-17", status: "pending", realized: null }], now);
    expect(out.map((x) => x.ticker)).toEqual(["PDD", "OLD"]);
  });
  it("words the out reports in one line for today and one for earlier days", () => {
    const { out } = partitionUpcoming(list, [], now);
    expect(outLines(out, now)).toEqual([
      { label: "Reported today, not yet scored", tickers: ["PDD"] },
      { label: "Reported earlier, not yet scored", tickers: ["OLD"] },
    ]);
    expect(outLines([], now)).toEqual([]);
  });
  it("copes with a payload that left the list out", () => {
    expect(partitionUpcoming(null, [], now)).toEqual({ coming: [], out: [] });
  });
  it("takes the API's flag for live data, and the clock besides for a copy", () => {
    const withFlag = [
      { ...(u("A", "2026-11-18", "pre_market") as object), expected_release_passed: true },
      { ...(u("B", "2026-11-16", "after_close") as object), expected_release_passed: false },
    ] as never;
    expect(partitionUpcoming(withFlag, [], now, true).out.map((x) => x.ticker)).toEqual(["A"]);
    expect(partitionUpcoming(withFlag, [], now, false).out.map((x) => x.ticker)).toEqual(["A", "B"]);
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
