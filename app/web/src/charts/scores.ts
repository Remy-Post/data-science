import { axisTicks, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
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

// The three marks sit in lanes (B0 8px above the mark line, v0 on it, options 8px below), as in the ledger, so a tie never hides one.
export const SCORE_AXIS = { height: 96, top: 28, markY: 24, lane: 8, axisBottom: 52, inset: 8 } as const;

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

export type ScoreAxis = {
  width: number;
  height: number;
  upper: number;
  ticks: number[];
  x: LinearScale;
  plot: { left: number; right: number };
  marks: { key: ModelKey; x: number; y: number; value: number }[];
};

/** The shared axis: 0 to the largest score rounded up to a whole point, the three marks at their true positions. */
export function layoutScoreAxis(items: readonly ScoreItem[], width: number): ScoreAxis {
  const largest = Math.max(0, ...items.map((i) => i.mae ?? 0));
  const upper = niceUpper(largest, 1);
  const left = SCORE_AXIS.inset;
  const right = Math.max(left + 1, width - SCORE_AXIS.inset);
  const x = linear([0, upper], [left, right]);
  const lane: Record<ModelKey, number> = { B0: -SCORE_AXIS.lane, v0: 0, implied: SCORE_AXIS.lane };
  const marks = items.flatMap((i) => (i.mae === null ? [] : [{ key: i.key, x: x(i.mae), y: SCORE_AXIS.markY + lane[i.key], value: i.mae }]));
  return { width, height: SCORE_AXIS.height, upper, ticks: axisTicks(upper), x, plot: { left, right }, marks };
}

/** "B0 3.44": a score as the table and the readout print it. */
export const scoreName = (key: ModelKey): string => MODELS[key].name;
