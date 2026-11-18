import { describe, expect, it } from "vitest";
import {
  MINUS,
  MISSING,
  formatCount,
  formatDay,
  formatDayIn,
  marketYear,
  formatDuration,
  formatFixed,
  formatMoment,
  formatPercent,
  asOfPrefix,
  formatRange,
  isUsableTime,
  NBSP,
  nbDay,
  nbsp,
  parseCalendarDate,
  parseInstant,
} from "./format";

describe("formatFixed", () => {
  it("keeps fixed decimals", () => {
    expect(formatFixed(3.7, 2)).toBe("3.70");
    expect(formatFixed(16.84, 1)).toBe("16.8");
  });
  it("uses the true minus sign", () => {
    expect(formatFixed(-3.456, 1)).toBe(`${MINUS}3.5`);
    expect(formatFixed(-3.456, 1)).not.toContain("-");
  });
  it("never writes a negative zero", () => {
    expect(formatFixed(-0.04, 1)).toBe("0.0");
  });
  it("groups thousands", () => {
    expect(formatFixed(1234567.891, 1)).toBe("1,234,567.9");
  });
  it("shows missing data as a dash, not zero", () => {
    expect(formatFixed(null)).toBe(MISSING);
    expect(formatFixed(undefined)).toBe(MISSING);
    expect(formatFixed(Number.NaN)).toBe(MISSING);
  });
});

describe("formatCount and formatPercent", () => {
  it("formats counts", () => {
    expect(formatCount(7064)).toBe("7,064");
  });
  it("formats percentages with one or two decimals", () => {
    expect(formatPercent(92.6)).toBe("92.6%");
    expect(formatPercent(3.766, 2)).toBe("3.77%");
    expect(formatPercent(null)).toBe(MISSING);
  });
});

describe("formatDay", () => {
  it("reads a calendar date as that day", () => {
    expect(formatDay("2026-11-12")).toBe("Thu,\u00A0Nov\u00A012");
    expect(formatDay("2026-11-11")).toBe("Wed,\u00A0Nov\u00A011");
    expect(formatDay("2026-11-10")).toBe("Tue,\u00A0Nov\u00A010");
  });
  it("turns a timestamp into the New York day (the market's day)", () => {
    // 01:42 UTC on Nov 12 is 20:42 on Nov 11 in New York.
    expect(formatDay("2026-11-12T01:42:43Z")).toBe("Wed,\u00A0Nov\u00A011");
    expect(formatDay("2026-11-12T15:00:00Z")).toBe("Thu,\u00A0Nov\u00A012");
    expect(formatDay("2026-11-12T15:00:00+00:00")).toBe("Thu,\u00A0Nov\u00A012");
    // Daylight saving: 03:30 UTC on 2026-07-02 is still Jul 1 in New York (UTC-4).
    expect(formatDay("2026-07-02T03:30:00Z")).toBe("Wed,\u00A0Jul\u00A01");
  });
  it("accepts only ISO dates and ISO timestamps with a zone", () => {
    for (const bad of [null, undefined, "", "soon", "1", "12", "Nov 12", "Nov 12, 2026", "11/12/2026", "2026-13-45", "2026-02-31", "2026-11-12T01:42:43", "2026-11-12 01:42", "2026-11-12T01:42Zjunk"]) {
      expect(formatDay(bad), String(bad)).toBe(MISSING);
    }
  });
});

describe("parsers", () => {
  it("parseCalendarDate takes only a real YYYY-MM-DD", () => {
    expect(parseCalendarDate("2026-11-12")?.toISOString()).toBe("2026-11-12T00:00:00.000Z");
    for (const bad of ["2026-02-30", "2026-1-2", "20261112", "2026-11-12T00:00:00Z", 5, null]) expect(parseCalendarDate(bad)).toBeNull();
  });
  it("parseInstant takes only a timestamp with a zone, or a valid Date", () => {
    expect(parseInstant("2026-11-12T01:42:43Z")?.toISOString()).toBe("2026-11-12T01:42:43.000Z");
    expect(parseInstant("2026-11-12T01:42:43.5+05:30")?.toISOString()).toBe("2026-11-11T20:12:43.500Z");
    expect(parseInstant("2026-11-12T01:42Z")).not.toBeNull();
    for (const bad of ["2026-11-12", "2026-11-12T01:42:43", "1", "Nov 12", "", null, new Date("x")]) expect(parseInstant(bad)).toBeNull();
    expect(isUsableTime("2026-11-12")).toBe(true);
    expect(isUsableTime("2026-11-12T01:42:43Z")).toBe(true);
    expect(isUsableTime("soon")).toBe(false);
  });
});

describe("formatMoment", () => {
  it("writes a moment as Nov\u00A012,\u00A001:42 UTC with no break before the zone", () => {
    expect(formatMoment("2026-11-12T01:42:43Z")).toBe(`Nov\u00A012,\u00A001:42${NBSP}UTC`);
    expect(formatMoment("2026-11-12T01:42:43Z")).toContain("\u00A0UTC");
    // The day is the UTC day, written next to the zone: 2026-11-12T01:42Z is Nov 12 here (it is Nov 11 in New York).
    expect(formatMoment("2026-11-11T23:59:00-05:00")).toBe(`Nov\u00A012,\u00A004:59${NBSP}UTC`);
  });
  it("shows a dash for anything that is not a timestamp with a zone", () => {
    for (const bad of [null, undefined, "", "nope", "2026-11-12", "2026-11-12T01:42:43", "1"]) expect(formatMoment(bad)).toBe(MISSING);
  });
});

describe("formatDuration", () => {
  it("steps through minutes, hours and days, with a non-breaking space before the unit", () => {
    expect(formatDuration(0)).toBe("less than a minute");
    expect(formatDuration(59_999)).toBe("less than a minute");
    expect(formatDuration(60_000)).toBe(`1${NBSP}minute`);
    expect(formatDuration(3 * 60_000)).toBe(`3${NBSP}minutes`);
    expect(formatDuration(60 * 60_000)).toBe(`1${NBSP}hour`);
    expect(formatDuration(47 * 3_600_000)).toBe(`47${NBSP}hours`);
    expect(formatDuration(48 * 3_600_000)).toBe(`2${NBSP}days`);
  });
  it("treats a clock running ahead as zero, and nonsense as missing", () => {
    expect(formatDuration(-5000)).toBe("less than a minute");
    expect(formatDuration(Number.NaN)).toBe(MISSING);
  });
});

describe("nbsp", () => {
  it("binds a number to its unit and a month to its day", () => {
    expect(nbsp("at 20 px and 34 rem, 4.5 pts")).toBe(`at 20${NBSP}px and 34${NBSP}rem, 4.5${NBSP}pts`);
    expect(nbsp("01:42 UTC on Nov 12")).toBe(`01:42${NBSP}UTC on Nov${NBSP}12`);
    // Only the month and day are bound: a weekday is bound by nbDay.
    expect(nbsp("As of Thu, Nov 12: ready")).toBe(`As of Thu, Nov${NBSP}12: ready`);
    expect(nbDay("Thu, Nov 12")).toBe(`Thu,${NBSP}Nov${NBSP}12`);
  });
  it("leaves other text alone", () => {
    expect(nbsp("Nothing to bind here, 2004 to 2026")).toBe("Nothing to bind here, 2004 to 2026");
    expect(nbsp("a 20 pxx")).toBe("a 20 pxx");
  });
});

describe("formatRange", () => {
  it("writes a window of days with the year once", () => {
    expect(formatRange("2026-11-04", "2026-12-11")).toBe(`Nov${NBSP}4${NBSP}to${NBSP}Dec${NBSP}11,${NBSP}2026`);
  });
  it("writes both years when the window crosses a year", () => {
    expect(formatRange("2026-12-20", "2027-01-05")).toBe(`Dec${NBSP}20,${NBSP}2026${NBSP}to${NBSP}Jan${NBSP}5,${NBSP}2027`);
  });
  it("is null when either end is not a date", () => {
    expect(formatRange(null, "2026-12-11")).toBeNull();
    expect(formatRange("2026-11-04", "soon")).toBeNull();
    expect(formatRange("2026-11-04", undefined)).toBeNull();
  });
});

const NB = "\u00A0";

describe("asOfPrefix", () => {
  it("is empty for live data and carries the copy's day for any other source", () => {
    expect(asOfPrefix("live", "2026-11-14T15:00:00Z")).toBe("");
    expect(asOfPrefix("offline", "2026-11-14T15:00:00Z")).toBe(`As of Sat,${NB}Nov${NB}14: `);
    expect(asOfPrefix("last-live", "2026-11-14T15:00:00Z")).toBe(`As of Sat,${NB}Nov${NB}14: `);
  });
  it("uses the New York day of the moment the copy was built, and is empty when it cannot be told", () => {
    expect(asOfPrefix("offline", "2026-11-15T02:00:00Z")).toBe(`As of Sat,${NB}Nov${NB}14: `);
    expect(asOfPrefix("offline", null)).toBe("");
  });
});


describe("formatDayIn and marketYear (a day outside the current year carries its year)", () => {
  it("writes a day of the current year without its year and any other day with it", () => {
    expect(formatDayIn("2026-11-12", 2026)).toBe("Thu,\u00A0Nov\u00A012");
    expect(formatDayIn("2025-08-14", 2026)).toBe("Thu,\u00A0Aug\u00A014,\u00A02025");
    expect(formatDayIn("2027-01-04", 2026)).toBe("Mon,\u00A0Jan\u00A04,\u00A02027");
  });
  it("is a dash for what is not a day, and the New York day for a timestamp", () => {
    expect(formatDayIn(null, 2026)).toBe(MISSING);
    expect(formatDayIn("Nov 12", 2026)).toBe(MISSING);
    expect(formatDayIn("2026-11-12T01:42:00Z", 2026)).toBe("Wed,\u00A0Nov\u00A011");
  });
  it("takes the year of the New York day: the new year starts there, not in UTC", () => {
    expect(marketYear(new Date("2026-12-31T23:30:00Z"))).toBe(2026);
    expect(marketYear(new Date("2027-01-01T04:59:00Z"))).toBe(2026);
    expect(marketYear(new Date("2027-01-01T05:00:00Z"))).toBe(2027);
  });
});
