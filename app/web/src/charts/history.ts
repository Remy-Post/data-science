import type { PayloadOf } from "../api";
import { plainReason } from "../lib/nullReason";
import { FONT, textWidth } from "../lib/textWidth";
import { HIT, axisTicks, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
import type { ImpliedStat } from "./findings";
import { sessionLabels } from "./axisDays";
import { seriesPath } from "./running";

// Chart 9, the implied history of one company (docs/v1/CHARTS.md): the implied move per trading day, session by session, from
// zero, with the report marked and missing values left as gaps.

export type CompanyPayload = PayloadOf<"companies/AAPL">;
export type History = NonNullable<CompanyPayload["implied_history"]>;
type Session = "pre_market" | "intraday" | "after_close";

export type HistPoint = {
  index: number;
  session: string;
  /** Percent a day (h_norm); null where the cell has no usable value. */
  value: number | null;
  /** Percent to the front expiry (h_raw) and the sessions to it. */
  raw: number | null;
  dte: number | null;
  theo: boolean;
  reason: string | null;
};

export function historyPoints(h: History): HistPoint[] {
  return h.sessions.map((session, index) => {
    const v = h.h_norm[index];
    const raw = h.h_raw[index];
    return { index, session, value: typeof v === "number" ? toPoints(v) : null, raw: typeof raw === "number" ? toPoints(raw) : null, dte: h.dte[index] ?? null, theo: h.quality[index] === "theo", reason: typeof h.null_reason[index] === "string" ? plainReason(h.null_reason[index] ?? null) : null };
  });
}

/** The report the company's history is read against: when its reaction day is and when in the day it came out. */
export type ReportInfo = { reactionDay: string; session: Session; /** The day the company reports (its calendar date), for a report whose reaction day is not yet a column. */ reportDay?: string };

/** The newest locked report of a company, or else its next one on the calendar; null when it has neither. */
export function reportOf(company: Pick<CompanyPayload, "live" | "upcoming">): ReportInfo | null {
  const live = company.live[0];
  if (live) return { reactionDay: live.reaction_day, session: live.session, reportDay: live.report_date };
  const next = company.upcoming[0];
  return next ? { reactionDay: next.reaction_day_expected, session: next.session, reportDay: next.report_date } : null;
}

export type Release = {
  /** The session the release falls in: an after-close release is in the session before its reaction day, any other in the reaction day itself. Null when that session is not a column. */
  releaseIndex: number | null;
  /** The first session after the release, when it is a column. */
  reactionIndex: number | null;
  /** Whether the reaction session is past the last column: the report is still to come. */
  upcoming: boolean;
  text: string;
};

export function releaseOf(report: ReportInfo | null, sessions: readonly string[]): Release | null {
  if (!report) return null;
  const reactionIndex = sessions.indexOf(report.reactionDay);
  const last = sessions[sessions.length - 1];
  const upcoming = reactionIndex === -1 && last !== undefined && report.reactionDay > last;
  // An after-close release is in the session before its reaction day. When the reaction day is not a column yet (the company reported after the close
  // of the grid's last day), that session is the report's own day, if it is a column: the release is then the last point, not nowhere.
  const releaseIndex = report.session === "after_close" ? (reactionIndex > 0 ? reactionIndex - 1 : upcoming && report.reportDay ? sessions.indexOf(report.reportDay) : -1) : reactionIndex;
  return { releaseIndex: releaseIndex >= 0 ? releaseIndex : null, reactionIndex: reactionIndex === -1 ? null : reactionIndex, upcoming, text: report.session === "after_close" ? "Report, after close" : report.session === "pre_market" ? "Report, before open" : "Report, during trading" };
}

/** What the title states: the peak before the report and the level after it, or where the level is now and where it began, or the range. */
export function impliedStat(points: readonly HistPoint[], release: Release | null): ImpliedStat {
  const known = points.flatMap((p) => (p.value === null ? [] : [{ ...p, value: p.value }]));
  if (known.length === 0) return { kind: "none" };
  if (release?.reactionIndex != null) {
    const after = known.find((p) => p.index === release.reactionIndex);
    const before = known.filter((p) => p.index < (release.reactionIndex ?? 0));
    if (after && before.length > 0) return { kind: "after", peak: Math.max(...before.map((p) => p.value)), after: after.value, sessionsBefore: before.length };
  }
  if (release?.upcoming) {
    const first = known[0];
    const now = known[known.length - 1];
    if (first && now) return { kind: "before", now: now.value, nowDay: now.session, then: first.index === now.index ? null : first.value, thenDay: first.index === now.index ? null : first.session };
  }
  const values = known.map((p) => p.value);
  return { kind: "range", min: Math.min(...values), max: Math.max(...values), n: known.length };
}

export const HISTORY = { left: 36, right: 12, top: 44, plot: 240, plotPhone: 200, below: 52, inset: 14 } as const;
/** The axis stops this much above the largest value, so no point sits on the top gridline. */
export const HEADROOM = 1.08;

export type HistoryLayout = {
  width: number;
  height: number;
  plot: { left: number; right: number; top: number; bottom: number };
  x: LinearScale;
  y: LinearScale;
  upper: number;
  yTicks: number[];
  xTicks: { text: string; x: number }[];
  /** Every session's x, whether or not it has a value. */
  xs: number[];
  points: (HistPoint & { x: number; y: number | null })[];
  path: string;
  marker: { x: number; text: string; anchor: "start" | "end" } | null;
};

export function layoutHistory(points: readonly HistPoint[], sessions: readonly string[], release: Release | null, width: number, phone: boolean): HistoryLayout {
  const left = HISTORY.left;
  const right = Math.max(left + 1, width - HISTORY.right);
  const top = HISTORY.top;
  const bottom = top + (phone ? HISTORY.plotPhone : HISTORY.plot);
  const largest = Math.max(0, ...points.map((p) => p.value ?? 0));
  const upper = niceUpper(largest * HEADROOM, largest * HEADROOM < 3 ? 0.5 : 1);
  const x = linear([0, Math.max(1, points.length - 1)], [left + HISTORY.inset, right - HISTORY.inset]);
  const y = linear([0, upper], [bottom, top]);
  const placed = points.map((p) => ({ ...p, x: x(p.index), y: p.value === null ? null : y(p.value) }));
  const firstData = placed.find((p) => p.value !== null)?.index ?? null;
  const markerX = release?.releaseIndex != null ? x(release.releaseIndex) : null;
  const markerText = release?.text ?? "";
  const markerWidth = textWidth(markerText, FONT.sans(600, 12));
  return {
    width,
    height: bottom + HISTORY.below,
    plot: { left, right, top, bottom },
    x,
    y,
    upper,
    yTicks: axisTicks(upper),
    xTicks: sessionLabels(sessions, x, firstData),
    xs: placed.map((p) => p.x),
    points: placed,
    path: seriesPath(placed.map((p) => (p.y === null ? null : { x: p.x, y: p.y }))),
    marker: markerX === null ? null : { x: markerX, text: markerText, anchor: markerX + 6 + markerWidth <= right ? "start" : "end" },
  };
}

/** The session nearest to px within HIT of it (by x only, anywhere in the plot's height). */
export function historyHit(layout: HistoryLayout, px: number, py: number): number | null {
  if (py < layout.plot.top - HIT || py > layout.plot.bottom + HIT) return null;
  let best: number | null = null;
  let bestD = Infinity;
  for (const [i, x] of layout.xs.entries()) {
    const d = Math.abs(x - px);
    if (d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best !== null && bestD <= HIT ? best : null;
}
