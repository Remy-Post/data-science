// Number, date and age formatting (DESIGN.md sections 4 and 9). Dates are read as UTC calendar dates so
// the day never shifts with the reader's time zone.

/** The true minus sign (U+2212), used for every negative number. */
export const MINUS = "−";
/** Shown for a missing value: missing data is shown as missing, never as zero. */
export const MISSING = "–";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Fixed decimals with thousands separators and a true minus: `formatFixed(-3.456, 1)` is "−3.5". */
export function formatFixed(value: number | null | undefined, decimals = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING;
  const text = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: true,
  }).format(Math.abs(value));
  // A value that rounds to zero is written without a sign.
  const isZero = Number(text.replaceAll(",", "")) === 0;
  return value < 0 && !isZero ? `${MINUS}${text}` : text;
}

/** A whole number with thousands separators: `formatCount(7064)` is "7,064". */
export function formatCount(value: number | null | undefined): string {
  return formatFixed(value, 0);
}

/** A percentage with its sign kept off: one decimal in tables, two in headline scores. */
export function formatPercent(value: number | null | undefined, decimals = 1): string {
  const text = formatFixed(value, decimals);
  return text === MISSING ? text : `${text}%`;
}

function parseDate(input: string | Date): Date {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Not a date: ${String(input)}`);
  return date;
}

/** "Thu, Nov 12" for a calendar date (`2026-11-12`) or a timestamp, read in UTC. */
export function formatDay(input: string | Date): string {
  const d = parseDate(input);
  return `${WEEKDAYS[d.getUTCDay()] ?? ""}, ${MONTHS[d.getUTCMonth()] ?? ""} ${d.getUTCDate()}`;
}

/** "2026-11-12 01:42 UTC": a timestamp with its zone, for identifiers and ages (set it in the mono face). */
export function formatUtc(input: string | Date): string {
  const d = parseDate(input);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** How long, in words: "less than a minute", "3 minutes", "1 hour", "2 days". */
export function formatDuration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return plural(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return plural(hours, "hour");
  return plural(Math.floor(hours / 24), "day");
}

function plural(n: number, unit: string): string {
  return `${formatCount(n)} ${unit}${n === 1 ? "" : "s"}`;
}
