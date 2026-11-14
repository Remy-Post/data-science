// Number, date and age formatting (DESIGN.md sections 4 and 9).
//
// Dates: a calendar date (`2026-11-12`) is that day. A timestamp becomes the New York day it falls on, because
// that is the market's day: 2026-11-12T01:42Z is Wed, Nov 11 in New York. Anything missing or not a date is
// shown as a dash; the formatters never throw on data.

/** The true minus sign (U+2212), used for every negative number. */
export const MINUS = "−";
/** Shown for a missing value: missing data is shown as missing, never as zero. */
export const MISSING = "–";
/** The zone of the market's day. */
export const MARKET_ZONE = "America/New_York";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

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

/** A percentage: one decimal in tables, two in headline scores. */
export function formatPercent(value: number | null | undefined, decimals = 1): string {
  const text = formatFixed(value, decimals);
  return text === MISSING ? text : `${text}%`;
}

function toDate(input: string | Date | null | undefined): Date | null {
  if (input === null || input === undefined || input === "") return null;
  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

function dayFromParts(weekday: number, month: number, day: number): string {
  return `${WEEKDAYS[weekday] ?? MISSING}, ${MONTHS[month] ?? MISSING} ${day}`;
}

/** "Thu, Nov 12" for a calendar date, or for the New York day a timestamp falls on. */
export function formatDay(input: string | Date | null | undefined): string {
  if (typeof input === "string") {
    const m = DATE_ONLY.exec(input);
    if (m) {
      const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
      if (d.getUTCMonth() !== Number(m[2]) - 1) return MISSING;
      return dayFromParts(d.getUTCDay(), d.getUTCMonth(), d.getUTCDate());
    }
  }
  const d = toDate(input);
  if (!d) return MISSING;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: MARKET_ZONE, weekday: "short", month: "short", day: "numeric" }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? MISSING;
  return `${get("weekday")}, ${get("month")} ${get("day")}`;
}

/** "Thu, Nov 12" for the UTC day of a timestamp (used where the zone is written next to it, as in the seal). */
export function formatUtcDay(input: string | Date | null | undefined): string {
  const d = toDate(input);
  return d ? dayFromParts(d.getUTCDay(), d.getUTCMonth(), d.getUTCDate()) : MISSING;
}

/** "01:42 UTC": a time of day with its zone. */
export function formatUtcTime(input: string | Date | null | undefined): string {
  const d = toDate(input);
  if (!d) return MISSING;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** "2026-11-12 01:42 UTC": a timestamp with its zone, for identifiers (set it in the mono face). */
export function formatUtc(input: string | Date | null | undefined): string {
  const d = toDate(input);
  if (!d) return MISSING;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${formatUtcTime(d)}`;
}

/** How long, in words: "less than a minute", "3 minutes", "1 hour", "2 days". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return MISSING;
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
