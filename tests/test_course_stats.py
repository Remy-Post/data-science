"""Tests for src/course_stats.py: the course's quartiles, IQR fences, ddof=1 and winsorising.

The reference answers are the worked examples printed in the course material (Python How-To
Guide 2.5, 2.6, 1.9; Detailed Notes 2.5, 3.1; Formula Sheet), plus a verbatim copy of the guide's
own `course_quartiles` / `iqr_outliers` to show our vectorised version gives identical numbers on
random data. Winsorising must learn its limits from the training values only (EDGE_CASES 26).

Run: python -m pytest -q tests/test_course_stats.py
"""
from __future__ import annotations

import math
import statistics

import numpy as np
import pandas as pd
import pytest

from src.course_stats import (
    DDOF, HEATMAP_KWARGS, WinsorLimits, bowley_skewness, course_quartiles, course_summary,
    iqr_fences, iqr_outlier_mask, sample_sd, winsor_limits, winsorize,
)


# Verbatim from the How-To Guide, section 2.5 (the reference implementation).
def guide_course_quartiles(data):
    x = sorted(data)                 # 1. sort
    n = len(x)
    half = n // 2
    lower = x[:half]                 # values below the middle
    upper = x[half + 1:] if n % 2 == 1 else x[half:]   # odd n: skip the median itself
    return statistics.median(lower), statistics.median(x), statistics.median(upper)


def guide_iqr_outliers(data):
    q1, q2, q3 = guide_course_quartiles(data)
    iqr = q3 - q1
    low, high = q1 - 1.5 * iqr, q3 + 1.5 * iqr          # the fences
    outliers = [v for v in data if v < low or v > high]
    return q1, q3, iqr, (low, high), outliers


# --------------------------------------------------------------------------------------
# Quartiles
# --------------------------------------------------------------------------------------

class TestCourseQuartilesWorkedExamples:
    def test_odd_n_leaves_the_median_out_of_both_halves(self):
        # Detailed Notes 2.5 example 1 / Formula Sheet: 64, 77, 78, 82, 85, 92, 95
        assert course_quartiles([64, 77, 78, 82, 85, 92, 95]) == (77, 82, 92)

    def test_odd_n_differs_from_numpy_and_fivenum(self):
        data = [64, 77, 78, 82, 85, 92, 95]
        q1, _, q3 = course_quartiles(data)
        np_q1, np_q3 = np.percentile(data, [25, 75])
        assert (np_q1, np_q3) == (77.5, 88.5)            # interpolation (and R's fivenum for odd n)
        assert (q1, q3) != (np_q1, np_q3)

    def test_even_n(self):
        # Detailed Notes 2.5 example 2: ages 13, 18, 19, 20, 21, 22, 23, 35
        assert course_quartiles([13, 18, 19, 20, 21, 22, 23, 35]) == (18.5, 20.5, 22.5)

    def test_even_n_eight_values_with_a_heavy_tail(self):
        # Detailed Notes: course Q1 = 5, Q3 = 350, IQR = 345 (R's IQR() would say 269.5)
        x = [2, 4, 6, 8, 10, 200, 500, 1000]
        q1, q2, q3 = course_quartiles(x)
        assert (q1, q2, q3) == (5, 9, 350)
        assert q3 - q1 == 345
        assert np.percentile(x, [25, 50, 75]).tolist() == [5.5, 9.0, 275.0]

    def test_temperatures_review_question(self):
        # Detailed Notes 3.1: 37.5, 36.1, 38.2, 32.6, 39.7, 37.2, 37.8 (unsorted, n = 7)
        q1, q2, q3 = course_quartiles([37.5, 36.1, 38.2, 32.6, 39.7, 37.2, 37.8])
        assert (q1, q2, q3) == (36.1, 37.5, 38.2)

    def test_extreme_values_do_not_move_the_quartiles(self):
        # Detailed Notes 2.5: replace 95 with 1,000,000 and Q1, Q3 stay put
        assert course_quartiles([64, 77, 78, 82, 85, 92, 1_000_000]) == (77, 82, 92)
        assert course_quartiles([3, 18, 19, 20, 21, 22, 23, 1_000_000]) == (18.5, 20.5, 22.5)

    def test_smallest_samples(self):
        assert course_quartiles([5, 9]) == (5, 7, 9)             # n = 2: halves are one value each
        assert course_quartiles([1, 2, 3]) == (1, 2, 3)          # n = 3: median left out
        assert course_quartiles([1, 2, 3, 4]) == (1.5, 2.5, 3.5)  # n = 4
        assert course_quartiles([4, 4, 4, 4, 4]) == (4, 4, 4)    # constant

    def test_order_of_input_does_not_matter(self):
        data = [95, 64, 82, 78, 92, 77, 85]
        assert course_quartiles(data) == course_quartiles(sorted(data)) == (77, 82, 92)

    def test_input_kinds_and_return_type(self):
        data = [13, 18, 19, 20, 21, 22, 23, 35]
        for kind in (list(data), np.array(data), pd.Series(data), tuple(data)):
            result = course_quartiles(kind)
            assert result == (18.5, 20.5, 22.5)
            assert all(type(v) is float for v in result)

    def test_nan_is_ignored(self):
        assert course_quartiles([13, 18, np.nan, 19, 20, 21, 22, 23, 35, np.nan]) == (18.5, 20.5, 22.5)

    def test_errors(self):
        with pytest.raises(ValueError, match="at least 2"):
            course_quartiles([3.0])
        with pytest.raises(ValueError, match="at least 2"):
            course_quartiles([np.nan, 2.0])
        with pytest.raises(ValueError, match="at least 2"):
            course_quartiles([])
        with pytest.raises(ValueError, match="infinite"):
            course_quartiles([1.0, 2.0, np.inf])


class TestCourseQuartilesMatchTheGuide:
    def test_random_integers_and_floats_all_lengths(self):
        rng = np.random.default_rng(42)
        for n in range(2, 60):                               # both parities, many lengths
            for data in (rng.integers(-50, 50, size=n).tolist(),         # many repeated values
                         rng.normal(size=n).tolist(),
                         (rng.standard_t(2, size=n) * 0.03).tolist()):    # heavy-tailed, like abs_move
                assert course_quartiles(data) == guide_course_quartiles(data), (n, data)

    def test_fences_match_the_guide(self):
        rng = np.random.default_rng(42)
        for _ in range(100):
            data = rng.standard_t(2, size=int(rng.integers(5, 80))).tolist()
            q1, q3, iqr, (low, high), outliers = guide_iqr_outliers(data)
            f = iqr_fences(data)
            assert (f.q1, f.q3, f.iqr, f.lower, f.upper) == (q1, q3, iqr, low, high)
            assert np.asarray(data)[iqr_outlier_mask(data)].tolist() == outliers


# --------------------------------------------------------------------------------------
# IQR fences
# --------------------------------------------------------------------------------------

class TestIQRFences:
    def test_ages_example(self):
        # Formula Sheet: Q1 = 18.5, Q3 = 22.5, IQR = 4, fences 12.5 and 28.5; 35 is an outlier, 13 is not
        data = [13, 18, 19, 20, 21, 22, 23, 35]
        f = iqr_fences(data)
        assert (f.q1, f.q3, f.iqr, f.lower, f.upper) == (18.5, 22.5, 4.0, 12.5, 28.5)
        assert np.array(data)[iqr_outlier_mask(data)].tolist() == [35]
        assert iqr_outlier_mask(data).tolist() == [False] * 7 + [True]

    def test_temperatures_example_with_the_lower_fence_minus(self):
        # How-To Guide 2.5 / Notes 3.1: fences (32.95, 41.35); 32.6 is the only outlier
        data = [37.5, 36.1, 38.2, 32.6, 39.7, 37.2, 37.8]
        f = iqr_fences(data)
        assert f.iqr == pytest.approx(2.1)
        assert f.lower == pytest.approx(32.95)
        assert f.upper == pytest.approx(41.35)
        assert np.array(data)[iqr_outlier_mask(data)].tolist() == [32.6]

    def test_changing_the_extremes_does_not_move_the_fences(self):
        # Formula Sheet: change 35 to 1,000,000, or 13 to 3: Q1, Q3 and the fences stay
        base = iqr_fences([13, 18, 19, 20, 21, 22, 23, 35])
        assert iqr_fences([13, 18, 19, 20, 21, 22, 23, 1_000_000]) == base
        assert iqr_fences([3, 18, 19, 20, 21, 22, 23, 35]) == base
        # 13 is above the lower fence 12.5 (not an outlier); 12 or 3 in its place would be
        for first, flagged in [(13, False), (12, True), (3, True)]:
            assert bool(iqr_outlier_mask([first, 18, 19, 20, 21, 22, 23, 35])[0]) is flagged

    def test_a_value_exactly_on_a_fence_is_not_an_outlier(self):
        data = [12.5, 18, 19, 20, 21, 22, 23, 28.5]       # fences 12.5 and 28.5 from the ages example
        # (Q1 = 18.5, Q3 = 22.5 are unchanged because only the extremes differ)
        assert iqr_outlier_mask(data).tolist() == [False] * 8

    def test_multiplier_k(self):
        data = [13, 18, 19, 20, 21, 22, 23, 35]
        wide = iqr_fences(data, k=3)
        assert (wide.lower, wide.upper) == (18.5 - 12, 22.5 + 12)
        assert iqr_outlier_mask(data, k=3).sum() == 1               # 35 > 22.5 + 12 = 34.5
        assert iqr_outlier_mask(data, k=4).sum() == 0               # 35 <= 22.5 + 16 = 38.5
        zero = iqr_fences(data, k=0)
        assert (zero.lower, zero.upper) == (zero.q1, zero.q3)
        with pytest.raises(ValueError, match="k must be"):
            iqr_fences(data, k=-1)
        with pytest.raises(ValueError, match="k must be"):
            iqr_fences(data, k=float("nan"))

    def test_mask_keeps_length_order_and_nan(self):
        x = np.array([35.0, 20.0, np.nan, 19.0, 18.0, 21.0, 22.0, 23.0, 13.0, np.nan])
        mask = iqr_outlier_mask(x)
        assert mask.shape == x.shape and mask.dtype == bool
        assert mask.tolist() == [True, False, False, False, False, False, False, False, False, False]

    def test_constant_data_flags_nothing_at_the_fence_but_anything_different(self):
        # IQR = 0: both fences equal the constant; any different value is an outlier
        assert iqr_outlier_mask([5, 5, 5, 5, 5, 6]).tolist() == [False] * 5 + [True]

    def test_pandas_series_in(self):
        s = pd.Series([13, 18, 19, 20, 21, 22, 23, 35], index=list("abcdefgh"))
        assert iqr_outlier_mask(s).tolist() == [False] * 7 + [True]
        assert iqr_fences(s).upper == 28.5


# --------------------------------------------------------------------------------------
# Skewness, SD
# --------------------------------------------------------------------------------------

class TestBowleySkewness:
    def test_how_to_guide_example(self):
        # How-To Guide 2.6: course quartiles of 20, 24, ..., 50 -> -0.0286 (very slight left skew)
        assert bowley_skewness([20, 24, 28, 32, 35, 40, 42, 45, 50]) == pytest.approx(-0.0286, abs=1e-4)

    def test_right_skew_is_positive_and_symmetric_is_zero(self):
        assert bowley_skewness([1, 2, 3, 4, 100, 200, 400]) > 0
        assert bowley_skewness([1, 2, 3, 4, 5, 6, 7]) == 0

    def test_zero_iqr_is_nan(self):
        assert math.isnan(bowley_skewness([4, 4, 4, 4]))


class TestSampleSD:
    def test_guide_example_uses_n_minus_one(self):
        # How-To Guide 1.9: np.std(x, ddof=1) = 37.13 for 3, 4, 5, 6, 7, 11, 104
        x = [3, 4, 5, 6, 7, 11, 104]
        assert sample_sd(x) == pytest.approx(37.13, abs=0.01)
        assert sample_sd(x) == pytest.approx(np.std(x, ddof=1), rel=1e-14)
        assert sample_sd(x) > np.std(x)                          # the n divisor is smaller

    def test_formula_sheet_examples(self):
        assert sample_sd([1, 2, 3, 4, 5]) == pytest.approx(math.sqrt(2.5))      # 1.58 (population: 1.41)
        assert sample_sd([4, 5, 3, 4, 5, 5, 3]) == pytest.approx(0.900, abs=1e-3)  # "what R gives"
        assert sample_sd([2, 4, 6]) == pytest.approx(2.0)

    def test_agrees_with_pandas_and_statistics(self):
        x = np.random.default_rng(42).normal(size=500)
        assert sample_sd(x) == pytest.approx(pd.Series(x).std(), rel=1e-14)
        assert sample_sd(x) == pytest.approx(statistics.stdev(x.tolist()), rel=1e-12)
        assert DDOF == 1

    def test_nan_ignored_and_short_input_is_nan(self):
        assert sample_sd([2, 4, np.nan, 6]) == pytest.approx(2.0)
        assert math.isnan(sample_sd([3.0]))
        assert math.isnan(sample_sd([]))
        assert math.isnan(sample_sd([np.nan, np.nan, 1.0]))

    def test_constant_data_is_zero_and_inf_raises(self):
        assert sample_sd([7, 7, 7]) == 0.0
        with pytest.raises(ValueError, match="infinite"):
            sample_sd([1.0, np.inf])


# --------------------------------------------------------------------------------------
# Winsorising
# --------------------------------------------------------------------------------------

def _heavy_tailed(n, seed, scale=0.03):
    return np.abs(np.random.default_rng(seed).standard_t(3, size=n)) * scale


class TestWinsorLimits:
    def test_limits_are_the_training_percentiles(self):
        train = _heavy_tailed(2000, 42)
        lim = winsor_limits(train)
        lo, hi = np.percentile(train, [1, 99])
        assert (lim.lower, lim.upper) == (lo, hi)
        assert isinstance(lim, WinsorLimits)

    def test_known_values(self):
        lim = winsor_limits(np.arange(1, 101))                     # linear interpolation
        assert lim.lower == pytest.approx(1.99)
        assert lim.upper == pytest.approx(99.01)
        lim = winsor_limits(np.arange(1, 101), lower=5, upper=95)
        assert (lim.lower, lim.upper) == (pytest.approx(5.95), pytest.approx(95.05))

    def test_nan_ignored_and_series_accepted(self):
        train = _heavy_tailed(500, 42)
        with_nan = pd.Series(np.concatenate([train, [np.nan] * 25]))
        assert winsor_limits(with_nan) == winsor_limits(train)

    @pytest.mark.parametrize("lower, upper", [(-1, 99), (1, 101), (50, 50), (99, 1)])
    def test_bad_percentiles(self, lower, upper):
        with pytest.raises(ValueError, match="lower"):
            winsor_limits([1, 2, 3], lower=lower, upper=upper)

    def test_empty_or_all_missing_raises(self):
        with pytest.raises(ValueError, match="at least 1"):
            winsor_limits([])
        with pytest.raises(ValueError, match="at least 1"):
            winsor_limits([np.nan, np.nan])


class TestWinsorize:
    def test_clips_to_the_limits_and_leaves_the_rest_alone(self):
        lim = WinsorLimits(0.0, 10.0)
        out = winsorize([-5, 0, 3, 10, 12.5], lim)
        assert out.tolist() == [0.0, 0.0, 3.0, 10.0, 10.0]

    def test_nan_stays_nan_and_length_is_unchanged(self):
        out = winsorize(np.array([1.0, np.nan, 99.0]), WinsorLimits(2.0, 50.0))
        assert out.shape == (3,)
        assert out[0] == 2.0 and np.isnan(out[1]) and out[2] == 50.0

    def test_series_keeps_its_index(self):
        s = pd.Series([1.0, 5.0, 100.0], index=["a", "b", "c"], name="abs_move")
        out = winsorize(s, WinsorLimits(2.0, 50.0))
        assert isinstance(out, pd.Series) and out.index.tolist() == ["a", "b", "c"]
        assert out.tolist() == [2.0, 5.0, 50.0]
        assert s.tolist() == [1.0, 5.0, 100.0]                     # the input is not modified

    def test_input_array_is_not_modified(self):
        x = np.array([1.0, 5.0, 100.0])
        winsorize(x, WinsorLimits(2.0, 50.0))
        assert x.tolist() == [1.0, 5.0, 100.0]

    def test_limits_come_from_train_only(self):
        # EDGE_CASES 26 / 24: the limits are learned on the training rows and applied unchanged
        # to a later period whose distribution is different (here, a volatile test period)
        train = _heavy_tailed(2000, 42, scale=0.03)
        test = _heavy_tailed(800, 7, scale=0.09)                   # three times wider
        limits = winsor_limits(train)
        test_w = winsorize(test, limits)
        # the test values are cut at the TRAIN percentile ...
        assert test_w.max() == limits.upper
        assert test_w.min() >= limits.lower
        # ... which is not where the test data's own 99th percentile is
        own = winsor_limits(test)
        assert own.upper > limits.upper * 1.5
        assert test_w.max() != own.upper
        # many test points exceed the train limit (the whole point of not re-fitting)
        assert (test > limits.upper).sum() > 0.05 * len(test)
        # values inside the limits are untouched
        inside = (test >= limits.lower) & (test <= limits.upper)
        np.testing.assert_array_equal(test_w[inside], test[inside])

    def test_limits_do_not_depend_on_other_splits(self):
        train = _heavy_tailed(1000, 42)
        before = winsor_limits(train)
        winsorize(_heavy_tailed(500, 8, scale=1.0), before)        # applying to other data ...
        assert winsor_limits(train) == before                      # ... never changes the limits
        assert winsor_limits(train.copy()) == before

    def test_train_winsorised_tail_mass(self):
        train = _heavy_tailed(2000, 42)
        lim = winsor_limits(train)
        w = winsorize(train, lim)
        assert w.max() == lim.upper and w.min() == lim.lower
        assert (w == lim.upper).sum() >= 1 and (train > lim.upper).sum() == pytest.approx(0.01 * 2000, abs=3)
        assert w.mean() <= train.mean()                            # heavy right tail pulled in
        assert len(w) == len(train)

    def test_list_input_becomes_float_array(self):
        out = winsorize([1, 2, 30], WinsorLimits(2, 10))
        assert isinstance(out, np.ndarray) and out.dtype == float
        assert out.tolist() == [2.0, 2.0, 10.0]


# --------------------------------------------------------------------------------------
# Summary and constants
# --------------------------------------------------------------------------------------

class TestSummaryAndConstants:
    def test_course_summary_on_the_ages_example(self):
        s = course_summary([13, 18, 19, 20, 21, 22, 23, 35, np.nan])
        assert s["n"] == 8 and s["n_missing"] == 1
        assert (s["q1"], s["median"], s["q3"], s["iqr"]) == (18.5, 20.5, 22.5, 4.0)
        assert (s["lower_fence"], s["upper_fence"], s["n_outliers"]) == (12.5, 28.5, 1)
        assert (s["min"], s["max"]) == (13, 35)
        assert s["mean"] == pytest.approx(171 / 8)
        assert s["sd"] == pytest.approx(np.std([13, 18, 19, 20, 21, 22, 23, 35], ddof=1))
        assert s["bowley_skew"] == pytest.approx(0.0)

    def test_course_summary_shows_the_heavy_tail(self):
        s = course_summary(_heavy_tailed(3000, 42))
        assert s["mean"] > s["median"]
        assert s["bowley_skew"] > 0
        assert s["n_outliers"] > 0.03 * s["n"]

    def test_constants(self):
        assert DDOF == 1
        assert HEATMAP_KWARGS == {"annot": True, "fmt": ".2f", "cmap": "coolwarm"}
