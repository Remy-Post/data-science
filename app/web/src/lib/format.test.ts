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
  it("reads a calendar date in UTC", () => {
    expect(formatDay("2026-11-12")).toBe("Thu, Nov 12");
    expect(formatDay("2026-11-11")).toBe("Wed, Nov 11");
    expect(formatDay("2026-11-10")).toBe("Tue, Nov 10");
  });
  it("rejects what is not a date", () => {
    expect(() => formatDay("soon")).toThrow(RangeError);
  });
});

describe("formatUtc", () => {
  it("writes a timestamp with its zone", () => {
    expect(formatUtc("2026-11-12T01:42:43Z")).toBe("2026-11-12 01:42 UTC");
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
  it("treats a clock running ahead as zero", () => {
    expect(formatDuration(-5000)).toBe("less than a minute");
  });
});
