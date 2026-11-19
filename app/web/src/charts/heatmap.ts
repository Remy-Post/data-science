import type { PayloadOf } from "../api";
import { NBSP, formatDay, formatDayIn } from "../lib/format";
import { HIT, linear, toPoints, type LinearScale } from "./geometry";
import { sessionLabels } from "./axisDays";
import { median, sorted } from "./stats";
import type { HeatStat } from "./findings";

// Chart 8, the implied-move heatmap (docs/v1/CHARTS.md): companies down, sessions across, the colour of a cell the implied move
// per trading day on a five-step ramp with fixed thresholds. The flat twin of the 3D surface.

export type SurfacePayload = PayloadOf<"surface">;
export type SurfaceTicker = SurfacePayload["tickers"][number];

/** The step edges, in percent a day: under 2, 2 to 4, 4 to 6, 6 to 9, 9 or more. */
export const THRESHOLDS = [2, 4, 6, 9] as const;
export type Step = 0 | 1 | 2 | 3 | 4;

/** The step of a value in percent a day: a value on an edge belongs to the step above it. */
export function stepOf(percentPerDay: number): Step {
  const i = THRESHOLDS.findIndex((edge) => percentPerDay < edge);
  return (i === -1 ? 4 : i) as Step;
}

export const STEP_LABELS = ["under 2", "2 to 4", "4 to 6", "6 to 9", "9 or more"] as const;

import { plainReason } from "../lib/nullReason";

export { plainReason };

export type Cell = {
  /** Percent a day (h_norm), or null where there is no usable value. */
  value: number | null;
  step: Step | null;
  /** Percent to the front expiry (h_raw) and the sessions to it. */
  raw: number | null;
  dte: number | null;
  /** "theo": from Cboe's theoretical values rather than quotes. */
  theo: boolean;
  reason: string | null;
};

export type HeatRow = {
  ticker: string;
  company: string | null;
  group: SurfaceTicker["group"];
  cells: Cell[];
  /** Index of the session the report falls in, for the tick on its top edge; null when it is not a column. */
  reportIndex: number | null;
  session: SurfaceTicker["session"];
  reportDate: string | null;
  reactionDay: string | null;
};

export function heatRows(surface: SurfacePayload): HeatRow[] {
  return surface.tickers.map((t) => ({
    ticker: t.ticker,
    company: t.company,
    group: t.group,
    reportIndex: t.report_session_index,
    session: t.session,
    reportDate: t.report_date,
    reactionDay: t.reaction_day,
    cells: surface.meta.sessions.map((_, i): Cell => {
      const v = t.h_norm[i];
      const value = typeof v === "number" ? toPoints(v) : null;
      const raw = t.h_raw[i];
      const why = t.null_reason[i];
      return { value, step: value === null ? null : stepOf(value), raw: typeof raw === "number" ? toPoints(raw) : null, dte: t.dte[i] ?? null, theo: t.quality[i] === "theo", reason: typeof why === "string" ? plainReason(why) : null };
    }),
  }));
}

/**
 * What the title counts: of the companies that reported and have a value both at their last close before the report and on the first
 * session after it, how many had the bigger move at the last close, and the median of before over after across those same companies.
 */
export function heatStat(surface: SurfacePayload): HeatStat & { skipped: number } {
  const reported = surface.tickers.filter((t) => t.group === "reported");
  let n = 0;
  const ratios: number[] = [];
  for (const t of reported) {
    const pre = t.last_pre_session_index === null ? undefined : t.h_norm[t.last_pre_session_index];
    const post = t.reaction_session_index === null ? undefined : t.h_norm[t.reaction_session_index];
    if (typeof pre !== "number" || typeof post !== "number" || post <= 0) continue;
    n += 1;
    if (pre > post) ratios.push(pre / post);
  }
  return { n, higher: ratios.length, ratio: median(sorted(ratios)), skipped: reported.length - n };
}

/**
 * What the grid covers, as a caption: how many companies over how many sessions, between which days, and how many of them have reported
 * or report soon (the rest have no report in the window). It is more specific than the chapter's finding, which it does not repeat.
 */
export function heatScope(surface: SurfacePayload, year?: number): string {
  const sessions = surface.meta.sessions;
  const count = (g: SurfaceTicker["group"]): number => surface.tickers.filter((t) => t.group === g).length;
  const first = sessions[0];
  const last = sessions[sessions.length - 1];
  const day = (d: string): string => (year === undefined ? formatDay(d) : formatDayIn(d, year));
  const span = first && last ? `${sessions.length}${NBSP}trading${NBSP}days, ${day(first)} to ${day(last)}` : `${sessions.length}${NBSP}trading${NBSP}days`;
  const reported = count("reported");
  const soon = count("soon");
  const done = reported === 0 ? "none have reported" : reported === 1 ? "1 has reported" : `${reported} have reported`;
  const next = soon === 0 ? "none report soon" : soon === 1 ? "1 reports soon" : `${soon} report soon`;
  return `${surface.tickers.length}${NBSP}companies over ${span}: ${done} and ${next}.`;
}

export const HEAT = {
  rowHeight: 20,
  headingHeight: 32,
  /** The column header row: session labels. */
  top: 28,
  /** Cells never get wider than this (a grid of eight sessions fills most of the plate, but 120px strips are the most that read as cells). */
  cellMax: 120,
  tickerGap: 8,
  /** The top-edge tick of the report session. */
  tick: 2,
  notch: 6,
  below: 8,
  /** Ticker labels, 12px mono. */
  tickerWidth: 52,
  /** Below this viewport width only the first two groups show, with a button for the rest. */
  phoneBelow: 640,
} as const;

export const GROUP_TITLE: Record<SurfaceTicker["group"], string> = { reported: "Reported", soon: "Reporting soon", rest: "The rest" };

export type HeatLayout = {
  width: number;
  height: number;
  cols: number;
  cellWidth: number;
  gridLeft: number;
  /** x of the middle of a column. */
  x: LinearScale;
  xLabels: { text: string; x: number }[];
  /** The rows drawn, in order, each with its top. Group headings sit between. */
  rows: { row: HeatRow; index: number; top: number }[];
  headings: { group: SurfaceTicker["group"]; text: string; top: number }[];
};

/** Which rows show: all, or on a phone before "show all" the reported and reporting-soon groups only. */
export function visibleRows(rows: readonly HeatRow[], phone: boolean, showAll: boolean): HeatRow[] {
  return phone && !showAll ? rows.filter((r) => r.group !== "rest") : [...rows];
}

export function layoutHeat(rows: readonly HeatRow[], sessions: readonly string[], width: number): HeatLayout {
  const cols = sessions.length;
  const gridLeft = HEAT.tickerWidth + HEAT.tickerGap;
  const cellWidth = cols === 0 ? 0 : Math.min(HEAT.cellMax, Math.max(1, (width - gridLeft) / cols));
  const x = linear([0, Math.max(1, cols - 1)], [gridLeft + cellWidth / 2, gridLeft + cellWidth * (cols - 0.5)]);
  const placed: HeatLayout["rows"] = [];
  const headings: HeatLayout["headings"] = [];
  let y = HEAT.top;
  let last: HeatRow["group"] | null = null;
  for (const [index, row] of rows.entries()) {
    if (row.group !== last) {
      const count = rows.filter((r) => r.group === row.group).length;
      headings.push({ group: row.group, text: `${GROUP_TITLE[row.group]}, ${count}`, top: y });
      y += HEAT.headingHeight;
      last = row.group;
    }
    placed.push({ row, index, top: y });
    y += HEAT.rowHeight;
  }
  return { width, height: y + HEAT.below, cols, cellWidth, gridLeft, x, xLabels: cols === 0 ? [] : sessionLabels(sessions, x, 0), rows: placed, headings };
}

/** The cell (as row index times columns plus column) nearest to a point, within HIT of its centre in each direction, or null. */
export function heatHit(layout: HeatLayout, px: number, py: number): number | null {
  if (layout.rows.length === 0 || layout.cols === 0) return null;
  let rowAt: HeatLayout["rows"][number] | null = null;
  let best = Infinity;
  for (const r of layout.rows) {
    const d = Math.abs(py - (r.top + HEAT.rowHeight / 2));
    if (d < best) {
      best = d;
      rowAt = r;
    }
  }
  if (!rowAt || best > HIT) return null;
  const col = Math.floor((px - layout.gridLeft) / layout.cellWidth);
  const clamped = Math.max(0, Math.min(layout.cols - 1, col));
  const centre = layout.gridLeft + (clamped + 0.5) * layout.cellWidth;
  if (Math.abs(px - centre) > Math.max(HIT, layout.cellWidth / 2)) return null;
  return rowAt.index * layout.cols + clamped;
}

/** The cell the chart opens on: the newest company to have reported (the last of its group), at its last session before the report; the first cell when none has. */
export function defaultCell(rows: readonly HeatRow[], surface: SurfacePayload): number {
  const cols = surface.meta.sessions.length;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    const t = surface.tickers.find((x) => x.ticker === row?.ticker);
    if (row?.group === "reported" && t?.last_pre_session_index != null) return i * cols + t.last_pre_session_index;
  }
  return 0;
}
