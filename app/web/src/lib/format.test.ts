import { describe, expect, it } from "vitest";
import {
  MINUS,
  MISSING,
  formatCount,
  formatDay,
  formatDuration,
  formatFixed,
  formatPercent,
  formatUtc,
  formatUtcDay,
  formatUtcTime,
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
    expect(formatDay("2026-11-12")).toBe("Thu, Nov 12");
    expect(formatDay("2026-11-11")).toBe("Wed, Nov 11");
    expect(formatDay("2026-11-10")).toBe("Tue, Nov 10");
  });
  it("turns a timestamp into the New York day (the market's day)", () => {
    // 01:42 UTC on Nov 12 is 20:42 on Nov 11 in New York.
    expect(formatDay("2026-11-12T01:42:43Z")).toBe("Wed, Nov 11");
    expect(formatDay("2026-11-12T15:00:00Z")).toBe("Thu, Nov 12");
    // Daylight saving: 03:30 UTC on 2026-07-02 is still Jul 1 in New York (UTC-4).
    expect(formatDay("2026-07-02T03:30:00Z")).toBe("Wed, Jul 1");
  });
  it("shows a dash for missing or invalid input instead of throwing", () => {
    for (const bad of [null, undefined, "", "soon", "2026-13-45", "2026-02-31"]) expect(formatDay(bad)).toBe(MISSING);
  });
});

describe("UTC formatters", () => {
  it("write the UTC day and time with the zone", () => {
    expect(formatUtcDay("2026-11-12T01:42:43Z")).toBe("Thu, Nov 12");
    expect(formatUtcTime("2026-11-12T01:42:43Z")).toBe("01:42 UTC");
    expect(formatUtc("2026-11-12T01:42:43Z")).toBe("2026-11-12 01:42 UTC");
  });
  it("show a dash for missing or invalid input", () => {
    for (const f of [formatUtcDay, formatUtcTime, formatUtc]) {
      expect(f(null)).toBe(MISSING);
      expect(f("nope")).toBe(MISSING);
    }
  });
});

describe("formatDuration", () => {
  it("steps through minutes, hours and days", () => {
    expect(formatDuration(0)).toBe("less than a minute");
    expect(formatDuration(59_999)).toBe("less than a minute");
    expect(formatDuration(60_000)).toBe("1 minute");
    expect(formatDuration(3 * 60_000)).toBe("3 minutes");
    expect(formatDuration(60 * 60_000)).toBe("1 hour");
    expect(formatDuration(47 * 3_600_000)).toBe("47 hours");
    expect(formatDuration(48 * 3_600_000)).toBe("2 days");
  });
  it("treats a clock running ahead as zero, and nonsense as missing", () => {
    expect(formatDuration(-5000)).toBe("less than a minute");
    expect(formatDuration(Number.NaN)).toBe(MISSING);
  });
});
