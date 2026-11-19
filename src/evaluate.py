"""Evaluation: metrics, hypothesis tests, robustness variants, tables and figures.

Why this module exists
  `src.models` fits models; this module judges them against the two things the research question
  names: the history baseline B0 (and, in the live test, the options-implied move). It produces the
  numbers, tables (reports/tables/*.csv) and figures (reports/figures/*.png) the report's Methods and
  Results sections reuse. Each function's docstring gives the formula in the course's notation
  (Detailed Notes 4, Formula Sheet) and says what the scikit-learn / SciPy function does inside.

Protocol (PLAN_DETAILS 6, EDGE_CASES D.24-D.25)
  * Default run (`python -m src.evaluate`): models are fit on the TRAIN rows (<= 2021) and
    hyperparameters are chosen on the VALIDATION rows (2022-2023). The test rows are not even
    loaded (`load_table` drops them), so a default run cannot touch them.
  * `python -m src.evaluate --final` (Dec 1 checkpoint): repeats the validation run, then
    `evaluate_test` refits each model with the SAME validation-chosen hyperparameters on train +
    validation and scores the 2024-2026 test rows once. Each final run is appended to
    reports/tables/test_run_log.csv so repeated peeking is visible.
  * Every model and B0 are scored on exactly the same rows (events with >= 4 earlier events, so B0
    exists), which keeps all comparisons paired.
  * Fit rows are purged at the split boundary (`models.known_by`): an after-close report on the last
    day of a period has its outcome on the next session, so it is not used to fit models that then
    predict that session's pre-market reports.
  * The model called "best" (plots, the |error| tests of H2, the test log) is always the one with the
    best VALIDATION score (`best_by_validation`), also in the test run. The test score never selects.

Tables written (validation_* ; the test_* twins are written by --final)
  feature_sets.csv, class_balance.csv, validation_grid.csv, validation_results.csv (regression),
  validation_classification.csv, validation_hypothesis_tests.csv, validation_robustness.csv,
  kmeans_elbow.csv, kmeans_clusters.csv, kmeans_companies.csv, selected_specs.json

Run:  python -m src.evaluate [--final] [--table PATH] [--no-cv] [--no-figures]
"""
from __future__ import annotations

import argparse
import json
import sys
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import seaborn as sns
import sklearn
from matplotlib.figure import Figure
from scipy import stats
from sklearn.metrics import (mean_absolute_error, r2_score, roc_auc_score, roc_curve,
                             root_mean_squared_error)

from . import models as M
from .config import FIGURES, OKABE_ITO, ROOT, TRAIN_END, VAL_END
from .course_stats import HEATMAP_KWARGS

TABLES_DIR = ROOT / "reports" / "tables"
ORANGE, SKY, GREEN, YELLOW, BLUE, VERMILION, PURPLE, BLACK = OKABE_ITO

# Candidate models: (family, feature set, extra ModelSpec options). Hyperparameters are tuned per
# candidate on the validation rows. 'linear_full+pca' keeps 90% of the variance (week 12).
REGRESSION_CANDIDATES = (("linear", "v0", {}), ("linear", "full", {}),
                         ("linear", "full", {"pca": 0.9}), ("knn", "v0", {}), ("knn", "full", {}),
                         ("mlp", "v0", {}), ("mlp", "full", {}))
CLASSIFICATION_CANDIDATES = (("logistic", "v0"), ("logistic", "full"), ("knn_clf", "v0"),
                             ("knn_clf", "full"), ("gnb", "v0"), ("gnb", "full"))
# Robustness variants: (name, ModelSpec overrides, row filter applied to fit AND evaluation rows).
ROBUSTNESS_VARIANTS = (
    ("raw_target", {}, None),
    ("winsorized_target", {"winsorize": True}, None),
    ("log1p_target", {"log_target": True}, None),
    ("abs_abnormal_move_target", {"target": "abs_abnormal_move"}, None),
    ("excluding_intraday", {}, lambda d: d["intraday"] == 0),
    ("excluding_2020", {}, lambda d: d["year"] != 2020),
    ("excluding_timing_conflict", {}, lambda d: d["timing_conflict"] != 1),
    ("tech_only", {}, lambda d: d["tech"] == 1),
    ("non_tech_only", {}, lambda d: d["tech"] == 0),
)
BIG_MOVE_MULTIPLE = 2.0          # big_move = abs_move > 2 * sigma20 (PLAN_DETAILS 2)
FLOAT_FORMAT = "%.6g"


# ---------------------------------------------------------------------------------------
# Metrics
# ---------------------------------------------------------------------------------------
def regression_metrics(y, pred, base=None) -> dict:
    """MAE, RMSE, R^2 and (given the baseline B0) the share of events where the model beats B0.

    With errors e_i = y_i - yhat_i over n events (Detailed Notes 4, Formula Sheet):
        MAE  = (1/n) sum |e_i|               sklearn.metrics.mean_absolute_error (a plain mean of |e|)
        RMSE = sqrt( (1/n) sum e_i^2 )       sklearn.metrics.root_mean_squared_error
        R^2  = 1 - sum e_i^2 / sum (y_i - ybar)^2    sklearn.metrics.r2_score, with ybar the mean of
               the EVALUATION y, so R^2 < 0 means worse than always predicting that mean
        share_beats_b0 = (1/n) sum 1[ |y_i - yhat_i| < |y_i - b_i| ]   (ties do not count as wins)
    where b_i is the baseline prediction. MAE is the headline metric (robust to the heavy tail);
    RMSE punishes large misses. Returns n, mae, rmse, r2 and, if `base` is given, mae_b0 and
    share_beats_b0.
    """
    y, pred = np.asarray(y, dtype=float), np.asarray(pred, dtype=float)
    # R^2 divides by sum (y - ybar)^2, which is 0 for a single event or a constant y: NaN then.
    out = {"n": int(len(y)), "mae": float(mean_absolute_error(y, pred)),
           "rmse": float(root_mean_squared_error(y, pred)),
           "r2": float(r2_score(y, pred)) if len(y) > 1 and np.ptp(y) > 0 else float("nan")}
    if base is not None:
        base = np.asarray(base, dtype=float)
        out["mae_b0"] = float(mean_absolute_error(y, base))
        out["share_beats_b0"] = float(np.mean(np.abs(y - pred) < np.abs(y - base)))
    return out


def classification_metrics(y, score, threshold: float = 0.5) -> dict:
    """Confusion matrix, accuracy, precision, recall, F1 and ROC-AUC for a binary label.

    The predicted class is 1 when score > threshold (sklearn's predict_proba rule, ties go to 0).
    From the confusion counts TN, FP, FN, TP (rows = true class, columns = predicted class, the
    orientation of sklearn.metrics.confusion_matrix):
        accuracy  = (TP + TN) / n            precision = TP / (TP + FP)
        recall    = TP / (TP + FN)           F1 = 2 * precision * recall / (precision + recall)
    A ratio with a zero denominator is reported as 0 (sklearn's zero_division=0 convention).
    ROC-AUC = P(score of a random positive > score of a random negative) + 0.5 * P(tie), the area
    under the curve of recall against false-positive rate as the threshold sweeps
    (sklearn.metrics.roc_auc_score integrates the ROC curve by the trapezoid rule, which equals this
    rank statistic); NaN when y has only one class. 0.5 is chance.
    """
    y = np.asarray(y, dtype=int)
    score = np.asarray(score, dtype=float)
    pred = (score > threshold).astype(int)
    tp = int(((y == 1) & (pred == 1)).sum())
    tn = int(((y == 0) & (pred == 0)).sum())
    fp = int(((y == 0) & (pred == 1)).sum())
    fn = int(((y == 1) & (pred == 0)).sum())

    def ratio(a, b):
        """a / b, or 0.0 when the denominator is not positive (scikit-learn's zero_division=0)."""
        return a / b if b > 0 else 0.0

    precision, recall = ratio(tp, tp + fp), ratio(tp, tp + fn)
    return {"n": int(len(y)), "n_positive": int(y.sum()), "tn": tn, "fp": fp, "fn": fn, "tp": tp,
            "accuracy": ratio(tp + tn, len(y)), "precision": precision, "recall": recall,
            "f1": ratio(2 * precision * recall, precision + recall),
            "roc_auc": float(roc_auc_score(y, score)) if len(np.unique(y)) == 2 else float("nan")}


# ---------------------------------------------------------------------------------------
# Hypothesis tests (course week 8)
# ---------------------------------------------------------------------------------------
def paired_error_tests(y, pred, base) -> dict:
    """Paired t-test and Wilcoxon signed-rank test on |error| of a model against B0.

    For each event i let d_i = |y_i - yhat_i| - |y_i - b_i| (model error minus B0 error; NEGATIVE
    means the model is better), n events, mean dbar and sample SD s_d (ddof=1).
      Paired t-test (H0: mean d = 0):  t = dbar / (s_d / sqrt(n)),  df = n - 1.
        scipy.stats.ttest_rel computes the differences, then a one-sample t-test against 0, and the
        two-sided p-value from the t distribution. We also report the one-sided p for 'model better'
        (alternative='less'), the 95% CI dbar +- t_(0.975, n-1) s_d / sqrt(n), and the effect size
        Cohen's d_z = dbar / s_d (the mean difference in SD units of the differences).
      Wilcoxon signed-rank test (no normality assumption): drop d_i = 0, rank |d_i|, then
        W+ = sum of ranks with d_i > 0 and W- = sum of ranks with d_i < 0.
        scipy.stats.wilcoxon reports min(W+, W-) for the two-sided test and takes the p-value from the
        exact distribution for small n without ties, else a normal approximation. Effect size: the
        matched-pairs rank-biserial correlation r = (W+ - W-) / (W+ + W-) in [-1, 1].
    Caveats: the errors of different events of one company, or of events on the same day, are not
    independent, so the p-values are optimistic; and many models are compared, so treat them as
    exploratory (EDGE_CASES E.29; see `holm_adjust`).
    Returns a dict (NaN where a statistic is undefined, e.g. n < 2 or all d_i = 0).
    """
    y, pred, base = (np.asarray(a, dtype=float) for a in (y, pred, base))
    e_model, e_base = np.abs(y - pred), np.abs(y - base)
    d = e_model - e_base
    n = len(d)
    nan = float("nan")
    out = {"n": n, "mean_diff": float(d.mean()) if n else nan,
           "sd_diff": float(d.std(ddof=1)) if n > 1 else nan,
           "share_model_better": float(np.mean(e_model < e_base)) if n else nan,
           "t_stat": nan, "t_df": nan, "t_p": nan, "t_p_model_better": nan, "ci_low": nan,
           "ci_high": nan, "cohens_dz": nan, "w_stat": nan, "w_p": nan, "rank_biserial": nan}
    # t = dbar / (s_d / sqrt(n)) is undefined with one pair or when all differences are equal (s_d = 0).
    if n >= 2 and out["sd_diff"] > 0:
        two = stats.ttest_rel(e_model, e_base)
        one = stats.ttest_rel(e_model, e_base, alternative="less")
        ci = two.confidence_interval()
        out.update(t_stat=float(two.statistic), t_df=float(n - 1), t_p=float(two.pvalue),
                   t_p_model_better=float(one.pvalue), ci_low=float(ci.low),
                   ci_high=float(ci.high), cohens_dz=out["mean_diff"] / out["sd_diff"])
    # scipy's wilcoxon drops the zero differences itself; `nz` repeats that so that W+ and W- can
    # be rebuilt below for the rank-biserial effect size, which scipy does not report.
    nz = d[d != 0]
    if len(nz) >= 1:
        w = stats.wilcoxon(e_model, e_base)
        ranks = stats.rankdata(np.abs(nz))             # tied |d| get the average of their ranks
        w_plus, w_minus = ranks[nz > 0].sum(), ranks[nz < 0].sum()
        out.update(w_stat=float(w.statistic), w_p=float(w.pvalue),
                   rank_biserial=float((w_plus - w_minus) / (w_plus + w_minus)))
    return out


def welch_test(a, b) -> dict:
    """Welch's two-sample t-test (unequal variances) for the difference of two group means.

    Groups a and b with sizes n1, n2, means m1, m2 and sample variances s1^2, s2^2 (ddof=1):
        t = (m1 - m2) / sqrt(s1^2/n1 + s2^2/n2)
        df = (s1^2/n1 + s2^2/n2)^2 / [ (s1^2/n1)^2/(n1 - 1) + (s2^2/n2)^2/(n2 - 1) ]   (Welch-Satterthwaite)
    scipy.stats.ttest_ind(equal_var=False) computes this and the two-sided p-value from the t
    distribution with df degrees of freedom; its confidence_interval gives the 95% CI of m1 - m2.
    Effect size: Cohen's d = (m1 - m2) / s_p with the pooled SD s_p = sqrt(((n1-1) s1^2 + (n2-1) s2^2) /
    (n1 + n2 - 2)). NaN values are dropped first. Used for H2 (tech vs non-tech abs_move, and tech vs
    non-tech |error|); events of one company are not independent, so the p-value is optimistic.
    """
    a, b = (np.asarray(x, dtype=float) for x in (a, b))
    a, b = a[~np.isnan(a)], b[~np.isnan(b)]
    nan = float("nan")
    out = {"n": len(a), "n2": len(b), "mean1": float(a.mean()) if len(a) else nan,
           "mean2": float(b.mean()) if len(b) else nan, "statistic": nan, "df": nan, "p_value": nan,
           "mean_diff": nan, "ci_low": nan, "ci_high": nan, "cohens_d": nan}
    if len(a) < 2 or len(b) < 2:
        return out
    out["mean_diff"] = out["mean1"] - out["mean2"]
    pooled = np.sqrt(((len(a) - 1) * a.var(ddof=1) + (len(b) - 1) * b.var(ddof=1))
                     / (len(a) + len(b) - 2))
    if pooled > 0:                       # both groups constant: t and Cohen's d are undefined
        res = stats.ttest_ind(a, b, equal_var=False)
        ci = res.confidence_interval()
        out.update(statistic=float(res.statistic), df=float(res.df), p_value=float(res.pvalue),
                   ci_low=float(ci.low), ci_high=float(ci.high),
                   cohens_d=out["mean_diff"] / float(pooled))
    return out


def holm_adjust(p_values) -> np.ndarray:
    """Holm-Bonferroni step-down adjustment for m tests (EDGE_CASES E.29: multiple comparisons).

    Sort the p-values ascending, p_(1) <= ... <= p_(m). The adjusted value is
        p_adj_(i) = min(1, max_{j <= i} (m - j + 1) * p_(j)),
    so the smallest p is multiplied by m (plain Bonferroni), the next by m - 1, and so on, with the
    running maximum keeping the order. Rejecting every test with p_adj < 0.05 controls the chance of
    ANY false positive at 5% and is never less powerful than Bonferroni. NaN p-values stay NaN and
    are not counted in m.
    """
    p = np.asarray(p_values, dtype=float)
    out = np.full(p.shape, np.nan)
    ok = np.flatnonzero(~np.isnan(p))
    order = ok[np.argsort(p[ok], kind="stable")]
    m = len(order)
    running = 0.0
    for rank, i in enumerate(order):
        # rank is 0-based here, so m - rank is the formula's m - j + 1 for the 1-based j.
        running = max(running, (m - rank) * p[i])
        out[i] = min(1.0, running)
    return out


def class_balance(table: pd.DataFrame) -> pd.DataFrame:
    """Share of big_move = 1 per split and group (EDGE_CASES E.28), to judge class_weight.

    Counts the events the models see (short_history events are never fitted or scored). The folds
    are chronological, so stratified shuffling is not an option (it would mix years); imbalance is
    handled instead by the class_weight grid of the logistic regression, by choosing on ROC-AUC (which
    ignores the class ratio) and by reporting precision and recall next to accuracy and two baselines.
    """
    rows = []
    table = table[table["short_history"] == 0]
    for split in ("train", "val", "test"):
        g = table[table["split"] == split]
        if g.empty:
            continue
        groups = [("all", g)] + [(str(t), g[g["tech"] == t]) for t in (0, 1) if (g["tech"] == t).any()]
        for tech, part in groups:
            rows.append({"split": split, "tech": tech, "n": len(part),
                         "big_move_rate": float(part["big_move"].mean())})
    return pd.DataFrame(rows)


# ---------------------------------------------------------------------------------------
# Scoring one set of specs on one fit / evaluation pair
# ---------------------------------------------------------------------------------------
def select_specs(train: pd.DataFrame, val: pd.DataFrame, with_cv: bool = True
                 ) -> tuple[dict[str, M.ModelSpec], dict[str, M.ModelSpec], pd.DataFrame]:
    """Choose every candidate's hyperparameters on the validation rows (fit on TRAIN only).

    Returns (regression specs, classification specs, grid table). Year-blocked CV inside train is
    computed for the grid table unless `with_cv` is False; the MLP is skipped there because its
    fits are slow and stochastic. The choice itself never looks at the CV score or the test rows.
    """
    reg, clf, grids = {}, {}, []
    for family, feature_set, extra in REGRESSION_CANDIDATES:
        g = M.tune(family, feature_set, train, val, with_cv=with_cv and family != "mlp", **extra)
        spec = M.best_spec(g)
        reg[spec.label] = spec
        grids.append(g.assign(task="regression"))
    for family, feature_set in CLASSIFICATION_CANDIDATES:
        g = M.tune(family, feature_set, train, val, with_cv=with_cv, target="big_move")
        spec = M.best_spec(g)
        clf[spec.label] = spec
        grids.append(g.assign(task="classification"))
    grid = pd.concat(grids, ignore_index=True).drop(columns="spec_json")
    return reg, clf, grid


def best_by_validation(grid: pd.DataFrame) -> tuple[str, str]:
    """(best regression model, best classifier) by VALIDATION score, from the `select_specs` grid.

    Regression: lowest validation MAE among the candidates' selected hyperparameters; classification:
    highest validation ROC-AUC. Both tables, plots and tests of a run label this model "best", and the
    test run takes it from here too, so the test set never decides which model is presented.
    """
    sel = grid[grid["selected"]]
    reg = sel[sel["task"] == "regression"].sort_values("val_score")
    clf = sel[sel["task"] == "classification"].sort_values("val_score", ascending=False)
    return reg["model"].iat[0], clf["model"].iat[0]


def evaluate_models(specs: dict[str, M.ModelSpec], fit_df: pd.DataFrame, eval_df: pd.DataFrame,
                    **overrides) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Fit each regression spec on `fit_df`, score it and B0 on `eval_df`, and test it against B0.

    `overrides` replace fields of every spec (target, winsorize, log_target), which is how the
    robustness variants reuse the validation-chosen hyperparameters without re-tuning. Returns
    (results, predictions): one row per model (B0 first) with the regression metrics, the paired
    t-test and Wilcoxon statistics against B0; and a per-event frame with y, B0 and every model's
    prediction (event_id, ticker, tech, release_date_et, y, b0, <label>...).
    """
    target = overrides.get("target", "abs_move")
    ev = M.score_rows(eval_df, target)
    y = ev[target].to_numpy(float)
    base = M.b0_predict(ev, target).to_numpy(float)
    preds = ev[["event_id", "ticker", "tech", "release_date_et"]].assign(y=y, b0=base)
    # B0 against itself: the strict "<" in share_beats_b0 would make it 0, which reads as "never
    # wins", so it is set to NaN.
    rows = [{"model": "b0", "family": "b0", "feature_set": "history", "params": "{}", "n_fit": 0,
             **regression_metrics(y, base, base), "share_beats_b0": float("nan")}]
    for label, spec in specs.items():
        spec = replace(spec, **overrides)
        fit = M.fit_rows(fit_df, target)
        row = {"model": label, "family": spec.family, "feature_set": spec.feature_set,
               "params": json.dumps(spec.to_dict()["params"], sort_keys=True), "n_fit": len(fit)}
        try:
            pred = M.predict_spec(spec, M.fit_spec(spec, fit), ev)
        except ValueError as err:                         # e.g. too few rows in a small subgroup
            rows.append({**row, "n": len(ev), "note": f"not fitted: {err}"[:120]})
            continue
        preds[label] = pred
        tests = paired_error_tests(y, pred, base)
        rows.append({**row, **regression_metrics(y, pred, base),
                     **{k: tests[k] for k in ("t_stat", "t_p", "t_p_model_better", "cohens_dz",
                                              "w_stat", "w_p", "rank_biserial")}})
    results = pd.DataFrame(rows)
    results["delta_mae_vs_b0"] = results["mae"] - results["mae_b0"]
    results["pct_mae_vs_b0"] = 100 * results["delta_mae_vs_b0"] / results["mae_b0"]
    return results, preds


def evaluate_classifiers(specs: dict[str, M.ModelSpec], fit_df: pd.DataFrame, eval_df: pd.DataFrame
                         ) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Fit each big_move classifier on `fit_df` and score it and two baselines on `eval_df`.

    Baselines: 'majority' (always the training majority class; AUC 0.5) and 'b0_rule' (predict a
    big move when B0 > 2 * sigma20, i.e. when the typical past move already exceeds the event's own
    threshold; its score is B0 / sigma20, cut at 2). Returns (results, scores): per-model metrics
    and a per-event frame of scores (event_id, y, <label>...). Rows are `score_rows` of the eval set.
    """
    fit, ev = M.fit_rows(fit_df, "big_move"), M.score_rows(eval_df, "big_move")
    y = ev["big_move"].to_numpy(int)
    scores = ev[["event_id"]].assign(y=y)
    rate = float(fit["big_move"].mean())
    ratio = (M.b0_predict(ev) / ev["sigma20"]).to_numpy(float)
    # (label, family, feature_set, params, score, threshold). Each score is on the scale of its own
    # threshold: a probability against 0.5 for the models and 'majority' (a constant score, so the
    # predicted class is the training majority), B0 / sigma20 against 2 for the B0 rule.
    entries = [("majority", "majority", "none", {}, np.full(len(ev), rate), 0.5),
               ("b0_rule", "b0_rule", "history", {}, ratio, BIG_MOVE_MULTIPLE)]
    for label, spec in specs.items():
        pipe = M.fit_spec(spec, fit)
        entries.append((label, spec.family, spec.feature_set, spec.to_dict()["params"],
                        M.predict_spec(spec, pipe, ev), 0.5))
    rows = []
    for label, family, feature_set, params, score, threshold in entries:
        scores[label] = score
        rows.append({"model": label, "family": family, "feature_set": feature_set,
                     "params": json.dumps(params, sort_keys=True), "n_fit": len(fit),
                     "threshold": threshold, **classification_metrics(y, score, threshold)})
    return pd.DataFrame(rows), scores


def hypothesis_table(results: pd.DataFrame, preds: pd.DataFrame, group_rows: pd.DataFrame,
                     best: str | None = None) -> pd.DataFrame:
    """All hypothesis tests of one evaluation in one table, with Holm-adjusted p-values.

    H1 rows: paired t-test and Wilcoxon on |error|, each model against B0 (negative mean_diff =
    model better). H2 rows: Welch tests of tech vs non-tech for (a) abs_move over `group_rows`
    (the labelled events of the run) and (b) |error| of B0 and of `best` on the evaluation rows
    ('less predictable' means a larger |error|). `best` defaults to the lowest-MAE model of `results`,
    which is only legitimate for validation results; the test run passes the model chosen on
    validation. `p_holm` adjusts across all rows of this table (EDGE_CASES E.29); with this many
    tests, read raw p-values as exploratory.
    """
    rows = []
    for label in [m for m in results["model"] if m != "b0" and m in preds.columns]:
        t = paired_error_tests(preds["y"], preds[label], preds["b0"])
        base = {"comparison": f"{label} vs b0 (|error|)", "n": t["n"], "n2": np.nan,
                "mean_diff": t["mean_diff"]}
        rows.append({"family": "H1", "test": "paired t-test (scipy.stats.ttest_rel)", **base,
                     "statistic": t["t_stat"], "df": t["t_df"], "p_value": t["t_p"],
                     "effect_size_name": "cohens_dz", "effect_size": t["cohens_dz"],
                     "ci_low": t["ci_low"], "ci_high": t["ci_high"]})
        rows.append({"family": "H1", "test": "Wilcoxon signed-rank (scipy.stats.wilcoxon)", **base,
                     "statistic": t["w_stat"], "df": np.nan, "p_value": t["w_p"],
                     "effect_size_name": "rank_biserial", "effect_size": t["rank_biserial"],
                     "ci_low": np.nan, "ci_high": np.nan})

    def welch_row(comparison, a, b):
        """One H2 row: Welch's t-test of group a against group b, in this table's column layout."""
        w = welch_test(a, b)
        return {"family": "H2", "test": "Welch t-test (scipy.stats.ttest_ind, equal_var=False)",
                "comparison": comparison, "n": w["n"], "n2": w["n2"], "mean_diff": w["mean_diff"],
                "statistic": w["statistic"], "df": w["df"], "p_value": w["p_value"],
                "effect_size_name": "cohens_d", "effect_size": w["cohens_d"],
                "ci_low": w["ci_low"], "ci_high": w["ci_high"]}

    g = group_rows.dropna(subset=["abs_move"])
    rows.append(welch_row("abs_move: tech minus non-tech", g.loc[g["tech"] == 1, "abs_move"],
                          g.loc[g["tech"] == 0, "abs_move"]))
    models_only = [m for m in results["model"] if m != "b0" and m in preds.columns]
    if best is None:
        best = results[results["model"].isin(models_only)].sort_values("mae")["model"].tolist()[:1]
    else:
        best = [best]
    for label in ["b0"] + best:
        err = (preds["y"] - preds[label]).abs()
        rows.append(welch_row(f"|error| of {label}: tech minus non-tech",
                              err[preds["tech"] == 1], err[preds["tech"] == 0]))
    out = pd.DataFrame(rows)
    out["p_holm"] = holm_adjust(out["p_value"])
    out["note"] = "exploratory: many tests, dependent events (E.29)"
    return out


def robustness_table(reg_specs: dict[str, M.ModelSpec], fit_df: pd.DataFrame, eval_df: pd.DataFrame
                     ) -> pd.DataFrame:
    """Refit and rescore every model under each robustness variant (EDGE_CASES B.13-E.26, PLAN 6).

    Variants: raw target, winsorized training target (training 1/99 limits), log1p target, the
    abs_abnormal_move target (market-adjusted, baseline hist_mean_abn8), excluding intraday
    releases, excluding 2020, excluding timing_conflict == 1 events, and tech-only / non-tech-only
    (fit and evaluate inside the group). Hyperparameters stay the validation-chosen ones (no
    re-tuning), the filter applies to the fit and the evaluation rows, and predictions are always
    compared with the RAW target on the abs_move scale. One row per (variant, model) with the
    metrics against that variant's own B0.
    """
    parts = []
    for name, overrides, keep in ROBUSTNESS_VARIANTS:
        fit_v = fit_df if keep is None else fit_df[keep(fit_df)]
        ev_v = eval_df if keep is None else eval_df[keep(eval_df)]
        res, _ = evaluate_models(reg_specs, fit_v, ev_v, **overrides)
        parts.append(res.assign(variant=name))
    out = pd.concat(parts, ignore_index=True)
    first = ["variant", "model", "n_fit", "n", "mae", "mae_b0", "delta_mae_vs_b0", "pct_mae_vs_b0",
             "rmse", "r2", "share_beats_b0", "t_p", "w_p"]
    return out[first + [c for c in ("note",) if c in out]]


# ---------------------------------------------------------------------------------------
# Figures (Okabe-Ito colours; heatmaps annot=True, fmt='.2f', cmap='coolwarm')
# ---------------------------------------------------------------------------------------
def _palette(labels) -> dict:
    """Colour per model label: B0 is always black, the others take Okabe-Ito colours in turn.

    Black is kept for B0 (and the box-plot medians), so it is not in the cycle; the cycle restarts
    after seven models. Built once per figure, so a model has the same colour in every panel.
    """
    colours = [SKY, ORANGE, GREEN, VERMILION, BLUE, PURPLE, YELLOW]
    out = {"b0": BLACK}
    for i, label in enumerate(l for l in labels if l != "b0"):
        out[label] = colours[i % len(colours)]
    return out


def _boxplot(ax, groups: dict, colours: dict, showfliers: bool = False) -> None:
    """Vertical box plot of {label: values}. Drawn with Matplotlib: seaborn 0.13.2's boxplot calls
    a Matplotlib argument (`vert`) that is deprecated since Matplotlib 3.11."""
    parts = ax.boxplot(list(groups.values()), tick_labels=list(groups), orientation="vertical",
                       patch_artist=True, showfliers=showfliers, flierprops={"markersize": 3},
                       medianprops={"color": BLACK})
    for patch, label in zip(parts["boxes"], groups):
        patch.set_facecolor(colours[label])


def _subplots(nrows: int = 1, ncols: int = 1, figsize=(6, 4), **kwargs):
    """A Figure and its axes made WITHOUT pyplot: importing this module must not switch the Matplotlib
    backend (it would break inline figures in the notebooks) and no figure stays open after saving."""
    fig = Figure(figsize=figsize)
    return fig, fig.subplots(nrows, ncols, **kwargs)


def _save(fig, path: Path) -> Path:
    """Write a figure as a 150-dpi PNG, creating the folder, and return the path.

    bbox_inches="tight" so rotated tick labels and the suptitle are not cut off.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=150, bbox_inches="tight")
    return path


def plot_error_distributions(preds: pd.DataFrame, models: list[str], path: Path, title: str) -> Path:
    """|error| of B0 and the models: overlaid histograms (B0 vs the first model) and box plots."""
    labels = ["b0"] + [m for m in models if m in preds.columns]
    err = {m: (preds["y"] - preds[m]).abs() * 100 for m in labels}
    colours = _palette(labels)
    fig, (ax1, ax2) = _subplots(1, 2, figsize=(11, 4.2), gridspec_kw={"width_ratios": [1, 1.3]})
    # Axis ends at the largest 99th percentile and errors beyond it are piled into the last bin
    # (clip below), so a few huge misses do not stretch the histogram flat.
    top = max(e.quantile(0.99) for e in err.values())
    bins = np.linspace(0, top, 30)
    for m in labels[:2]:
        ax1.hist(err[m].clip(upper=top), bins=bins, alpha=0.6, color=colours[m], label=m)
    ax1.set(xlabel="absolute error (percentage points)", ylabel="events",
            title="Error distribution: B0 vs best model")
    ax1.legend()
    _boxplot(ax2, err, colours)
    ax2.set(ylabel="absolute error (percentage points)", title="All models (outliers hidden)")
    ax2.tick_params(axis="x", rotation=40)
    for tick in ax2.get_xticklabels():
        tick.set_ha("right")
    fig.suptitle(title)
    return _save(fig, path)


def plot_pred_vs_actual(preds: pd.DataFrame, model: str, path: Path, title: str) -> Path:
    """Predicted vs actual abs_move for B0 and `model`, with the y = x line (perfect prediction)."""
    fig, axes = _subplots(1, 2, figsize=(10, 4.6), sharex=True, sharey=True)
    colours = _palette(["b0", model])
    # Both axes stop at the 99.5th percentile of the actual moves, so the few extreme events fall
    # outside the view instead of squashing the bulk (they are cut off, not removed from the data).
    top = 100 * float(preds["y"].quantile(0.995))
    for ax, m in zip(axes, ("b0", model)):
        mask = preds["tech"] == 1
        ax.scatter(100 * preds.loc[~mask, m], 100 * preds.loc[~mask, "y"], s=14, alpha=0.6,
                   color=SKY, label="non-tech")
        ax.scatter(100 * preds.loc[mask, m], 100 * preds.loc[mask, "y"], s=14, alpha=0.6,
                   color=ORANGE, label="tech")
        ax.plot([0, top], [0, top], color=colours[m], lw=1.2, label="perfect")
        ax.set(xlim=(0, top), ylim=(0, top), xlabel=f"predicted abs_move, {m} (%)", title=m)
    axes[0].set_ylabel("actual abs_move (%)")
    axes[0].legend()
    fig.suptitle(title)
    return _save(fig, path)


def plot_confusion(counts: dict, path: Path, title: str) -> Path:
    """Row-normalised confusion matrix heatmap (each row sums to 1: recall of each true class).

    Counts are in the results table; the heatmap shows rates because a count with fmt='.2f' would
    print as '41.00' and class sizes differ.
    """
    cm = np.array([[counts["tn"], counts["fp"]], [counts["fn"], counts["tp"]]], dtype=float)
    rates = cm / np.maximum(cm.sum(axis=1, keepdims=True), 1)     # max(.., 1): an empty row stays 0
    fig, ax = _subplots(figsize=(4.8, 4))
    names = ["no big move", "big move"]
    sns.heatmap(rates, xticklabels=names, yticklabels=names, vmin=0, vmax=1, ax=ax, **HEATMAP_KWARGS)
    ax.set(xlabel="predicted", ylabel="actual", title=title)
    return _save(fig, path)


def plot_roc(scores: pd.DataFrame, models: list[str], path: Path, title: str) -> Path:
    """ROC curves (recall vs false-positive rate) of the baselines and classifiers; diagonal = chance."""
    fig, ax = _subplots(figsize=(5.2, 4.6))
    colours = _palette(models)
    for m in models:
        fpr, tpr, _ = roc_curve(scores["y"], scores[m])
        ax.plot(fpr, tpr, color=colours[m], label=f"{m} (AUC {roc_auc_score(scores['y'], scores[m]):.2f})")
    ax.plot([0, 1], [0, 1], color=BLACK, ls=":", lw=1)
    ax.set(xlabel="false-positive rate", ylabel="recall (true-positive rate)", title=title)
    ax.legend(fontsize=7, loc="lower right")
    return _save(fig, path)


def plot_elbow(curve: pd.DataFrame, k: int, path: Path) -> Path:
    """Inertia (elbow) and silhouette against k for the company-profile k-means; chosen k marked."""
    fig, (ax1, ax2) = _subplots(1, 2, figsize=(9, 3.8))
    ax1.plot(curve["k"], curve["inertia"], marker="o", color=BLUE)
    ax1.axvline(k, color=VERMILION, ls="--", label=f"elbow k = {k}")
    ax1.set(xlabel="k (clusters)", ylabel="inertia (within-cluster sum of squares)",
            title="Elbow plot")
    ax1.legend()
    ax2.plot(curve["k"], curve["silhouette"], marker="o", color=GREEN)
    ax2.axvline(k, color=VERMILION, ls="--")
    ax2.set(xlabel="k (clusters)", ylabel="mean silhouette", title="Silhouette")
    return _save(fig, path)


def plot_cluster_profiles(profiles: pd.DataFrame, labels, path: Path) -> Path:
    """Company clusters: scatter of mean vs SD of |move| and a heatmap of standardised cluster means."""
    p = profiles.assign(cluster=np.asarray(labels))
    z = p[M.PROFILE_COLUMNS].copy()
    z = (z - z.mean()) / z.std(ddof=0)                    # same scaling the k-means used
    heat = z.groupby(p["cluster"]).mean()
    heat.index = [f"cluster {c} (n={n})" for c, n in p["cluster"].value_counts().sort_index().items()]
    fig, (ax1, ax2) = _subplots(1, 2, figsize=(11, 4.2), gridspec_kw={"width_ratios": [1.2, 1]})
    colours = [ORANGE, SKY, GREEN, VERMILION, BLUE, PURPLE, YELLOW, BLACK]
    for c in sorted(p["cluster"].unique()):
        g = p[p["cluster"] == c]
        ax1.scatter(100 * g["mean_abs_move"], 100 * g["sd_abs_move"], s=30 + 25 * g["tech"],
                    color=colours[c % len(colours)], label=f"cluster {c}", edgecolor=BLACK, lw=0.4)
    ax1.set(xlabel="mean |move| (%)", ylabel="SD of |move| (%)",
            title="Company profiles (large dot = tech)")
    ax1.legend(fontsize=8)
    sns.heatmap(heat, ax=ax2, center=0, **HEATMAP_KWARGS)       # z-scores: 0 = the average company
    ax2.set(title="Standardised cluster means (z-scores)")
    ax2.tick_params(axis="x", rotation=30)
    return _save(fig, path)


def plot_tech_vs_nontech(rows: pd.DataFrame, path: Path) -> Path:
    """Box plot of abs_move for tech (NDXT) and non-tech companies (H2), outliers shown."""
    d = rows.dropna(subset=["abs_move"])
    groups = {"non-tech": 100 * d.loc[d["tech"] == 0, "abs_move"],
              "tech": 100 * d.loc[d["tech"] == 1, "abs_move"]}
    fig, ax = _subplots(figsize=(5, 4.2))
    _boxplot(ax, groups, {"non-tech": SKY, "tech": ORANGE}, showfliers=True)
    ax.set(xlabel="", ylabel="earnings-day |move| (%)", title="H2: tech vs non-tech")
    return _save(fig, path)


# ---------------------------------------------------------------------------------------
# Full runs
# ---------------------------------------------------------------------------------------
def _write(df: pd.DataFrame, name: str, tables_dir: Path) -> None:
    """Write a result table as CSV (no index) into `tables_dir`, creating the folder.

    Floats use FLOAT_FORMAT ("%.6g", six significant digits), which keeps the files compact.
    """
    tables_dir.mkdir(parents=True, exist_ok=True)
    df.to_csv(tables_dir / name, index=False, float_format=FLOAT_FORMAT)


def _evaluate_split(tag: str, reg: dict, clf: dict, fit_df: pd.DataFrame, eval_df: pd.DataFrame,
                    group_rows: pd.DataFrame, tables_dir: Path, figures_dir: Path | None,
                    best: str, best_clf: str) -> dict:
    """Score the chosen specs on one evaluation set; write the {tag}_* tables and figures.

    `best` and `best_clf` are the validation-chosen regression model and classifier
    (`best_by_validation`): they only decide what is plotted and which |error| H2 tests are run.
    """
    results, preds = evaluate_models(reg, fit_df, eval_df)
    cls_results, cls_scores = evaluate_classifiers(clf, fit_df, eval_df)
    if best not in preds.columns or best_clf not in set(cls_results["model"]):
        raise ValueError(f"best models {best!r} / {best_clf!r} were not fitted on this split")
    hyp = hypothesis_table(results, preds, group_rows, best=best)
    robust = robustness_table(reg, fit_df, eval_df)
    _write(results, f"{tag}_results.csv", tables_dir)
    _write(cls_results, f"{tag}_classification.csv", tables_dir)
    _write(hyp, f"{tag}_hypothesis_tests.csv", tables_dir)
    _write(robust, f"{tag}_robustness.csv", tables_dir)
    if figures_dir is not None:
        label = {"validation": "validation 2022-2023", "test": "test 2024-2026"}.get(tag, tag)
        models = [best] + [m for m in results["model"] if m not in ("b0", best)]
        plot_error_distributions(preds, models, figures_dir / f"{tag}_error_distributions.png",
                                 f"Absolute error, {label}")
        plot_pred_vs_actual(preds, best, figures_dir / f"{tag}_pred_vs_actual.png",
                            f"Predicted vs actual abs_move, {label}")
        plot_confusion(cls_results.set_index("model").loc[best_clf].to_dict(),
                       figures_dir / f"{tag}_confusion_matrix.png", f"big_move, {best_clf}")
        plot_roc(cls_scores, ["majority", "b0_rule", best_clf], figures_dir / f"{tag}_roc.png",
                 f"ROC, {label}")
    return {"results": results, "preds": preds, "classification": cls_results,
            "class_scores": cls_scores, "hypothesis": hyp, "robustness": robust,
            "best_regression": best, "best_classification": best_clf}


def run_validation(table: pd.DataFrame, tables_dir=None, figures_dir=None, with_cv: bool = True,
                   make_figures: bool = True) -> dict:
    """Default run: tune on validation (fit on train), score on validation, write tables and figures.

    `table` comes from `models.load_table` / `models.prepare_table` (parsed dates, `year`). Only its
    train and val rows are used (any test rows are ignored, whatever the caller loaded). Writes the
    validation_* tables, the k-means tables, feature_sets.csv, class_balance.csv and
    selected_specs.json (the specs `evaluate_test` and `src.models.freeze` use). Returns a dict with
    the result tables, the predictions, the chosen specs and the k-means output.
    """
    tables_dir = Path(tables_dir) if tables_dir else TABLES_DIR
    figures_dir = (Path(figures_dir) if figures_dir else FIGURES) if make_figures else None
    seen = M.split_rows(table, "train", "val")                  # test rows are never used here
    train = M.known_by(M.split_rows(seen, "train"), TRAIN_END)  # outcomes known at the end of train
    val = M.split_rows(seen, "val")
    reg, clf, grid = select_specs(train, val, with_cv=with_cv)
    best, best_clf = best_by_validation(grid)

    out = _evaluate_split("validation", reg, clf, train, val, seen, tables_dir, figures_dir,
                          best, best_clf)
    out.update(reg_specs=reg, clf_specs=clf, grid=grid)

    profiles = M.company_profiles(train)
    curve = M.kmeans_curve(profiles)
    k = M.elbow_k(curve)
    km = M.kmeans_pipeline(k).fit(profiles[M.PROFILE_COLUMNS].to_numpy(float))
    labels = km.named_steps["kmeans"].labels_
    clusters = M.describe_clusters(profiles, labels)
    out.update(profiles=profiles.assign(cluster=labels), elbow=curve, k=k, clusters=clusters)

    _write(M.feature_table(), "feature_sets.csv", tables_dir)
    _write(class_balance(seen), "class_balance.csv", tables_dir)
    _write(grid, "validation_grid.csv", tables_dir)
    _write(curve.assign(chosen=curve["k"] == k), "kmeans_elbow.csv", tables_dir)
    _write(clusters, "kmeans_clusters.csv", tables_dir)
    _write(out["profiles"], "kmeans_companies.csv", tables_dir)
    selected = {"regression": {k_: s.to_dict() for k_, s in reg.items()},
                "classification": {k_: s.to_dict() for k_, s in clf.items()},
                "best_regression": out["best_regression"],
                "best_classification": out["best_classification"],
                "n_train": int(len(train)), "n_val": int(len(val))}
    # temp file + rename: the web app reads this file while `evaluate` may be rewriting it
    specs_path = tables_dir / "selected_specs.json"
    specs_tmp = specs_path.with_name(specs_path.name + ".tmp")
    specs_tmp.write_text(json.dumps(selected, indent=2) + "\n", encoding="utf-8")
    specs_tmp.replace(specs_path)
    if figures_dir is not None:
        plot_elbow(curve, k, figures_dir / "kmeans_elbow.png")
        plot_cluster_profiles(profiles, labels, figures_dir / "kmeans_cluster_profiles.png")
        plot_tech_vs_nontech(seen, figures_dir / "tech_vs_nontech.png")
    return out


def evaluate_test(table: pd.DataFrame, final: bool = False, tables_dir=None, figures_dir=None,
                  with_cv: bool = True, make_figures: bool = True) -> dict:
    """Score the 2024-2026 TEST rows once (EDGE_CASES D.25). Refuses to run unless final=True.

    1. Hyperparameters AND the "best" model are chosen exactly as in the validation run: fit on
       train, pick on val. The test rows play no part in either choice.
    2. Each chosen model is refit on train + validation (events whose outcome is known by 2023-12-31;
       winsor limits, imputer medians and scalers are learned from those rows only) and predicts the
       test rows.
    3. The test_* tables and figures are written and the run is appended to test_run_log.csv.
    `with_cv` is accepted for symmetry with `run_validation` and ignored (the CV column is not
    recomputed). The live model is a different fit (more data, up to the freeze date); see the
    `src.models` docstring.
    """
    if not final:
        raise PermissionError("the test set is frozen until the final evaluation; pass final=True "
                              "(python -m src.evaluate --final)")
    tables_dir = Path(tables_dir) if tables_dir else TABLES_DIR
    figures_dir = (Path(figures_dir) if figures_dir else FIGURES) if make_figures else None
    train, val, test = (M.split_rows(table, s) for s in ("train", "val", "test"))
    if test.empty:
        raise ValueError("the table has no test rows; load it with include_test=True")
    reg, clf, grid = select_specs(M.known_by(train, TRAIN_END), val, with_cv=False)
    best, best_clf = best_by_validation(grid)
    # Train + validation purged at VAL_END: a report released on or just before it can react after
    # it (an after-close report on the last session of 2023 reacts in 2024), and that outcome
    # belongs to the test period, so it must not be fitted on.
    fit_df = M.known_by(M.split_rows(table, "train", "val"), VAL_END)
    out = _evaluate_split("test", reg, clf, fit_df, test, table, tables_dir, figures_dir,
                          best, best_clf)
    res = out["results"].set_index("model")
    log = pd.DataFrame([{
        "run_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "n_fit_rows": len(M.fit_rows(fit_df, "abs_move")), "n_test_rows": int(res.loc["b0", "n"]),
        "best_regression": out["best_regression"], "mae_b0": float(res.loc["b0", "mae"]),
        "mae_best": float(res.loc[out["best_regression"], "mae"]),
        "scikit_learn": sklearn.__version__}])
    log_path = tables_dir / "test_run_log.csv"
    log.to_csv(log_path, mode="a", header=not log_path.exists(), index=False,
               float_format=FLOAT_FORMAT)
    return out


def main(argv: list[str] | None = None) -> int:
    """`python -m src.evaluate [--final]`: the validation run, plus the test run with --final."""
    parser = argparse.ArgumentParser(description="Validate the models; --final also scores the test set.")
    parser.add_argument("--final", action="store_true",
                        help="ALSO score the frozen 2024-2026 test set (once, at the Dec 1 checkpoint)")
    parser.add_argument("--table", default=None, help="model_table.csv path (default data/processed)")
    parser.add_argument("--tables-dir", default=None, help="output folder for CSV tables")
    parser.add_argument("--figures-dir", default=None, help="output folder for PNG figures")
    parser.add_argument("--no-cv", action="store_true", help="skip the year-blocked CV column")
    parser.add_argument("--no-figures", action="store_true")
    args = parser.parse_args(argv)

    table = M.load_table(args.table, include_test=args.final)     # test rows only for --final
    common = dict(tables_dir=args.tables_dir, figures_dir=args.figures_dir,
                  with_cv=not args.no_cv, make_figures=not args.no_figures)
    out = run_validation(table, **common)
    _print_summary("validation", out)
    if args.final:
        out = evaluate_test(table, final=True, **common)
        _print_summary("TEST", out)
    return 0


def _print_summary(tag: str, out: dict) -> None:
    """Print one run's regression and classification result tables to the console.

    `tag` labels the run ('validation' or 'TEST'); `out` is the dict from `run_validation` or
    `evaluate_test`. The MAE columns are fractions, so 0.04 means 4 percentage points.
    """
    cols = ["model", "n", "mae", "rmse", "r2", "share_beats_b0", "pct_mae_vs_b0", "t_p"]
    print(f"\n== {tag}: regression (abs_move), MAE in fractions (0.04 = 4 percentage points) ==")
    print(out["results"][cols].to_string(index=False, float_format=lambda v: f"{v:.4f}"))
    cols = ["model", "n", "accuracy", "precision", "recall", "f1", "roc_auc"]
    print(f"\n== {tag}: big_move classification ==")
    print(out["classification"][cols].to_string(index=False, float_format=lambda v: f"{v:.3f}"))


if __name__ == "__main__":
    sys.exit(main())
