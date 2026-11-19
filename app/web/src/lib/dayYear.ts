import { NBSP, formatDay, nbDay, parseCalendarDate, parseInstant } from "./format";

/** The calendar year a day or a timestamp falls in (the New York day of a timestamp), or null when it is not a date. */
function yearOf(input: string | null | undefined): number | null {
  const calendar = parseCalendarDate(input);
  if (calendar) return calendar.getUTCFullYear();
  const instant = parseInstant(input);
  return instant ? Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric" }).format(instant)) : null;
}

/**
 * A day written as the house rule says (docs: DESIGN.md section 9): "Thu, Nov 12" in the current calendar year, and a day in any other
 * year always carries it, "Thu, Nov 13, 2025". `year` is the current year as the page knows it (the year of the data's own date, never
 * the machine's clock, so a page and its tests say the same thing on any day). The weekday, month and date never break apart.
 */
export function dayIn(input: string | null | undefined, year: number | null): string {
  const y = yearOf(input);
  const text = y !== null && year !== null && y !== year ? `${formatDay(input)}, ${y}` : formatDay(input);
  return nbDay(text).replace(/, (\d{4})$/, `,${NBSP}$1`);
}

/** The year of a payload's own date (`data_as_of`, `today`, `generated_at_utc`): the "current year" of what is on screen, or null. */
export function yearOfData(input: string | null | undefined): number | null {
  return yearOf(input);
}
