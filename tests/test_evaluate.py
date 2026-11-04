"""Unit tests for src.evaluate: metrics, hypothesis tests, robustness, test-set protection, outputs.

Metrics and tests are checked against independent hand computations (NumPy formulas written out in
the test, not the scipy/sklearn call the code uses). The protocol tests prove the leakage rules at
the system level: a default run never fits or predicts a test row, the test set is scored only by
`evaluate_test(final=True)` / `--final`, and that run fits on train + validation only.
"""
from __future__ import annotations

import json
import subprocess
import sys

import numpy as np
import pandas as pd
import pytest
from scipy import stats
from sklearn.metrics import (accuracy_score, confusion_matrix, f1_score, precision_score,
                             recall_score, roc_auc_score)

from src import evaluate as E
from src import models as M
from src.config import OKABE_ITO, ROOT
from tests.test_models import synthetic_table


@pytest.fixture(scope="module")
def table() -> pd.DataFrame:
    return M.prepare_table(synthetic_table(), include_test=True)


# ------------------------------------------------------------------------------- metrics
def test_regression_metrics_match_hand_computation():
    y = np.array([0.10, 0.20, 0.30, 0.40])
    pred = np.array([0.12, 0.15, 0.33, 0.50])
    base = np.array([0.20, 0.20, 0.20, 0.20])
    e = y - pred
    m = E.regression_metrics(y, pred, base)
    assert m["n"] == 4 and m["mae"] == pytest.approx(np.abs(e).mean())
    assert m["rmse"] == pytest.approx(np.sqrt((e ** 2).mean()))
    assert m["r2"] == pytest.approx(1 - (e ** 2).sum() / ((y - y.mean()) ** 2).sum())
    assert m["mae_b0"] == pytest.approx(np.abs(y - base).mean())
    # |e_model| = .02 .05 .03 .10 ; |e_b0| = .10 .00 .10 .20 -> the model wins events 1, 3, 4
    assert m["share_beats_b0"] == pytest.approx(3 / 4)


def test_r2_is_negative_for_a_model_worse_than_the_mean_and_nan_for_constant_y():
    y = np.array([1.0, 2.0, 3.0])
    assert E.regression_metrics(y, [3.0, 3.0, 0.0])["r2"] < 0
    assert np.isnan(E.regression_metrics([1.0, 1.0], [1.0, 2.0])["r2"])
    assert "share_beats_b0" not in E.regression_metrics(y, y)


def test_ties_do_not_count_as_beating_b0():
    m = E.regression_metrics([1.0, 2.0], [1.5, 2.5], base=[1.5, 2.5])
    assert m["share_beats_b0"] == 0.0


def test_classification_metrics_match_hand_counts_and_sklearn():
    y = np.array([1, 1, 1, 0, 0, 0, 0, 1])
    score = np.array([0.9, 0.8, 0.3, 0.6, 0.2, 0.1, 0.4, 0.7])
    m = E.classification_metrics(y, score)
    # predicted (score > .5): 1 1 0 1 0 0 0 1  -> TP 3, FN 1, FP 1, TN 3
    assert (m["tp"], m["fn"], m["fp"], m["tn"]) == (3, 1, 1, 3)
    assert m["accuracy"] == pytest.approx(6 / 8) and m["precision"] == pytest.approx(3 / 4)
    assert m["recall"] == pytest.approx(3 / 4) and m["f1"] == pytest.approx(0.75)
    pos, neg = score[y == 1], score[y == 0]
    wins = sum((p > n) + 0.5 * (p == n) for p in pos for n in neg)        # AUC by counting pairs
    assert m["roc_auc"] == pytest.approx(wins / (len(pos) * len(neg)))
    pred = (score > 0.5).astype(int)
    assert m["accuracy"] == accuracy_score(y, pred) and m["precision"] == precision_score(y, pred)
    assert m["recall"] == recall_score(y, pred) and m["f1"] == pytest.approx(f1_score(y, pred))
    assert m["roc_auc"] == pytest.approx(roc_auc_score(y, score))
    assert confusion_matrix(y, pred).ravel().tolist() == [m["tn"], m["fp"], m["fn"], m["tp"]]


def test_classification_metrics_zero_division_threshold_and_single_class():
    m = E.classification_metrics([1, 0, 1], [0.1, 0.2, 0.3])               # never predicts a big move
    assert m["precision"] == 0.0 and m["recall"] == 0.0 and m["f1"] == 0.0 and m["tp"] == 0
    assert E.classification_metrics([1, 0], [2.5, 1.5], threshold=2.0)["tp"] == 1
    assert np.isnan(E.classification_metrics([1, 1], [0.2, 0.9])["roc_auc"])


# ------------------------------------------------------------------------ hypothesis tests
def test_paired_error_tests_match_manual_formulae():
    rng = np.random.default_rng(3)
    y = rng.uniform(0.02, 0.2, 40)
    pred = y + rng.normal(0, 0.02, 40)
    base = y + rng.normal(0, 0.03, 40)
    d = np.abs(y - pred) - np.abs(y - base)
    n = len(d)
    t = d.mean() / (d.std(ddof=1) / np.sqrt(n))
    res = E.paired_error_tests(y, pred, base)
    assert res["n"] == n and res["mean_diff"] == pytest.approx(d.mean())
    assert res["sd_diff"] == pytest.approx(d.std(ddof=1))
    assert res["t_stat"] == pytest.approx(t) and res["t_df"] == n - 1
    assert res["t_p"] == pytest.approx(2 * stats.t.sf(abs(t), n - 1))
    assert res["t_p_model_better"] == pytest.approx(stats.t.cdf(t, n - 1))
    half = stats.t.ppf(0.975, n - 1) * d.std(ddof=1) / np.sqrt(n)
    assert (res["ci_low"], res["ci_high"]) == pytest.approx((d.mean() - half, d.mean() + half))
    assert res["cohens_dz"] == pytest.approx(d.mean() / d.std(ddof=1))
    assert res["share_model_better"] == pytest.approx(np.mean(d < 0))
    ranks = np.empty(n)                                  # continuous data: no ties, rank by sorting
    ranks[np.argsort(np.abs(d))] = np.arange(1, n + 1)
    w_plus, w_minus = ranks[d > 0].sum(), ranks[d < 0].sum()
    assert res["w_stat"] == pytest.approx(min(w_plus, w_minus))
    assert res["rank_biserial"] == pytest.approx((w_plus - w_minus) / (w_plus + w_minus))
    assert res["w_p"] == pytest.approx(stats.wilcoxon(np.abs(y - pred), np.abs(y - base)).pvalue)


def test_paired_tests_sign_convention_negative_means_model_better():
    y = np.array([0.1, 0.2, 0.3, 0.4, 0.5])
    good, bad = y + 0.001 * np.arange(1, 6), y + 0.1
    res = E.paired_error_tests(y, good, bad)
    assert res["mean_diff"] < 0 and res["t_stat"] < 0 and res["rank_biserial"] == -1.0
    assert res["t_p_model_better"] < res["t_p"] / 2 + 1e-12


def test_paired_tests_degenerate_inputs_give_nan_not_errors():
    same = E.paired_error_tests([1.0, 2.0, 3.0], [1.5, 2.5, 3.5], [1.5, 2.5, 3.5])
    assert same["mean_diff"] == 0 and np.isnan(same["t_stat"]) and np.isnan(same["w_stat"])
    one = E.paired_error_tests([1.0], [1.5], [2.0])
    assert one["n"] == 1 and np.isnan(one["t_stat"]) and np.isfinite(one["mean_diff"])
    assert E.paired_error_tests([], [], [])["n"] == 0


def test_welch_matches_manual_formula():
    rng = np.random.default_rng(4)
    a, b = rng.normal(0.08, 0.05, 50), rng.normal(0.06, 0.02, 80)
    n1, n2, v1, v2 = len(a), len(b), a.var(ddof=1), b.var(ddof=1)
    se = np.sqrt(v1 / n1 + v2 / n2)
    t = (a.mean() - b.mean()) / se
    df = (v1 / n1 + v2 / n2) ** 2 / ((v1 / n1) ** 2 / (n1 - 1) + (v2 / n2) ** 2 / (n2 - 1))
    pooled = np.sqrt(((n1 - 1) * v1 + (n2 - 1) * v2) / (n1 + n2 - 2))
    res = E.welch_test(a, b)
    assert res["statistic"] == pytest.approx(t) and res["df"] == pytest.approx(df)
    assert res["p_value"] == pytest.approx(2 * stats.t.sf(abs(t), df))
    assert res["cohens_d"] == pytest.approx((a.mean() - b.mean()) / pooled)
    assert (res["ci_low"], res["ci_high"]) == pytest.approx(
        (a.mean() - b.mean() - stats.t.ppf(0.975, df) * se, a.mean() - b.mean() + stats.t.ppf(0.975, df) * se))
    assert (res["n"], res["n2"]) == (50, 80)


def test_welch_drops_nan_and_handles_tiny_groups():
    res = E.welch_test([1.0, 2.0, np.nan, 3.0], [2.0, 4.0, 6.0])
    assert res["n"] == 3 and np.isfinite(res["p_value"])
    assert np.isnan(E.welch_test([1.0], [2.0, 3.0])["p_value"])


def test_holm_adjustment_matches_hand_example():
    p = [0.01, 0.04, 0.03, 0.005]
    # sorted .005 .01 .03 .04 -> x4 = .02, x3 = .03, x2 = .06, x1 = .04 -> running max .02 .03 .06 .06
    assert E.holm_adjust(p) == pytest.approx([0.03, 0.06, 0.06, 0.02])


def test_holm_adjustment_properties():
    rng = np.random.default_rng(5)
    p = rng.uniform(0, 1, 20)
    adj = E.holm_adjust(p)
    assert (adj >= p).all() and (adj <= 1).all()
    assert (np.diff(adj[np.argsort(p)]) >= 0).all()             # order of the p-values is preserved
    with_nan = E.holm_adjust([0.01, np.nan, 0.02])
    assert np.isnan(with_nan[1]) and with_nan[0] == pytest.approx(0.02)   # m = 2, not 3


# ---------------------------------------------------------------------- evaluation helpers
SPECS = {"linear_v0": M.ModelSpec("linear", "v0"),
         "knn_v0": M.ModelSpec("knn", "v0", {"n_neighbors": 7, "weights": "distance"})}


def test_class_balance_per_split_and_group_counts_the_modelling_sample(table):
    cb = E.class_balance(table)
    modelled = table[table["short_history"] == 0]
    row = cb[(cb["split"] == "val") & (cb["tech"] == "all")].iloc[0]
    v = modelled[modelled["split"] == "val"]
    assert row["n"] == len(v) and row["big_move_rate"] == pytest.approx(v["big_move"].mean())
    t = cb[(cb["split"] == "train") & (cb["tech"] == "1")].iloc[0]
    train_tech = modelled[(modelled["split"] == "train") & (modelled["tech"] == 1)]
    assert t["n"] == len(train_tech) < ((table["split"] == "train") & (table["tech"] == 1)).sum()
    assert t["big_move_rate"] == pytest.approx(train_tech["big_move"].mean())


def test_evaluate_models_b0_row_is_exact_and_models_are_paired(table):
    train, val = M.split_rows(table, "train"), M.split_rows(table, "val")
    res, preds = E.evaluate_models(SPECS, train, val)
    rows = M.score_rows(val, "abs_move")
    assert list(res["model"]) == ["b0", "linear_v0", "knn_v0"] and (res["n"] == len(rows)).all()
    b0 = res.iloc[0]
    assert b0["mae"] == pytest.approx(np.abs(rows["abs_move"] - M.b0_predict(rows)).mean())
    assert b0["mae"] == pytest.approx(b0["mae_b0"]) and np.isnan(b0["share_beats_b0"])
    assert b0["delta_mae_vs_b0"] == 0 and np.isnan(b0["t_p"])
    assert np.allclose(preds["y"], rows["abs_move"]) and np.allclose(preds["b0"], M.b0_predict(rows))
    lin = res.set_index("model").loc["linear_v0"]
    assert lin["mae"] == pytest.approx(np.abs(preds["y"] - preds["linear_v0"]).mean())
    assert lin["delta_mae_vs_b0"] == pytest.approx(lin["mae"] - lin["mae_b0"])
    assert lin["n_fit"] == len(M.fit_rows(train, "abs_move"))


def test_evaluate_models_tests_use_the_same_events_in_the_same_order(table):
    """The table's p-values equal scipy applied to the per-event predictions of the same frame."""
    train, val = M.split_rows(table, "train"), M.split_rows(table, "val")
    res, preds = E.evaluate_models(SPECS, train, val)
    for label in SPECS:
        e_model, e_b0 = (preds["y"] - preds[label]).abs(), (preds["y"] - preds["b0"]).abs()
        row = res.set_index("model").loc[label]
        assert row["t_p"] == pytest.approx(stats.ttest_rel(e_model, e_b0).pvalue)
        assert row["w_p"] == pytest.approx(stats.wilcoxon(e_model, e_b0).pvalue)
        assert row["share_beats_b0"] == pytest.approx((e_model < e_b0).mean())
    assert preds["event_id"].is_unique and (preds["release_date_et"].diff().dropna() >= pd.Timedelta(0)).all()


def test_evaluate_classifiers_baselines_and_scores(table):
    train, val = M.split_rows(table, "train"), M.split_rows(table, "val")
    specs = {"gnb_v0": M.ModelSpec("gnb", "v0", target="big_move")}
    res, scores = E.evaluate_classifiers(specs, train, val)
    ev = M.score_rows(val, "big_move").reset_index(drop=True)
    assert list(res["model"]) == ["majority", "b0_rule", "gnb_v0"] and (res["n"] == len(ev)).all()
    r = res.set_index("model")
    assert r.loc["majority", "roc_auc"] == 0.5
    ratio = M.b0_predict(ev) / ev["sigma20"]
    assert r.loc["b0_rule", "roc_auc"] == pytest.approx(roc_auc_score(ev["big_move"], ratio))
    assert r.loc["b0_rule", "tp"] == ((ratio > 2) & (ev["big_move"] == 1)).sum()     # threshold = 2 x sigma20
    train_majority = int(M.fit_rows(train, "big_move")["big_move"].mean() > 0.5)       # decided on TRAIN rows
    assert r.loc["majority", "accuracy"] == pytest.approx((ev["big_move"] == train_majority).mean())
    assert np.array_equal(scores["y"], ev["big_move"])


def test_evaluate_models_abnormal_target_uses_the_abnormal_baseline(table):
    train, val = M.split_rows(table, "train"), M.split_rows(table, "val")
    res, preds = E.evaluate_models(SPECS, train, val, target="abs_abnormal_move")
    rows = M.score_rows(val, "abs_abnormal_move")
    assert np.allclose(preds["b0"], rows["hist_mean_abn8"]) and np.allclose(preds["y"], rows["abs_abnormal_move"])
    assert res.iloc[0]["mae"] == pytest.approx(np.abs(rows["abs_abnormal_move"] - rows["hist_mean_abn8"]).mean())


def test_evaluate_models_reports_a_model_that_cannot_be_fitted(table):
    train, val = M.split_rows(table, "train"), M.split_rows(table, "val")
    tiny = M.fit_rows(train, "abs_move").iloc[:5]                        # k = 7 neighbours > 5 rows
    res, preds = E.evaluate_models(SPECS, tiny, val)
    knn = res.set_index("model").loc["knn_v0"]
    assert "not fitted" in knn["note"] and "knn_v0" not in preds.columns
    assert np.isfinite(res.set_index("model").loc["linear_v0", "mae"])


def test_log_and_winsor_overrides_keep_predictions_on_the_abs_move_scale(table):
    train, val = M.split_rows(table, "train"), M.split_rows(table, "val")
    raw, _ = E.evaluate_models(SPECS, train, val)
    log, p = E.evaluate_models(SPECS, train, val, log_target=True)
    win, _ = E.evaluate_models(SPECS, train, val, winsorize=True)
    assert (p["linear_v0"] > 0).all()
    assert abs(log.set_index("model").loc["linear_v0", "mae"] - raw.set_index("model").loc["linear_v0", "mae"]) < 0.02
    assert raw.iloc[0]["mae"] == log.iloc[0]["mae"] == win.iloc[0]["mae"]    # B0 never changes


def test_robustness_table_has_every_variant_and_filters_both_fit_and_eval_rows(table):
    train, val = M.split_rows(table, "train"), M.split_rows(table, "val")
    rob = E.robustness_table(SPECS, train, val)
    assert set(rob["variant"]) == {name for name, _, _ in E.ROBUSTNESS_VARIANTS}
    assert set(rob["model"]) == {"b0", "linear_v0", "knn_v0"}
    n_fit = rob[rob["model"] == "linear_v0"].set_index("variant")["n_fit"]
    base = len(M.fit_rows(train, "abs_move"))
    assert n_fit["raw_target"] == n_fit["winsorized_target"] == base
    assert n_fit["excluding_intraday"] == len(M.fit_rows(train[train["intraday"] == 0], "abs_move")) < base
    assert n_fit["excluding_2020"] == len(M.fit_rows(train[train["year"] != 2020], "abs_move")) < base
    assert n_fit["excluding_timing_conflict"] < base
    assert n_fit["tech_only"] + n_fit["non_tech_only"] == base
    n_eval = rob[rob["model"] == "b0"].set_index("variant")["n"]
    assert n_eval["tech_only"] + n_eval["non_tech_only"] == n_eval["raw_target"]
    assert n_eval["abs_abnormal_move_target"] <= n_eval["raw_target"]       # also needs hist_mean_abn8


def test_hypothesis_table_structure_and_holm_column(table):
    train, val = M.split_rows(table, "train"), M.split_rows(table, "val")
    res, preds = E.evaluate_models(SPECS, train, val)
    hyp = E.hypothesis_table(res, preds, pd.concat([train, val]))
    assert set(hyp["family"]) == {"H1", "H2"}
    h1 = hyp[hyp["family"] == "H1"]
    assert len(h1) == 4 and h1["test"].str.contains("paired t-test|Wilcoxon").all()
    welch = hyp[hyp["test"].str.startswith("Welch")]
    assert welch["comparison"].str.contains("abs_move: tech minus non-tech").any()
    assert len(welch) == 3                                                   # abs_move, |error| of b0 and best
    assert (hyp["p_holm"] >= hyp["p_value"] - 1e-12).all()
    tt = welch[welch["comparison"].str.startswith("abs_move")].iloc[0]
    g = pd.concat([train, val])
    assert tt["n"] == (g["tech"] == 1).sum() and tt["n2"] == (g["tech"] == 0).sum()


def test_hypothesis_table_uses_the_given_best_model_not_the_lowest_mae_one(table):
    train, val = M.split_rows(table, "train"), M.split_rows(table, "val")
    res, preds = E.evaluate_models(SPECS, train, val)
    worst = res[res["model"] != "b0"].sort_values("mae")["model"].iat[-1]
    hyp = E.hypothesis_table(res, preds, pd.concat([train, val]), best=worst)
    errors = hyp[hyp["comparison"].str.startswith("|error|")]["comparison"]
    assert errors.str.contains(f"of {worst}:").any() and len(errors) == 2
    default = E.hypothesis_table(res, preds, pd.concat([train, val]))
    assert not default["comparison"].str.contains(f"of {worst}:").any()


def test_best_by_validation_reads_only_the_selected_rows_of_the_grid():
    grid = pd.DataFrame({
        "model": ["a", "a", "b", "c", "c", "d"], "task": ["regression"] * 3 + ["classification"] * 3,
        "selected": [False, True, True, True, False, True], "val_score": [0.01, 0.05, 0.04, 0.70, 0.99, 0.65]})
    assert E.best_by_validation(grid) == ("b", "c")      # lowest MAE / highest AUC among selected rows only


# --------------------------------------------------------------------- the protocol itself
def _install_spies(monkeypatch):
    """Record the event ids of every fit_spec and predict_spec call."""
    fits, preds = [], []
    real_fit, real_predict = M.fit_spec, M.predict_spec

    def fit(spec, rows):
        fits.append(set(rows["event_id"]))
        return real_fit(spec, rows)

    def predict(spec, pipe, rows):
        preds.append(set(rows["event_id"]))
        return real_predict(spec, pipe, rows)

    monkeypatch.setattr(M, "fit_spec", fit)
    monkeypatch.setattr(M, "predict_spec", predict)
    return fits, preds


@pytest.fixture(scope="module")
def validation_run(table, tmp_path_factory):
    """One default run on a table that CONTAINS test rows, with spies on every fit and prediction."""
    out = tmp_path_factory.mktemp("validation")
    with pytest.MonkeyPatch.context() as mp:
        fits, preds = _install_spies(mp)
        result = E.run_validation(table, tables_dir=out / "tables", figures_dir=out / "figures")
    return {"result": result, "fits": fits, "preds": preds, "tables": out / "tables",
            "figures": out / "figures"}


def test_default_run_never_fits_or_predicts_a_test_row(table, validation_run):
    test_ids = set(table.loc[table["split"] == "test", "event_id"])
    seen_ids = set(table.loc[table["split"].isin(["train", "val"]), "event_id"])
    assert test_ids and validation_run["fits"] and validation_run["preds"]
    used = set().union(*validation_run["fits"], *validation_run["preds"])
    assert not used & test_ids and used <= seen_ids


def test_default_run_fits_on_train_rows_only(table, validation_run):
    train_ids = set(table.loc[table["split"] == "train", "event_id"])
    assert all(ids <= train_ids for ids in validation_run["fits"])


def test_default_run_writes_validation_tables_but_no_test_tables(validation_run):
    names = {p.name for p in validation_run["tables"].iterdir()}
    assert {"validation_results.csv", "validation_classification.csv", "validation_hypothesis_tests.csv",
            "validation_robustness.csv", "validation_grid.csv", "kmeans_elbow.csv", "kmeans_clusters.csv",
            "kmeans_companies.csv", "feature_sets.csv", "class_balance.csv", "selected_specs.json"} <= names
    assert not any(n.startswith("test_") for n in names)
    assert "test" not in set(pd.read_csv(validation_run["tables"] / "class_balance.csv")["split"])


def test_validation_results_table_contents(table, validation_run):
    res = pd.read_csv(validation_run["tables"] / "validation_results.csv")
    assert res["model"].iloc[0] == "b0" and {"linear_v0", "linear_full", "knn_v0", "knn_full", "mlp_v0",
                                              "mlp_full", "linear_full+pca"} <= set(res["model"])
    assert {"mae", "rmse", "r2", "share_beats_b0", "t_p", "w_p", "n"} <= set(res.columns)
    val = M.score_rows(M.split_rows(table, "val"), "abs_move")
    assert res.loc[0, "mae"] == pytest.approx(np.abs(val["abs_move"] - M.b0_predict(val)).mean(), rel=1e-5)
    assert (res["n"] == len(val)).all()


def test_selected_specs_json_can_rebuild_every_model(validation_run):
    sel = json.loads((validation_run["tables"] / "selected_specs.json").read_text())
    specs = {k: M.ModelSpec.from_dict(v) for k, v in {**sel["regression"], **sel["classification"]}.items()}
    assert specs["knn_v0"].params["n_neighbors"] in (3, 5, 7, 9, 15, 25)
    assert sel["best_regression"] in sel["regression"] and sel["best_classification"] in sel["classification"]
    grid = pd.read_csv(validation_run["tables"] / "validation_grid.csv")
    assert grid["selected"].sum() == len(specs) and grid["cv_score"].notna().any()


def test_figures_are_written_as_png_files(validation_run):
    figs = {p.name for p in validation_run["figures"].iterdir()}
    assert {"validation_error_distributions.png", "validation_pred_vs_actual.png",
            "validation_confusion_matrix.png", "kmeans_elbow.png", "kmeans_cluster_profiles.png",
            "tech_vs_nontech.png", "validation_roc.png"} <= figs
    for p in validation_run["figures"].iterdir():
        assert p.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"


def test_kmeans_output_is_consistent(validation_run):
    r = validation_run["result"]
    assert r["k"] in set(r["elbow"]["k"]) and r["clusters"]["n_companies"].sum() == len(r["profiles"])
    assert set(r["profiles"]["cluster"]) == set(r["clusters"]["cluster"])


def test_evaluate_test_refuses_without_final(table, tmp_path):
    with pytest.raises(PermissionError, match="final"):
        E.evaluate_test(table, tables_dir=tmp_path, make_figures=False)
    assert not list(tmp_path.iterdir())


def test_evaluate_test_needs_test_rows(table, tmp_path):
    with pytest.raises(ValueError, match="no test rows"):
        E.evaluate_test(M.split_rows(table, "train", "val"), final=True, tables_dir=tmp_path)


def test_final_run_fits_on_train_plus_val_and_scores_test_once(table, tmp_path, monkeypatch):
    fits, preds = _install_spies(monkeypatch)
    out = E.evaluate_test(table, final=True, tables_dir=tmp_path, make_figures=False, with_cv=False)
    ids = {s: set(table.loc[table["split"] == s, "event_id"]) for s in ("train", "val", "test")}
    assert all(f <= ids["train"] | ids["val"] for f in fits)                   # no test row is ever fitted
    assert any(f & ids["val"] for f in fits)                                    # the final refit includes val
    test_scored = [p for p in preds if p & ids["test"]]
    assert test_scored and all(p <= ids["test"] for p in test_scored)
    res = pd.read_csv(tmp_path / "test_results.csv")
    test_rows = M.score_rows(M.split_rows(table, "test"), "abs_move")
    assert (res["n"] == len(test_rows)).all()
    assert res.loc[0, "mae"] == pytest.approx(np.abs(test_rows["abs_move"] - M.b0_predict(test_rows)).mean(), rel=1e-5)
    for name in ("test_classification.csv", "test_hypothesis_tests.csv", "test_robustness.csv", "test_run_log.csv"):
        assert (tmp_path / name).exists()
    assert out["best_regression"] in set(res["model"])
    E.evaluate_test(table, final=True, tables_dir=tmp_path, make_figures=False, with_cv=False)
    log = pd.read_csv(tmp_path / "test_run_log.csv")
    assert len(log) == 2 and log["n_test_rows"].eq(len(test_rows)).all()       # every peek is logged


def test_test_run_presents_the_validation_chosen_model_not_the_test_winner(table, tmp_path, monkeypatch):
    """The test score must never choose which model is plotted, logged or tested (EDGE_CASES D.25)."""
    first = E.evaluate_test(table, final=True, tables_dir=tmp_path / "a", make_figures=False, with_cv=False)
    reg = first["results"].set_index("model").drop(index="b0")
    clf = first["classification"].set_index("model").drop(index=["majority", "b0_rule"])
    worst_reg, worst_clf = reg["mae"].idxmax(), clf["roc_auc"].idxmin()           # the test LOSERS
    assert worst_reg != reg["mae"].idxmin() and worst_clf != clf["roc_auc"].idxmax()
    monkeypatch.setattr(E, "best_by_validation", lambda grid: (worst_reg, worst_clf))
    out = E.evaluate_test(table, final=True, tables_dir=tmp_path / "b", make_figures=False, with_cv=False)
    assert out["best_regression"] == worst_reg and out["best_classification"] == worst_clf
    assert pd.read_csv(tmp_path / "b" / "test_run_log.csv")["best_regression"].iat[0] == worst_reg
    hyp = pd.read_csv(tmp_path / "b" / "test_hypothesis_tests.csv")
    assert hyp["comparison"].str.contains(f"|error| of {worst_reg}:", regex=False).any()


def test_fit_rows_are_purged_at_the_split_boundaries(monkeypatch, tmp_path):
    """An after-close report on 2021-12-31 / 2023-12-29 has its outcome after the period ends."""
    raw = synthetic_table()
    last_train, last_val = raw.index[raw["split"] == "train"][-1], raw.index[raw["split"] == "val"][-1]
    raw.loc[last_train, ["release_date_et", "reaction_day"]] = ["2021-12-31", "2022-01-03"]
    raw.loc[last_val, ["release_date_et", "reaction_day"]] = ["2023-12-29", "2024-01-02"]
    train_id, val_id = raw.loc[last_train, "event_id"], raw.loc[last_val, "event_id"]
    t = M.prepare_table(raw, include_test=True)
    assert t.loc[t["event_id"] == train_id, "split"].iat[0] == "train"
    assert t.loc[t["event_id"] == val_id, "split"].iat[0] == "val"
    fits, _ = _install_spies(monkeypatch)
    E.run_validation(t, tables_dir=tmp_path / "v", make_figures=False, with_cv=False)
    assert fits and not any(train_id in f for f in fits)               # outcome 2022-01-03 is after train ends
    fits.clear()
    E.evaluate_test(t, final=True, tables_dir=tmp_path / "t", make_figures=False, with_cv=False)
    assert fits and not any(val_id in f for f in fits)                 # outcome 2024-01-02 is after val ends
    assert any(train_id in f for f in fits)                            # known by 2023-12-31: the final refit may use it


def test_final_refit_statistics_use_train_plus_val_not_test(table):
    spec = M.ModelSpec("linear", "v0")
    fit_df = M.split_rows(table, "train", "val")
    pipe = M.fit_spec(spec, M.fit_rows(fit_df, "abs_move"))
    with_test = M.fit_spec(spec, M.fit_rows(table, "abs_move"))
    mean_fit = pipe.named_steps["prep"].named_transformers_["num"].named_steps["scale"].mean_
    mean_all = with_test.named_steps["prep"].named_transformers_["num"].named_steps["scale"].mean_
    assert not np.allclose(mean_fit, mean_all, rtol=1e-12)


def test_main_without_final_loads_no_test_rows_and_skips_the_test_set(table, tmp_path, monkeypatch):
    csv = tmp_path / "model_table.csv"
    synthetic_table().to_csv(csv, index=False)
    loaded = {}
    real_load = M.load_table

    def spy_load(path=None, include_test=False):
        loaded["include_test"] = include_test
        out = real_load(path, include_test)
        loaded["splits"] = set(out["split"])
        return out

    def forbidden(*a, **k):
        raise AssertionError("evaluate_test must not run without --final")

    monkeypatch.setattr(M, "load_table", spy_load)
    monkeypatch.setattr(E, "evaluate_test", forbidden)
    code = E.main(["--table", str(csv), "--tables-dir", str(tmp_path / "t"), "--no-cv", "--no-figures"])
    assert code == 0 and loaded == {"include_test": False, "splits": {"train", "val"}}
    assert not (tmp_path / "t" / "test_results.csv").exists()


def test_main_with_final_runs_validation_then_the_test_set(tmp_path, monkeypatch):
    csv = tmp_path / "model_table.csv"
    synthetic_table().to_csv(csv, index=False)
    calls = []
    real = E.evaluate_test

    def spy(table, final=False, **kw):
        calls.append(final)
        return real(table, final=final, **kw)

    monkeypatch.setattr(E, "evaluate_test", spy)
    E.main(["--final", "--table", str(csv), "--tables-dir", str(tmp_path / "t"), "--no-cv", "--no-figures"])
    assert calls == [True] and (tmp_path / "t" / "test_results.csv").exists()
    assert (tmp_path / "t" / "validation_results.csv").exists()


def test_two_runs_give_identical_tables(tmp_path):
    t = M.prepare_table(synthetic_table(n_companies=4), include_test=False)
    a = E.run_validation(t, tables_dir=tmp_path / "a", make_figures=False, with_cv=False)
    b = E.run_validation(t, tables_dir=tmp_path / "b", make_figures=False, with_cv=False)
    for key in ("results", "classification", "hypothesis", "robustness", "grid", "clusters", "elbow"):
        pd.testing.assert_frame_equal(a[key], b[key])
    assert (tmp_path / "a" / "selected_specs.json").read_text() == (tmp_path / "b" / "selected_specs.json").read_text()


# --------------------------------------------------------------------------------- figures
def test_heatmaps_use_the_course_style_and_colours_are_okabe_ito(monkeypatch, tmp_path):
    import seaborn as sns
    calls = []
    real = sns.heatmap
    monkeypatch.setattr(sns, "heatmap", lambda *a, **k: calls.append(k) or real(*a, **k))
    E.plot_confusion({"tn": 8, "fp": 2, "fn": 3, "tp": 7}, tmp_path / "cm.png", "x")
    prof = pd.DataFrame({"cik": range(6), "ticker": list("abcdef"), "n_events": 10,
                         "mean_abs_move": [.03, .04, .05, .08, .09, .1], "sd_abs_move": [.02, .02, .03, .06, .06, .07],
                         "mean_sigma20": [.01, .01, .02, .03, .03, .03], "tech": [0, 1, 0, 1, 0, 1]})
    E.plot_cluster_profiles(prof, [0, 0, 0, 1, 1, 1], tmp_path / "cp.png")
    assert len(calls) == 2
    for k in calls:
        assert k["annot"] is True and k["fmt"] == ".2f" and k["cmap"] == "coolwarm"
    assert set(E._palette(["b0", "a", "b", "c"]).values()) <= set(OKABE_ITO)
    assert {E.ORANGE, E.SKY, E.GREEN, E.YELLOW, E.BLUE, E.VERMILION, E.PURPLE, E.BLACK} == set(OKABE_ITO)


def test_importing_evaluate_leaves_the_matplotlib_backend_alone():
    """src.evaluate used to call matplotlib.use('Agg') at import, which breaks inline notebook figures."""
    code = ("import matplotlib; matplotlib.use('pdf'); import src.evaluate; "
            "assert matplotlib.get_backend().lower() == 'pdf', matplotlib.get_backend()")
    run = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr


def test_plotting_leaves_no_pyplot_figures_open(tmp_path):
    import matplotlib.pyplot as plt
    before = plt.get_fignums()
    E.plot_confusion({"tn": 8, "fp": 2, "fn": 3, "tp": 7}, tmp_path / "cm.png", "x")
    E.plot_elbow(pd.DataFrame({"k": [2, 3, 4], "inertia": [3.0, 2.0, 1.5], "silhouette": [.3, .4, .2]}), 3,
                 tmp_path / "elbow.png")
    assert plt.get_fignums() == before and (tmp_path / "cm.png").stat().st_size > 1000


def test_cluster_heatmap_is_centred_on_zero_for_z_scores(monkeypatch, tmp_path):
    import seaborn as sns
    calls = []
    real = sns.heatmap
    monkeypatch.setattr(sns, "heatmap", lambda *a, **k: calls.append(k) or real(*a, **k))
    prof = pd.DataFrame({"cik": range(6), "ticker": list("abcdef"), "n_events": 10,
                         "mean_abs_move": [.03, .04, .05, .08, .09, .1], "sd_abs_move": [.02, .02, .03, .06, .06, .07],
                         "mean_sigma20": [.01, .01, .02, .03, .03, .03], "tech": [0, 1, 0, 1, 0, 1]})
    E.plot_cluster_profiles(prof, [0, 0, 0, 1, 1, 1], tmp_path / "cp.png")
    assert calls[0]["center"] == 0


def test_confusion_figure_rows_are_normalised(monkeypatch, tmp_path):
    import seaborn as sns
    shown = []
    real = sns.heatmap
    monkeypatch.setattr(sns, "heatmap", lambda data, *a, **k: shown.append(np.asarray(data)) or real(data, *a, **k))
    E.plot_confusion({"tn": 8, "fp": 2, "fn": 3, "tp": 7}, tmp_path / "cm.png", "x")
    assert shown[0].sum(axis=1) == pytest.approx([1.0, 1.0])
    assert shown[0][1, 1] == pytest.approx(0.7)
