"""The course's statistics conventions, in one place so every notebook and module agrees.

Why this module exists. The course (COMP-4112) fixes a few conventions that differ from the
defaults of NumPy, pandas and scikit-learn, and the project must follow them (PLAN.md
"Conventions", EDGE_CASES 26-27):

  * Quartiles are the MEDIAN OF HALVES, not NumPy's interpolated percentiles. With an odd n the
    median is left out of both halves. Python How-To Guide 2.5; Detailed Notes 2.5 ("use this
    on the test"); Formula Sheet "Quartiles (course method)" and "IQR and outlier fences".
  * Sample statistics divide by n - 1 (ddof=1). NumPy's np.std/np.var divide by n unless told
    otherwise; pandas' .std() already uses n - 1. How-To Guide 1.9; Formula Sheet "Standard
    deviation: which SD?".
  * Heatmaps are drawn with annot=True, fmt='.2f', cmap='coolwarm' (How-To Guide 3.2).

What is in here:

  course_quartiles, iqr_fences,    median-of-halves quartiles, the 1.5 x IQR fences, and which
  iqr_outlier_mask                 values fall outside them
  bowley_skewness                  quartile skewness, the course's robust skewness measure
  sample_sd                        standard deviation with ddof=1
  winsor_limits, winsorize         clip heavy-tailed values at limits learned on TRAINING data
  course_summary                   one-line table of all of the above for a target column
  DDOF, HEATMAP_KWARGS             the conventions as constants

Missing values. NaN values are ignored by every function (pandas' skipna convention), so a column
with pending labels can be passed as it is. Infinite values raise ValueError, because they
would silently turn a quartile or a fence into inf/NaN.

Quick check by hand (Detailed Notes 2.5): for 13, 18, 19, 20, 21, 22, 23, 35 the quartiles are
18.5, 20.5, 22.5; IQR = 4; fences 12.5 and 28.5; so 35 is an outlier and 13 is not.
"""
from __future__ import annotations

from typing import NamedTuple

import numpy as np

DDOF = 1
"""Delta degrees of freedom for sample statistics: divide by n - 1 (How-To Guide 1.9)."""

HEATMAP_KWARGS = dict(annot=True, fmt=".2f", cmap="coolwarm")
"""Course heatmap style: `sns.heatmap(corr, **HEATMAP_KWARGS)` (How-To Guide 3.2)."""


def _finite_values(x, minimum: int = 1) -> np.ndarray:
    """x as a float array with NaN removed; raise if infinite or fewer than `minimum` values remain."""
    a = np.asarray(x, dtype=float).ravel()
    a = a[~np.isnan(a)]
    if np.isinf(a).any():
        raise ValueError("x contains infinite values; remove or cap them first.")
    if len(a) < minimum:
        raise ValueError(f"need at least {minimum} non-missing value(s); got {len(a)}.")
    return a


# --------------------------------------------------------------------------------------
# Quartiles, IQR, outliers (How-To Guide 2.5)
# --------------------------------------------------------------------------------------

def course_quartiles(x) -> tuple[float, float, float]:
    """Quartiles (Q1, Q2, Q3) by the course's median-of-halves method.

    Steps (How-To Guide 2.5, Detailed Notes 2.5, Formula Sheet "Quartiles (course method)"):
      1. sort the values;
      2. Q2 is the median of all of them;
      3. split into a lower and an upper half of h = floor(n/2) values each; if n is odd the
         median itself is left out of both halves;
      4. Q1 is the median of the lower half and Q3 the median of the upper half.

    This is the same rule as the guide's own `course_quartiles` function (the tests compare the
    two on random data). It differs from `np.percentile` and pandas `.quantile()`, which
    interpolate between values, and from R's `fivenum()`, which puts the median in both halves when
    n is odd. For 64, 77, 78, 82, 85, 92, 95 the course gives Q1 = 77 and Q3 = 92, while
    `np.percentile` gives 77.5 and 88.5. The project uses this method for IQR fences on the
    heavy-tailed `abs_move` target (EDGE_CASES 26); NumPy's default would give different fences.

    Args:
        x: numbers in any order (list, array or pandas Series). NaN values are ignored.

    Returns:
        (q1, q2, q3) as floats.

    Raises:
        ValueError: fewer than 2 non-missing values (a single value has no halves), or inf present.
    """
    s = np.sort(_finite_values(x, minimum=2))
    n = len(s)
    half = n // 2
    lower = s[:half]                                      # values below the middle
    upper = s[half + 1:] if n % 2 == 1 else s[half:]      # odd n: skip the median itself
    return float(np.median(lower)), float(np.median(s)), float(np.median(upper))


class Fences(NamedTuple):
    """Quartiles, IQR and outlier fences: lower = Q1 - k*IQR, upper = Q3 + k*IQR."""

    q1: float
    q3: float
    iqr: float
    lower: float
    upper: float


def iqr_fences(x, k: float = 1.5) -> Fences:
    """The IQR and the outlier fences, from the course quartiles.

    IQR = Q3 - Q1 is the spread of the middle half of the data; extreme values barely move
    it. The fences are lower = Q1 - k*IQR and upper = Q3 + k*IQR with k = 1.5 as taught;
    any value below `lower` or above `upper` is an outlier (Formula Sheet "IQR and outlier
    fences"). A value exactly on a fence is not an outlier. The lower fence is MINUS: the
    course slide that printed a plus was a typo (How-To Guide 3.2). For a non-negative, right-skewed
    variable such as `abs_move` the lower fence is usually negative and flags nothing; only the
    upper fence matters.

    Args:
        x: numbers in any order; NaN ignored.
        k: fence multiplier, at least 0 (1.5 is the course value, 3 flags only "far out" points).

    Returns:
        Fences(q1, q3, iqr, lower, upper).
    """
    if not k >= 0:                                        # `not >=`, not `<`: NaN is rejected too
        raise ValueError(f"k must be >= 0; got {k!r}.")
    q1, _, q3 = course_quartiles(x)
    iqr = q3 - q1
    return Fences(q1=q1, q3=q3, iqr=iqr, lower=q1 - k * iqr, upper=q3 + k * iqr)


def iqr_outlier_mask(x, k: float = 1.5) -> np.ndarray:
    """Boolean array, True where a value lies outside the IQR fences (NaN gives False).

    Same length and order as `x`, so it can index the original rows. The fences come from the
    values of `x` itself; to flag validation or test rows against TRAINING fences, compute
    `iqr_fences(train)` and compare yourself, or use `winsor_limits` / `winsorize`.
    """
    fences = iqr_fences(x, k)
    a = np.asarray(x, dtype=float).ravel()
    with np.errstate(invalid="ignore"):                   # NaN compares False, quietly
        return (a < fences.lower) | (a > fences.upper)


def bowley_skewness(x) -> float:
    """Bowley (quartile) skewness: (Q3 + Q1 - 2*Q2) / (Q3 - Q1), from the course quartiles.

    It compares the upper gap Q3 - Q2 with the lower gap Q2 - Q1 and divides by the IQR, so
    it uses only quartiles and is robust to outliers (How-To Guide 2.6; Formula Sheet). Positive means a
    longer upper tail (right skew), as expected for `abs_move`. Returns NaN when the IQR
    is 0, where the ratio is undefined.
    """
    q1, q2, q3 = course_quartiles(x)
    if q3 == q1:
        return float("nan")
    return (q3 + q1 - 2 * q2) / (q3 - q1)


# --------------------------------------------------------------------------------------
# Sample standard deviation (How-To Guide 1.9)
# --------------------------------------------------------------------------------------

def sample_sd(x) -> float:
    """Sample standard deviation: sqrt( sum((x - mean)^2) / (n - 1) ), i.e. ddof=1.

    This is the course convention for sample statistics and for sigma20/sigma60 in PLAN_DETAILS 2
    (How-To Guide 1.9; Formula Sheet "Standard deviation"). Dividing by n - 1 instead of n
    corrects the downward bias of the n-divisor when the data are a sample. For 1, 2, 3, 4, 5 the
    sample SD is sqrt(2.5) = 1.58, the population SD sqrt(2) = 1.41. scikit-learn's
    `StandardScaler` uses the population form (EDGE_CASES 27); see `by_hand.standardize_fit`.

    Args:
        x: numbers; NaN values are ignored.

    Returns:
        The SD as a float, or NaN when fewer than 2 non-missing values remain (n - 1 would be 0).
    """
    # minimum=0: unlike the quartile functions this one returns NaN for too few values instead of
    # raising, so it can be applied to every group of a groupby, including one-row groups.
    a = _finite_values(x, minimum=0)
    if len(a) < 2:
        return float("nan")
    return float(np.std(a, ddof=DDOF))


# --------------------------------------------------------------------------------------
# Winsorising (EDGE_CASES 26)
# --------------------------------------------------------------------------------------

class WinsorLimits(NamedTuple):
    """Clipping limits learned by `winsor_limits`: values are clipped into [lower, upper]."""

    lower: float
    upper: float


def winsor_limits(train_values, lower: float = 1, upper: float = 99) -> WinsorLimits:
    """Learn winsorising limits: the `lower`-th and `upper`-th percentiles of the TRAINING values.

    Earnings-day moves are heavy-tailed: a handful of 25%+ moves can dominate a squared-error
    fit, so the plan clips the training target at its 1st and 99th percentiles and reports raw
    and winsorised results (EDGE_CASES 26). The limits must come from the training rows only. Limits
    computed on all rows would let validation and test values shape the training target, a
    leak (EDGE_CASES 24-25), so this function takes only training values by design:

        limits = winsor_limits(y_train)          # learn on train
        y_train_w = winsorize(y_train, limits)   # apply to train
        y_test_w = winsorize(y_test, limits)     # apply the SAME limits to any other split

    Percentile definition. NumPy's default linear interpolation between order statistics.
    The course's median-of-halves rule is defined only for the quartiles, so it cannot give a
    1% or 99% point. (`scipy.stats.mstats.winsorize` instead replaces the lowest and highest
    floor(n * p) values by rank, which gives slightly different limits.)

    Args:
        train_values: training values (list, array or Series); NaN ignored.
        lower: lower percentile in [0, 100).
        upper: upper percentile in (0, 100], greater than `lower`.

    Returns:
        WinsorLimits(lower, upper) in the units of the values.
    """
    if not 0 <= lower < upper <= 100:
        raise ValueError(f"need 0 <= lower < upper <= 100; got lower={lower!r}, upper={upper!r}.")
    a = _finite_values(train_values, minimum=1)
    lo, hi = np.percentile(a, [lower, upper])
    return WinsorLimits(lower=float(lo), upper=float(hi))


def winsorize(values, limits: WinsorLimits):
    """Clip values into [limits.lower, limits.upper]; NaN stays NaN.

    Winsorising pulls extreme values in to the limit instead of deleting the row, so the sample
    size is unchanged. It is applied with limits learned on the training data (see
    `winsor_limits`), to the training target when fitting and optionally to other splits for the
    robustness table. Scores on the raw target are always reported next to the winsorised ones.

    Args:
        values: list, NumPy array or pandas Series/DataFrame column.
        limits: the WinsorLimits from `winsor_limits(train_values)`.

    Returns:
        The clipped values in the same kind of container (a Series keeps its index); lists
        come back as float arrays.
    """
    if not hasattr(values, "clip"):        # Series, DataFrame and ndarray have .clip; a list does not
        values = np.asarray(values, dtype=float)
    return values.clip(limits.lower, limits.upper)


# --------------------------------------------------------------------------------------
# One-line summary
# --------------------------------------------------------------------------------------

def course_summary(x, k: float = 1.5) -> dict[str, float]:
    """Descriptive statistics of one column, all by the course's conventions.

    Handy for the target-distribution table in the EDA notebook: it puts the mean and sample
    SD next to the robust quartile-based numbers, so the heavy tail of `abs_move` is visible
    (mean far above the median, large positive Bowley skewness, many points beyond the fences).

    Returns:
        dict with n (non-missing count), n_missing, mean, sd (ddof=1), min, q1, median, q3, max,
        iqr, lower_fence, upper_fence, n_outliers, bowley_skew. Needs at least 2 non-missing
        values.
    """
    raw = np.asarray(x, dtype=float).ravel()
    a = _finite_values(raw, minimum=2)
    f = iqr_fences(a, k)
    return {
        "n": float(len(a)),
        "n_missing": float(len(raw) - len(a)),
        "mean": float(a.mean()),
        "sd": sample_sd(a),
        "min": float(a.min()),
        "q1": f.q1,
        "median": float(np.median(a)),
        "q3": f.q3,
        "max": float(a.max()),
        "iqr": f.iqr,
        "lower_fence": f.lower,
        "upper_fence": f.upper,
        "n_outliers": float(((a < f.lower) | (a > f.upper)).sum()),
        "bowley_skew": bowley_skewness(a),
    }
