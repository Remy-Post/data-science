import { describe, expect, it } from "vitest";
import { FIXTURES } from "../charts/fixtures";
import { companyLede, liveTestView, neighbours, newestFirst, OPEN_ROWS, pastReportsLead, pastRows, scoredSentence, shiftNote, usualSession, type LockedReport, type PastEvent, type UpcomingReport } from "./companyView";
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
  it("says how many reports are on file since which year, and the largest move with its signed size and its day and year", () => {
    // Largest by size, not by sign: −8.0% beats +7.0%.
    const events = [past("2020-01-15", 0.01), past("2020-02-14", -0.08), past("2021-03-12", 0.07)];
    expect(companyLede("Cisco Systems", events)).toBe(`Cisco Systems has 3${NB}earnings${NB}reports on file since 2020. The largest moved the stock −8.0% on Fri,${NB}Feb${NB}14,${NB}2020.`);
  });

  it("names the day the move happened, the reaction day, not the report day", () => {
    const e: PastEvent = { ...past("2021-02-11", -0.123), reaction_day: "2021-02-12" };
    expect(companyLede("Cisco Systems", [e, past("2020-01-15", 0.01)])).toMatch(/on Fri,\u00A0Feb\u00A012,\u00A02021\.$/);
    expect(companyLede("Cisco Systems", [e])).toBe(`Cisco Systems has one earnings report on file: Fri,${NB}Feb${NB}12,${NB}2021, a move of −12.3%.`);
  });

  it("signs the largest move: plus for a rise, the true minus for a fall", () => {
    expect(companyLede("X", history([0.1, 0.02]))).toContain("moved the stock +10.0% on");
    expect(companyLede("X", history([-0.1, 0.02]))).toContain("moved the stock −10.0% on");
  });

  it("gives a tie for the largest to the newest report", () => {
    expect(companyLede("X", [past("2020-01-15", 0.05), past("2022-01-15", -0.05), past("2021-01-15", 0.01)])).toContain(`−5.0% on Sat,${NB}Jan${NB}15,${NB}2022`);
  });

  it("counts every report on file, not the last eight, and says nothing of a median", () => {
    const lede = companyLede("Intel", history([0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.09, 0.1, 0.11, 0.12]));
    expect(lede).toMatch(/^Intel has 12.earnings.reports on file since 2020\./);
    expect(lede).not.toMatch(/median|last eight/);
  });

  it("says there is one, or none, in plain words", () => {
    expect(companyLede("Arm Holdings", history([0.131]))).toBe(`Arm Holdings has one earnings report on file: Wed,${NB}Jan${NB}15,${NB}2020, a move of +13.1%.`);
    expect(companyLede("Arm Holdings", [])).toBe("Arm Holdings has no past reports in the event data.");
  });

  it("gives the reason when the payload says why a foreign filer has no history, and leaves the sentence alone when it does not", () => {
    const note = (basis_note: string | null) => [{ basis_note }];
    expect(companyLede("Arm Holdings", [], ARM.live)).toBe("Arm Holdings has no past reports in the event data: it files as a foreign company, without the US earnings filing the history is built from.");
    expect(companyLede("Arm Holdings", [], note("Not on file yet."))).toBe("Arm Holdings has no past reports in the event data.");
    expect(companyLede("Arm Holdings", [], note(null))).toBe("Arm Holdings has no past reports in the event data.");
    expect(companyLede("Arm Holdings", [])).toBe("Arm Holdings has no past reports in the event data.");
    // A company with history is never given the reason.
    expect(companyLede("Arm Holdings", history([0.131]), ARM.live)).toMatch(/^Arm Holdings has one earnings report on file/);
  });

  it("gives the sentences of the four real companies", () => {
    const lede = (c: typeof CSCO) => companyLede(plainCompanyName(c.company), c.events);
    expect(lede(CSCO)).toBe(`Cisco Systems has 88${NB}earnings${NB}reports on file since 2004. The largest moved the stock −16.2% on Thu,${NB}Nov${NB}11,${NB}2010.`);
    expect(lede(AAPL)).toBe(`Apple has 89${NB}earnings${NB}reports on file since 2004. The largest moved the stock +13.2% on Thu,${NB}Oct${NB}14,${NB}2004.`);
    expect(lede(PANW)).toBe(`Palo Alto Networks has 57${NB}earnings${NB}reports on file since 2012. The largest moved the stock −28.4% on Wed,${NB}Feb${NB}21,${NB}2024.`);
    expect(companyLede(plainCompanyName(ARM.company), ARM.events)).toBe("Arm Holdings has no past reports in the event data.");
  });

  it("agrees with a recomputation from the payload: the largest by size, its signed move and its reaction day", () => {
    const biggest = CSCO.events.reduce((b, e) => (e.abs_move > b.abs_move ? e : b));
    const text = `${biggest.move < 0 ? "−" : "+"}${(Math.abs(biggest.move) * 100).toFixed(1)}%`;
    expect(companyLede("Cisco Systems", CSCO.events)).toContain(`moved the stock ${text} on `);
    expect(companyLede("Cisco Systems", CSCO.events)).toContain(biggest.reaction_day.slice(0, 4));
  });

  it("sorts by day itself, whatever order the payload had", () => {
    const events = history([0.01, 0.02, 0.5]);
    expect(newestFirst(events.slice().reverse()).map((e) => e.report_date)).toEqual(newestFirst(events).map((e) => e.report_date));
    expect(newestFirst(events)[0]?.report_date).toBe("2020-03-15");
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

  it("puts each row in the year of its day, the move's day, so the table can be grouped by year", () => {
    const rows = pastRows([{ ...past("2025-12-30", 0.01), reaction_day: "2026-01-02" }, past("2025-08-14", 0.02), past("2024-08-15", 0.03)]);
    expect(rows.map((r) => r.year)).toEqual(["2026", "2025", "2024"]);
  });

  it("matches the real company's events one to one", () => {
    const rows = pastRows(CSCO.events);
    expect(rows).toHaveLength(CSCO.n_events);
    expect(rows.length).toBeGreaterThan(OPEN_ROWS);
  });

  it("says how many reports and over which days, the year bound to the date", () => {
    expect(pastReportsLead([past("2004-08-23", 0.01), past("2026-08-12", 0.02)])).toBe(`2${NB}reports on file, Mon,${NB}Aug${NB}23,${NB}2004 to Wed,${NB}Aug${NB}12,${NB}2026; after the close unless marked.`);
    expect(pastReportsLead([past("2026-08-12", 0.01)])).toBe(`One report on file, Wed,${NB}Aug${NB}12,${NB}2026, after the close.`);
    expect(pastReportsLead([])).toBe("");
    expect(pastReportsLead(CSCO.events)).toMatch(/^88\u00A0reports on file, /);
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

describe("scoredSentence", () => {
  const scored = (over: Partial<LockedReport> = {}): LockedReport => ({ ...CSCO.live[0]!, ...over });
  const say = (over: Partial<LockedReport> = {}) => scoredSentence("Cisco Systems", scored(over), 2026);
  const path = (close: number | null) => [{ day: -1, date: "2026-11-12", close: 100 }, { day: 0, date: "2026-11-13", close }];

  it("states the signed move, what each source said and who was closest (CSCO fell)", () => {
    expect(say()).toBe(`Cisco Systems fell 6.2% on Fri,${NB}Nov${NB}13. Its own history (B0) said 6.2%, the model (v0) 7.2% and options 8.9%; its own history was closest.`);
  });

  it("says fell for a fall and rose for a rise, by the sign of the move in the price path; moved when the path does not have it", () => {
    expect(say({ price_path: path(94.1) })).toMatch(/^Cisco Systems fell 6\.2% on /);
    expect(say({ price_path: path(106.2) })).toMatch(/^Cisco Systems rose 6\.2% on /);
    expect(say({ price_path: path(null) })).toMatch(/^Cisco Systems moved 6\.2% on /);
    expect(say({ price_path: null })).toMatch(/^Cisco Systems moved 6\.2% on /);
    // A move that is nothing to one decimal has no sign to give.
    expect(say({ price_path: path(100.02), realized: 0.0002 })).toMatch(/^Cisco Systems moved 0\.0% on /);
  });

  it("names the model, or options, when they are closest; options take a plural verb", () => {
    expect(say({ realized: 0.07, predictions: { B0: 0.03, v0: 0.069 } })).toContain("; the model was closest.");
    expect(say({ realized: 0.09, predictions: { B0: 0.03, v0: 0.04 }, implied: 0.088 })).toContain("; options were closest.");
  });

  it("says two sources were equally close, and all three", () => {
    expect(say({ realized: 0.05, predictions: { B0: 0.04, v0: 0.06 }, implied: 0.09 })).toContain("; its own history and the model were equally close.");
    expect(say({ realized: 0.05, predictions: { B0: 0.03, v0: 0.06 }, implied: 0.04 })).toContain("; the model and options were equally close.");
    expect(say({ realized: 0.05, predictions: { B0: 0.04, v0: 0.06 }, implied: 0.05 })).toContain("; options were closest.");
    expect(say({ realized: 0.05, predictions: { B0: 0.04, v0: 0.06 }, implied: 0.06 })).toContain("; all three were equally close.");
    expect(say({ realized: 0.05, predictions: { B0: 0.05, v0: 0.05 }, implied: 0.05 })).toContain("; all three were equally close.");
  });

  it("leaves a source with no prediction out of the sentence and names it after it", () => {
    expect(say({ predictions: { B0: 0.064386, v0: null }, implied: 0.098715, realized: 0.1307612 })).toBe(
      `Cisco Systems fell 13.1% on Fri,${NB}Nov${NB}13. Its own history (B0) said 6.4% and options 9.9%; options were closest. The model made no prediction.`,
    );
    expect(say({ implied: null })).toBe(`Cisco Systems fell 6.2% on Fri,${NB}Nov${NB}13. Its own history (B0) said 6.2% and the model (v0) 7.2%; its own history was closest. There was no options estimate.`);
    expect(say({ predictions: { B0: null, v0: 0.07 } })).toContain("The model (v0) said 7.0% and options 8.9%; the model was closest. Its own history made no prediction.");
  });

  it("names nobody closest when one source alone predicted, and says so when none did", () => {
    expect(say({ predictions: { B0: 0.06, v0: null }, implied: null })).toBe(`Cisco Systems fell 6.2% on Fri,${NB}Nov${NB}13. Its own history (B0) said 6.0%. The model made no prediction. There was no options estimate.`);
    expect(say({ predictions: { B0: null, v0: null }, implied: null })).toBe(`Cisco Systems fell 6.2% on Fri,${NB}Nov${NB}13. No source made a prediction.`);
  });

  it("does not say the day is the calendar's here: shiftNote says it once", () => {
    expect(say({ confirmed: false })).not.toMatch(/calendar/);
  });

  it("gives a day in another year its year", () => {
    expect(scoredSentence("Cisco Systems", scored(), 2027)).toContain(`on Fri,${NB}Nov${NB}13,${NB}2026.`);
  });
});

describe("shiftNote", () => {
  const SESSIONS = FIXTURES.meta.live_window.session_dates;
  const r = (over: Partial<LockedReport> = {}): LockedReport => ({ ...CSCO.live[0]!, ...over });

  it("says the results came a day later, and when (CSCO: due Wed, Nov 11; filed after close on Thu, Nov 12)", () => {
    expect(shiftNote(r(), SESSIONS, 2026)).toBe(`It was due Wed,${NB}Nov${NB}11; the results came a day later, after the close on Thu,${NB}Nov${NB}12.`);
  });

  it("counts trading days across a weekend, and says later than scheduled when it cannot count", () => {
    const friday = r({ report_date: "2026-11-06", reaction_day_expected: "2026-11-09", reaction_day_filed: "2026-11-10", filing_accepted_utc: "2026-11-09T22:00:00Z", reaction_day: "2026-11-10" });
    expect(shiftNote(friday, SESSIONS, 2026)).toContain("the results came a trading day later, after the close on Mon,");
    expect(shiftNote(r(), [], 2026)).toContain("the results came later than scheduled, after the close on");
  });

  it("says the results came the same day in another part of it", () => {
    const same = r({ report_date: "2026-11-11", reaction_day_expected: "2026-11-12", reaction_day_filed: "2026-11-11", filing_accepted_utc: "2026-11-11T12:00:00Z", reaction_day: "2026-11-11" });
    expect(shiftNote(same, SESSIONS, 2026)).toBe(`It was due Wed,${NB}Nov${NB}11; the results came before the open the same day.`);
  });

  it("says no official filing was found for a scored report the calendar alone dates (ARM)", () => {
    expect(shiftNote(ARM.live[0]!, SESSIONS, 2026)).toBe("No official filing was found, so the day is the earnings calendar’s.");
  });

  it("has nothing to say when the results came as scheduled, or when nothing is scored yet", () => {
    const asScheduled = r({ reaction_day_expected: "2026-11-13", reaction_day_filed: "2026-11-13" });
    expect(shiftNote(asScheduled, SESSIONS, 2026)).toBeNull();
    expect(shiftNote(r({ status: "pending", realized: null, confirmed: false, reaction_day_filed: null, filing_accepted_utc: null }), SESSIONS, 2026)).toBeNull();
  });

  it("gives a day in another year its year", () => {
    expect(shiftNote(r(), SESSIONS, 2027)).toContain(`Wed,${NB}Nov${NB}11,${NB}2026`);
  });
});

describe("usualSession", () => {
  it("is the part of the day most reports came out in, a tie going to the newer, and after the close for none", () => {
    const e = (day: string, session: PastEvent["session"]) => past(day, 0.01, 0.02, session);
    expect(usualSession([e("2020-01-01", "pre_market"), e("2020-02-01", "after_close"), e("2020-03-01", "after_close")])).toBe("after_close");
    expect(usualSession([e("2020-01-01", "pre_market"), e("2021-02-01", "intraday")])).toBe("intraday");
    expect(usualSession([])).toBe("after_close");
  });
  it("marks only the rows that differ", () => {
    const rows = pastRows([past("2020-01-01", 0.01, 0.02, "pre_market"), past("2020-02-01", 0.01, 0.02, "after_close"), past("2020-03-01", 0.01, 0.02, "after_close")]);
    expect(rows.map((r) => r.unusual)).toEqual([null, null, "pre_market"]);
  });
});

describe("liveTestView", () => {
  const WED = new Date("2026-11-18T14:00:00Z");
  const locked = (over: Partial<LockedReport> = {}): LockedReport => ({ ...CSCO.live[0]!, ...over });
  const upcoming = (over: Partial<UpcomingReport> = {}): UpcomingReport => ({ ...PANW.upcoming[0]!, ...over });
  const view = (live: LockedReport[], up: UpcomingReport[], now = WED, isLive = true) => liveTestView({ live, upcoming: up }, "Cisco Systems", now, isLive, 2026);
  const pending = (over: Partial<LockedReport> = {}) => locked({ status: "pending", realized: null, report_date: "2026-11-18", session: "after_close", reaction_day: "2026-11-19", ...over });

  it("has no section for a company with no report in the window", () => {
    expect(view([], [])).toBeNull();
    expect(liveTestView(AAPL, "Apple", WED, true, 2026)).toBeNull();
  });

  it("leads with how a scored report compared (CSCO), and carries the seal line", () => {
    const v = liveTestView(CSCO, "Cisco Systems", WED, true, 2026)!;
    expect(v.reports).toHaveLength(1);
    expect(v.scored).toBe(true);
    expect(v.lead).toBe(`Cisco Systems fell 6.2% on Fri,${NB}Nov${NB}13. Its own history (B0) said 6.2%, the model (v0) 7.2% and options 8.9%; its own history was closest.`);
    expect(v.lock).toEqual({ lockedAt: "2026-11-10T05:06:15Z", text: `before its report on Wed,${NB}Nov${NB}11, after close.` });
  });

  it("gives the foreign filer's sentence with its source left out (ARM); the calendar's day is the note's to say", () => {
    const v = liveTestView(ARM, "Arm Holdings", WED, true, 2026)!;
    expect(v.lead).toBe(`Arm Holdings fell 13.1% on Thu,${NB}Nov${NB}5. Its own history (B0) said 6.4% and options 9.9%; options were closest. The model made no prediction.`);
    expect(v.lock?.text).toBe(`before its report on Wed,${NB}Nov${NB}4, after close.`);
  });

  it("says a report is locked and has not come out, not scored; the day is in the seal line", () => {
    const v = view([pending()], [upcoming({ registered: true, report_date: "2026-11-18" })]);
    expect(v?.lead).toBe("A prediction is locked for Cisco Systems’ report.");
    expect(v?.lock?.text).toBe(`before its report on Wed,${NB}Nov${NB}18, after close.`);
    expect(v?.scored).toBe(false);
    expect(v?.reports).toHaveLength(1);
  });

  it("adds that it is out and not scored once its release has passed, and what day it is measured on", () => {
    const out = upcoming({ registered: true, report_date: "2026-11-18", expected_release_passed: true });
    expect(view([pending({ reaction_day_filed: "2026-11-19" })], [out])?.lead).toBe(`A prediction is locked for Cisco Systems’ report. It is out but not scored yet: the move is measured on Thu,${NB}Nov${NB}19.`);
    // With no filing, from the calendar alone, it was due.
    expect(view([pending({ reaction_day_filed: null, filing_accepted_utc: null })], [out])?.lead).toBe(`A prediction is locked for Cisco Systems’ report. It was due and is not scored yet: the move is measured on Thu,${NB}Nov${NB}19.`);
  });

  it("says when the day has closed but its price is not in the data yet", () => {
    const missing = pending({ status: "bar missing", report_date: "2026-11-12", reaction_day: "2026-11-13", reaction_day_filed: "2026-11-13" });
    expect(view([missing], [])?.lead).toBe(`A prediction is locked for Cisco Systems’ report. It is out but not scored yet: Fri,${NB}Nov${NB}13 has closed but its price is not in the data yet.`);
  });

  it("with several locked reports, the sentence and the seal line are for the newest and the strip has them all", () => {
    const older = locked({ report_date: "2026-11-05", reaction_day: "2026-11-06", realized: 0.03 });
    const v = view([older, locked()], []);
    expect(v?.reports.map((r) => r.reaction_day)).toEqual(["2026-11-13", "2026-11-06"]);
    expect(v?.lead).toMatch(/^Cisco Systems fell 6\.2% on Fri/);
    expect(v?.lead).not.toMatch(/3\.0%/);
    expect(v?.lock?.text).toContain("Wed,\u00A0Nov\u00A011");
  });

  it("says an older locked report that is out and not scored yet, after the newest", () => {
    const older = pending({ report_date: "2026-11-12", reaction_day: "2026-11-13", reaction_day_filed: "2026-11-13" });
    const v = view([locked({ report_date: "2026-11-17", reaction_day: "2026-11-18" }), older], [], new Date("2026-11-20T15:00:00Z"));
    expect(v?.lead).toContain(`Reported Thu,${NB}Nov${NB}12, after close. Not scored yet: the move is measured on Fri,${NB}Nov${NB}13.`);
  });

  it("says a report later in the window is not locked yet (PANW), as the whole block: no strip, no seal line", () => {
    const v = liveTestView(PANW, "Palo Alto Networks", WED, true, 2026)!;
    expect(v.reports).toEqual([]);
    expect(v.scored).toBe(false);
    expect(v.lock).toBeNull();
    expect(v.lead).toBe(`Reports Wed,${NB}Nov${NB}18, after close. Not locked yet.`);
  });

  it("says a report is not in the test when its release passed with nothing locked: by the API's flag when live", () => {
    const flagged = upcoming({ expected_release_passed: true });
    expect(view([], [flagged])?.lead).toBe(`Was due Wed,${NB}Nov${NB}18, after close. No prediction was locked first, so it is not in the test.`);
  });

  it("decides a copy's reports by the clock, not by the flag it was built with", () => {
    const stale = upcoming({ expected_release_passed: false });
    expect(view([], [stale], new Date("2026-11-19T15:00:00Z"), false)?.lead).toMatch(/^Was due Wed/);
    expect(view([], [stale], new Date("2026-11-19T15:00:00Z"), true)?.lead).toMatch(/^Reports Wed/);
    expect(view([], [stale], new Date("2026-11-18T20:59:00Z"), false)?.lead).toMatch(/^Reports Wed/);
  });

  it("uses the session in words, before open too", () => {
    expect(view([], [upcoming({ session: "pre_market", report_date: "2026-11-19" })])?.lead).toBe(`Reports Thu,${NB}Nov${NB}19, before open. Not locked yet.`);
  });

  it("gives a day in another year its year, in every sentence", () => {
    const next = liveTestView({ live: [], upcoming: [upcoming({ report_date: "2026-12-10", reaction_day_expected: "2026-12-11" })] }, "X", new Date("2027-01-05T15:00:00Z"), false, 2027);
    expect(next?.lead).toBe(`Was due Thu,${NB}Dec${NB}10,${NB}2026, after close. No prediction was locked first, so it is not in the test.`);
  });

  it("does not repeat a report that is in the locked list, and says a lock that has no row", () => {
    const next = pending({ report_date: "2026-11-19", reaction_day: "2026-11-20" });
    expect(view([next], [upcoming({ registered: true, report_date: "2026-11-19" })])?.lead).not.toMatch(/Reports/);
    expect(view([], [upcoming({ registered: true })])?.lead).toBe(`Reports Wed,${NB}Nov${NB}18, after close. A prediction is locked.`);
  });
});
