// Number, date and time formatting. Percent moves carry one decimal; errors that differ in the
// second decimal (MAE) carry two; p-values two significant digits; dates ISO; times UTC.

// A real minus sign (U+2212), as wide as "+", so signed numbers line up in a column.
const MINUS = "−";
// Shown for a missing value: every formatter below returns it for null, undefined and non-finite input, so a
// gap never prints "NaN" or "null".
export const DASH = "–";

/** 0.0751 -> "7.5%". */
export function pct(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  return `${(x * 100).toFixed(digits)}%`;
}

/** A value already in percent (pct_mae_vs_b0): -0.99 -> "−1.0%", 2.7 -> "+2.7%". */
export function signedPercent(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  const s = Math.abs(x).toFixed(digits);
  // A value that rounds to zero shows no sign: "−0.0%" would claim a direction.
  if (Number(s) === 0) return `${(0).toFixed(digits)}%`;
  return `${x < 0 ? MINUS : "+"}${s}%`;
}

/** A fraction with three decimals: 0.6422 -> "0.642". */
export function frac(x: number | null | undefined, digits = 3): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  return x.toFixed(digits);
}

/** p-values with two significant digits (0.0312 -> "0.031", 0.5 -> "0.50"); very small ones as a bound. */
export function pvalue(p: number | null | undefined): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return DASH;
  if (p < 0.0001) return "<0.0001";
  return p.toPrecision(2);
}

/** Signed effect size / difference with a real minus sign. */
export function signed(x: number | null | undefined, digits = 3): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  const s = Math.abs(x).toFixed(digits);
  if (Number(s) === 0) return (0).toFixed(digits);
  return `${x < 0 ? MINUS : ""}${s}`;
}

/** Thousands separators, always "en-US" so the output does not change with the viewer's locale. */
export function int(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  return x.toLocaleString("en-US");
}

const SESSION_WORDS: Record<string, string> = {
  after_close: "after close",
  pre_market: "pre-market",
  intraday: "intraday",
};
/** How an `expected_session` value reads in the UI; an unknown value just loses its underscores. */
export function sessionWord(s: string): string {
  return SESSION_WORDS[s] ?? s.replace(/_/g, " ");
}

/**
 * "2026-11-04T18:04:34Z" -> "18:04 UTC". The input must carry a zone (the API's timestamps end in Z): the Date
 * constructor reads one without as the viewer's local time.
 */
export function timeUtc(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return DASH;
  // toISOString() is always UTC, so the output does not depend on the viewer's time zone.
  return `${d.toISOString().slice(11, 16)} UTC`;
}

/** "2026-11-04T18:04:34Z" -> "2026-11-04 18:04 UTC". */
export function dateTimeUtc(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return DASH;
  return `${d.toISOString().slice(0, 10)} ${timeUtc(iso)}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** "2026-11-05" -> "Thu". */
export function weekday(isoDate: string): string {
  // Noon UTC read with getUTCDay: the weekday of the calendar date itself, in any viewer time zone.
  const d = new Date(`${isoDate.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? "" : (WEEKDAYS[d.getUTCDay()] ?? "");
}

/** "12 min ago", "3 h ago", "2 d ago", "in 5 min". */
export function relative(iso: string | null | undefined, now: number): string {
  if (!iso) return DASH;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return DASH;
  const diff = Math.round((now - t) / 1000);
  const abs = Math.abs(diff);
  // Under 45 s collapses to "just now": the shared clock only ticks every 30 s, so a seconds count would be stale.
  // A negative diff (a time ahead of the browser's clock) reads "in ...".
  const unit =
    abs < 45 ? null
    : abs < 3600 ? `${Math.max(1, Math.round(abs / 60))} min`
    : abs < 86400 ? `${Math.round(abs / 3600)} h`
    : abs < 86400 * 60 ? `${Math.round(abs / 86400)} d`
    : `${Math.round(abs / (86400 * 30))} mo`;
  if (unit === null) return diff < 0 ? "in a moment" : "just now";
  return diff < 0 ? `in ${unit}` : `${unit} ago`;
}

/** Seconds -> "1:05" or "1:02:03". */
export function elapsed(seconds: number): string {
  // Clamped at 0: the browser's clock can run behind the server's, which would give a negative duration.
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** At most `n` characters, the last one an ellipsis when it cuts; callers keep the full text in a title attribute. */
export function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

/** Model ids from the validation tables: "b0" -> "B0"; others as written. The live section already says "B0". */
export function modelName(m: string): string {
  return m === "b0" ? "B0" : m;
}

// Series colours are CSS custom properties (--b0, --v0, --implied); these are the class names.
export type SeriesKey = "B0" | "v0" | "implied";
