// Number, date and age formatting (DESIGN.md sections 4 and 9).
//
// One date format (DESIGN.md section 9): a day is "Thu, Nov 12"; a moment is "Nov 12, 01:42 UTC"; an age is
// "4 minutes old". A calendar date (`2026-11-12`) is that day; a timestamp becomes the New York day it falls on,
// because that is the market's day: 2026-11-12T01:42Z is Wed, Nov 11 in New York. Only ISO dates and ISO
// timestamps with a zone are accepted; anything else, missing or not a date, is a dash. The formatters never
// throw on data and no ISO date is ever shown on screen.

/** The true minus sign (U+2212), used for every negative number. */
export const MINUS = "−";
/** Shown for a missing value: missing data is shown as missing, never as zero. */
export const MISSING = "–";
/** The zone of the market's day. */
export const MARKET_ZONE = "America/New_York";

/** A non-breaking space: between a number and its unit, and between a time and its zone. */
export const NBSP = "\u00A0";

/**
 * Binds a number to its unit or noun ("20 px", "34 rem", "4 pts", "01:42 UTC", "4.2 times", "3 points", "19 reports",
 * "10 trading days") and a month to its day ("Nov 12") with a non-breaking space, so they never break across lines.
 */
export function nbsp(text: string): string {
  return text
    .replace(/(\d(?:[.,]\d+)?) (px|rem|pts|ms|kB|UTC|times|points?|reports?|sessions?|files?|companies|days|trading)\b/g, `$1${NBSP}$2`)
    .replace(/\b(trading) (days?)\b/g, `$1${NBSP}$2`)
    .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d)/g, `$1${NBSP}$2`);
}

/** A day written as "Thu, Nov 12", kept whole: the weekday, the month and the date never break apart. */
export function nbDay(day: string): string {
  return nbsp(day).replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun), /g, `$1,${NBSP}`);
}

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

/** A percentage: one decimal in tables, two in headline scores. */
export function formatPercent(value: number | null | undefined, decimals = 1): string {
  const text = formatFixed(value, decimals);
  return text === MISSING ? text : `${text}%`;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
// An ISO 8601 timestamp must say its zone (Z or +hh:mm): a zone-less one has no single meaning.
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** A calendar date `YYYY-MM-DD` that exists, as a Date at 00:00 UTC; anything else is null. */
export function parseCalendarDate(input: unknown): Date | null {
  if (typeof input !== "string") return null;
  const m = DATE_ONLY.exec(input);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d : null;
}

/** An ISO timestamp with a zone (or a valid Date); anything else (a bare date, "Nov 12", "1") is null. */
export function parseInstant(input: unknown): Date | null {
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
  if (typeof input !== "string" || !TIMESTAMP.test(input)) return null;
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** True for a usable payload time: an ISO timestamp with a zone, or a calendar date. */
export function isUsableTime(input: unknown): boolean {
  return parseInstant(input) !== null || parseCalendarDate(input) !== null;
}

/** "Thu, Nov 12" for a calendar date, or for the New York day a timestamp falls on. */
export function formatDay(input: string | Date | null | undefined): string {
  const calendar = parseCalendarDate(input);
  if (calendar) return `${WEEKDAYS[calendar.getUTCDay()] ?? MISSING},${NBSP}${MONTHS[calendar.getUTCMonth()] ?? MISSING}${NBSP}${calendar.getUTCDate()}`;
  const d = parseInstant(input);
  if (!d) return MISSING;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: MARKET_ZONE, weekday: "short", month: "short", day: "numeric" }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? MISSING;
  return `${get("weekday")},${NBSP}${get("month")}${NBSP}${get("day")}`;
}

/** "Nov 12, 01:42 UTC": a moment. The day and the time are both UTC and the zone is written (no break before it). */
export function formatMoment(input: string | Date | null | undefined): string {
  const d = parseInstant(input);
  if (!d) return MISSING;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${MONTHS[d.getUTCMonth()] ?? MISSING}${NBSP}${d.getUTCDate()},${NBSP}${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${NBSP}UTC`;
}

/** "Nov 4 to Dec 11, 2026": a window of days, the year once, written with non-breaking spaces throughout so it never splits. Null when either end is not a date. */
export function formatRange(start: string | null | undefined, end: string | null | undefined): string | null {
  const a = parseCalendarDate(start);
  const b = parseCalendarDate(end);
  if (!a || !b) return null;
  const md = (d: Date) => `${MONTHS[d.getUTCMonth()] ?? MISSING}${NBSP}${d.getUTCDate()}`;
  const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
  // The whole range is one unit: it never breaks across lines.
  return `${md(a)}${sameYear ? "" : `,${NBSP}${a.getUTCFullYear()}`}${NBSP}to${NBSP}${md(b)},${NBSP}${b.getUTCFullYear()}`;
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
  return `${formatCount(n)}${NBSP}${unit}${n === 1 ? "" : "s"}`;
}

/**
 * "As of Sat, Nov 14: " in front of a lede whose figures come from a copy (the offline copy, or live data kept after the API
 * stopped answering): a verdict with no date reads as today's. Empty while the data is live. The day is the New York day the copy was built.
 */
export function asOfPrefix(source: "live" | "offline" | "last-live", generatedAt: string | null): string {
  if (source === "live") return "";
  const day = formatDay(generatedAt);
  return day === MISSING ? "" : `As of ${nbDay(day)}: `;
}

/** "Thu, Nov 12, 2020": a day with its year, for a history that spans years. Anything that is not a calendar date is a dash. */
export function formatDayYear(input: string | null | undefined): string {
  const d = parseCalendarDate(input);
  return d ? `${formatDay(input)},${NBSP}${d.getUTCFullYear()}` : MISSING;
}

/** The year of the market's day at `now`: the New York calendar year. */
export function marketYear(now: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: MARKET_ZONE, year: "numeric" }).format(now));
}

/**
 * A day under the house rule (DESIGN.md section 9): a day in `currentYear` is "Thu, Nov 12", a day in any other year carries its year,
 * "Thu, Aug 14, 2025". Anything that is not a calendar date is written as {@link formatDay} writes it.
 */
export function formatDayIn(input: string | null | undefined, currentYear: number): string {
  const d = parseCalendarDate(input);
  return d && d.getUTCFullYear() !== currentYear ? formatDayYear(input) : formatDay(input);
}
