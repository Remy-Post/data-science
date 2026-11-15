import { FONT, textWidth } from "../lib/textWidth";
import { HIT, axisTicks, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
import { MODELS, MODEL_KEYS, RANKING_MINIMUM, type ModelKey, type Scoreboard } from "./types";

// Chart 2, the scoreboard (docs/v1/CHARTS.md): three scores in one row and one axis under them, from 0 to the largest
// score, with the three marks on it, so the gaps are seen at their true size.

export type ScoreItem = {
  key: ModelKey;
  /** Mean miss on the reports all three called, percentage points; null when there is none. */
  mae: number | null;
  /** The same predictor on every report it predicted: n, mean miss, unconfirmed. */
  own: { n: number; mae: number | null; unconfirmed: number };
  /** True only from {@link RANKING_MINIMUM} common reports on, and only for the smallest miss. */
  best: boolean;
};

/** How each row names its predictor: the mark's short name, then what it is. */
export const SCORE_NAMES: Record<ModelKey, string> = { B0: "B0, each stock\u2019s own history", v0: "v0, the linear model", implied: "Options, the options market" };

/**
 * Three rows on one shared axis: the mark and name above, a hairline from zero to the mark at its value, the value at the
 * right in the serif. Each row is `row` tall; `cy` is where the hairline runs inside it.
 */
export const SCORE = { row: 76, top: 4, nameY: 18, cy: 52, strip: 28, valueCol: 108, inset: 8, below: 44 } as const;

/**
 * The scores in display order. Under twenty common reports they keep the fixed order (nothing is ranked, and an order
 * would read as a ranking); from twenty on they are sorted best first and the best is flagged.
 */
export function scoreItems(board: Pick<Scoreboard, "common" | "own">): ScoreItem[] {
  const ranked = board.common.n >= RANKING_MINIMUM;
  const items = MODEL_KEYS.map((key): ScoreItem => {
    const mae = board.common.mae[key];
    const own = board.own[key];
    return {
      key,
      mae: typeof mae === "number" ? toPoints(mae) : null,
      own: { n: own?.n ?? 0, mae: typeof own?.mae === "number" ? toPoints(own.mae) : null, unconfirmed: own?.n_unconfirmed ?? 0 },
      best: false,
    };
  });
  if (!ranked) return items;
  const sorted = [...items].sort((a, b) => (a.mae ?? Infinity) - (b.mae ?? Infinity));
  const best = sorted[0]?.mae;
  return sorted.map((item) => ({ ...item, best: best !== null && best !== undefined && item.mae !== null && item.mae - best < 1e-9 }));
}

export type ScoreRowLayout = {
  index: number;
  item: ScoreItem;
  top: number;
  /** Baseline of the name line, and the centre of the hairline strip. */
  nameY: number;
  cy: number;
  /** The mark at the score, or null with no score. */
  mark: { x: number; y: number } | null;
};

export type ScoreLayout = {
  width: number;
  height: number;
  upper: number;
  ticks: number[];
  x: LinearScale;
  plot: { left: number; right: number };
  axisY: number;
  rows: ScoreRowLayout[];
};

/** The shared axis: 0 to the largest score rounded up to a whole point, each mark at its true position on its own row. */
export function layoutScores(items: readonly ScoreItem[], width: number): ScoreLayout {
  const largest = Math.max(0, ...items.map((i) => i.mae ?? 0));
  const upper = niceUpper(largest, 1);
  const left = SCORE.inset;
  const right = Math.max(left + 1, width - SCORE.valueCol);
  const x = linear([0, upper], [left, right]);
  const rows = items.map((item, index): ScoreRowLayout => {
    const top = SCORE.top + index * SCORE.row;
    const cy = top + SCORE.cy;
    return { index, item, top, nameY: top + SCORE.nameY, cy, mark: item.mae === null ? null : { x: x(item.mae), y: cy } };
  });
  const axisY = SCORE.top + items.length * SCORE.row;
  return { width, height: axisY + SCORE.below, upper, ticks: axisTicks(upper), x, plot: { left, right }, axisY, rows };
}

/** How far a row's name reaches: its 20px mark, then the name as the browser draws it (15px, medium). */
const nameReach = (key: ModelKey): number => 20 + textWidth(SCORE_NAMES[key], FONT.sans(500, 15));

/**
 * The row a pointer picks: within 24px of a mark, or on the row's own name text. Nothing else (its value and the empty
 * room beside it pick nothing).
 */
export function scoreHit(layout: ScoreLayout, px: number, py: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const r of layout.rows) {
    const onName = px <= nameReach(r.item.key) && py >= r.nameY - 14 && py <= r.nameY + 4;
    let d = onName ? 0 : Infinity;
    if (r.mark) d = Math.min(d, Math.hypot(r.mark.x - px, r.mark.y - py));
    if (d < bestD) {
      best = r.index;
      bestD = d;
    }
  }
  return best !== null && bestD <= HIT ? best : null;
}

/** "B0 3.44": a score as the table and the readout print it. */
export const scoreName = (key: ModelKey): string => MODELS[key].name;
