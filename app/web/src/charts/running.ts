import { formatDay } from "../lib/format";
import { HIT, axisTicks, distanceToBar, dodge, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
import { MODELS, MODEL_KEYS, RANKING_MINIMUM, type MetaPayload, type ModelKey, type RunningPoint } from "./types";

// Chart 3, the running error (docs/v1/CHARTS.md): the cumulative mean miss of the three predictors across every
// session of the live window, so the days still to come are visible as empty room.

export const RUNNING = {
  /** The plot is at least 240px tall (it is exactly this), under the y-axis title and above the x-axis labels. */
  plot: 240,
  top: 36,
  bottom: 52,
  left: 36,
  /** The right gutter holds the end labels ("Options 3.91"), so a line is never named on top of itself. */
  right: 92,
  labelGap: 14,
  labelRoom: 80,
  /** Below this width the x axis covers the sessions that have data plus two empty ones, and only end marks are drawn. */
  wide: 480,
  /** Empty sessions kept after the last one with data on a narrow chart. */
  spare: 2,
} as const;
export const RUNNING_HEIGHT = RUNNING.top + RUNNING.plot + RUNNING.bottom;

/** NYSE holidays that fall on a weekday inside a live window we know of. */
const HOLIDAYS = new Set(["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"]);

/**
 * The trading sessions from `start` to `end`: weekdays that are not NYSE holidays. The API gives the count
 * (`live_window.sessions`) but not the days, so the chart derives them and a test checks the count.
 * TODO(API #9): replace with `meta.live_window.session_dates` once that field is in the contract.
 */
export function windowSessions(window: Pick<MetaPayload["live_window"], "start" | "end">): string[] {
  const out: string[] = [];
  const day = new Date(`${window.start}T00:00:00Z`);
  const end = new Date(`${window.end}T00:00:00Z`);
  while (day.getTime() <= end.getTime()) {
    const iso = day.toISOString().slice(0, 10);
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !HOLIDAYS.has(iso)) out.push(iso);
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return out;
}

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
  /** Named at its last point: to the right while there is room, else to its left. */
  label: { text: string; x: number; y: number; value: number; anchor: "start" | "end" };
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

const LABEL_GAP = 48;

/**
 * The x-axis labels: the first day with data, and Mondays (every week if they stay 48px apart, else every second, third
 * or fourth, so the spacing is even); a Monday that would crowd the first label is dropped, never the label.
 */
export function axisLabels(sessions: readonly string[], x: LinearScale, firstData: number | null): { text: string; x: number }[] {
  const first = firstData === null ? undefined : sessions[firstData];
  const firstX = firstData === null ? 0 : x(firstData);
  // A Monday that would crowd the first label is left out, so it never takes the label's place.
  const mondays = sessions.flatMap((s, i) => (new Date(`${s}T00:00:00Z`).getUTCDay() === 1 && s !== first && (firstData === null || Math.abs(x(i) - firstX) >= LABEL_GAP) ? [{ s, px: x(i) }] : []));
  let chosen = mondays;
  for (const step of [1, 2, 3, 4]) {
    chosen = mondays.filter((_, k) => k % step === 0);
    if (chosen.every((m, k) => k === 0 || m.px - (chosen[k - 1]?.px ?? 0) >= LABEL_GAP)) break;
  }
  const labels = chosen.map((m) => ({ text: shortDay(m.s), x: m.px }));
  if (first !== undefined) labels.push({ text: shortDay(first), x: firstX });
  return labels.sort((a, b) => a.x - b.x);
}

/** Where every line, mark, label and tick of the running error goes at a given width. */
export function layoutRunning(points: readonly RunningPoint[], allSessions: readonly string[], width: number): RunningLayout {
  const scored = [...points].filter((p) => MODEL_KEYS.some((k) => typeof p.mae[k] === "number")).sort((a, b) => a.reaction_day.localeCompare(b.reaction_day));
  const unplaced = scored.filter((p) => !allSessions.includes(p.reaction_day)).map((p) => p.reaction_day);
  const placed = scored.filter((p) => allSessions.includes(p.reaction_day));
  const lastIndex = placed.reduce((m, p) => Math.max(m, allSessions.indexOf(p.reaction_day)), -1);
  const narrow = width < RUNNING.wide;
  const sessions = narrow && lastIndex >= 0 ? allSessions.slice(0, Math.min(allSessions.length, lastIndex + 1 + RUNNING.spare)) : [...allSessions];

  const left = RUNNING.left;
  const right = Math.max(left + 1, width - RUNNING.right);
  const top = RUNNING.top;
  const bottom = top + RUNNING.plot;
  const x = linear([0, Math.max(1, sessions.length - 1)], [left, right]);
  const num = (p: RunningPoint, k: ModelKey): number | null => (typeof p.mae[k] === "number" ? toPoints(p.mae[k]) : null);
  const largest = Math.max(0, ...placed.flatMap((p) => MODEL_KEYS.map((k) => num(p, k) ?? 0)));
  const upper = niceUpper(largest, 1);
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

  const lastDay = days[days.length - 1];
  const ends = MODEL_KEYS.map((k) => [...days].reverse().find((d) => d.values[k] !== null)?.values[k]?.y ?? bottom);
  const labelY = dodge(ends, RUNNING.labelGap, top + 8, bottom - 8);
  const roomRight = (lastDay?.x ?? left) + 10 + RUNNING.labelRoom <= width;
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
        x: (end?.x ?? left) + (roomRight ? 10 : -10),
        y: labelY[i] ?? bottom,
        value: end?.value ?? 0,
        anchor: roomRight ? "start" : "end",
      },
    };
  });

  const crossing = days.find((d) => d.n >= RANKING_MINIMUM);
  const tooFew = days.length === 0 ? null : { x1: left, x2: crossing ? crossing.x : right };
  const labelX = left + 8;
  const tooFewLabel =
    tooFew && tooFew.x2 - tooFew.x1 >= LABEL_WIDTH + 16
      ? ([top + 22, bottom - 16, top + 22 + 36].map((yy) => ({ x: labelX, y: yy })).find((c) => !crossed(series, c.x, c.x + LABEL_WIDTH, c.y, 10)) ?? null)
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

/** "Fri, Nov 13: 15 reports". */
export const runningDayLabel = (d: RunningDay): string => `${formatDay(d.day)}, ${d.n} ${d.n === 1 ? "report" : "reports"}`;
