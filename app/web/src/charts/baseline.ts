import { toPoints } from "./geometry";
import type { ValidationPayload } from "./types";

const FAMILY: Record<string, string> = { linear: "Linear", knn: "Nearest neighbours", mlp: "Neural network" };
const FAMILY_WORDS: Record<string, string> = { linear: "the linear model", knn: "the nearest-neighbours model", mlp: "the neural-network model" };

export type BaselineRow = {
  model: string;
  /** "Linear, v0 features". */
  label: string;
  /** The model in words, for a sentence: "the linear model on v0 features". */
  words: string;
  /** The family and the features on their own, for a two-line table cell: "Linear", "v0 features". */
  family: string;
  features: string;
  /** Mean absolute error minus the baseline's, in percentage points (negative: better). */
  diff: number;
  /** The 95% interval of that difference in percentage points, or null when the API did not supply one. */
  low: number | null;
  high: number | null;
  /** The paired t-test p-value. */
  p: number | null;
  /** The same p-value adjusted for the seven models compared at once (Holm). */
  pHolm: number | null;
  n: number;
  /** Mean absolute error, percentage points. */
  mae: number | null;
  /** Percent of the baseline's error the model saves (negative) or adds (positive), as the API reports it. */
  pctVsB0: number | null;
  frozen: boolean;
};

/** "the linear model on v0 features"; "the neural-network model on all features and PCA". */
export function modelWords(model: string, family: string, featureSet: string): string {
  const pca = model.endsWith("+pca");
  const features = featureSet === "full" ? "all features" : `${featureSet} features`;
  return `${FAMILY_WORDS[family] ?? family} on ${features}${pca ? " and PCA" : ""}`;
}

/** "linear_full+pca" is "Linear, all features and PCA". */
export function modelLabel(model: string, family: string, featureSet: string): string {
  const pca = model.endsWith("+pca");
  const features = featureSet === "full" ? "all features" : `${featureSet} features`;
  return `${FAMILY[family] ?? family}, ${features}${pca ? " and PCA" : ""}`;
}

/**
 * One row per model (the baseline is the zero line), joined with its paired t-test for the interval, sorted by error:
 * best first.
 */
export function baselineRows(validation: ValidationPayload): BaselineRow[] {
  const base = validation.regression.find((r) => r.model === "b0");
  const rows: BaselineRow[] = [];
  for (const r of validation.regression) {
    if (r.model === "b0" || r.family === "b0") continue;
    const test = validation.tests.find((t) => t.test.startsWith("paired t-test") && t.comparison.startsWith(`${r.model} vs b0`));
    const fromMae = r.mae !== null && base?.mae !== null && base?.mae !== undefined ? toPoints(r.mae - base.mae) : null;
    const diff = test?.mean_diff != null ? toPoints(test.mean_diff) : fromMae;
    if (diff === null) continue;
    rows.push({
      model: r.model,
      label: modelLabel(r.model, r.family, r.feature_set),
      words: modelWords(r.model, r.family, r.feature_set),
      family: FAMILY[r.family] ?? r.family,
      features: `${r.feature_set === "full" ? "all features" : `${r.feature_set} features`}${r.model.endsWith("+pca") ? " and PCA" : ""}`,
      diff,
      low: test?.ci95_low != null ? toPoints(test.ci95_low) : null,
      high: test?.ci95_high != null ? toPoints(test.ci95_high) : null,
      p: test?.p_value ?? r.t_p,
      pHolm: test?.p_holm ?? null,
      n: test?.n ?? r.n,
      mae: r.mae !== null ? toPoints(r.mae) : null,
      pctVsB0: r.pct_mae_vs_b0,
      frozen: r.frozen_for_live_test,
    });
  }
  return rows.sort((a, b) => a.diff - b.diff);
}

/** The adjusted p-value a model's test has to stay under, because seven models are compared at once. */
export const HOLM_LEVEL = 0.05;

/**
 * Does this model beat the baseline? Only if its whole 95% interval lies left of zero and its Holm-adjusted p-value is
 * under {@link HOLM_LEVEL} (docs/v1/CHARTS.md, chart 7). No interval or no adjusted p-value means it cannot be shown.
 */
export function beatsBaseline(row: BaselineRow): boolean {
  if (row.diff >= 0 || row.high === null || row.pHolm === null) return false;
  return row.high < 0 && row.pHolm < HOLM_LEVEL;
}
