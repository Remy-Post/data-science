import { FONT, textWidth } from "../lib/textWidth";
import { formatDay } from "../lib/format";
import { HIT, axisTicks, distanceToBar, dodge, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
import { MODELS, MODEL_KEYS, type ModelKey, type RunningPoint } from "./types";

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
  /** How far a label beside its last mark stands from the mark: clear of the pick's ring (8.7px) by a few px. */
  labelOffset: 16,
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
  /** A tick and a date at each Monday and, where it clears them, at the first day with data. */
  xTicks: { text: string; x: number }[];
  plot: { left: number; right: number; top: number; bottom: number };
  days: RunningDay[];
  /** Days with scores that are not in the session list: the chart cannot place them, and says so instead of leaving them out. */
  unplaced: string[];
  series: RunningSeries[];
};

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
 * The x-axis ticks and their dates: every Monday, and the first day with data where it clears them (label width plus a 3px gap). A
 * Monday is never left out for the first day; the first day is left out when it would touch one.
 */
export function axisLabels(sessions: readonly string[], x: LinearScale, firstData: number | null): { text: string; x: number }[] {
  const first = firstData === null ? undefined : sessions[firstData];
  const mondays = sessions.flatMap((s, i) => (new Date(`${s}T00:00:00Z`).getUTCDay() === 1 ? [{ text: shortDay(s), x: x(i) }] : []));
  const out = [...mondays];
  if (first !== undefined && !mondays.some((m) => m.text === shortDay(first))) {
    const c = { text: shortDay(first), x: x(sessions.indexOf(first)) };
    if (out.every((o) => Math.abs(o.x - c.x) >= (labelWidth(o.text) + labelWidth(c.text)) / 2 + LABEL_PAD)) out.push(c);
  }
  return out.sort((a, b) => a.x - b.x);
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
  const beside = labelsBeside ? (lastX + RUNNING.labelOffset + RUNNING.labelWidth <= width ? "right" : "left") : null;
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
        x: beside === null ? labelX : (end?.x ?? left) + (beside === "right" ? RUNNING.labelOffset : -RUNNING.labelOffset),
        y: labelY[i] ?? bottom,
        value: end?.value ?? 0,
        anchor: beside === "left" ? "end" : "start",
        // A hairline leads from the mark to a label in the margin (phones); a label beside its mark needs none.
        leader: end && beside === null ? { x1: end.x + 6, y1: end.y, x2: labelX - 4, y2: labelY[i] ?? bottom } : null,
      },
    };
  });

  const firstData = days[0]?.index ?? null;
  return {
    width,
    height: RUNNING_HEIGHT,
    sessions,
    x,
    y,
    upper,
    yTicks: axisTicks(upper),
    xTicks: axisLabels(sessions, x, firstData),
    plot: { left, right, top, bottom },
    days,
    unplaced,
    series,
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
