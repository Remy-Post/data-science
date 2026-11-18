import { FONT, textWidth } from "../lib/textWidth";
import { formatDay } from "../lib/format";
import { HIT, axisTicks, distanceToBar, dodge, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
import { MODELS, MODEL_KEYS, RANKING_MINIMUM, type ModelKey, type RunningPoint } from "./types";

// Chart 3, the running error (docs/v1/CHARTS.md): the cumulative mean miss of the three predictors across every
// session of the live window, so the days still to come are visible as empty room.

export const RUNNING = {
  /** The plot is at least 240px tall (it is exactly this), under the y-axis title and above the x-axis labels. */
  plot: 240,
  top: 36,
  bottom: 52,
  left: 36,
  /** The right margin reserved for the end labels ("Options 3.91"): the plot stops short of it, and every label sits wholly inside it. */
  right: 92,
  /** Gap between the plot's edge and the end labels. */
  labelInset: 8,
  /** The right edge kept clear when the end labels sit beside their marks. */
  rightBeside: 8,
  /** The width an end label ("Options 3.91") takes. */
  labelWidth: 80,
  labelGap: 14,
  /** Empty sessions kept after the last one with data on a narrow chart. */
  spare: 2,
} as const;
/** The viewport width from which the axis covers the whole window and every day has a mark; below it, the sessions with data plus two, and end marks only. */
export const WIDE_FROM = 480;
/** The axis stops this much above the largest score (8%), so no line hugs the top gridline. */
export const HEADROOM = 1.08;
export const RUNNING_HEIGHT = RUNNING.top + RUNNING.plot + RUNNING.bottom;

/** A predictor's cumulative miss on a day, or null when it has no score that day (a gap in its line, never a zero). */
export type DayValue = { value: number; y: number } | null;

export type RunningDay = { index: number; day: string; n: number; x: number; values: Record<ModelKey, DayValue> };

export type RunningSeries = {
  key: ModelKey;
  /** Only the days on which this predictor has a score. */
  points: { index: number; day: string; x: number; y: number; value: number }[];
  /** SVG path: straight segments between the days that added a report, broken wherever this predictor has no score. */
  path: string;
  /** The marks drawn: one per day from 480px, only the end mark below. */
  marks: { index: number; day: string; x: number; y: number; value: number }[];
  /** Named in the right margin, at the height of its last point (spread 14px apart); a hairline leads from the point to the label. */
  label: { text: string; x: number; y: number; value: number; anchor: "start" | "end"; leader: { x1: number; y1: number; x2: number; y2: number } | null };
};

export type RunningLayout = {
  width: number;
  height: number;
  /** The sessions on the x axis: all of them from 480px, else those with data plus two. */
  sessions: string[];
  x: LinearScale;
  y: LinearScale;
  upper: number;
  yTicks: number[];
  /** Every session is a tick; the labels are dates on Mondays and on the first day with data. */
  sessionTicks: number[];
  /** The x of each Monday session, for a longer tick (the weeks can be counted). */
  mondayTicks: number[];
  xTicks: { text: string; x: number }[];
  plot: { left: number; right: number; top: number; bottom: number };
  days: RunningDay[];
  /** Days with scores that are not in the session list: the chart cannot place them, and says so instead of leaving them out. */
  unplaced: string[];
  series: RunningSeries[];
  /** The stretch before the common set reaches twenty reports: through the crossing day, or to the right edge while it has not. */
  tooFew: { x1: number; x2: number } | null;
  /** Where "Too few to rank" is written inside the shading: the first spot that no line passes within 10px of. Null if the shading is too narrow or every spot is crossed. */
  tooFewLabel: { x: number; y: number } | null;
};

const LABEL_WIDTH = 104;

/** Does any line pass within `clear` px (vertically) of the box x1..x2 at y? Lines are straight between consecutive points. */
function crossed(series: readonly RunningSeries[], x1: number, x2: number, y: number, clear: number): boolean {
  return series.some((s) =>
    s.points.some((p, i) => {
      const q = s.points[i + 1];
      const near = (px: number, py: number) => px >= x1 && px <= x2 && Math.abs(py - y) <= clear;
      if (near(p.x, p.y)) return true;
      if (!q || q.x === p.x) return false;
      // Walk the segment where it crosses the box.
      const lo = Math.max(x1, Math.min(p.x, q.x));
      const hi = Math.min(x2, Math.max(p.x, q.x));
      if (hi < lo) return false;
      const at = (px: number) => p.y + ((q.y - p.y) * (px - p.x)) / (q.x - p.x);
      return Math.abs(at(lo) - y) <= clear || Math.abs(at(hi) - y) <= clear || (at(lo) - y) * (at(hi) - y) < 0;
    }),
  );
}

type Pt = { x: number; y: number } | null;

/** The path through points: straight segments; a null is a gap, and the line starts again after it. */
export function seriesPath(points: readonly Pt[]): string {
  let pen = false;
  return points
    .map((p) => {
      if (p === null) {
        pen = false;
        return "";
      }
      const cmd = pen ? "L" : "M";
      pen = true;
      return `${cmd}${p.x} ${p.y}`;
    })
    .join("");
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
/** "Nov 9": an axis label, where the weekday would not fit. */
export function shortDay(iso: string): string {
  return `${SHORT[Number(iso.slice(5, 7)) - 1] ?? ""} ${Number(iso.slice(8, 10))}`;
}

/** How wide an axis label ("Nov 16") is, as the browser draws it at 12px. */
const labelWidth = (text: string): number => textWidth(text, FONT.sans(400, 12));
const LABEL_PAD = 3;

/**
 * The x-axis labels: the first day with data and every Monday, at every width. Where two would touch (label width plus
 * a 6px gap), the Monday is left out, never the first day.
 */
export function axisLabels(sessions: readonly string[], x: LinearScale, firstData: number | null): { text: string; x: number }[] {
  const first = firstData === null ? undefined : sessions[firstData];
  const candidates = sessions.flatMap((s, i) => (new Date(`${s}T00:00:00Z`).getUTCDay() === 1 || s === first ? [{ s, px: x(i), text: shortDay(s), keep: s === first }] : []));
  const out: { text: string; x: number; keep: boolean }[] = candidates.filter((c) => c.keep).map((c) => ({ text: c.text, x: c.px, keep: true }));
  for (const c of candidates) {
    if (c.keep) continue;
    const clear = out.every((o) => Math.abs(o.x - c.px) >= (labelWidth(o.text) + labelWidth(c.text)) / 2 + LABEL_PAD);
    if (clear) out.push({ text: c.text, x: c.px, keep: false });
  }
  return out.sort((a, b) => a.x - b.x).map(({ text, x: px }) => ({ text, x: px }));
}

/** Where every line, mark, label and tick of the running error goes at a given width. */
export function layoutRunning(points: readonly RunningPoint[], allSessions: readonly string[], width: number, wide: boolean, labelsBeside = false): RunningLayout {
  const scored = [...points].filter((p) => MODEL_KEYS.some((k) => typeof p.mae[k] === "number")).sort((a, b) => a.reaction_day.localeCompare(b.reaction_day));
  const unplaced = scored.filter((p) => !allSessions.includes(p.reaction_day)).map((p) => p.reaction_day);
  const placed = scored.filter((p) => allSessions.includes(p.reaction_day));
  const lastIndex = placed.reduce((m, p) => Math.max(m, allSessions.indexOf(p.reaction_day)), -1);
  const narrow = !wide;
  const sessions = narrow && lastIndex >= 0 ? allSessions.slice(0, Math.min(allSessions.length, lastIndex + 1 + RUNNING.spare)) : [...allSessions];

  const left = RUNNING.left;
  // On a phone the end labels sit in a right margin the plot stops short of; from 768px they sit just right of each last mark.
  const right = Math.max(left + 1, width - (labelsBeside ? RUNNING.rightBeside : RUNNING.right));
  const top = RUNNING.top;
  const bottom = top + RUNNING.plot;
  const x = linear([0, Math.max(1, sessions.length - 1)], [left, right]);
  const num = (p: RunningPoint, k: ModelKey): number | null => (typeof p.mae[k] === "number" ? toPoints(p.mae[k]) : null);
  const largest = Math.max(0, ...placed.flatMap((p) => MODEL_KEYS.map((k) => num(p, k) ?? 0)));
  // Headroom: a line at 3.97 must not sit on the top gridline, so the axis tops out above the largest value.
  const upper = niceUpper(largest * HEADROOM, 1);
  const y = linear([0, upper], [bottom, top]);

  const days: RunningDay[] = placed.map((p) => {
    const index = sessions.indexOf(p.reaction_day);
    const values = Object.fromEntries(
      MODEL_KEYS.map((k) => {
        const v = num(p, k);
        return [k, v === null ? null : { value: v, y: y(v) }];
      }),
    ) as RunningDay["values"];
    return { index, day: p.reaction_day, n: p.n, x: x(index), values };
  });

  const ends = MODEL_KEYS.map((k) => [...days].reverse().find((d) => d.values[k] !== null)?.values[k]?.y ?? bottom);
  const labelY = dodge(ends, RUNNING.labelGap, top + 8, bottom - 8);
  const labelX = right + RUNNING.labelInset;
  const lastX = Math.max(left, ...days.map((d) => d.x));
  const beside = labelsBeside ? (lastX + 10 + RUNNING.labelWidth <= width ? "right" : "left") : null;
  const series = MODEL_KEYS.map((key, i): RunningSeries => {
    const pts = days.flatMap((d) => {
      const v = d.values[key];
      return v ? [{ index: d.index, day: d.day, x: d.x, y: v.y, value: v.value }] : [];
    });
    const end = pts[pts.length - 1];
    return {
      key,
      points: pts,
      path: seriesPath(days.map((d) => (d.values[key] ? { x: d.x, y: d.values[key].y } : null))),
      marks: narrow ? (end ? [end] : []) : pts,
      label: {
        text: `${MODELS[key].name} ${(end?.value ?? 0).toFixed(2)}`,
        x: beside === null ? labelX : (end?.x ?? left) + (beside === "right" ? 10 : -10),
        y: labelY[i] ?? bottom,
        value: end?.value ?? 0,
        anchor: beside === "left" ? "end" : "start",
        // A hairline leads from the mark to a label in the margin (phones); a label beside its mark needs none.
        leader: end && beside === null ? { x1: end.x + 6, y1: end.y, x2: labelX - 4, y2: labelY[i] ?? bottom } : null,
      },
    };
  });

  const crossing = days.find((d) => d.n >= RANKING_MINIMUM);
  const tooFew = days.length === 0 ? null : { x1: left, x2: crossing ? crossing.x : right };
  const tooFewX = left + 8;
  const tooFewLabel =
    tooFew && tooFew.x2 - tooFew.x1 >= LABEL_WIDTH + 16
      ? ([top + 22, bottom - 16, top + 22 + 36].map((yy) => ({ x: tooFewX, y: yy })).find((c) => !crossed(series, c.x, c.x + LABEL_WIDTH, c.y, 10)) ?? null)
      : null;
  const firstData = days[0]?.index ?? null;
  return {
    width,
    height: RUNNING_HEIGHT,
    sessions,
    x,
    y,
    upper,
    yTicks: axisTicks(upper),
    sessionTicks: sessions.map((_, i) => x(i)),
    mondayTicks: sessions.flatMap((s, i) => (new Date(`${s}T00:00:00Z`).getUTCDay() === 1 ? [x(i)] : [])),
    xTicks: axisLabels(sessions, x, firstData),
    plot: { left, right, top, bottom },
    days,
    unplaced,
    series,
    tooFew,
    tooFewLabel,
  };
}

/** The row a pointer picks: the day whose line of marks is within 24px, else none. */
export function runningHit(layout: RunningLayout, px: number, py: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const [i, d] of layout.days.entries()) {
    const ys = MODEL_KEYS.flatMap((k) => (d.values[k] ? [d.values[k].y] : []));
    if (ys.length === 0) continue;
    const dist = distanceToBar(px, py, d.x, Math.min(...ys), Math.max(...ys));
    if (dist < bestD) {
      best = i;
      bestD = dist;
    }
  }
  return best !== null && bestD <= HIT ? best : null;
}

/** "Fri, Nov 13, after 15 reports". */
export const runningDayLabel = (d: RunningDay): string => `${formatDay(d.day)}, after ${d.n} ${d.n === 1 ? "report" : "reports"}`;
