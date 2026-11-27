import { formatDay, formatFixed, nbDay, parseCalendarDate } from "../lib/format";
import { FONT, textWidth } from "../lib/textWidth";
import { HIT, axisTicks, distanceToBar, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
import { MODEL_KEYS, type LiveReport, type ModelKey } from "./types";

// Chart 1, the ledger strip (docs/v1/CHARTS.md): one row per report, newest reaction day first, with a day label where
// the day changes. Per row: a hairline from the smallest to the largest value, the three claims each in its own lane
// (B0 8px above the centre line, v0 on it, options 8px below), the realized bar last, and its value at the right.

export const LEDGER = {
  /** Row height, and the offset of the claim lanes from the row's centre line. */
  row: 36,
  lane: 8,
  /** Half the realized bar's height: it spans all three lanes (lane + half a mark + 4). */
  barHalf: 12,
  /** The full-width label row that starts each day's group of rows. Gridlines and the axis never cross it. */
  dayRow: 28,
  /** Width of the ticker column, and of the value column at the right, and the gap beside each. */
  tickerCol: 52,
  valueCol: 44,
  gap: 8,
  /** The top axis: its title's baseline, its tick labels' baseline, the axis line, and where the first group starts. */
  titleY: 12,
  tickY: 30,
  axisY: 36,
  top: 40,
  /** A second axis at the bottom only when there are more rows than this: with fewer, one axis (the top) is enough. */
  bottomAxisFrom: 6,
  /** Room under the last row: with a bottom axis (line, tick labels), and without. */
  bottomWithAxis: 28,
  bottomPlain: 8,
} as const;

/** Where in the trading day a moment falls, New York time: before 09:30 "before open", from 16:00 "after close", otherwise "during trading hours". */
export type DayPart = "before open" | "during trading hours" | "after close";

/**
 * The day and the part of the trading day (New York time) at which the results came, from the filing's acceptance time
 * (`filing_accepted_utc`); null without a usable time. A filing accepted at 21:06 UTC on Nov 12 is 16:06 in New York: Thu,
 * Nov 12, after close.
 */
export function resultsMoment(acceptedUtc: string | null | undefined): { day: string; part: DayPart } | null {
  if (!acceptedUtc) return null;
  const at = new Date(acceptedUtc);
  if (Number.isNaN(at.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  const part: DayPart = minutes < 9 * 60 + 30 ? "before open" : minutes >= 16 * 60 ? "after close" : "during trading hours";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, part };
}

/** "before open" / "after close" for the API's session codes. */
export function sessionPart(session: string): string {
  if (session === "pre_market") return "before open";
  if (session === "after_close") return "after close";
  return session.replaceAll("_", " ");
}

/**
 * How much later (or earlier) one day is than another, in words: "a day later" (the next calendar day), "a trading day
 * later" (the next trading day, across a weekend or a holiday), "3 trading days later", "a day earlier"; or "later than
 * scheduled" when a day is not in the session list. Trading days are counted, not calendar days: Friday to Monday is one.
 */
export function daysLater(from: string, to: string, sessions: readonly string[]): string | null {
  const a = parseCalendarDate(from);
  const b = parseCalendarDate(to);
  if (!a || !b || from === to) return null;
  const later = to > from;
  const i = sessions.indexOf(from);
  const j = sessions.indexOf(to);
  if (i === -1 || j === -1) return `${later ? "later" : "earlier"} than scheduled`;
  const n = Math.abs(j - i);
  const direction = later ? "later" : "earlier";
  if (n === 1) return `${Math.round(Math.abs(b.getTime() - a.getTime()) / 86_400_000) === 1 ? "a day" : "a trading day"} ${direction}`;
  return `${n} trading days ${direction}`;
}

/**
 * When the results came on a day or in a part of the day other than the one scheduled (a filing on file whose time does
 * not match the report's day and session, so the move is measured on another day than the schedule implied); null when
 * they came as scheduled or no filing is on file. Words a reader outside finance knows: no "8-K", no "calendar". The note does not
 * name the day the results came: `when` says it on the line above it, so at 320px the readout keeps to its band.
 */
export function resultsLate(
  report: Pick<LiveReport, "report_date" | "session" | "reaction_day" | "reaction_day_expected" | "reaction_day_filed" | "filing_accepted_utc">,
  sessions: readonly string[],
): { flag: string; note: string; when: string } | null {
  const came = resultsMoment(report.filing_accepted_utc);
  if (!came || report.reaction_day_filed === null || report.reaction_day_filed === report.reaction_day_expected) return null;
  const shift = daysLater(report.report_date, came.day, sessions);
  const day = (d: string): string => nbDay(formatDay(d));
  const scheduled = `Scheduled to report ${sessionPart(report.session)} on ${day(report.report_date)};`;
  const measured = `so the move is measured on ${day(report.reaction_day)}.`;
  return shift
    ? { flag: `results ${shift}`, note: `${scheduled} the results came ${shift}, ${measured}`, when: `${formatDay(came.day)}, ${came.part}` }
    : { flag: `results ${came.part}`, note: `${scheduled} the results came ${came.part} the same day, ${measured}`, when: `${formatDay(report.report_date)}, ${came.part}` };
}

export type LedgerRow = {
  report: LiveReport;
  /** Values in percentage points; null where the predictor made no prediction, or nothing has been scored. */
  values: Record<ModelKey, number | null>;
  realized: number | null;
  scored: boolean;
  confirmed: boolean;
};

/** Newest reaction day first; within a day, by ticker. */
export function ledgerRows(reports: readonly LiveReport[]): LedgerRow[] {
  return [...reports]
    .sort((a, b) => b.reaction_day.localeCompare(a.reaction_day) || a.ticker.localeCompare(b.ticker))
    .map((report) => {
      const pts = (v: number | null | undefined) => (typeof v === "number" ? toPoints(v) : null);
      const scored = report.status === "scored" && report.realized !== null;
      return {
        report,
        values: { B0: pts(report.predictions["B0"]), v0: pts(report.predictions["v0"]), implied: pts(report.implied) },
        realized: scored ? pts(report.realized) : null,
        scored,
        confirmed: report.confirmed,
      };
    });
}

export type ClaimMark = { key: ModelKey; x: number; y: number; value: number };

export type LedgerRowLayout = {
  index: number;
  row: LedgerRow;
  /** Top of the row, and its centre line. */
  top: number;
  cy: number;
  /** A day label starts this row's group. */
  dayLabel: { text: string; y: number; top: number } | null;
  claims: ClaimMark[];
  /** The hairline from the smallest to the largest value present. */
  range: { x1: number; x2: number; y: number } | null;
  bar: { x: number; y1: number; y2: number; confirmed: boolean } | null;
  /** The realized value at the right, or a dash while nothing is scored. */
  value: { text: string; x: number; y: number };
};

export type LedgerGroup = { day: string; labelTop: number; top: number; bottom: number };

export type LedgerLayout = {
  width: number;
  height: number;
  xMax: number;
  ticks: number[];
  x: LinearScale;
  /** top is the axis line; bottom is the foot of the last row. */
  plot: { left: number; right: number; top: number; bottom: number };
  /** The rows of each day: gridlines are drawn per group, so they never cross a day label row. */
  groups: LedgerGroup[];
  /** True when there are enough rows to need an axis at the bottom too. */
  bottomAxis: boolean;
  rows: LedgerRowLayout[];
};

/** Where every mark of the ledger goes at a given width. */
export function layoutLedger(rows: readonly LedgerRow[], width: number, dayLabel: (reactionDay: string) => string): LedgerLayout {
  const largest = Math.max(
    0,
    ...rows.flatMap((r) => [r.realized, ...MODEL_KEYS.map((k) => r.values[k])]).filter((v): v is number => v !== null),
  );
  const xMax = niceUpper(largest, 5);
  const left = LEDGER.tickerCol + LEDGER.gap;
  const right = Math.max(left + 1, width - LEDGER.valueCol - LEDGER.gap);
  const x = linear([0, xMax], [left, right]);

  let y: number = LEDGER.top;
  let previousDay: string | null = null;
  const groups: LedgerGroup[] = [];
  const out: LedgerRowLayout[] = rows.map((row, index) => {
    let label: LedgerRowLayout["dayLabel"] = null;
    if (row.report.reaction_day !== previousDay) {
      const last = groups[groups.length - 1];
      if (last) last.bottom = y;
      label = { text: dayLabel(row.report.reaction_day), y: y + LEDGER.dayRow - 8, top: y };
      groups.push({ day: row.report.reaction_day, labelTop: y, top: y + LEDGER.dayRow, bottom: y + LEDGER.dayRow });
      y += LEDGER.dayRow;
      previousDay = row.report.reaction_day;
    }
    const top = y;
    const cy = top + LEDGER.row / 2;
    y += LEDGER.row;
    const lane: Record<ModelKey, number> = { B0: -LEDGER.lane, v0: 0, implied: LEDGER.lane };
    const claims = MODEL_KEYS.flatMap((key) => {
      const value = row.values[key];
      return value === null ? [] : [{ key, x: x(value), y: cy + lane[key], value }];
    });
    const present = [row.realized, ...MODEL_KEYS.map((k) => row.values[k])].filter((v): v is number => v !== null);
    return {
      index,
      row,
      top,
      cy,
      dayLabel: label,
      claims,
      range: present.length > 1 ? { x1: x(Math.min(...present)), x2: x(Math.max(...present)), y: cy } : null,
      bar: row.realized === null ? null : { x: x(row.realized), y1: cy - LEDGER.barHalf, y2: cy + LEDGER.barHalf, confirmed: row.confirmed },
      value: { text: row.realized === null ? "–" : formatFixed(row.realized, 1), x: width, y: cy },
    };
  });
  const lastGroup = groups[groups.length - 1];
  if (lastGroup) lastGroup.bottom = y;
  const bottomAxis = rows.length > LEDGER.bottomAxisFrom;
  return {
    width,
    height: y + (bottomAxis ? LEDGER.bottomWithAxis : LEDGER.bottomPlain),
    xMax,
    ticks: axisTicks(xMax),
    x,
    plot: { left, right, top: LEDGER.axisY, bottom: y },
    groups,
    bottomAxis,
    rows: out,
  };
}

/**
 * The row a pointer at (px, py) picks: the row whose nearest mark is within HIT (24px), or whose own ticker text is under
 * it; null anywhere else (its value and empty room pick nothing).
 */
export function ledgerHit(layout: LedgerLayout, px: number, py: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const r of layout.rows) {
    const onText = py >= r.cy - 9 && py <= r.cy + 9 && px <= textWidth(r.row.report.ticker, FONT.mono(500, 13));
    let d = onText ? 0 : Infinity;
    for (const c of r.claims) d = Math.min(d, Math.hypot(c.x - px, c.y - py));
    if (r.bar) d = Math.min(d, distanceToBar(px, py, r.bar.x, r.bar.y1, r.bar.y2));
    if (d < bestD) {
      best = r.index;
      bestD = d;
    }
  }
  return best !== null && bestD <= HIT ? best : null;
}
