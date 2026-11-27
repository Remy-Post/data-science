import { describe, expect, it } from "vitest";
import { dayIn, yearOfData } from "./dayYear";
import { NBSP } from "./format";

describe("dayIn: a day outside the current year always carries its year", () => {
  it("leaves a day of the current year without one, and never lets it break", () => {
    expect(dayIn("2026-08-27", 2026)).toBe(`Thu,${NBSP}Aug${NBSP}27`);
  });
  it("adds the year to a day of any other year, the year bound to the date", () => {
    expect(dayIn("2025-02-27", 2026)).toBe(`Thu,${NBSP}Feb${NBSP}27,${NBSP}2025`);
    expect(dayIn("2027-01-04", 2026)).toBe(`Mon,${NBSP}Jan${NBSP}4,${NBSP}2027`);
  });
  it("takes a timestamp's New York day and year (Jan 1 in UTC is still Dec 31 in New York)", () => {
    expect(dayIn("2026-01-01T03:00:00Z", 2026)).toBe(`Wed,${NBSP}Dec${NBSP}31,${NBSP}2025`);
  });
  it("does not guess when the current year is not known, and shows a dash for what is not a date", () => {
    expect(dayIn("2025-02-27", null)).toBe(`Thu,${NBSP}Feb${NBSP}27`);
    expect(dayIn("nope", 2026)).toBe("–");
  });
  it("reads the current year from a payload's own date, not the machine's clock", () => {
    expect(yearOfData("2026-11-13")).toBe(2026);
    expect(yearOfData("2026-11-18T13:53:45Z")).toBe(2026);
    expect(yearOfData(null)).toBeNull();
  });
});
