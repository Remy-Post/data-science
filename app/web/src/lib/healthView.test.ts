import { describe, expect, it } from "vitest";
import { agreementText, calendarDay, coverageLead, priceDays, pricesLead, processedLead, sectionOf, type Health } from "./healthView";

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
  it("lists the last-bar days newest first, with the tickers more than five sessions behind under their day", () => {
    expect(priceDays(prices())).toEqual([
      { day: "2026-11-13", files: 7, behind: [], newest: true },
      { day: "2026-11-06", files: 6, behind: [], newest: false },
      { day: "2026-11-05", files: 12, behind: ["ALAB"], newest: false },
      { day: "2026-11-03", files: 69, behind: ["AAPL", "ADBE"], newest: false },
    ]);
  });
  it("leaves out a key that is not a date, and copes with missing parts", () => {
    expect(priceDays(prices({ by_last_date: { oops: 3, "2026-11-13": 1 } })).map((d) => d.day)).toEqual(["2026-11-13"]);
    expect(priceDays({ files: 0, market_last: null })).toEqual([]);
  });
});

describe("pricesLead", () => {
  it("counts the files on the last market day and those more than five sessions behind", () => {
    expect(pricesLead(prices())).toBe(`7 of 112${NB}price files end on the last market day, Fri, Nov 13. 3 are more than five sessions behind.`);
  });
  it("says so when none is behind", () => {
    expect(pricesLead(prices({ old: [] }))).toMatch(/None is more than five sessions behind\.$/);
  });
  it("says one is behind, in the singular", () => {
    expect(pricesLead(prices({ old: [{ ticker: "EA", last: "2026-08-04" }] }))).toMatch(/1 is more than five sessions behind\.$/);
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
  it("says the data is up to date", () => {
    expect(processedLead({ rebuild_needed: false, stale_tickers: [] })).toBe("The processed data is up to date.");
  });
  it("says a rebuild is needed and that the validation tables predate the histories", () => {
    expect(processedLead({ rebuild_needed: true, stale_tickers: ["A", "B", "C"] })).toBe(
      "The processed data needs a rebuild: earnings histories have arrived since it was built, so the validation tables predate them.",
    );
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
