"""Models for the earnings-move project: feature sets, pipelines, tuning, k-means, freezing.

Why this module exists
  PLAN_DETAILS 5 and PLAN.md "Models" list the class methods the project must use. This module
  holds everything that FITS something: the feature sets, one sklearn `Pipeline` per model, the
  hyperparameter search on the validation set, the k-means company profiles and the freezing of
  a chosen model for the live test. `src.evaluate` holds everything that SCORES (metrics,
  hypothesis tests, robustness variants, tables, figures).

Models (course methods first, later-week methods behind the same interface)
  b0         baseline B0: mean |move| of the last 8 events (last 4 if fewer). No fitting, so it is
             a function (`b0_predict`), not a Pipeline.
  linear     LinearRegression (least squares; src.by_hand.ols_fit is the by-hand twin).
  knn        KNeighborsRegressor, k in {3, 5, 7, 9, 15, 25} x weights uniform / distance.
  mlp        MLPRegressor, one small hidden layer, early stopping, seed 42 (week 10).
  logistic   LogisticRegression for big_move, C in {0.01, 0.1, 1, 10} x class_weight None / balanced.
  knn_clf    KNeighborsClassifier for big_move.
  gnb        GaussianNB for big_move (week 11).
  kmeans     k-means on standardised per-company profiles, k chosen by the elbow (unsupervised).
  PCA        optional step of any pipeline (`ModelSpec.pca`, week 12).

Leakage rules enforced here (EDGE_CASES D.24-D.25, B.13)
  * Every data-dependent preprocessing step (feature clipping at the training 1st / 99th
    percentiles, median imputation, standardising, one-hot encoding, PCA, target winsorising) is
    a step of the sklearn Pipeline, so it is learned from the rows passed to `fit` and nothing
    else. `fit_spec` is the only function that fits a pipeline and it only ever receives the
    rows the caller chose; `tune` hands it training rows only.
  * Training rows exclude `short_history == 1` events (fewer than 4 earlier events, B.13).
  * Hyperparameters are chosen on the validation rows only. Year-blocked cross-validation inside
    the training rows is reported next to them as a stability check.
  * `load_table` drops the test split unless `include_test=True`, and it re-derives the split from
    `release_date_et` so a stale or hand-edited `split` column cannot let test rows through. The
    test set is scored only by `src.evaluate.evaluate_test` / `python -m src.evaluate --final`.

Why the live model may use data the test evaluation may not (freezing)
  The test-set evaluation is an out-of-time exam: the model is fit on train + validation (events up
  to 2023-12-31) and scored on 2024-2026 events it has never seen, so the 2024-2026 events must stay
  out of its training data or the score would be optimistic. The live test is a different exam. Its
  questions are events released AFTER the freeze date, so every event up to 2026-11-04, including
  the 2024-2026 test-period events, is already in the past when the live model makes its
  predictions. Leaving those events out would only throw away the newest and most relevant history
  for no protection, because no live event can be in the training data. The one requirement is
  chronology: `freeze` trains only on events whose release date AND reaction day are on or before
  `train_end_date` (an after-close report on the end date has its outcome on the next session, which
  is not yet known), and it records that date, the row count and a hash of the training rows in
  models/{version}.json so the claim can be audited.

Run (freeze a model for the live test):
  python -m src.models freeze v0 --family linear --feature-set v0 --train-end 2026-11-04
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import re
import sys
import warnings
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

import joblib
import numpy as np
import pandas as pd
import scipy
import sklearn
from sklearn.base import (BaseEstimator, OneToOneFeatureMixin, RegressorMixin, TransformerMixin,
                          clone)
from sklearn.cluster import KMeans
from sklearn.compose import ColumnTransformer, TransformedTargetRegressor
from sklearn.decomposition import PCA
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LinearRegression, LogisticRegression
from sklearn.metrics import mean_absolute_error, roc_auc_score, silhouette_score
from sklearn.naive_bayes import GaussianNB
from sklearn.neighbors import KNeighborsClassifier, KNeighborsRegressor
from sklearn.neural_network import MLPRegressor
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import FunctionTransformer, OneHotEncoder, StandardScaler
from sklearn.utils.validation import check_is_fitted

from .config import PROCESSED, ROOT, SEED
from .course_stats import sample_sd, winsor_limits, winsorize
from .features import assign_split

TABLE_PATH = PROCESSED / "model_table.csv"
MODELS_DIR = ROOT / "models"

# ---------------------------------------------------------------------------------------
# Feature sets
# ---------------------------------------------------------------------------------------
# Each group: (features, why it is a candidate predictor). Every feature uses only data public
# before the release (src.features enforces and audits this); the reasons are for the report.
FEATURE_GROUPS: dict[str, tuple[list[str], str]] = {
    "history": (
        ["hist_mean4", "hist_mean8", "hist_max4", "hist_max8"],
        "A company's own past earnings moves are the strongest known predictor: reaction size is "
        "persistent (business model, analyst coverage, float). B0 uses hist_mean8 alone; the models "
        "add the 4-event mean (recency) and the maxima (tail risk)."),
    "volatility": (
        ["sigma20", "sigma60", "beta250", "runup20", "mom60", "vol_ratio_5_60"],
        "Ordinary daily volatility scales every move (the big_move label is relative to sigma20); "
        "beta measures market sensitivity; run-up, momentum and the volume ratio proxy for "
        "expectations already priced in and unusual attention before the report."),
    "session": (
        ["sess_pre_market", "sess_intraday", "sess_after_close"],
        "Release timing is scheduled in advance. An intraday release is partly priced before the "
        "close, so its measured close-to-close move is smaller (EDGE_CASES A.3)."),
    "size": (
        ["log_mcap"],
        "Larger companies are more widely covered and react less; market cap from the latest "
        "filed share count x the pre-release close."),
    "abnormal_history": (
        ["hist_mean_abn8"],
        "Mean |abnormal move| of the last 8 events: company-specific reaction with the market "
        "component removed, so it is less noisy than the raw history on volatile market days."),
    "market": (
        ["vix_close", "qqq_ret20", "ndx_vol20"],
        "Market-wide risk appetite changes how hard every stock reacts to news: VIX level, the "
        "20-day QQQ return and the 20-day volatility of the Nasdaq-100."),
    "calendar": (
        ["days_since_prev_event", "weekday", "fiscal_q", "month"],
        "Cadence and seasonality: a long gap since the last report builds up uncertainty, fiscal Q4 "
        "reports carry full-year guidance, and weekday / month are known in advance. weekday, "
        "fiscal_q and month are category codes and are one-hot encoded."),
    "fundamentals": (
        ["revenue_yoy_growth", "rnd_to_revenue", "gross_margin", "loss_maker"],
        "Growth, R&D intensity, margins and profitability from the latest 10-Q/10-K filed before the "
        "release describe how uncertain the business is (high growth and unprofitable companies move "
        "more)."),
    "surprise": (
        ["hist_abs_surprise4"],
        "Mean |EPS surprise| of the last 4 reports: companies that often beat or miss by a lot "
        "tend to move more. Only earlier events enter (the own-quarter surprise is ex-post)."),
    "text": (
        ["prev_ai_rate_per_1k", "prev_n_words"],
        "AI-term rate and length of the PREVIOUS press release (side question: do AI-heavy names "
        "move more?). The own release is ex-post and never used (EDGE_CASES D.23)."),
    "group": (
        ["tech"],
        "Research question: are NDXT technology names different from the rest? The flag lets the "
        "models give them their own level."),
}
# Left out on purpose: n_prior_events (a company's event count grows with calendar time, so it
# mostly encodes the era and extrapolates badly), sic2 (about 40 levels, many with a single
# company, so it re-encodes the company identity), member_2026_11_04 (decided after the event).
# v0 is the early model of the staged live plan (PLAN_DETAILS 7): only these three groups.
V0_GROUPS = ("history", "volatility", "session")
FEATURE_SETS: dict[str, list[str]] = {
    "v0": [f for g in V0_GROUPS for f in FEATURE_GROUPS[g][0]],
    "full": [f for feats, _ in FEATURE_GROUPS.values() for f in feats],
}
CATEGORICAL_FEATURES = ["weekday", "fiscal_q", "month"]    # codes, not quantities: one-hot them
TARGETS = ("abs_move", "abs_abnormal_move", "big_move")

# Hyperparameter grids searched by `tune`; the kNN k values are PLAN_DETAILS 5's list.
KNN_K = (3, 5, 7, 9, 15, 25)
KNN_WEIGHTS = ("uniform", "distance")
LOGIT_C = (0.01, 0.1, 1, 10)
CLASS_WEIGHTS = (None, "balanced")
MLP_HIDDEN = ((8,), (16,), (32, 16))
MLP_ALPHA = (0.001, 0.1)
GRIDS: dict[str, list[dict]] = {
    "linear": [{}],
    "knn": [{"n_neighbors": k, "weights": w} for k in KNN_K for w in KNN_WEIGHTS],
    "mlp": [{"hidden_layer_sizes": h, "alpha": a} for h in MLP_HIDDEN for a in MLP_ALPHA],
    "logistic": [{"C": c, "class_weight": cw} for c in LOGIT_C for cw in CLASS_WEIGHTS],
    "knn_clf": [{"n_neighbors": k, "weights": w} for k in KNN_K for w in KNN_WEIGHTS],
    "gnb": [{}],
}
REGRESSOR_FAMILIES = ("linear", "knn", "mlp")
CLASSIFIER_FAMILIES = ("logistic", "knn_clf", "gnb")


def feature_table() -> pd.DataFrame:
    """One row per candidate feature: group, membership of v0 / full, categorical flag, reason."""
    rows = [{"feature": f, "group": g, "in_v0": int(f in FEATURE_SETS["v0"]),
             "in_full": int(f in FEATURE_SETS["full"]),
             "categorical": int(f in CATEGORICAL_FEATURES), "reason": why}
            for g, (feats, why) in FEATURE_GROUPS.items() for f in feats]
    return pd.DataFrame(rows)


# ---------------------------------------------------------------------------------------
# Loading the model table
# ---------------------------------------------------------------------------------------
_REQUIRED = sorted(set(FEATURE_SETS["full"]) | {
    "event_id", "ticker", "cik", "release_date_et", "reaction_day", "split", "session", "intraday",
    "timing_conflict", "short_history", "abs_move", "big_move", "abs_abnormal_move", "sigma20"})


def prepare_table(df: pd.DataFrame, include_test: bool = False) -> pd.DataFrame:
    """Validate a model table, re-derive its split from the release date and drop the test rows.

    The `split` column of model_table.csv is recomputed with `src.features.assign_split` from
    `release_date_et` and must agree with the stored one; a mismatch raises, because a wrong split
    label is exactly how test rows would leak into tuning (EDGE_CASES D.25). Test rows are removed
    unless `include_test` is True, so a default run cannot touch them. Adds `year` (release year) and
    parses `release_date_et` and `reaction_day` to datetimes. The input frame is not modified.
    """
    missing = [c for c in _REQUIRED if c not in df.columns]
    if missing:
        raise ValueError(f"model table is missing columns: {missing}")
    out = df.copy()
    out["release_date_et"] = pd.to_datetime(out["release_date_et"])
    out["reaction_day"] = pd.to_datetime(out["reaction_day"])
    expected = assign_split(out["release_date_et"])
    if not (expected.to_numpy() == out["split"].to_numpy()).all():
        raise ValueError("the split column disagrees with release_date_et; rebuild the table "
                         "with python -m src.features")
    out["year"] = out["release_date_et"].dt.year
    if not include_test:
        out = out[out["split"] != "test"]
    return out.sort_values(["release_date_et", "ticker"]).reset_index(drop=True)


def load_table(path=None, include_test: bool = False) -> pd.DataFrame:
    """Read data/processed/model_table.csv (or `path`) and prepare it; test rows only on request."""
    path = Path(path) if path else TABLE_PATH
    if not path.exists():
        raise FileNotFoundError(f"{path} not found; build it with: python -m src.features")
    return prepare_table(pd.read_csv(path), include_test=include_test)


def split_rows(df: pd.DataFrame, *splits: str) -> pd.DataFrame:
    """Rows of the table whose `split` is one of `splits` (e.g. 'train', 'val')."""
    return df[df["split"].isin(splits)]


def b0_predict(df: pd.DataFrame, target: str = "abs_move") -> pd.Series:
    """Baseline B0, no fitting: the mean |move| of the company's last 8 events, else of the last 4.

    B0_i = (1/8) * sum of abs_move over the 8 earlier events (hist_mean8); when fewer than 8 earlier
    events exist the 4-event mean hist_mean4 is used (PLAN_DETAILS 5). NaN when fewer than 4 earlier
    events exist (short_history). For the robustness target `abs_abnormal_move` the analogue is
    hist_mean_abn8. Because the history features only use earlier events (EDGE_CASES D.22), B0 is a
    legitimate pre-release prediction.
    """
    if target == "abs_move":
        return df["hist_mean8"].fillna(df["hist_mean4"]).astype(float)
    if target == "abs_abnormal_move":
        return df["hist_mean_abn8"].astype(float)
    raise ValueError(f"no baseline defined for target {target!r}")


def fit_rows(df: pd.DataFrame, target: str) -> pd.DataFrame:
    """Rows usable for training: not short_history (EDGE_CASES B.13) and with a finite target."""
    ok = (df["short_history"] == 0) & np.isfinite(df[target].astype(float))
    return df[ok]


def score_rows(df: pd.DataFrame, target: str) -> pd.DataFrame:
    """Rows usable for scoring: training-eligible rows where the baseline B0 is defined.

    Every model and B0 are scored on exactly these rows, so the paired comparisons are like for like.
    """
    rows = fit_rows(df, target)
    # Only the abnormal-move target has its own baseline; big_move uses abs_move's, so the
    # classifiers are scored on the same rows as the abs_move regressors.
    return rows[b0_predict(rows, "abs_abnormal_move" if target == "abs_abnormal_move"
                           else "abs_move").notna()]


def known_by(df: pd.DataFrame, end) -> pd.DataFrame:
    """Rows whose release date AND reaction day are on or before `end`: the outcome is already known.

    An after-close report on the last day of a period has its outcome on the next session, so a model
    fitted "up to `end`" must not learn from it (it would know a close that the next period's
    pre-market events cannot know yet). Used for the split boundaries (train <= 2021-12-31,
    train + val <= 2023-12-31) and by `freeze`. Needs the parsed dates of `prepare_table`.
    """
    end = pd.Timestamp(end)
    return df[(df["release_date_et"] <= end) & (df["reaction_day"] <= end)]


# ---------------------------------------------------------------------------------------
# Pipeline building blocks
# ---------------------------------------------------------------------------------------
def _clean(X) -> tuple[np.ndarray, np.ndarray | None]:
    """X as a float array with +-inf turned into NaN ('unknown'), and the column names if any."""
    names = np.asarray(X.columns, dtype=object) if hasattr(X, "columns") else None
    a = np.array(X, dtype=float)
    a[~np.isfinite(a)] = np.nan
    return a, names


class FeatureClipper(OneToOneFeatureMixin, TransformerMixin, BaseEstimator):
    """Winsorise every feature column at the 1st and 99th percentile of the TRAINING rows.

    Why: revenue growth, EPS surprise and R&D ratios have a few extreme values (a +24,000% growth
    figure, a 2,000% surprise). StandardScaler and kNN distances are driven by such points, so
    the columns are clipped first. `fit` learns each column's limits with
    `src.course_stats.winsor_limits` (NumPy percentiles with linear interpolation, NaN ignored)
    and `transform` clips with `winsorize`, so validation and test rows are clipped with the
    training limits (EDGE_CASES D.24, E.26). NaN stays NaN (imputed later) and +-inf is treated as
    missing. A column with no training values, or one that only holds 0 and 1, gets infinite limits
    (no clipping).
    """

    def __init__(self, lower: float = 1, upper: float = 99):
        """Store the clipping percentiles (0-100) of the training values; nothing is learned yet.

        Following scikit-learn's convention `__init__` only stores its arguments unchanged, so
        `clone` and `get_params` work and the limits are learned in `fit`.
        """
        self.lower = lower
        self.upper = upper

    def fit(self, X, y=None):
        """Learn the per-column percentile limits from the training matrix X.

        0/1 flag columns (session dummies, loss_maker, tech) and empty columns are never clipped: the
        99th percentile of a flag that is 1 in under 1% of the training rows is 0, and clipping would
        silently turn that feature into a constant.
        """
        a, names = _clean(X)
        # Set by hand because no sklearn validation helper is called here; the one-to-one mixin's
        # get_feature_names_out reads both attributes.
        self.n_features_in_ = a.shape[1]
        if names is not None:
            self.feature_names_in_ = names
        lo, hi = [], []
        for col in a.T:
            seen = col[~np.isnan(col)]
            if len(seen) == 0 or np.isin(seen, (0.0, 1.0)).all():
                lo.append(-np.inf)
                hi.append(np.inf)
            else:
                lim = winsor_limits(col, self.lower, self.upper)
                lo.append(lim.lower)
                hi.append(lim.upper)
        self.lower_, self.upper_ = np.array(lo), np.array(hi)
        return self

    def transform(self, X):
        """Clip X into the learned limits column by column."""
        check_is_fitted(self, "lower_")
        a, _ = _clean(X)
        return np.clip(a, self.lower_, self.upper_)

    def __sklearn_tags__(self):
        """scikit-learn estimator tags (1.6+), with `allow_nan` switched on.

        Missing values are legitimate input here: this step sits in front of the imputer, which is
        what removes them. The tag tells scikit-learn's tooling that NaN is not an error for it.
        """
        tags = super().__sklearn_tags__()
        tags.input_tags.allow_nan = True
        return tags


class WinsorizedTargetRegressor(RegressorMixin, BaseEstimator):
    """Fit `regressor` on a target clipped at the 1st / 99th percentile of the TRAINING target.

    Earnings moves are heavy-tailed (a few 30%+ moves), and squared-error fits chase them. `fit`
    learns the limits from the y it receives (training rows only) with
    `src.course_stats.winsor_limits`, clips y with `winsorize` and fits a clone of the regressor on
    the clipped target. `predict` is the regressor's prediction; the evaluation always compares
    against the RAW target, so raw and winsorised results are directly comparable (EDGE_CASES E.26).
    """

    def __init__(self, regressor, lower: float = 1, upper: float = 99):
        """Store the unfitted `regressor` (cloned inside `fit`) and the clipping percentiles (0-100)."""
        self.regressor = regressor
        self.lower = lower
        self.upper = upper

    def fit(self, X, y):
        """Learn the target limits from y, clip y and fit the wrapped regressor."""
        y = np.asarray(y, dtype=float)
        self.limits_ = winsor_limits(y, self.lower, self.upper)
        self.regressor_ = clone(self.regressor).fit(X, winsorize(y, self.limits_))
        return self

    def predict(self, X):
        """Predictions of the wrapped regressor."""
        check_is_fitted(self, "regressor_")
        return self.regressor_.predict(X)


def fill_history_fallback(X: pd.DataFrame) -> pd.DataFrame:
    """hist_mean8 / hist_max8 fall back to hist_mean4 / hist_max4 when fewer than 8 events exist.

    This is B0's own fallback rule applied to the features (PLAN_DETAILS 5). It is a row-wise
    operation that uses only that row's own values, so nothing is learned from other rows.
    """
    X = X.copy()
    for long_col, short_col in (("hist_mean8", "hist_mean4"), ("hist_max8", "hist_max4")):
        if long_col in X and short_col in X:
            X[long_col] = X[long_col].fillna(X[short_col])
    return X


def build_preprocessor(features: list[str]) -> ColumnTransformer:
    """Column-wise preprocessing, learned on the rows given to `fit`.

    Numeric columns:   clip at training 1/99 percentiles -> SimpleImputer(median) -> StandardScaler.
      The median imputer replaces NaN by the training median of the column (the course's
      robust centre); `keep_empty_features=True` keeps a column that is entirely missing (as 0 after
      scaling) so the input width never changes between fits. StandardScaler computes
      z = (x - mean) / SD with the POPULATION SD (ddof=0, EDGE_CASES E.27), which is the scaling the
      course applies before kNN and regression.
    Category codes (weekday, fiscal_q, month): SimpleImputer(most_frequent) -> OneHotEncoder
      (unseen categories become all zeros).
    """
    cat = [f for f in features if f in CATEGORICAL_FEATURES]
    num = [f for f in features if f not in cat]
    transformers = [("num", Pipeline([
        ("clip", FeatureClipper()),
        ("impute", SimpleImputer(strategy="median", keep_empty_features=True)),
        ("scale", StandardScaler())]), num)]
    if cat:
        transformers.append(("cat", Pipeline([
            ("impute", SimpleImputer(strategy="most_frequent", keep_empty_features=True)),
            ("onehot", OneHotEncoder(handle_unknown="ignore", sparse_output=False))]), cat))
    return ColumnTransformer(transformers, remainder="drop")


# ---------------------------------------------------------------------------------------
# Model specification and pipelines
# ---------------------------------------------------------------------------------------
@dataclass(frozen=True)
class ModelSpec:
    """Everything needed to rebuild one model: family, feature set, hyperparameters and options.

    family         linear | knn | mlp (regression); logistic | knn_clf | gnb (big_move)
    feature_set    key of FEATURE_SETS ('v0' or 'full')
    params         estimator hyperparameters, e.g. {'n_neighbors': 7, 'weights': 'distance'}
    target         abs_move, abs_abnormal_move (regression) or big_move (classification)
    winsorize      clip the TRAINING target at its 1st / 99th percentile (regression only)
    log_target     fit log1p(target) and predict expm1 of the output (regression only)
    pca            None, or PCA n_components (int, or a float = share of variance to keep)
    """

    family: str
    feature_set: str = "v0"
    params: dict = field(default_factory=dict)
    target: str = "abs_move"
    winsorize: bool = False
    log_target: bool = False
    pca: float | int | None = None

    def __post_init__(self):
        """Reject an impossible spec at construction, so a bad one can never reach `fit_spec`.

        Checks the family and feature set names, that the target suits the family (big_move exactly
        for the classifiers, and every target one of TARGETS) and that winsorize / log_target are
        only used for regression targets. The dataclass is frozen, so a valid spec stays valid.
        """
        if self.family not in REGRESSOR_FAMILIES + CLASSIFIER_FAMILIES:
            raise ValueError(f"unknown model family {self.family!r}")
        if self.feature_set not in FEATURE_SETS:
            raise ValueError(f"unknown feature set {self.feature_set!r}")
        is_clf = self.family in CLASSIFIER_FAMILIES
        if is_clf != (self.target == "big_move") or self.target not in TARGETS:
            raise ValueError(f"target {self.target!r} does not fit family {self.family!r}")
        if is_clf and (self.winsorize or self.log_target):
            raise ValueError("winsorize / log_target apply to regression targets only")

    @property
    def is_classifier(self) -> bool:
        """True for the big_move classifiers."""
        return self.family in CLASSIFIER_FAMILIES

    @property
    def features(self) -> list[str]:
        """The input columns of this model's pipeline."""
        return list(FEATURE_SETS[self.feature_set])

    @property
    def label(self) -> str:
        """Short unique name for tables, e.g. 'linear_full' or 'linear_full+pca'."""
        tags = [t for t, on in (("pca", self.pca is not None), ("winsor", self.winsorize),
                                ("log1p", self.log_target)) if on]
        return "_".join([self.family, self.feature_set]) + "".join(f"+{t}" for t in tags)

    def to_dict(self) -> dict:
        """JSON-friendly dict (tuples become lists)."""
        return json.loads(json.dumps(asdict(self)))

    @classmethod
    def from_dict(cls, d: dict) -> "ModelSpec":
        """Inverse of `to_dict` (JSON lists in hidden_layer_sizes become tuples again)."""
        d = dict(d)
        params = dict(d.pop("params", {}))
        if "hidden_layer_sizes" in params:
            params["hidden_layer_sizes"] = tuple(params["hidden_layer_sizes"])
        return cls(params=params, **d)


def _estimator(spec: ModelSpec):
    """The bare sklearn estimator of a spec, with the project's fixed settings (seed 42).

    What each family computes (x = the standardised feature vector of an event, y = its target,
    n = number of training rows; course notation of the Formula Sheet, weeks 4-5):
      linear    LinearRegression. yhat = b0 + b1 x1 + ... + bp xp, with b chosen to minimise the residual
                sum of squares RSS = sum (y_i - yhat_i)^2. scikit-learn centres X and y (that gives the
                intercept) and solves the least-squares problem with scipy.linalg.lstsq, an SVD-based
                solver that is the stable form of the normal equation b = (X'X)^-1 X'y, which
                src.by_hand.ols_fit solves directly. Collinear columns (the three session dummies add up
                to 1) get the minimum-norm solution instead of an error.
      knn       KNeighborsRegressor. yhat(x) = mean of y over the k training events nearest to x in
                Euclidean distance d(x, x') = sqrt(sum_j (x_j - x'_j)^2) ('uniform'), or the mean
                weighted by 1/d ('distance', so nearer events count more). fit only stores the training
                rows (and a search tree); predict does the search. Features are standardised first,
                otherwise the column with the biggest units would decide every distance.
      mlp       MLPRegressor, a small feed-forward network: hidden layers with ReLU units, one linear
                output, weights found by the Adam optimiser on (1/2n) sum (y - yhat)^2 +
                (alpha / 2n) ||W||^2 (alpha = L2 penalty). early_stopping holds out 15% of the TRAINING
                rows and stops once their score has not improved for 10 epochs. The target is
                standardised (see make_pipeline), seed 42.
      logistic  LogisticRegression for big_move. z = b0 + sum_j b_j x_j, p = sigma(z) = 1 / (1 + e^-z),
                predicted class 1 when p >= 0.5. b minimises the log-loss
                -sum [y ln p + (1 - y) ln(1 - p)] plus the L2 penalty (1 / 2C) ||b||^2 with lbfgs (a
                quasi-Newton method); small C = strong shrinkage. class_weight='balanced' multiplies the
                loss of class c by n / (2 n_c) so a rare class is not ignored.
      knn_clf   KNeighborsClassifier. p(x) = share (1/d-weighted if 'distance') of the k nearest
                training events with y = 1.
      gnb       GaussianNB. Treats features as independent given the class, each normal with the
                class mean and variance learned from training rows; p(1 | x) is proportional to
                prior_1 * prod_j N(x_j; mu_1j, s2_1j), normalised over the two classes. var_smoothing
                adds 1e-9 x (largest feature variance) to every variance so none is zero.
    """
    p = dict(spec.params)
    if "hidden_layer_sizes" in p:
        p["hidden_layer_sizes"] = tuple(p["hidden_layer_sizes"])
    if spec.family == "linear":
        return LinearRegression(**p)
    if spec.family == "knn":
        return KNeighborsRegressor(**p)
    if spec.family == "mlp":
        # Early stopping holds out 15% of the training rows (random, inside train) and stops after
        # 10 epochs without improvement, so the network cannot overfit for ever.
        return MLPRegressor(early_stopping=True, validation_fraction=0.15, n_iter_no_change=10,
                            max_iter=1000, random_state=SEED, **p)
    if spec.family == "logistic":
        # max_iter is raised above scikit-learn's default of 100 to give lbfgs room to converge.
        return LogisticRegression(max_iter=1000, random_state=SEED, **p)
    if spec.family == "knn_clf":
        return KNeighborsClassifier(**p)
    return GaussianNB(**p)


def make_pipeline(spec: ModelSpec) -> Pipeline:
    """Build the unfitted sklearn Pipeline of a spec.

    Steps: history_fallback -> prep (clip, impute, scale, one-hot) -> [pca] -> model. For
    regression the model step is wrapped from the inside out: MLP gets its target standardised
    (adam works on a unit scale, abs_move is about 0.07); `winsorize` clips the training target;
    `log_target` fits log1p(y) and returns expm1 of the prediction, so predictions are always on the
    scale of the raw target. Everything that learns from data sits inside the Pipeline, so
    `pipeline.fit(X_train, y_train)` is the only place any statistic is computed (EDGE_CASES D.24).

    The optional PCA step (week 12) is `PCA(n_components, svd_solver='full')`: it centres the
    standardised columns, takes the singular value decomposition X = U S V', and keeps the first m
    rows of V' (the directions of largest variance, the principal components); a float n_components
    keeps the fewest components whose explained-variance ratios s_i^2 / sum s_j^2 add up to that
    share. The model then sees the component scores X V_m, which are uncorrelated and fewer.
    """
    # validate=False keeps the input a DataFrame: fill_history_fallback works by column name, and
    # a validated copy would turn it into a bare array.
    steps = [("history_fallback", FunctionTransformer(fill_history_fallback, validate=False)),
             ("prep", build_preprocessor(spec.features))]
    if spec.pca is not None:
        steps.append(("pca", PCA(n_components=spec.pca, svd_solver="full", random_state=SEED)))
    model = _estimator(spec)
    if not spec.is_classifier:
        if spec.family == "mlp":
            model = TransformedTargetRegressor(regressor=model, transformer=StandardScaler())
        if spec.winsorize:
            model = WinsorizedTargetRegressor(model)
        if spec.log_target:
            # log1p / expm1 are exact inverses for the non-negative targets, so scikit-learn's
            # round-trip check (check_inverse) is not needed.
            model = TransformedTargetRegressor(regressor=model, func=np.log1p,
                                               inverse_func=np.expm1, check_inverse=False)
    steps.append(("model", model))
    return Pipeline(steps)


def fit_spec(spec: ModelSpec, rows: pd.DataFrame) -> Pipeline:
    """Fit a fresh pipeline on `rows`. The caller decides which rows; nothing else is read."""
    pipe = make_pipeline(spec)
    pipe.fit(rows[spec.features], rows[spec.target])
    return pipe


def predict_spec(spec: ModelSpec, pipe: Pipeline, rows: pd.DataFrame) -> np.ndarray:
    """Predictions on `rows`: abs_move-scale values (regression) or P(big_move = 1) (classifiers)."""
    X = rows[spec.features]
    if not spec.is_classifier:
        return np.asarray(pipe.predict(X), dtype=float)
    classes = list(pipe.classes_)
    if 1 not in classes:                      # training data had no positive example
        return np.zeros(len(rows))
    return pipe.predict_proba(X)[:, classes.index(1)]


def selection_score(spec: ModelSpec, y, pred) -> float:
    """Number used to choose hyperparameters: MAE (lower is better) or ROC-AUC (higher is better).

    MAE = (1/n) sum |y_i - yhat_i|. ROC-AUC = P(score of a random positive > score of a random
    negative), 0.5 for ties; it ranks events by predicted probability without a threshold, so it
    does not depend on class_weight's effect on the 0.5 cut-off. NaN if y has a single class.
    """
    y = np.asarray(y, dtype=float)
    if spec.is_classifier:
        return float(roc_auc_score(y, pred)) if len(np.unique(y)) == 2 else float("nan")
    return float(mean_absolute_error(y, pred))


# ---------------------------------------------------------------------------------------
# Hyperparameter search (validation set) and blocked year cross-validation (inside train)
# ---------------------------------------------------------------------------------------
def year_blocked_folds(years, min_train_years: int = 5) -> Iterator[tuple[np.ndarray, np.ndarray]]:
    """Expanding-window folds by calendar year: train on all earlier years, test on one year.

    For the sorted distinct years y_1 < y_2 < ..., fold j trains on rows with year < y_j and tests
    on rows with year = y_j, starting at j = min_train_years + 1 so every fit has some history.
    Nothing is shuffled and a test year is never used to train an earlier fold (the blocked
    k-fold of PLAN_DETAILS 6; sklearn's TimeSeriesSplit does the same with equal-size blocks).
    Yields (train_positions, test_positions) as integer positions into `years`.
    """
    years = np.asarray(years)
    for y in np.unique(years)[min_train_years:]:
        yield np.flatnonzero(years < y), np.flatnonzero(years == y)


def blocked_year_cv(spec: ModelSpec, train: pd.DataFrame, min_train_years: int = 5) -> float:
    """Pooled out-of-fold `selection_score` over year-blocked folds inside the training rows.

    Each training event is predicted once, by a model fit on strictly earlier years; the score is
    computed on all those predictions together. NaN if there are not enough years.
    """
    rows = fit_rows(train, spec.target).reset_index(drop=True)
    ys, preds = [], []
    for tr, te in year_blocked_folds(rows["year"], min_train_years):
        pipe = fit_spec(spec, rows.iloc[tr])
        preds.append(predict_spec(spec, pipe, rows.iloc[te]))
        ys.append(rows.iloc[te][spec.target].to_numpy(float))
    if not ys:
        return float("nan")
    return selection_score(spec, np.concatenate(ys), np.concatenate(preds))


def tune(family: str, feature_set: str, train: pd.DataFrame, val: pd.DataFrame,
         grid: list[dict] | None = None, with_cv: bool = False, **spec_kwargs) -> pd.DataFrame:
    """Try every hyperparameter combination: fit on TRAIN rows, score on VALIDATION rows.

    Selection uses the validation score only (EDGE_CASES D.25): MAE for regression, ROC-AUC for the
    classifiers. With `with_cv=True` the year-blocked CV score inside train is added as `cv_score`
    for comparison, but it does not decide. Returns one row per combination with columns model,
    feature_set, params, metric, val_score, cv_score, n_fit, n_val, spec_json and `selected`
    (True on the best row; ties go to the first combination in grid order).
    """
    rows = []
    for params in (grid if grid is not None else GRIDS[family]):
        spec = ModelSpec(family, feature_set, dict(params), **spec_kwargs)
        fit, ev = fit_rows(train, spec.target), score_rows(val, spec.target)
        pipe = fit_spec(spec, fit)
        score = selection_score(spec, ev[spec.target], predict_spec(spec, pipe, ev))
        rows.append({"model": spec.label, "feature_set": feature_set,
                     "params": json.dumps(spec.to_dict()["params"], sort_keys=True),
                     "metric": "roc_auc" if spec.is_classifier else "mae", "val_score": score,
                     "cv_score": blocked_year_cv(spec, train) if with_cv else float("nan"),
                     "n_fit": len(fit), "n_val": len(ev), "spec_json": json.dumps(spec.to_dict())})
    out = pd.DataFrame(rows)
    scores = out["val_score"].to_numpy(float)
    ok = ~np.isnan(scores)
    # If every score is NaN (e.g. a validation set with one class) fall back to the first
    # combination instead of letting nanargmax raise.
    best = (np.nanargmax(scores) if out["metric"].iat[0] == "roc_auc"
            else np.nanargmin(scores)) if ok.any() else 0
    out["selected"] = np.arange(len(out)) == best
    return out


def best_spec(grid_table: pd.DataFrame) -> ModelSpec:
    """The ModelSpec of the row marked `selected` in a `tune` table."""
    return ModelSpec.from_dict(json.loads(grid_table.loc[grid_table["selected"], "spec_json"].iat[0]))


# ---------------------------------------------------------------------------------------
# k-means company profiles (unsupervised)
# ---------------------------------------------------------------------------------------
PROFILE_COLUMNS = ["mean_abs_move", "sd_abs_move", "mean_sigma20", "tech"]


def company_profiles(df: pd.DataFrame, min_events: int = 4) -> pd.DataFrame:
    """One row per company (CIK): mean |move|, SD of |move| (ddof=1), mean sigma20, tech flag.

    These four numbers describe how big, how erratic and how volatile a company's earnings reactions
    are. Companies with fewer than `min_events` labelled events have no meaningful SD and are
    left out, as is a company with a missing profile value (k-means cannot take NaN). The caller
    passes the rows to profile (the default evaluation passes TRAINING rows only, so the profile is
    as pre-registered as the supervised models). `ticker` is the most frequent ticker of the CIK,
    for display.
    """
    rows = []
    for cik, g in df[df["abs_move"].notna()].groupby("cik"):
        if len(g) < min_events:
            continue
        rows.append({"cik": cik, "ticker": g["ticker"].mode().iat[0], "n_events": len(g),
                     "mean_abs_move": float(g["abs_move"].mean()),
                     "sd_abs_move": sample_sd(g["abs_move"]),
                     "mean_sigma20": float(g["sigma20"].mean()), "tech": float(g["tech"].max())})
    out = pd.DataFrame(rows, columns=["cik", "ticker", "n_events"] + PROFILE_COLUMNS)
    out = out.dropna(subset=PROFILE_COLUMNS).reset_index(drop=True)     # k-means cannot take NaN
    out["tech"] = out["tech"].astype(int)
    return out


def kmeans_pipeline(k: int) -> Pipeline:
    """StandardScaler -> KMeans(k, k-means++ start, n_init=10, seed 42).

    k-means minimises the within-cluster sum of squares (inertia) SSW = sum_i ||x_i - mu_c(i)||^2
    (Detailed Notes 5): Lloyd's algorithm assigns each point to its nearest centroid and moves each
    centroid to the mean of its points until nothing changes. k-means++ spreads the starting
    centroids, and the best of n_init=10 starts (lowest inertia) is kept. The profile variables are
    standardised first so that no variable dominates the Euclidean distance because of its units.
    """
    return Pipeline([("scale", StandardScaler()),
                     ("kmeans", KMeans(n_clusters=k, n_init=10, random_state=SEED))])


def kmeans_curve(profiles: pd.DataFrame, k_values=range(2, 9)) -> pd.DataFrame:
    """Inertia (and silhouette) for each k: the data of the elbow plot.

    Silhouette s(i) = (b - a) / max(a, b), with a the mean distance to the own cluster and b the mean
    distance to the nearest other cluster, averaged over points (sklearn.metrics.silhouette_score);
    near 1 means well separated. k is limited to at most n - 1 clusters.
    """
    X = profiles[PROFILE_COLUMNS].to_numpy(float)
    rows = []
    for k in k_values:
        if k >= len(X):
            break
        pipe = kmeans_pipeline(k).fit(X)
        km = pipe.named_steps["kmeans"]
        sil = silhouette_score(pipe.named_steps["scale"].transform(X), km.labels_)
        rows.append({"k": k, "inertia": float(km.inertia_), "silhouette": float(sil)})
    return pd.DataFrame(rows, columns=["k", "inertia", "silhouette"])


def elbow_k(curve: pd.DataFrame) -> int:
    """Pick k at the elbow: the point farthest from the straight line joining the first and last.

    Both axes are rescaled to [0, 1]; the distance of each (k, inertia) point from the chord between
    the first and last point is |dx*(y - y0) - dy*(x - x0)| / sqrt(dx^2 + dy^2), and the elbow is
    the k where it is largest (the 'kneedle' idea, a repeatable version of eyeballing the plot).
    With fewer than three points the smallest k is returned.
    """
    if len(curve) < 3:
        return int(curve["k"].iat[0])
    x = (curve["k"] - curve["k"].min()) / (curve["k"].max() - curve["k"].min())
    span = curve["inertia"].max() - curve["inertia"].min()
    # A flat inertia curve would divide by zero; all zeros puts every point on the chord, so the
    # distances tie and argmax picks the smallest k.
    y = (curve["inertia"] - curve["inertia"].min()) / span if span > 0 else curve["inertia"] * 0
    x, y = x.to_numpy(float), y.to_numpy(float)
    dx, dy = x[-1] - x[0], y[-1] - y[0]
    dist = np.abs(dx * (y - y[0]) - dy * (x - x[0])) / np.hypot(dx, dy)
    return int(curve["k"].iloc[int(np.argmax(dist))])


def describe_clusters(profiles: pd.DataFrame, labels) -> pd.DataFrame:
    """One row per cluster: size, tech share, mean of each profile variable, example tickers."""
    p = profiles.assign(cluster=np.asarray(labels))
    rows = []
    for c, g in p.groupby("cluster"):
        rows.append({"cluster": int(c), "n_companies": len(g), "tech_share": float(g["tech"].mean()),
                     "mean_abs_move": float(g["mean_abs_move"].mean()),
                     "sd_abs_move": float(g["sd_abs_move"].mean()),
                     "mean_sigma20": float(g["mean_sigma20"].mean()),
                     "tickers": " ".join(g.sort_values("n_events", ascending=False)["ticker"].head(8))})
    return pd.DataFrame(rows).sort_values("mean_abs_move").reset_index(drop=True)


# ---------------------------------------------------------------------------------------
# Freezing a model for the live test
# ---------------------------------------------------------------------------------------
def _sha256_file(path: Path) -> str:
    """Hex SHA-256 of a file's bytes: how `freeze` fingerprints the joblib and the source table.

    `load` recomputes it for the joblib to detect a model file that changed after freezing.
    """
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _jsonable(obj):
    """Round-trip through JSON (non-JSON values become strings) so metadata always serialises."""
    return json.loads(json.dumps(obj, default=str))


def freeze(version: str, spec: ModelSpec, train_end_date, table=None, models_dir=None,
           overwrite: bool = False) -> dict:
    """Fit `spec` on all labelled events up to `train_end_date` and save it to models/{version}.*.

    Training rows: events with `release_date_et <= train_end_date` AND `reaction_day <=
    train_end_date` (an after-close report on the end date has its outcome one session later, so it
    is not yet known), minus `short_history` rows and rows without a target. This includes the
    2024-2026 test-period events on purpose: see the module docstring for why the live model may use
    them while the test-set evaluation may not. `table` is a prepared DataFrame, a CSV path, or None
    for data/processed/model_table.csv (loaded with the test split included).

    Writes models/{version}.joblib (the fitted Pipeline) and models/{version}.json: the spec, feature
    list, estimator parameters, training window, row counts, library versions, creation time (UTC),
    the sha256 of the training rows (event_id, target and features, CSV text) and of the source table
    file, and the sha256 of the joblib file (checked by `load`). Frozen means immutable: an existing
    version raises FileExistsError unless `overwrite=True`. Returns the metadata dict.
    """
    if __name__ == "__main__":      # pickles would reference __main__.FeatureClipper, which nothing can load
        raise RuntimeError("freeze must run from the importable module: python -m src.models freeze ...")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", version):
        raise ValueError(f"version {version!r} may only contain letters, digits, '.', '_' and '-'")
    out_dir = Path(models_dir) if models_dir else MODELS_DIR
    joblib_path, json_path = out_dir / f"{version}.joblib", out_dir / f"{version}.json"
    if (joblib_path.exists() or json_path.exists()) and not overwrite:
        raise FileExistsError(f"{version} is already frozen in {out_dir}; pick a new version name")

    # Only a table read from a file has a file to hash; a DataFrame passed in memory leaves it None.
    source_sha = None
    if table is None or isinstance(table, (str, Path)):
        path = Path(table) if table else TABLE_PATH
        table = load_table(path, include_test=True)
        source_sha = _sha256_file(path)
    else:
        table = prepare_table(table, include_test=True)

    end = pd.Timestamp(train_end_date)
    known = known_by(table, end)
    rows = fit_rows(known, spec.target)
    if len(rows) == 0:
        raise ValueError(f"no training rows on or before {end.date()}")
    pipe = fit_spec(spec, rows)

    cols = ["event_id", spec.target] + spec.features
    out_dir.mkdir(parents=True, exist_ok=True)
    joblib.dump(pipe, joblib_path)
    meta = {
        "version": version,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "spec": spec.to_dict(),
        "label": spec.label,
        "target": spec.target,
        "features": spec.features,
        "estimator_params": _jsonable(pipe.named_steps["model"].get_params(deep=False)),
        "train_end_date": str(end.date()),
        "training_window": {"first_release_date": str(rows["release_date_et"].min().date()),
                            "last_release_date": str(rows["release_date_et"].max().date())},
        "n_rows": int(len(rows)),
        "n_events_up_to_end": int(len(known)),
        "n_excluded_short_history_or_no_target": int(len(known) - len(rows)),
        "n_excluded_reaction_after_end": int(((table["release_date_et"] <= end)
                                              & (table["reaction_day"] > end)).sum()),
        "versions": {"python": platform.python_version(), "scikit-learn": sklearn.__version__,
                     "numpy": np.__version__, "pandas": pd.__version__, "scipy": scipy.__version__,
                     "joblib": joblib.__version__},
        "training_rows_sha256": hashlib.sha256(
            rows[cols].to_csv(index=False).encode("utf-8")).hexdigest(),
        "source_table_sha256": source_sha,
        "artifact_sha256": _sha256_file(joblib_path),
        "note": ("Live model: trained on every event whose release and reaction day are on or before "
                 "train_end_date, including the 2024-2026 test-period events (all in the past at "
                 "prediction time). The test-set evaluation instead uses a model fit on train + "
                 "validation only."),
    }
    json_path.write_text(json.dumps(meta, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return meta


def load(version: str, models_dir=None) -> tuple[Pipeline, dict]:
    """Load a frozen model: (fitted Pipeline, metadata dict).

    Raises FileNotFoundError for an unknown version and ValueError if the joblib file no longer
    matches the sha256 recorded when it was frozen. Warns if scikit-learn or NumPy differ from the
    versions the model was fitted with (pickles are only guaranteed within one version).
    Predict with `predict_spec(ModelSpec.from_dict(meta['spec']), pipeline, rows)`; `rows` needs the
    columns in `meta['features']`.
    """
    out_dir = Path(models_dir) if models_dir else MODELS_DIR
    joblib_path, json_path = out_dir / f"{version}.joblib", out_dir / f"{version}.json"
    if not joblib_path.exists() or not json_path.exists():
        raise FileNotFoundError(f"no frozen model {version!r} in {out_dir}")
    meta = json.loads(json_path.read_text(encoding="utf-8"))
    if _sha256_file(joblib_path) != meta["artifact_sha256"]:
        raise ValueError(f"{joblib_path.name} does not match the hash recorded in {json_path.name}")
    for lib, now in (("scikit-learn", sklearn.__version__), ("numpy", np.__version__)):
        if meta["versions"].get(lib) != now:
            warnings.warn(f"{version} was fitted with {lib} {meta['versions'].get(lib)}, "
                          f"this is {now}", UserWarning, stacklevel=2)
    return joblib.load(joblib_path), meta


# ---------------------------------------------------------------------------------------
# Command line: freeze
# ---------------------------------------------------------------------------------------
def main(argv: list[str] | None = None) -> int:
    """`python -m src.models freeze VERSION --family F --feature-set S --train-end DATE`."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    fz = sub.add_parser("freeze", help="fit a model on all events up to a date and save it")
    fz.add_argument("version")
    fz.add_argument("--family", required=True, choices=REGRESSOR_FAMILIES + CLASSIFIER_FAMILIES)
    fz.add_argument("--feature-set", default="v0", choices=sorted(FEATURE_SETS))
    fz.add_argument("--params", default="{}", help='JSON, e.g. \'{"n_neighbors": 7}\'')
    fz.add_argument("--target", default=None)
    fz.add_argument("--winsorize", action="store_true")
    fz.add_argument("--train-end", required=True, help="last allowed release / reaction date")
    fz.add_argument("--table", default=None, help="model_table.csv path (default: data/processed)")
    fz.add_argument("--models-dir", default=None, help="output folder (default: models/)")
    args = parser.parse_args(argv)

    target = args.target or ("big_move" if args.family in CLASSIFIER_FAMILIES else "abs_move")
    spec = ModelSpec.from_dict({"family": args.family, "feature_set": args.feature_set,
                                "params": json.loads(args.params), "target": target,
                                "winsorize": args.winsorize})
    meta = freeze(args.version, spec, args.train_end, table=args.table, models_dir=args.models_dir)
    print(f"frozen {meta['version']} ({meta['label']}): {meta['n_rows']} rows, "
          f"{meta['training_window']['first_release_date']} to "
          f"{meta['training_window']['last_release_date']}, sha256 {meta['artifact_sha256'][:12]}")
    return 0


if __name__ == "__main__":
    # Under `python -m src.models` this file runs as __main__. Hand over to the importable copy so the
    # classes inside a frozen pipeline are pickled as src.models.X (loadable by src.live), not __main__.X.
    from src.models import main as _importable_main
    sys.exit(_importable_main())
