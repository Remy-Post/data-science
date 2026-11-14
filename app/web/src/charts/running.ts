import { formatDay } from "../lib/format";
import { axisTicks, dodge, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
import { MODELS, MODEL_KEYS, RANKING_MINIMUM, type MetaPayload, type ModelKey, type RunningPoint } from "./types";

// Chart 3, the running error (docs/v1/CHARTS.md): the cumulative mean miss of the three predictors across every
// session of the live window, so the days still to come are visible as empty room.

export const RUNNING = { height: 280, top: 40, bottom: 44, left: 36, right: 8, labelGap: 14, labelRoom: 72 } as const;

/** NYSE holidays that fall on a weekday inside a live window we know of. */
const HOLIDAYS = new Set(["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"]);

/**
 * The trading sessions from `start` to `end`: weekdays that are not NYSE holidays. The API gives the count
 * (`live_window.sessions`) but not the days, so the chart derives them and a test checks the count.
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

export type RunningDay = { index: number; day: string; n: number; x: number; values: Record<ModelKey, { value: number; y: number }> };

export type RunningSeries = {
  key: ModelKey;
  points: { index: number; day: string; x: number; y: number; value: number }[];
  /** SVG path: straight segments between consecutive sessions, stepped across a session that added no report. */
  path: string;
  /** Named at its end: to the right of the last point while there is room, else to its left. */
  label: { text: string; x: number; y: number; value: number; anchor: "start" | "end" };
};

export type RunningLayout = {
  width: number;
  height: number;
  sessions: string[];
  x: LinearScale;
  y: LinearScale;
  upper: number;
  yTicks: number[];
  xTicks: { text: string; x: number }[];
  plot: { left: number; right: number; top: number; bottom: number };
  days: RunningDay[];
  series: RunningSeries[];
  /** The stretch before the common set reaches twenty reports. */
  tooFew: { x1: number; x2: number } | null;
};

/** The path through points, stepped (horizontal, then vertical) wherever consecutive points are more than one session apart. */
export function seriesPath(points: readonly { index: number; x: number; y: number }[]): string {
  return points
    .map((p, i) => {
      const prev = points[i - 1];
      if (!prev) return `M${p.x} ${p.y}`;
      return p.index - prev.index > 1 ? `H${p.x}V${p.y}` : `L${p.x} ${p.y}`;
    })
    .join("");
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
/** "Nov 9": an axis label, where the weekday would not fit. */
export function shortDay(iso: string): string {
  return `${SHORT[Number(iso.slice(5, 7)) - 1] ?? ""} ${Number(iso.slice(8, 10))}`;
}

/**
 * The x-axis labels: Mondays, every week if they stay 48px apart and every second or third week if not, so the spacing is even;
 * the first session is labelled too when it clears the first Monday.
 */
export function axisLabels(sessions: readonly string[], x: LinearScale): { text: string; x: number }[] {
  const mondays = sessions.flatMap((s, i) => (new Date(`${s}T00:00:00Z`).getUTCDay() === 1 ? [{ s, px: x(i) }] : []));
  let chosen = mondays;
  for (const step of [1, 2, 3, 4]) {
    chosen = mondays.filter((_, k) => k % step === 0);
    if (chosen.every((m, k) => k === 0 || m.px - (chosen[k - 1]?.px ?? 0) >= 48)) break;
  }
  const out = chosen.map((m) => ({ text: shortDay(m.s), x: m.px }));
  const first = sessions[0];
  const firstX = first === undefined ? 0 : x(0);
  if (first !== undefined && !chosen.some((m) => m.s === first) && (out[0] === undefined || out[0].x - firstX >= 48)) out.unshift({ text: shortDay(first), x: firstX });
  return out;
}

/** Where every line, mark, label and tick of the running error goes at a given width. */
export function layoutRunning(points: readonly RunningPoint[], sessions: readonly string[], width: number): RunningLayout {
  const left = RUNNING.left;
  const right = Math.max(left + 1, width - RUNNING.right);
  const top = RUNNING.top;
  const bottom = RUNNING.height - RUNNING.bottom;
  const last = Math.max(1, sessions.length - 1);
  const x = linear([0, last], [left, right]);
  const largest = Math.max(0, ...points.flatMap((p) => MODEL_KEYS.map((k) => toPoints(p.mae[k] ?? 0))));
  const upper = niceUpper(largest, 1);
  const y = linear([0, upper], [bottom, top]);

  const days: RunningDay[] = [...points]
    .sort((a, b) => a.reaction_day.localeCompare(b.reaction_day))
    .flatMap((p) => {
      const index = sessions.indexOf(p.reaction_day);
      if (index === -1) return [];
      const values = Object.fromEntries(MODEL_KEYS.map((k) => [k, { value: toPoints(p.mae[k] ?? 0), y: y(toPoints(p.mae[k] ?? 0)) }])) as RunningDay["values"];
      return [{ index, day: p.reaction_day, n: p.n, x: x(index), values }];
    });

  const lastDay = days[days.length - 1];
  const labelY = dodge(
    MODEL_KEYS.map((k) => lastDay?.values[k].y ?? bottom),
    RUNNING.labelGap,
    top,
    bottom,
  );
  const roomRight = (lastDay?.x ?? left) + 10 + RUNNING.labelRoom <= width;
  const series = MODEL_KEYS.map((key, i): RunningSeries => {
    const pts = days.map((d) => ({ index: d.index, day: d.day, x: d.x, y: d.values[key].y, value: d.values[key].value }));
    const end = pts[pts.length - 1];
    return {
      key,
      points: pts,
      path: seriesPath(pts),
      label: {
        text: `${MODELS[key].name} ${(end?.value ?? 0).toFixed(2)}`,
        x: (end?.x ?? left) + (roomRight ? 10 : -10),
        y: labelY[i] ?? bottom,
        value: end?.value ?? 0,
        anchor: roomRight ? "start" : "end",
      },
    };
  });

  const xTicks = axisLabels(sessions, x);

  const crossing = days.find((d) => d.n >= RANKING_MINIMUM);
  const edge = crossing ?? lastDay;
  return {
    width,
    height: RUNNING.height,
    sessions: [...sessions],
    x,
    y,
    upper,
    yTicks: axisTicks(upper),
    xTicks,
    plot: { left, right, top, bottom },
    days,
    series,
    tooFew: edge ? { x1: left, x2: edge.x } : null,
  };
}

/** "Fri, Nov 13: 15 reports". */
export const runningDayLabel = (d: RunningDay): string => `${formatDay(d.day)}, ${d.n} ${d.n === 1 ? "report" : "reports"}`;
