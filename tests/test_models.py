"""Unit tests for src.models: feature sets, leakage-safe pipelines, tuning, k-means, freezing.

Everything runs on `synthetic_table`, a model table with the real column names and known structure
(20 years of quarterly events for 8 companies; history features computed from earlier events only),
so each expected value is computed independently of the code under test. The test that matters most
for the project's leakage rules is `test_pipeline_statistics_come_from_training_rows_only`:
the imputer medians must equal the training medians and differ from train + validation medians.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from sklearn.linear_model import LinearRegression

from src import features as F
from src import models as M
from src.config import ROOT
from src.course_stats import winsor_limits

# ------------------------------------------------------------------------------ test data


def synthetic_table(n_companies: int = 8, seed: int = 0) -> pd.DataFrame:
    """A model_table-shaped frame: quarterly events 2006-2026, partly predictable abs_move.

    Company c has a level of typical |move|; abs_move = level x lognormal noise, so the mean of the
    previous 8 moves (hist_mean8) is a good predictor. Rows are in model_table's column naming, with
    NaN holes, one all-NaN feature (prev_ai_rate_per_1k, as in the real data before the press-release
    run) and a few extreme revenue-growth values for the clipping tests.
    """
    rng = np.random.default_rng(seed)
    parts = []
    for c in range(n_companies):
        level, tech = rng.uniform(0.03, 0.10), int(c % 2 == 0)
        dates = pd.date_range("2006-02-15", "2026-10-15", freq="91D") + pd.Timedelta(days=c)
        n = len(dates)
        abs_move = level * rng.lognormal(0, 0.4, n)
        abs_abn = abs_move * rng.uniform(0.7, 1.0, n)
        sigma20 = level / 3 * rng.lognormal(0, 0.2, n)
        prior, prior_abn = pd.Series(abs_move).shift(1), pd.Series(abs_abn).shift(1)
        session = np.where(np.arange(n) % 17 == 0, "intraday",
                           np.where(np.arange(n) % 5 == 0, "pre_market", "after_close"))
        df = pd.DataFrame({
            "event_id": [f"C{c}_{d:%Y%m%d}" for d in dates], "ticker": f"C{c}", "cik": 1000 + c,
            "release_date_et": dates.strftime("%Y-%m-%d"),
            "reaction_day": (dates + pd.Timedelta(days=1)).strftime("%Y-%m-%d"),
            "session": session, "intraday": (session == "intraday").astype(int),
            "timing_conflict": (np.arange(n) % 29 == 0).astype(int),
            "short_history": (np.arange(n) < 4).astype(int), "tech": tech,
            "abs_move": abs_move, "log1p_abs_move": np.log1p(abs_move),
            "big_move": (abs_move > 2 * sigma20).astype(int), "abs_abnormal_move": abs_abn,
            "sigma20": sigma20, "sigma60": sigma20 * rng.lognormal(0, 0.1, n),
            "hist_mean4": prior.rolling(4, min_periods=4).mean(),
            "hist_mean8": prior.rolling(8, min_periods=8).mean(),
            "hist_max4": prior.rolling(4, min_periods=4).max(),
            "hist_max8": prior.rolling(8, min_periods=8).max(),
            "hist_mean_abn8": prior_abn.rolling(8, min_periods=8).mean(),
            "beta250": rng.normal(1, 0.3, n), "runup20": rng.normal(0, 0.1, n),
            "mom60": rng.normal(0, 0.2, n), "vol_ratio_5_60": rng.lognormal(0, 0.3, n),
            "sess_pre_market": (session == "pre_market").astype(int),
            "sess_intraday": (session == "intraday").astype(int),
            "sess_after_close": (session == "after_close").astype(int),
            "log_mcap": rng.normal(24, 1.5, n), "vix_close": rng.normal(19, 6, n),
            "qqq_ret20": rng.normal(0.02, 0.05, n), "ndx_vol20": rng.uniform(0.005, 0.03, n),
            "days_since_prev_event": rng.normal(91, 5, n), "weekday": rng.integers(0, 5, n),
            "fiscal_q": np.arange(n) % 4 + 1, "month": dates.month,
            "revenue_yoy_growth": rng.normal(0.1, 0.2, n), "rnd_to_revenue": rng.uniform(0.05, 0.4, n),
            "gross_margin": rng.uniform(0.3, 0.8, n), "loss_maker": rng.integers(0, 2, n).astype(float),
            "hist_abs_surprise4": rng.lognormal(2, 1, n), "prev_ai_rate_per_1k": np.nan,
            "prev_n_words": rng.uniform(500, 3000, n),
        })
        df.loc[df.index % 13 == 5, "revenue_yoy_growth"] = 80.0                    # extreme values
        df.loc[df.index % 11 == 3, ["gross_margin", "prev_n_words", "mom60"]] = np.nan   # holes
        parts.append(df)
    out = pd.concat(parts, ignore_index=True)
    out["split"] = F.assign_split(out["release_date_et"])
    return out.sort_values(["release_date_et", "ticker"]).reset_index(drop=True)


@pytest.fixture(scope="module")
def table() -> pd.DataFrame:
    """Prepared synthetic table WITH test rows (so tests can prove they are never used)."""
    return M.prepare_table(synthetic_table(), include_test=True)


@pytest.fixture
def train(table):
    return M.split_rows(table, "train")


@pytest.fixture
def val(table):
    return M.split_rows(table, "val")


# ----------------------------------------------------------------------------- feature sets
def test_v0_feature_set_is_exactly_the_specified_list():
    assert M.FEATURE_SETS["v0"] == [
        "hist_mean4", "hist_mean8", "hist_max4", "hist_max8", "sigma20", "sigma60", "beta250",
        "runup20", "mom60", "vol_ratio_5_60", "sess_pre_market", "sess_intraday", "sess_after_close"]


def test_full_extends_v0_with_the_required_groups():
    full, v0 = M.FEATURE_SETS["full"], M.FEATURE_SETS["v0"]
    assert full[:len(v0)] == v0 and len(set(full)) == len(full)
    for col in ("vix_close", "qqq_ret20", "ndx_vol20",                       # market
                "weekday", "fiscal_q", "month", "days_since_prev_event",     # calendar
                "revenue_yoy_growth", "rnd_to_revenue", "gross_margin", "loss_maker",  # fundamentals
                "hist_abs_surprise4",                                        # surprise
                "prev_ai_rate_per_1k", "prev_n_words",                       # text
                "tech"):                                                     # group
        assert col in full


def test_feature_sets_contain_only_known_pre_release_columns():
    for feats in M.FEATURE_SETS.values():
        assert set(feats) <= set(F.FEATURE_COLUMNS)
        assert not set(feats) & set(F.TARGET_COLUMNS + list(F.FORBIDDEN_FEATURES))
    assert not set(M.FEATURE_SETS["full"]) & {"n_prior_events", "sic2", "member_2026_11_04"}
    assert set(M.CATEGORICAL_FEATURES) <= set(M.FEATURE_SETS["full"])


def test_every_feature_has_a_documented_reason():
    ft = M.feature_table()
    assert set(ft["feature"]) == set(M.FEATURE_SETS["full"])
    assert ft["reason"].str.len().min() > 20


# ----------------------------------------------------------------------------- table loading
def test_prepare_table_drops_test_rows_by_default(table):
    raw = synthetic_table()
    assert (raw["split"] == "test").any()
    assert set(M.prepare_table(raw)["split"]) == {"train", "val"}
    assert set(M.prepare_table(raw, include_test=True)["split"]) == {"train", "val", "test"}


def test_prepare_table_rejects_a_stale_split_column():
    raw = synthetic_table()
    raw.loc[raw["split"] == "test", "split"] = "val"           # test rows relabelled as validation
    with pytest.raises(ValueError, match="split"):
        M.prepare_table(raw)


def test_prepare_table_rejects_missing_columns():
    with pytest.raises(ValueError, match="missing columns"):
        M.prepare_table(synthetic_table().drop(columns=["sigma20"]))


def test_load_table_reports_a_missing_file(tmp_path):
    with pytest.raises(FileNotFoundError, match="src.features"):
        M.load_table(tmp_path / "nope.csv")


def test_load_table_roundtrip_through_csv(tmp_path):
    path = tmp_path / "model_table.csv"
    synthetic_table().to_csv(path, index=False)
    loaded = M.load_table(path)
    assert "test" not in set(loaded["split"]) and loaded["year"].min() == 2006
    assert len(M.load_table(path, include_test=True)) > len(loaded)


# --------------------------------------------------------------------- baseline and row rules
def test_b0_is_hist_mean8_with_hist_mean4_fallback_and_needs_no_fitting():
    df = pd.DataFrame({"hist_mean8": [0.10, np.nan, np.nan], "hist_mean4": [0.20, 0.30, np.nan],
                       "hist_mean_abn8": [0.05, np.nan, 0.07]})
    assert M.b0_predict(df).tolist()[:2] == [0.10, 0.30]
    assert np.isnan(M.b0_predict(df).iat[2])
    assert M.b0_predict(df, "abs_abnormal_move").iloc[[0, 2]].tolist() == [0.05, 0.07]
    with pytest.raises(ValueError):
        M.b0_predict(df, "big_move")


def test_b0_equals_the_mean_of_the_previous_eight_moves(table):
    one = table[table["ticker"] == "C1"].reset_index(drop=True)
    i = 30
    assert M.b0_predict(one).iat[i] == pytest.approx(one["abs_move"].iloc[i - 8:i].mean())


def test_fit_rows_exclude_short_history_and_missing_targets(table):
    t = table.copy()
    t.loc[t.index[100], "abs_move"] = np.nan
    rows = M.fit_rows(t, "abs_move")
    assert (rows["short_history"] == 0).all() and t.index[100] not in rows.index
    assert len(rows) == (t["short_history"] == 0).sum() - 1


def test_score_rows_need_a_defined_baseline(table):
    rows = M.score_rows(table, "abs_move")
    assert M.b0_predict(rows).notna().all()
    abn = M.score_rows(table, "abs_abnormal_move")
    assert abn["hist_mean_abn8"].notna().all() and len(abn) < len(rows)


# ---------------------------------------------------------------------- preprocessing steps
def test_feature_clipper_learns_training_limits_and_applies_them_elsewhere():
    rng = np.random.default_rng(1)
    train_x = rng.normal(size=(300, 2))
    train_x[:, 1] = np.where(np.arange(300) % 100 == 0, 500.0, train_x[:, 1])
    clip = M.FeatureClipper().fit(train_x)
    lim = winsor_limits(train_x[:, 0], 1, 99)
    assert clip.lower_[0] == pytest.approx(lim.lower) and clip.upper_[0] == pytest.approx(lim.upper)
    other = np.array([[1e6, -1e6]])                       # unseen, extreme rows are clipped to TRAIN limits
    assert clip.transform(other)[0, 0] == pytest.approx(lim.upper)
    assert clip.transform(other)[0, 1] == pytest.approx(clip.lower_[1])


def test_feature_clipper_keeps_nan_treats_inf_as_missing_and_survives_an_empty_column():
    x = np.array([[1.0, np.nan], [2.0, np.nan], [3.0, np.nan], [np.inf, np.nan]])
    out = M.FeatureClipper().fit(x).transform(x)
    assert np.isnan(out[:, 1]).all() and np.isnan(out[3, 0])
    assert out[0, 0] == pytest.approx(np.percentile([1, 2, 3], 1))


def test_feature_clipper_leaves_zero_one_flags_alone():
    """The 99th percentile of a flag that is 1 in 0.5% of rows is 0: clipping would erase the feature."""
    flag = (np.arange(1000) % 200 == 0).astype(float)                    # 0.5% ones
    skewed = np.where(np.arange(1000) % 100 == 0, 500.0, 1.0)
    clip = M.FeatureClipper().fit(np.column_stack([flag, skewed]))
    out = clip.transform(np.column_stack([flag, skewed]))
    assert np.array_equal(out[:, 0], flag) and out[:, 1].max() < 500.0
    assert np.isinf(clip.lower_[0]) and np.isinf(clip.upper_[0])
    pipe = M.build_preprocessor(["sess_intraday", "sigma20"]).fit(
        pd.DataFrame({"sess_intraday": flag, "sigma20": np.arange(1000.0)}))
    assert pipe.transform(pd.DataFrame({"sess_intraday": [1.0], "sigma20": [5.0]}))[0, 0] > 1   # still informative


def test_winsorized_target_regressor_clips_training_y_with_training_limits():
    class Spy(LinearRegression):
        fitted_y = None

        def fit(self, X, y):
            Spy.fitted_y = np.asarray(y).copy()
            return super().fit(X, y)

    rng = np.random.default_rng(2)
    X, y = rng.normal(size=(200, 2)), rng.normal(size=200)
    y[0] = 1000.0
    reg = M.WinsorizedTargetRegressor(Spy()).fit(X, y)
    lim = winsor_limits(y, 1, 99)
    assert reg.limits_.upper == pytest.approx(lim.upper) and Spy.fitted_y.max() == pytest.approx(lim.upper)
    assert np.isfinite(reg.predict(X)).all()


def test_history_fallback_fills_the_eight_event_columns_from_the_four_event_ones():
    df = pd.DataFrame({"hist_mean4": [1.0, 2.0], "hist_mean8": [np.nan, 5.0],
                       "hist_max4": [3.0, 4.0], "hist_max8": [np.nan, 6.0]})
    out = M.fill_history_fallback(df)
    assert out["hist_mean8"].tolist() == [1.0, 5.0] and out["hist_max8"].tolist() == [3.0, 6.0]
    assert np.isnan(df["hist_mean8"].iat[0])              # the input is not modified


def _hand_statistics(rows: pd.DataFrame, features: list[str]):
    """Imputer medians and scaler means/SDs computed with plain NumPy from `rows` (clip, impute, scale)."""
    x = M.fill_history_fallback(rows[features]).to_numpy(float)
    clipped = x.copy()
    for j in range(x.shape[1]):
        col = x[:, j]
        if not np.isin(col[~np.isnan(col)], (0.0, 1.0)).all():          # 0/1 flags are not clipped
            lo, hi = np.nanpercentile(col, [1, 99])
            clipped[:, j] = np.clip(col, lo, hi)
    medians = np.nanmedian(clipped, axis=0)
    filled = np.where(np.isnan(clipped), medians, clipped)
    return medians, filled.mean(axis=0), filled.std(axis=0, ddof=0)


def test_pipeline_statistics_come_from_training_rows_only(table, train, val):
    spec = M.ModelSpec("linear", "v0")
    fit = M.fit_rows(train, "abs_move")
    num = M.fit_spec(spec, fit).named_steps["prep"].named_transformers_["num"]
    medians, means, sds = _hand_statistics(fit, spec.features)
    assert num.named_steps["impute"].statistics_ == pytest.approx(medians)
    assert num.named_steps["scale"].mean_ == pytest.approx(means)
    assert num.named_steps["scale"].scale_ == pytest.approx(sds)          # population SD (ddof=0)
    # the same hand computation on train + validation gives different numbers, so the test can tell
    both_medians, both_means, _ = _hand_statistics(pd.concat([fit, M.fit_rows(val, "abs_move")]),
                                                   spec.features)
    assert not np.allclose(num.named_steps["scale"].mean_, both_means, rtol=1e-9)
    assert not np.allclose(num.named_steps["impute"].statistics_, both_medians, rtol=1e-9)


def test_full_pipeline_handles_nan_all_nan_and_category_columns(train, val):
    spec = M.ModelSpec("linear", "full")
    pipe = M.fit_spec(spec, M.fit_rows(train, "abs_move"))
    pred = M.predict_spec(spec, pipe, val)
    assert pred.shape == (len(val),) and np.isfinite(pred).all()
    onehot = pipe.named_steps["prep"].named_transformers_["cat"].named_steps["onehot"]
    fit = M.fit_rows(train, "abs_move")
    assert [len(c) for c in onehot.categories_] == [fit[c].nunique() for c in M.CATEGORICAL_FEATURES]
    unseen = val.iloc[:3].assign(weekday=9, fiscal_q=7, month=99)  # unseen categories: all-zero dummies
    assert np.isfinite(M.predict_spec(spec, pipe, unseen)).all()


def test_known_by_needs_release_and_reaction_day_on_or_before_the_end(table):
    t = table.iloc[:3].copy()
    t["release_date_et"] = pd.to_datetime(["2021-12-30", "2021-12-31", "2022-01-03"])
    t["reaction_day"] = pd.to_datetime(["2021-12-31", "2022-01-03", "2022-01-04"])    # 2nd: after-close report
    assert M.known_by(t, "2021-12-31")["release_date_et"].tolist() == [pd.Timestamp("2021-12-30")]
    assert len(M.known_by(t, "2022-01-03")) == 2 and len(M.known_by(t, "2022-01-04")) == 3


# ----------------------------------------------------------------------------- ModelSpec
def test_modelspec_validates_family_target_and_options():
    with pytest.raises(ValueError):
        M.ModelSpec("svm")
    with pytest.raises(ValueError):
        M.ModelSpec("linear", target="big_move")
    with pytest.raises(ValueError):
        M.ModelSpec("logistic", target="abs_move")
    with pytest.raises(ValueError):
        M.ModelSpec("logistic", target="big_move", winsorize=True)
    with pytest.raises(ValueError):
        M.ModelSpec("linear", feature_set="huge")


def test_modelspec_roundtrips_through_json_and_has_unique_labels():
    spec = M.ModelSpec("mlp", "full", {"hidden_layer_sizes": (32, 16), "alpha": 0.1},
                       winsorize=True, pca=5)
    back = M.ModelSpec.from_dict(json.loads(json.dumps(spec.to_dict())))
    assert back == spec and back.params["hidden_layer_sizes"] == (32, 16)
    labels = {M.ModelSpec("linear", "v0").label, M.ModelSpec("linear", "full").label,
              M.ModelSpec("linear", "full", pca=3).label, M.ModelSpec("linear", "full", winsorize=True).label}
    assert len(labels) == 4


def test_grids_match_the_plan():
    assert [(g["n_neighbors"], g["weights"]) for g in M.GRIDS["knn"]] == [
        (k, w) for k in (3, 5, 7, 9, 15, 25) for w in ("uniform", "distance")]
    assert {(g["C"], g["class_weight"]) for g in M.GRIDS["logistic"]} == {
        (c, w) for c in (0.01, 0.1, 1, 10) for w in (None, "balanced")}
    assert len(M.GRIDS["knn_clf"]) == 12 and M.GRIDS["linear"] == [{}]


# --------------------------------------------------------------------- fitting and prediction
ALL_SPECS = [M.ModelSpec("linear", "v0"), M.ModelSpec("knn", "full", {"n_neighbors": 7, "weights": "distance"}),
             M.ModelSpec("mlp", "v0", {"hidden_layer_sizes": (8,), "alpha": 0.001}),
             M.ModelSpec("linear", "full", pca=0.9),
             M.ModelSpec("logistic", "v0", {"C": 1, "class_weight": "balanced"}, target="big_move"),
             M.ModelSpec("knn_clf", "v0", {"n_neighbors": 9, "weights": "uniform"}, target="big_move"),
             M.ModelSpec("gnb", "full", target="big_move")]


@pytest.mark.parametrize("spec", ALL_SPECS, ids=lambda s: s.label)
def test_every_model_is_deterministic_and_predicts_sensibly(spec, train, val):
    rows = M.fit_rows(train, spec.target)
    first = M.predict_spec(spec, M.fit_spec(spec, rows), val)
    second = M.predict_spec(spec, M.fit_spec(spec, rows), val)
    assert np.array_equal(first, second)                       # seed 42, no hidden randomness
    assert np.isfinite(first).all() and len(first) == len(val)
    if spec.is_classifier:
        assert ((first >= 0) & (first <= 1)).all()


def test_regression_models_beat_a_constant_on_predictable_data(train, val):
    spec = M.ModelSpec("linear", "v0")
    rows = M.score_rows(val, "abs_move")
    pred = M.predict_spec(spec, M.fit_spec(spec, M.fit_rows(train, "abs_move")), rows)
    naive = np.full(len(rows), M.fit_rows(train, "abs_move")["abs_move"].mean())
    assert np.abs(rows["abs_move"] - pred).mean() < np.abs(rows["abs_move"] - naive).mean()


def test_winsorize_option_uses_training_limits_and_changes_the_fit(train):
    rows = M.fit_rows(train, "abs_move").copy()
    rows.iloc[0, rows.columns.get_loc("abs_move")] = 5.0      # one absurd training move
    plain = M.fit_spec(M.ModelSpec("linear", "v0"), rows)
    wins = M.fit_spec(M.ModelSpec("linear", "v0", winsorize=True), rows)
    assert wins.named_steps["model"].limits_.upper == pytest.approx(winsor_limits(rows["abs_move"]).upper)
    assert plain.named_steps["model"].intercept_ > wins.named_steps["model"].regressor_.intercept_


def test_log_target_equals_manual_log1p_fit_then_expm1(train, val):
    rows = M.fit_rows(train, "abs_move")
    spec = M.ModelSpec("linear", "v0", log_target=True)
    got = M.predict_spec(spec, M.fit_spec(spec, rows), val)
    manual = M.fit_spec(M.ModelSpec("linear", "v0"), rows.assign(abs_move=np.log1p(rows["abs_move"])))
    assert got == pytest.approx(np.expm1(M.predict_spec(M.ModelSpec("linear", "v0"), manual, val)))


def test_pca_step_reduces_the_columns(train):
    spec = M.ModelSpec("linear", "full", pca=3)
    pipe = M.fit_spec(spec, M.fit_rows(train, "abs_move"))
    assert pipe.named_steps["pca"].n_components_ == 3
    assert pipe.named_steps["model"].coef_.shape == (3,)


def test_classifier_with_one_training_class_predicts_zero_probability_of_a_big_move(train, val):
    spec = M.ModelSpec("gnb", "v0", target="big_move")
    rows = M.fit_rows(train, "big_move").assign(big_move=0)
    pipe = M.fit_spec(spec, rows)
    assert (M.predict_spec(spec, pipe, val) == 0).all()


# ------------------------------------------------------------------------ tuning and CV
def test_year_blocked_folds_never_train_on_the_future():
    years = np.repeat(np.arange(2006, 2016), 4)
    folds = list(M.year_blocked_folds(years, min_train_years=3))
    assert [int(years[te][0]) for _, te in folds] == list(range(2009, 2016))
    for tr, te in folds:
        assert years[tr].max() < years[te].min() and len(np.intersect1d(tr, te)) == 0
        assert (years[te] == years[te][0]).all()


def test_tune_scores_on_validation_and_selects_the_best_row(train, val):
    g = M.tune("knn", "v0", train, val)
    assert len(g) == 12 and g["selected"].sum() == 1
    assert g.loc[g["selected"], "val_score"].iat[0] == g["val_score"].min()
    assert g["cv_score"].isna().all() and (g["n_val"] == len(M.score_rows(val, "abs_move"))).all()
    spec = M.best_spec(g)
    assert spec.family == "knn" and spec.params == json.loads(g.loc[g["selected"], "params"].iat[0])
    # the validation MAE is recomputed independently
    rows = M.score_rows(val, "abs_move")
    pred = M.predict_spec(spec, M.fit_spec(spec, M.fit_rows(train, "abs_move")), rows)
    assert np.abs(rows["abs_move"] - pred).mean() == pytest.approx(g["val_score"].min())


def test_blocked_year_cv_equals_a_manual_expanding_window_loop(train):
    spec = M.ModelSpec("linear", "v0")
    rows = M.fit_rows(train, "abs_move").reset_index(drop=True)
    errors = []
    for year in sorted(rows["year"].unique())[5:]:                       # first test year = 6th year
        past, now = rows[rows["year"] < year], rows[rows["year"] == year]
        pipe = M.fit_spec(spec, past)
        errors.append(np.abs(now["abs_move"].to_numpy() - M.predict_spec(spec, pipe, now)))
    assert M.blocked_year_cv(spec, train) == pytest.approx(np.concatenate(errors).mean())


def test_tune_classifier_maximises_auc_and_cv_column_is_optional(train, val):
    g = M.tune("logistic", "v0", train, val, with_cv=True, target="big_move")
    assert len(g) == 8 and (g["metric"] == "roc_auc").all()
    assert g.loc[g["selected"], "val_score"].iat[0] == g["val_score"].max()
    assert g["cv_score"].notna().all()


def test_tuning_never_fits_on_validation_or_test_rows(table, train, val, monkeypatch):
    fit_ids, real = [], M.fit_spec

    def spy(spec, rows):
        fit_ids.append(set(rows["event_id"]))
        return real(spec, rows)

    monkeypatch.setattr(M, "fit_spec", spy)
    M.tune("knn", "v0", train, val, with_cv=True)
    train_ids = set(train["event_id"])
    assert fit_ids and all(ids <= train_ids for ids in fit_ids)
    assert not set().union(*fit_ids) & set(val["event_id"])


def test_estimators_only_ever_see_training_targets(table, train, val, monkeypatch):
    """Spy on the sklearn estimator itself: every y passed to fit() comes from the training rows."""
    seen = []

    class Spy(LinearRegression):
        def fit(self, X, y):
            seen.append(np.asarray(y, dtype=float).copy())
            return super().fit(X, y)

    monkeypatch.setattr(M, "_estimator", lambda spec: Spy())
    M.tune("linear", "v0", train, val, with_cv=True)
    train_y = set(M.fit_rows(train, "abs_move")["abs_move"])
    assert seen and all(set(y) <= train_y for y in seen)
    assert not set().union(*map(set, seen)) & set(val["abs_move"])


def test_selection_score_directions():
    assert M.selection_score(M.ModelSpec("linear"), [1, 2, 3], [1, 2, 5]) == pytest.approx(2 / 3)
    clf = M.ModelSpec("gnb", target="big_move")
    assert M.selection_score(clf, [0, 0, 1, 1], [0.1, 0.4, 0.35, 0.8]) == pytest.approx(0.75)
    assert np.isnan(M.selection_score(clf, [1, 1], [0.2, 0.9]))


# -------------------------------------------------------------------------------- k-means
def test_company_profiles_skip_events_with_missing_inputs(train):
    t = train.copy()
    t.loc[t["cik"] == 1001, "sigma20"] = np.nan                        # a company with no sigma20 at all
    assert 1001 not in set(M.company_profiles(t)["cik"])
    assert np.isfinite(M.company_profiles(t)[M.PROFILE_COLUMNS].to_numpy(float)).all()


def test_company_profiles_match_hand_computation(train):
    prof = M.company_profiles(train)
    g = train[train["cik"] == 1000]
    row = prof[prof["cik"] == 1000].iloc[0]
    assert row["mean_abs_move"] == pytest.approx(g["abs_move"].mean())
    assert row["sd_abs_move"] == pytest.approx(g["abs_move"].std(ddof=1))
    assert row["mean_sigma20"] == pytest.approx(g["sigma20"].mean()) and row["tech"] == 1
    assert row["n_events"] == len(g) and list(prof.columns[-4:]) == M.PROFILE_COLUMNS
    assert len(M.company_profiles(train, min_events=len(g) + 1)) < len(prof)


def test_elbow_k_finds_the_bend_in_the_curve():
    curve = pd.DataFrame({"k": range(2, 9), "inertia": [100, 40, 15, 12, 10, 9, 8.5]})
    assert M.elbow_k(curve) == 4
    assert M.elbow_k(curve.iloc[:2]) == 2


def test_kmeans_curve_inertia_decreases_and_clusters_are_described(train):
    prof = M.company_profiles(train)
    curve = M.kmeans_curve(prof, range(2, 6))
    assert curve["inertia"].is_monotonic_decreasing and curve["silhouette"].between(-1, 1).all()
    k = M.elbow_k(curve)
    pipe = M.kmeans_pipeline(k).fit(prof[M.PROFILE_COLUMNS].to_numpy(float))
    labels = pipe.named_steps["kmeans"].labels_
    desc = M.describe_clusters(prof, labels)
    assert desc["n_companies"].sum() == len(prof) and desc["mean_abs_move"].is_monotonic_increasing
    again = M.kmeans_pipeline(k).fit(prof[M.PROFILE_COLUMNS].to_numpy(float)).named_steps["kmeans"].labels_
    assert np.array_equal(labels, again)                        # seed 42


# --------------------------------------------------------------------------- freeze / load
def test_freeze_and_load_roundtrip(table, tmp_path):
    spec = M.ModelSpec("linear", "v0")
    meta = M.freeze("v0-test", spec, "2026-11-04", table=table, models_dir=tmp_path)
    pipe, loaded = M.load("v0-test", models_dir=tmp_path)
    assert loaded == json.loads((tmp_path / "v0-test.json").read_text())
    assert (tmp_path / "v0-test.joblib").exists() and loaded["features"] == spec.features
    assert M.ModelSpec.from_dict(loaded["spec"]) == spec
    assert {"python", "scikit-learn", "numpy", "pandas", "scipy", "joblib"} <= set(loaded["versions"])
    assert loaded["versions"]["scikit-learn"] and loaded["created_at"].endswith("+00:00")
    assert len(loaded["training_rows_sha256"]) == 64 and loaded["source_table_sha256"] is None
    end = pd.Timestamp("2026-11-04")
    known = table[(table["release_date_et"] <= end) & (table["reaction_day"] <= end)]
    assert meta["n_rows"] == len(M.fit_rows(known, "abs_move"))
    # the loaded pipeline predicts exactly like a fresh fit on the same rows
    fresh = M.fit_spec(spec, M.fit_rows(known, "abs_move"))
    assert np.array_equal(M.predict_spec(spec, pipe, table), M.predict_spec(spec, fresh, table))


def test_freeze_uses_test_period_events_and_respects_the_end_date(table, tmp_path):
    late = M.freeze("late", M.ModelSpec("linear", "v0"), "2026-11-04", table=table, models_dir=tmp_path)
    early = M.freeze("early", M.ModelSpec("linear", "v0"), "2023-12-31", table=table, models_dir=tmp_path)
    assert late["n_rows"] > early["n_rows"]                     # live model includes 2024-2026
    assert early["training_window"]["last_release_date"] <= "2023-12-31"
    assert set(table.loc[table["release_date_et"] <= "2023-12-31", "split"]) == {"train", "val"}


def test_freeze_excludes_events_whose_outcome_was_not_yet_known(table, tmp_path):
    t = table.copy()
    i = t[t["release_date_et"] <= "2026-10-31"].index[-1]
    t.loc[i, "release_date_et"] = pd.Timestamp("2026-11-04")
    t.loc[i, "reaction_day"] = pd.Timestamp("2026-11-05")     # after-close report on the end date
    meta = M.freeze("cut", M.ModelSpec("linear", "v0"), "2026-11-04", table=t, models_dir=tmp_path)
    assert meta["n_excluded_reaction_after_end"] == 1
    cutoff = M.freeze("cut2", M.ModelSpec("linear", "v0"), "2026-11-05", table=t, models_dir=tmp_path)
    assert cutoff["n_rows"] == meta["n_rows"] + 1


def test_freeze_is_immutable_and_deterministic(table, tmp_path):
    spec = M.ModelSpec("knn", "v0", {"n_neighbors": 5, "weights": "uniform"})
    a = M.freeze("a", spec, "2026-11-04", table=table, models_dir=tmp_path)
    b = M.freeze("b", spec, "2026-11-04", table=table, models_dir=tmp_path)
    assert a["training_rows_sha256"] == b["training_rows_sha256"] and a["n_rows"] == b["n_rows"]
    pa, pb = M.load("a", tmp_path)[0], M.load("b", tmp_path)[0]
    assert np.array_equal(M.predict_spec(spec, pa, table), M.predict_spec(spec, pb, table))
    with pytest.raises(FileExistsError):
        M.freeze("a", spec, "2026-11-04", table=table, models_dir=tmp_path)
    M.freeze("a", spec, "2026-11-04", table=table, models_dir=tmp_path, overwrite=True)


def test_freeze_rejects_unsafe_versions_and_empty_training_windows(table, tmp_path):
    with pytest.raises(ValueError, match="version"):
        M.freeze("../escape", M.ModelSpec("linear", "v0"), "2026-11-04", table=table, models_dir=tmp_path)
    with pytest.raises(ValueError, match="no training rows"):
        M.freeze("empty", M.ModelSpec("linear", "v0"), "1990-01-01", table=table, models_dir=tmp_path)


def test_load_detects_a_modified_artifact_and_unknown_versions(table, tmp_path):
    M.freeze("v", M.ModelSpec("linear", "v0"), "2026-11-04", table=table, models_dir=tmp_path)
    with pytest.raises(FileNotFoundError):
        M.load("missing", tmp_path)
    with (tmp_path / "v.joblib").open("ab") as f:
        f.write(b"tampered")
    with pytest.raises(ValueError, match="hash"):
        M.load("v", tmp_path)


def test_load_warns_when_the_library_version_changed(table, tmp_path):
    M.freeze("w", M.ModelSpec("linear", "v0"), "2026-11-04", table=table, models_dir=tmp_path)
    meta = json.loads((tmp_path / "w.json").read_text())
    meta["versions"]["scikit-learn"] = "0.0.1"
    (tmp_path / "w.json").write_text(json.dumps(meta))
    with pytest.warns(UserWarning, match="scikit-learn"):
        M.load("w", tmp_path)


def test_cli_artifact_loads_in_another_process_and_predicts_like_a_fresh_fit(tmp_path):
    """`python -m src.models freeze` runs the file as __main__; the pickle must still be loadable.

    Regression test: classes pickled as __main__.FeatureClipper cannot be unpickled by src.live.
    """
    csv = tmp_path / "model_table.csv"
    synthetic_table().to_csv(csv, index=False)
    run = subprocess.run([sys.executable, "-m", "src.models", "freeze", "sub", "--family", "linear",
                          "--feature-set", "v0", "--train-end", "2026-11-04", "--table", str(csv),
                          "--models-dir", str(tmp_path / "frozen")],
                         cwd=ROOT, capture_output=True, text=True, timeout=300)
    assert run.returncode == 0, run.stderr
    pipe, meta = M.load("sub", tmp_path / "frozen")                      # this process is not __main__
    table = M.load_table(csv, include_test=True)
    spec = M.ModelSpec.from_dict(meta["spec"])
    fresh = M.fit_spec(spec, M.fit_rows(M.known_by(table, "2026-11-04"), "abs_move"))
    assert np.array_equal(M.predict_spec(spec, pipe, table), M.predict_spec(spec, fresh, table))
    assert "__main__" not in (tmp_path / "frozen" / "sub.joblib").read_bytes().decode("latin-1")


def test_estimator_docstring_explains_every_model_family():
    for family in M.REGRESSOR_FAMILIES + M.CLASSIFIER_FAMILIES:
        assert family in M._estimator.__doc__


def test_freeze_cli_writes_the_model_from_a_csv_table(tmp_path):
    csv = tmp_path / "model_table.csv"
    synthetic_table().to_csv(csv, index=False)
    shutil.rmtree(tmp_path / "out", ignore_errors=True)
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(M, "MODELS_DIR", tmp_path / "out")
        code = M.main(["freeze", "cli", "--family", "knn", "--feature-set", "v0", "--params",
                       '{"n_neighbors": 5}', "--train-end", "2026-11-04", "--table", str(csv)])
    meta = json.loads((tmp_path / "out" / "cli.json").read_text())
    assert code == 0 and meta["spec"]["params"] == {"n_neighbors": 5}
    assert len(meta["source_table_sha256"]) == 64 and Path(csv).exists()
