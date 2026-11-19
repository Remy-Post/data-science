import { describe, expect, it } from "vitest";
import { agreementText, calendarDay, coverageLead, eventsLead, healthLede, priceDays, pricesLead, processedLead, sectionOf, snapshotsBehindJob, snapshotSummary, type Health } from "./healthView";

const NB = "\u00A0";
const prices = (over: Partial<Health["prices"]> = {}): Health["prices"] => ({
  files: 112,
  market_last: "2026-11-13",
  by_last_date: { "2026-11-13": 7, "2026-11-05": 12, "2026-11-03": 69, "2026-11-06": 6 },
  old: [
    { ticker: "AAPL", last: "2026-11-03" },
    { ticker: "ADBE", last: "2026-11-03" },
    { ticker: "ALAB", last: "2026-11-05" },
  ],
  ...over,
});

describe("priceDays", () => {
  it("lists the last-bar days newest first, with the tickers more than five trading days behind under their day", () => {
    expect(priceDays(prices())).toEqual([
      { day: "2026-11-13", files: 7, behind: [], newest: true, stopped: false },
      { day: "2026-11-06", files: 6, behind: [], newest: false, stopped: false },
      { day: "2026-11-05", files: 12, behind: ["ALAB"], newest: false, stopped: false },
      { day: "2026-11-03", files: 69, behind: ["AAPL", "ADBE"], newest: false, stopped: false },
    ]);
  });
  it("marks a day whose files have had no new price for weeks (more than 21 days before the last market day)", () => {
    const rows = priceDays(prices({ by_last_date: { "2026-11-13": 7, "2026-10-07": 1, "2026-08-04": 1 }, old: [{ ticker: "WBD", last: "2026-10-07" }, { ticker: "EA", last: "2026-08-04" }] }));
    expect(rows.map((r) => [r.day, r.stopped])).toEqual([["2026-11-13", false], ["2026-10-07", true], ["2026-08-04", true]]);
  });
  it("does not mark a day that is merely behind: 21 days is the line, and a file not in the behind list is not stopped", () => {
    const rows = priceDays(prices({ by_last_date: { "2026-11-13": 7, "2026-10-23": 1, "2026-10-22": 1 }, old: [{ ticker: "A", last: "2026-10-23" }, { ticker: "B", last: "2026-10-22" }] }));
    expect(rows.map((r) => r.stopped)).toEqual([false, false, true]);
    expect(priceDays(prices({ by_last_date: { "2026-11-13": 7, "2026-08-04": 1 }, old: [] })).map((r) => r.stopped)).toEqual([false, false]);
  });
  it("leaves out a key that is not a date, and copes with missing parts", () => {
    expect(priceDays(prices({ by_last_date: { oops: 3, "2026-11-13": 1 } })).map((d) => d.day)).toEqual(["2026-11-13"]);
    expect(priceDays({ files: 0, market_last: null })).toEqual([]);
  });
});

describe("pricesLead", () => {
  it("counts the files on the last market day, and says by design why the rest end earlier, where the number is", () => {
    expect(pricesLead(prices())).toBe(
      `7 of 112${NB}price files end on the last market day, Fri,${NB}Nov${NB}13. 3 end more than five trading days earlier, by design: prices are kept current only for companies about to report.`,
    );
  });
  it("does not call a file that stopped updating by design, and says how many have", () => {
    const lead = pricesLead(prices({ old: [{ ticker: "AAPL", last: "2026-11-03" }, { ticker: "WBD", last: "2026-10-07" }, { ticker: "EA", last: "2026-08-04" }] }));
    expect(lead).toContain("1 end more than five trading days earlier, by design");
    expect(lead).toMatch(/ 2 have had no new price for weeks and are marked below\.$/);
    expect(pricesLead(prices({ old: [{ ticker: "EA", last: "2026-08-04" }] }))).toBe(
      `7 of 112${NB}price files end on the last market day, Fri,${NB}Nov${NB}13. None ends more than five trading days earlier. 1 has had no new price for weeks and is marked below.`,
    );
  });
  it("says none ends earlier when none is behind", () => {
    expect(pricesLead(prices({ old: [] }))).toMatch(/None ends more than five trading days earlier\.$/);
  });
  it("says there are no files, and when the last market day is not known", () => {
    expect(pricesLead(prices({ files: 0, by_last_date: {}, old: [] }))).toBe("No price files are on record.");
    expect(pricesLead(prices({ market_last: null }))).toBe(`112${NB}price files are on record; the last market day is not known.`);
  });
});

describe("calendarDay", () => {
  it("reads the day out of the file name", () => {
    expect(calendarDay("calendar_2026-11-04.csv")).toEqual({ day: "2026-11-04" });
  });
  it("shows an unfamiliar name as it is, and nothing for none", () => {
    expect(calendarDay("calendar_latest.csv")).toEqual({ name: "calendar_latest.csv" });
    expect(calendarDay("calendar_2026-13-45.csv")).toEqual({ name: "calendar_2026-13-45.csv" });
    expect(calendarDay(null)).toBeNull();
  });
});

describe("coverageLead", () => {
  it("counts the histories that are in and the ones missing", () => {
    expect(coverageLead({ have: 109, universe: 110, missing: ["GOOG"], newest_calendar: null })).toBe("109 of 110 earnings histories are in. 1 is missing.");
    expect(coverageLead({ have: 100, universe: 110, missing: ["A", "B"], newest_calendar: null })).toBe("100 of 110 earnings histories are in. 2 are missing.");
  });
  it("says none is missing, and handles no universe", () => {
    expect(coverageLead({ have: 110, universe: 110, missing: [], newest_calendar: null })).toBe("110 of 110 earnings histories are in. None is missing.");
    expect(coverageLead({ have: 0, universe: 0, missing: [], newest_calendar: null })).toBe("No earnings histories are expected yet.");
  });
});

describe("processedLead", () => {
  it("never says up to date: with no rebuild flagged it says exactly that, since a missing table reads the same", () => {
    expect(processedLead({ rebuild_needed: false, stale_tickers: [] })).toBe("No rebuild is flagged.");
    expect(processedLead({ rebuild_needed: false, stale_tickers: [] })).not.toMatch(/up to date|current|fresh/i);
  });
  it("says a rebuild is needed and that the validation tables predate the histories", () => {
    expect(processedLead({ rebuild_needed: true, stale_tickers: ["A", "B", "C"] })).toBe(
      "The processed data needs a rebuild: earnings histories have arrived since it was built, so the validation tables predate them.",
    );
  });
});

describe("processedLead with the API's table_present", () => {
  it("says the table is missing when the API says so, whatever rebuild_needed reads", () => {
    expect(processedLead({ rebuild_needed: false, stale_tickers: [], table_present: false })).toMatch(/^The processed table is missing/);
    expect(processedLead({ rebuild_needed: false, stale_tickers: [], table_present: false })).not.toMatch(/No rebuild/);
  });
  it("says no rebuild is needed only when there is a table to have checked", () => {
    expect(processedLead({ rebuild_needed: false, stale_tickers: [], table_present: true })).toBe("No rebuild is needed: no earnings history has arrived since the processed data was built.");
  });
  it("still asks for the rebuild when a table is there and tickers wait", () => {
    expect(processedLead({ rebuild_needed: true, stale_tickers: ["A"], table_present: true })).toMatch(/needs a rebuild/);
  });
});

describe("healthLede", () => {
  it("names the processed clause for each state of the table", () => {
    expect(healthLede("Both scheduled jobs ran each time they were due.", { rebuild_needed: false, table_present: true })).toMatch(/; the processed tables are current\.$/);
    expect(healthLede("Both scheduled jobs ran each time they were due.", { rebuild_needed: false, table_present: false })).toMatch(/; the processed table is missing\.$/);
    expect(healthLede("Both scheduled jobs ran each time they were due.", { rebuild_needed: true, table_present: true })).toMatch(/; the processed tables need a rebuild\.$/);
  });
  const intro = "Where the numbers come from and how fresh they are.";
  it("says what the page is, then a verdict whose two halves agree with the tables", () => {
    expect(healthLede("The newest run of each scheduled job is on time.", { rebuild_needed: true })).toBe(`${intro} The newest run of each scheduled job is on time; the processed tables need a rebuild.`);
    expect(healthLede("The newest run of each scheduled job is on time.", { rebuild_needed: false })).toBe(`${intro} The newest run of each scheduled job is on time; no rebuild of the processed tables is flagged.`);
  });
  it("carries a late job's names and the no-history sentence through", () => {
    expect(healthLede("1 of 2 scheduled jobs is late: daily data.", { rebuild_needed: false })).toBe(`${intro} 1 of 2 scheduled jobs is late: daily data; no rebuild of the processed tables is flagged.`);
    expect(healthLede("Job history is not available.", { rebuild_needed: true })).toBe(`${intro} Job history is not available; the processed tables need a rebuild.`);
  });
  it("leaves the processed clause out when the payload has no processed section", () => {
    expect(healthLede("The newest run of each scheduled job is on time.", null)).toBe(`${intro} The newest run of each scheduled job is on time.`);
  });
});

describe("snapshotSummary", () => {
  const run = (ok: number, total = 112): Health["snapshots"][number] => ({ run_id: String(ok), trigger: "schedule", started_utc: "2026-11-14T01:30:06Z", ok, total, folder: "x" });
  it("sums up runs that all collected the same tickers", () => {
    expect(snapshotSummary(Array.from({ length: 12 }, () => run(110)))).toBe("110 of 112 tickers in each of the last 12 runs.");
  });
  it("gives ranges when the runs differ, and handles one run and none", () => {
    expect(snapshotSummary([run(110), run(108), run(110, 113)])).toBe("108 to 110 of 112 to 113 tickers in each of the last 3 runs.");
    expect(snapshotSummary([run(110)])).toBe("110 of 112 tickers in the last run.");
    expect(snapshotSummary([])).toBe("No option snapshot runs are on record.");
  });
});

describe("snapshotsBehindJob", () => {
  it("is true when the job's last commit is more than half an hour later than the newest run in the data", () => {
    expect(snapshotsBehindJob("2026-11-14T01:30:06Z", new Date("2026-11-17T04:02:49Z"))).toBe(true);
  });
  it("is false for the ordinary lag between a run's start and its commit", () => {
    expect(snapshotsBehindJob("2026-11-17T03:55:00Z", new Date("2026-11-17T04:02:49Z"))).toBe(false);
  });
  it("is false when either side is unknown", () => {
    expect(snapshotsBehindJob(null, new Date())).toBe(false);
    expect(snapshotsBehindJob("2026-11-14T01:30:06Z", null)).toBe(false);
  });
});

describe("eventsLead", () => {
  it("gives the agreement its own sentence, and none when it was not measured", () => {
    expect(eventsLead(0.9260143)).toBe("The SEC filing and Alpha Vantage name the same reaction day for 92.6% of the events they both cover.");
    expect(eventsLead(null)).toBeNull();
  });
});

describe("agreementText and sectionOf", () => {
  it("writes the agreement as a percentage with one decimal, and nothing when it was not measured", () => {
    expect(agreementText(0.9260143198090692)).toBe("92.6%");
    expect(agreementText(null)).toBeNull();
    expect(agreementText(Number.NaN)).toBeNull();
  });
  it("gives null for a section the payload left out or sent as null, and the section otherwise", () => {
    const health = { snapshots: [], jobs: null } as unknown as Health;
    expect(sectionOf(health, "snapshots")).toEqual([]);
    expect(sectionOf(health, "jobs")).toBeNull();
    expect(sectionOf(health, "prices")).toBeNull();
  });
});
