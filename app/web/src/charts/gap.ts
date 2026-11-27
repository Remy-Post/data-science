import type { components } from "../api/schema";
import { FONT, textWidth } from "../lib/textWidth";
import { HIT, linear, niceRange, polylineNear, symmetricAxis, textBox, type Box, type LinearScale, type Point } from "./geometry";
import { quantile } from "./stats";
import { signedPercent } from "./text";

// Chart 4, the gap path (docs/v1/CHARTS.md): closes for the trading days around one earnings day, indexed so that the last
// close before the report is 100. The line runs to day -1, breaks, and resumes at day 0; the break is the subject, drawn as a
// vertical bracket labelled with the signed move, against a band of one typical day.

export type PricePath = components["schemas"]["PricePath"];

/** The base of the index: the last close before the report. */
export const BASE = 100;
/** A pre-report close this far from 100 is not the indexed close the chart assumes: the path is not drawn. */
const BASE_TOLERANCE = 0.01;

/** One report's path, ready to draw: the closes by trading day, the move across the break and how big it was against an ordinary day. */
export type GapSeries = {
  reportDate: string;
  reactionDay: string;
  session: PricePath["session"];
  /** The size of a typical day (sigma20 at the event), as a fraction; null when the source has none. */
  sigma: number | null;
  /** Every trading day of the path, in order, with its close or null where a bar is missing. */
  days: { offset: number; close: number | null }[];
  /** The close on the reaction day against the last close before it, in percent (-6.2 is down 6.2%); null while that close is not in the data. */
  move: number | null;
  /** The size of the move in typical days (|move| / sigma); null without a move or a typical day. */
  times: number | null;
  /** False when the last close before the report is missing or not 100: there is no break to draw. */
  usable: boolean;
};

const closeAt = (days: readonly number[], closes: readonly (number | null)[], offset: number): number | null => closes[days.indexOf(offset)] ?? null;

/** One report's series from the API's `price_paths` (its `days` and one of its `paths`). */
export function gapSeries(days: readonly number[], path: PricePath): GapSeries {
  const before = closeAt(days, path.closes, -1);
  const after = closeAt(days, path.closes, 0);
  const usable = before !== null && Math.abs(before - BASE) <= BASE_TOLERANCE;
  const move = usable && after !== null ? (after / before - 1) * 100 : null;
  const sigma = path.sigma20 !== null && path.sigma20 > 0 ? path.sigma20 : null;
  return {
    reportDate: path.report_date,
    reactionDay: path.reaction_day,
    session: path.session,
    sigma,
    days: days.map((offset, i) => ({ offset, close: usable ? (path.closes[i] ?? null) : null })),
    move,
    times: move !== null && sigma !== null ? Math.abs(move) / (sigma * 100) : null,
    usable,
  };
}

/** The series of every path of a company, newest report first as the API sends them. */
export const gapSeriesList = (days: readonly number[], paths: readonly PricePath[]): GapSeries[] => paths.map((p) => gapSeries(days, p));

/** The shared window of the index axis for a set of series: every close and the typical-day band, with a little room, on whole steps. */
export function gapDomain(series: readonly GapSeries[]): ReturnType<typeof niceRange> {
  const values = series.flatMap((s) => [...s.days.flatMap((d) => (d.close === null ? [] : [d.close])), ...(s.sigma === null || !s.usable ? [] : [BASE - s.sigma * 100, BASE + s.sigma * 100])]);
  if (values.length === 0) return niceRange(BASE - 1, BASE + 1);
  const lo = Math.min(...values, BASE);
  const hi = Math.max(...values, BASE);
  // Room for the labels beyond the data: 6% of the span.
  const pad = (hi - lo) * 0.06;
  return niceRange(lo - pad, hi + pad);
}

/**
 * The half-width of the small multiples' shared window, in index points: the larger of 1.5 times the largest move among the reports and
 * the 90th percentile of the paths' excursions (the farthest each path strays from 100), capped at 2.5 times the largest move. One
 * wandering path therefore cannot flatten every break (a path beyond the window is clipped at the panel's edge), and a window with room
 * for the moves and for an ordinary path is never tighter than the moves need.
 */
export function gapHalfWidth(series: readonly GapSeries[]): number {
  const usable = series.filter((s) => s.usable);
  const largest = Math.max(0, ...usable.map((s) => (s.move === null ? 0 : Math.abs(s.move))));
  const excursions = usable
    .map((s) => Math.max(0, ...s.days.map((d) => (d.close === null ? 0 : Math.abs(d.close - BASE)))))
    .sort((a, b) => a - b);
  const p90 = quantile(excursions, 0.9) ?? 0;
  return Math.min(Math.max(1.5 * largest, p90), 2.5 * largest);
}

/**
 * The shared window of the small multiples: symmetric around 100, `gapHalfWidth` either side, with at most two gridlines each side, so
 * every break is visible and the panels compare. (docs/v1/CHARTS.md, chart 4.)
 */
export function gapSymmetricDomain(series: readonly GapSeries[]): ReturnType<typeof niceRange> {
  const axis = symmetricAxis(gapHalfWidth(series), 1, 2);
  return { lo: BASE - axis.bound, hi: BASE + axis.bound, step: axis.step, ticks: axis.ticks.map((t) => BASE + t) };
}

/** Where the bracket and the line go inside one plot. */
export type GapPlot = {
  /** The plot's rectangle in the svg's own coordinates. */
  box: Box;
  x: (offset: number) => number;
  y: LinearScale;
  /** x of the last close before the report and of the reaction day: the break lies between them. */
  xBefore: number;
  xAfter: number;
  /** The index axis's window and its gridlines. */
  domain: ReturnType<typeof niceRange>;
  yTicks: { value: number; y: number }[];
  /** The line before the report and the line after it (an SVG path each); a missing bar breaks the line. */
  beforePath: string;
  afterPath: string;
  /** Marks the day at each end of the break (null while that close is missing). */
  before: Point | null;
  after: Point | null;
  /** The band of one typical day before the report. */
  band: Box | null;
  /** The bracket across the break, and its label (below a fall, above a rise). */
  bracket: { x: number; y1: number; y2: number; tick: number; label: { text: string; x: number; y: number; anchor: "start" | "middle" | "end" } } | null;
  /** Axis labels at these days (the first, the last close before the report is the break itself). */
  xTicks: { offset: number; x: number; text: string }[];
  /** Every day's x and close, for picking. */
  points: { offset: number; x: number; y: number | null; close: number | null }[];
};

const dayText = (offset: number): string => (offset > 0 ? `+${offset}` : offset < 0 ? `−${Math.abs(offset)}` : "0");

/** The path through points, a null breaking the line. */
function pathOf(points: readonly (Point | null)[]): string {
  let pen = false;
  return points
    .map((p) => {
      if (!p) {
        pen = false;
        return "";
      }
      const cmd = pen ? "L" : "M";
      pen = true;
      return `${cmd}${Math.round(p.x * 100) / 100} ${Math.round(p.y * 100) / 100}`;
    })
    .join("");
}

/**
 * One plot of the gap path inside `box`. Trading days are evenly spaced on each side of the break, and the break itself
 * is a gap of `gap` px between day -1 and day 0 (the report is released in it), so the bracket has room. `tickDays`
 * are the days the axis names.
 */
export function layoutGapPlot(series: GapSeries, domain: ReturnType<typeof niceRange>, box: Box, gap: number, tickDays: readonly number[], labelWidth = (t: string) => textWidth(t, FONT.sans(700, 13))): GapPlot {
  const offsets = series.days.map((d) => d.offset);
  const first = Math.min(...offsets, -1);
  const last = Math.max(...offsets, 0);
  const steps = -1 - first + (last - 0);
  const d = steps > 0 ? (box.x2 - box.x1 - gap) / steps : 0;
  const xBefore = box.x1 + (-1 - first) * d;
  const xAfter = xBefore + gap;
  const x = (offset: number): number => (offset < 0 ? box.x1 + (offset - first) * d : xAfter + offset * d);
  const y = linear([domain.lo, domain.hi], [box.y2, box.y1]);
  const points = series.days.map((day) => ({ offset: day.offset, x: x(day.offset), close: day.close, y: day.close === null ? null : y(day.close) }));
  const pt = (p: (typeof points)[number]): Point | null => (p.y === null ? null : { x: p.x, y: p.y });
  const beforePoints = points.filter((p) => p.offset < 0).map(pt);
  const afterPoints = points.filter((p) => p.offset >= 0).map(pt);
  const before = points.find((p) => p.offset === -1);
  const after = points.find((p) => p.offset === 0);
  const sigmaPx = series.sigma === null ? null : series.sigma * 100;
  const band: Box | null = series.usable && sigmaPx !== null ? { x1: box.x1, x2: xBefore, y1: y(BASE + sigmaPx), y2: y(BASE - sigmaPx) } : null;

  let bracket: GapPlot["bracket"] = null;
  if (series.usable && after?.y != null && series.move !== null) {
    const xm = (xBefore + xAfter) / 2;
    const y0 = y(BASE);
    const text = signedPercent(series.move);
    const w = labelWidth(text);
    // The label sits beyond the end of the bracket (under a fall, over a rise), centred on the bracket, clear of the lines.
    const down = after.y > y0;
    const mid = (y0 + after.y) / 2;
    const beyond = down ? after.y + 14 : after.y - 14;
    const tick = Math.min(4, Math.max(2, gap / 4));
    // The label goes where no line is: left of the bracket at its middle, else beyond its end, else right of it; in a narrow panel,
    // beyond its end but slid off the bracket to the side away from the line (the line after the report runs off to the right).
    const candidates: { x: number; y: number; anchor: "start" | "middle" | "end" }[] = [
      { x: xm - tick - 6, y: mid, anchor: "end" },
      { x: Math.min(box.x2 - w / 2, Math.max(box.x1 + w / 2, xm)), y: beyond, anchor: "middle" },
      { x: xm + tick + 6, y: mid, anchor: "start" },
      { x: Math.max(box.x1 + w, xm + tick), y: beyond, anchor: "end" },
      { x: Math.min(box.x2 - w, xm - tick), y: beyond, anchor: "start" },
    ];
    const before_ = beforePoints.filter((p): p is Point => p !== null);
    const after_ = afterPoints.filter((p): p is Point => p !== null);
    const free = (c: (typeof candidates)[number], clear: number) => {
      const area = textBox(c.x, c.y, w, 14, c.anchor);
      const inside = area.x1 >= box.x1 && area.x2 <= box.x2 && area.y1 >= box.y1 - 2 && area.y2 <= box.y2 + 2;
      return inside && !polylineNear(before_, area, clear) && !polylineNear(after_, area, clear);
    };
    // The side with the most room: the first candidate that keeps 8px from every line, else 5, 3, 1; the label's halo does the rest.
    let place: (typeof candidates)[number] | undefined;
    for (const clear of [8, 5, 3, 1]) {
      place = candidates.find((c) => free(c, clear));
      if (place) break;
    }
    place ??= { x: Math.min(box.x2 - w / 2, Math.max(box.x1 + w / 2, xm)), y: beyond, anchor: "middle" as const };
    bracket = { x: xm, y1: y0, y2: after.y, tick, label: { text, ...place } };
  }

  return {
    box,
    x,
    y,
    xBefore,
    xAfter,
    domain,
    yTicks: domain.ticks.map((value) => ({ value, y: y(value) })),
    beforePath: pathOf(beforePoints),
    afterPath: pathOf(afterPoints),
    before: before ? pt(before) : null,
    after: after ? pt(after) : null,
    band,
    bracket,
    xTicks: tickDays.filter((o) => offsets.includes(o)).map((offset) => ({ offset, x: x(offset), text: dayText(offset) })),
    points,
  };
}

/** The day nearest to px within HIT (24px) of it, by x only, for a pointer anywhere in the plot's height. */
export function gapDayAt(plot: GapPlot, px: number, py: number): number | null {
  const { box } = plot;
  if (py < box.y1 - HIT || py > box.y2 + HIT) return null;
  let best: number | null = null;
  let bestD = Infinity;
  for (const [i, p] of plot.points.entries()) {
    const dist = Math.abs(p.x - px);
    if (dist < bestD) {
      best = i;
      bestD = dist;
    }
  }
  return best !== null && bestD <= HIT ? best : null;
}
