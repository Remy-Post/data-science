import { describe, expect, it } from "vitest";
import { FIXTURES } from "../charts/fixtures";
import { companyLede, liveTestView, neighbours, newestFirst, OPEN_ROWS, pastReportsLead, pastRows, type LockedReport, type PastEvent, type UpcomingReport } from "./companyView";
import { plainCompanyName } from "./companyName";

const NB = " ";
const { CSCO, AAPL, PANW, ARM } = FIXTURES.companies;

/** A past report: only what the sentences read matters. `move` is signed; the size is its absolute value. */
const past = (report_date: string, move: number, sigma20: number | null = 0.02, session: PastEvent["session"] = "after_close"): PastEvent => ({
  report_date,
  reaction_day: report_date,
  session,
  move,
  abs_move: Math.abs(move),
  sigma20,
  split: "train",
});
const history = (moves: number[]) => moves.map((m, i) => past(`2020-${String(i + 1).padStart(2, "0")}-15`, m));

describe("companyLede", () => {
  it("states the median and the range of the last eight reports, as sizes without a sign", () => {
    // Eight moves, newest last in the list (the sentence takes the newest eight): sizes 1, 2, 3, 4, 5, 6, 7, 8 percent, in both signs.
    const lede = companyLede("Cisco Systems", history([0.01, -0.02, 0.03, -0.04, 0.05, -0.06, 0.07, -0.08]));
    expect(lede).toBe("Cisco Systems’ last eight reports moved it 4.5% at the median, from 1.0% to 8.0%.");
  });

  it("uses only the newest eight when there are more, and names them last eight", () => {
    // Ten reports; the two oldest (huge) are left out.
    const events = [past("2010-01-15", 0.5), past("2010-04-15", -0.9), ...history([0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08])];
    expect(companyLede("Apple", events)).toBe("Apple’s last eight reports moved it 4.5% at the median, from 1.0% to 8.0%.");
  });

  it("takes the median of an odd count from the middle report", () => {
    expect(companyLede("Intel", history([0.01, 0.09, 0.03]))).toBe("Intel’s three past reports moved it 3.0% at the median, from 1.0% to 9.0%.");
  });

  it("names the count of a short history in words", () => {
    expect(companyLede("Intel", history([0.01, 0.03]))).toBe("Intel’s two past reports moved it 2.0% at the median, from 1.0% to 3.0%.");
    expect(companyLede("Intel", history([0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07]))).toMatch(/^Intel’s seven past reports moved it 4\.0% at the median, from 1\.0% to 7\.0%\.$/);
  });

  it("says how many there are with fewer than two", () => {
    expect(companyLede("Arm Holdings", history([-0.062]))).toBe("Arm Holdings has one past report in the data. It moved the stock 6.2%.");
    expect(companyLede("Arm Holdings", [])).toBe("Arm Holdings has no past reports in the data yet.");
  });

  it("puts the possessive of a name ending in s after the s only", () => {
    expect(companyLede("Costco", history([0.01, 0.02]))).toMatch(/^Costco’s two past/);
    expect(companyLede("Cisco Systems", history([0.01, 0.02]))).toMatch(/^Cisco Systems’ two past/);
  });

  it("sorts by report day itself, whatever order the payload had", () => {
    const events = history([0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.5]);
    expect(newestFirst(events.slice().reverse()).map((e) => e.report_date)).toEqual(newestFirst(events).map((e) => e.report_date));
    // The 50% report is the newest: it is in the eight, the 1% one (oldest) is not.
    expect(companyLede("X", events)).toBe("X’s last eight reports moved it 5.5% at the median, from 2.0% to 50.0%.");
  });

  it("gives the sentences of the four real companies", () => {
    const lede = (c: typeof CSCO) => companyLede(plainCompanyName(c.company), c.events);
    expect(lede(CSCO)).toBe("Cisco Systems’ last eight reports moved it 4.7% at the median, from 1.6% to 13.4%.");
    expect(lede(AAPL)).toBe("Apple’s last eight reports moved it 2.2% at the median, from 0.4% to 7.4%.");
    expect(lede(PANW)).toBe("Palo Alto Networks’ last eight reports moved it 6.2% at the median, from 0.9% to 9.3%.");
    expect(lede(ARM)).toBe("Arm Holdings has no past reports in the data yet.");
  });

  it("agrees with the sizes of the moves in the payload: a recomputation from the newest eight", () => {
    const sizes = CSCO.events.slice(0, 8).map((e) => e.abs_move * 100).sort((a, b) => a - b);
    const mid = ((sizes[3] ?? 0) + (sizes[4] ?? 0)) / 2;
    expect(companyLede("Cisco Systems", CSCO.events)).toContain(`${mid.toFixed(1)}% at the median, from ${(sizes[0] ?? 0).toFixed(1)}% to ${(sizes[7] ?? 0).toFixed(1)}%`);
  });
});

describe("pastRows and pastReportsLead", () => {
  it("lists newest first with the move signed and the move in typical days", () => {
    const rows = pastRows([past("2021-02-01", -0.0624, 0.0176), past("2022-02-01", 0.134, 0.0181)]);
    expect(rows.map((r) => r.event.report_date)).toEqual(["2022-02-01", "2021-02-01"]);
    expect(rows[0]).toMatchObject({ move: "+13.4%", typical: "1.8%", times: "7.4×" });
    expect(rows[1]).toMatchObject({ move: "−6.2%", typical: "1.8%", times: "3.5×" });
  });

  it("shows a missing typical day as missing, never as zero or infinity", () => {
    const [zero, unknown] = pastRows([past("2021-02-01", 0.05, null), past("2021-03-01", 0.05, 0)]);
    expect(unknown).toMatchObject({ typical: "–", times: "–" });
    expect(zero).toMatchObject({ typical: "–", times: "–" });
  });

  it("matches the real company's events one to one", () => {
    const rows = pastRows(CSCO.events);
    expect(rows).toHaveLength(CSCO.n_events);
    expect(rows.length).toBeGreaterThan(OPEN_ROWS);
  });

  it("says how many reports and over which days, the year bound to the date", () => {
    expect(pastReportsLead([past("2004-08-23", 0.01), past("2026-08-12", 0.02)])).toBe(`2 reports, from Mon,${NB}Aug${NB}23,${NB}2004 to Wed,${NB}Aug${NB}12,${NB}2026.`);
    expect(pastReportsLead([past("2026-08-12", 0.01)])).toBe(`One report, on Wed,${NB}Aug${NB}12,${NB}2026.`);
    expect(pastReportsLead([])).toBe("");
    expect(pastReportsLead(CSCO.events)).toMatch(/^88 reports, from /);
  });
});

describe("neighbours", () => {
  const list = ["MSFT", "AAPL", "ZS", "CSCO"].map((ticker) => ({ ticker, company: ticker }));
  it("is the ticker before and after, in ticker order", () => {
    expect(neighbours(list, "CSCO")).toMatchObject({ previous: { ticker: "AAPL" }, next: { ticker: "MSFT" } });
  });
  it("has no one before the first or after the last", () => {
    expect(neighbours(list, "AAPL")).toMatchObject({ previous: null, next: { ticker: "CSCO" } });
    expect(neighbours(list, "ZS")).toMatchObject({ previous: { ticker: "MSFT" }, next: null });
  });
  it("is null for a ticker that is not in the list, and on the real list covers all 110", () => {
    expect(neighbours(list, "NOPE")).toBeNull();
    const all = FIXTURES.companyList.companies;
    expect(all).toHaveLength(110);
    expect(neighbours(all, "NVDA")).not.toBeNull();
    expect(neighbours(all, "AAPL")?.previous).toBeNull();
  });
});

describe("liveTestView", () => {
  const WED = new Date("2026-11-18T14:00:00Z");
  const locked = (over: Partial<LockedReport> = {}): LockedReport => ({ ...CSCO.live[0]!, ...over });
  const upcoming = (over: Partial<UpcomingReport> = {}): UpcomingReport => ({ ...PANW.upcoming[0]!, ...over });
  const view = (live: LockedReport[], up: UpcomingReport[], now = WED, isLive = true) => liveTestView({ live, upcoming: up }, "Cisco Systems", now, isLive);

  it("has no section for a company with no report in the window", () => {
    expect(view([], [])).toBeNull();
    expect(liveTestView(AAPL, "Apple", WED, true)).toBeNull();
  });

  it("says a scored, locked report is locked first and the scoring is provisional (CSCO)", () => {
    const v = liveTestView(CSCO, "Cisco Systems", WED, true)!;
    expect(v.reports).toHaveLength(1);
    expect(v.lead).toBe("One prediction is locked for Cisco Systems, made before its report. Scoring is provisional.");
  });

  it("counts several locked reports and says nothing about scoring while none is scored", () => {
    const v = view([locked({ status: "pending", realized: null, report_date: "2026-11-20", reaction_day: "2026-11-21" }), locked({ status: "pending", realized: null })], [], new Date("2026-11-10T14:00:00Z"));
    expect(v?.lead).toBe("Two predictions are locked for Cisco Systems, each made before its report.");
  });

  it("adds no note for a locked report whose release has not come", () => {
    const pending = locked({ status: "pending", realized: null, report_date: "2026-11-18", session: "after_close", reaction_day: "2026-11-19" });
    const v = view([pending], [upcoming({ registered: true, report_date: "2026-11-18" })]);
    expect(v?.lead).toBe("One prediction is locked for Cisco Systems, made before its report.");
    expect(v?.reports).toEqual([pending]);
  });

  it("says a locked report is out and not scored once its release has passed, and what day it is measured on", () => {
    const pending = locked({ status: "pending", realized: null, report_date: "2026-11-18", session: "after_close", reaction_day: "2026-11-19" });
    const out = upcoming({ registered: true, report_date: "2026-11-18", expected_release_passed: true });
    expect(view([pending], [out])?.lead).toBe(`One prediction is locked for Cisco Systems, made before its report. Reported Wed,${NB}Nov${NB}18, after close. Not scored yet: the move is measured on Thu,${NB}Nov${NB}19.`);
  });

  it("says when the day has closed but its price is not in the data yet", () => {
    const missing = locked({ status: "bar missing", realized: null, report_date: "2026-11-12", reaction_day: "2026-11-13" });
    expect(view([missing], [])?.lead).toBe(`One prediction is locked for Cisco Systems, made before its report. Reported Thu,${NB}Nov${NB}12, after close. Not scored yet: Fri,${NB}Nov${NB}13 has closed but its price is not in the data yet.`);
  });

  it("says a report later in the window is not locked yet (PANW), with no strip", () => {
    const v = liveTestView(PANW, "Palo Alto Networks", WED, true)!;
    expect(v.reports).toEqual([]);
    expect(v.lead).toBe(`Reports Wed,${NB}Nov${NB}18, after close. Not locked yet.`);
  });

  it("says a report is not in the test when its release passed with nothing locked: by the API's flag when live", () => {
    const flagged = upcoming({ expected_release_passed: true });
    expect(view([], [flagged])?.lead).toBe(`Was due Wed,${NB}Nov${NB}18, after close. No prediction was locked first, so it is not in the test.`);
  });

  it("decides a copy's reports by the clock, not by the flag it was built with", () => {
    // Built before the release (flag false); read the next day from an offline copy: the release has passed.
    const stale = upcoming({ expected_release_passed: false });
    expect(view([], [stale], new Date("2026-11-19T15:00:00Z"), false)?.lead).toMatch(/^Was due Wed/);
    // Live data is trusted as it is, whatever the clock says.
    expect(view([], [stale], new Date("2026-11-19T15:00:00Z"), true)?.lead).toMatch(/^Reports Wed/);
    // Before 16:00 New York on the day, a copy still says it reports.
    expect(view([], [stale], new Date("2026-11-18T20:59:00Z"), false)?.lead).toMatch(/^Reports Wed/);
  });

  it("uses the session in words, before open too", () => {
    expect(view([], [upcoming({ session: "pre_market", report_date: "2026-11-19" })])?.lead).toBe(`Reports Thu,${NB}Nov${NB}19, before open. Not locked yet.`);
  });

  it("does not repeat a report that is in the locked list, and says a lock that has no row", () => {
    const pending = locked({ status: "pending", realized: null, report_date: "2026-11-19", reaction_day: "2026-11-20" });
    expect(view([pending], [upcoming({ registered: true, report_date: "2026-11-19" })])?.lead).not.toMatch(/Reports/);
    expect(view([], [upcoming({ registered: true })])?.lead).toBe(`Reports Wed,${NB}Nov${NB}18, after close. A prediction is locked.`);
  });

  it("says a foreign filer's scored report is locked and scored; the note about the missing filing is the strip's readout", () => {
    const v = liveTestView(ARM, "Arm Holdings", WED, true)!;
    expect(v.reports).toHaveLength(1);
    expect(v.reports[0]?.confirmed).toBe(false);
    expect(v.lead).toBe("One prediction is locked for Arm Holdings, made before its report. Scoring is provisional.");
  });
});
