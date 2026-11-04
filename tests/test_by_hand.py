"""Tests for src/by_hand.py: least squares, kNN and standardising must match scikit-learn.

The course asks us to code OLS and kNN by hand once and show they agree with the library
(PLAN_DETAILS 5, EDGE_CASES 46). Three kinds of test:
  1. worked examples from the course notes, where the answer is known on paper;
  2. agreement with scikit-learn on random data (seed 42): OLS to 1e-8, kNN regression to 1e-10,
     kNN classification EXACTLY, including ties between classes and zero distances;
  3. edge cases: singular design matrices, bad shapes, NaN, k out of range, constant columns.

Run: python -m pytest -q tests/test_by_hand.py
"""
from __future__ import annotations

import numpy as np
import pytest
from sklearn.linear_model import LinearRegression
from sklearn.neighbors import KNeighborsClassifier, KNeighborsRegressor
from sklearn.preprocessing import StandardScaler

from src import by_hand
from src.by_hand import (
    knn_classify, knn_predict_proba, knn_regress, ols_fit, ols_predict,
    standardize_fit, standardize_transform,
)

SEED = 42
K_VALUES = [1, 3, 5, 9, 15]
WEIGHTINGS = ["uniform", "distance"]


# --------------------------------------------------------------------------------------
# Least squares
# --------------------------------------------------------------------------------------

class TestOLSWorkedExamples:
    """Numbers printed in the course material (Detailed Notes 4.5, How-To Guide 4.5)."""

    def test_three_point_example(self):
        # x = 1, 2, 3; y = 2, 4, 5 -> y_hat = 0.667 + 1.5 x (Formula Sheet)
        fit = ols_fit(np.array([[1.0], [2.0], [3.0]]), [2, 4, 5])
        assert fit.coef[0] == pytest.approx(1.5)
        assert fit.intercept == pytest.approx(2 / 3)
        pred = ols_predict(fit, [[1], [2], [3]])
        assert pred == pytest.approx([2.1667, 3.6667, 5.1667], abs=1e-4)

    def test_class_example(self):
        # x = 5, 15, ..., 55 -> beta1 = 945/1750 = 0.54, beta0 = 5.633
        x = np.array([5, 15, 25, 35, 45, 55]).reshape(-1, 1)
        y = np.array([5, 20, 14, 32, 22, 38])
        fit = ols_fit(x, y)
        assert fit.coef[0] == pytest.approx(0.54)
        assert fit.intercept == pytest.approx(5.633333, abs=1e-6)
        assert ols_predict(fit, x) == pytest.approx([8.333, 13.733, 19.133, 24.533, 29.933, 35.333], abs=1e-3)
        rss = np.sum((y - ols_predict(fit, x)) ** 2)
        assert rss == pytest.approx(202.53, abs=0.01)

    def test_multiple_regression_example(self):
        # y = 1*x0 + 2*x1 + 3 exactly -> coef [1, 2], intercept 3, predict([3, 5]) = 16
        X = np.array([[1, 1], [1, 2], [2, 2], [2, 3]])
        y = np.array([6, 8, 9, 11])
        fit = ols_fit(X, y)
        assert fit.coef == pytest.approx([1.0, 2.0])
        assert fit.intercept == pytest.approx(3.0)
        assert ols_predict(fit, [[3, 5]]) == pytest.approx([16.0])


def _random_regression_data(n, p, seed=SEED, offset=0.0):
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n, p)) + offset
    beta = rng.normal(size=p)
    y = X @ beta + 2.5 + rng.normal(scale=0.5, size=n)
    return X, y


class TestOLSMatchesSklearn:
    @pytest.mark.parametrize("intercept", [True, False])
    @pytest.mark.parametrize("n, p", [(200, 5), (50, 12), (500, 1), (30, 29)])
    def test_coefficients_and_predictions(self, n, p, intercept):
        X, y = _random_regression_data(n, p)
        X_new = np.random.default_rng(SEED + 1).normal(size=(40, p))
        fit = ols_fit(X, y, intercept=intercept)
        ref = LinearRegression(fit_intercept=intercept).fit(X, y)
        np.testing.assert_allclose(fit.coef, ref.coef_, rtol=0, atol=1e-8)
        np.testing.assert_allclose(fit.intercept, ref.intercept_, rtol=0, atol=1e-8)
        np.testing.assert_allclose(ols_predict(fit, X), ref.predict(X), rtol=0, atol=1e-8)
        np.testing.assert_allclose(ols_predict(fit, X_new), ref.predict(X_new), rtol=0, atol=1e-8)

    @pytest.mark.parametrize("intercept", [True, False])
    def test_large_feature_means_stay_accurate(self, intercept):
        # features like log market cap (~26) or a year (~2020) are far from zero; the intercept
        # must not lose digits (this is why ols_fit centres before solving)
        X, y = _random_regression_data(300, 6, offset=1000.0)
        fit = ols_fit(X, y, intercept=intercept)
        ref = LinearRegression(fit_intercept=intercept).fit(X, y)
        np.testing.assert_allclose(fit.coef, ref.coef_, rtol=0, atol=1e-8)
        np.testing.assert_allclose(fit.intercept, ref.intercept_, rtol=0, atol=1e-8)

    def test_equals_the_textbook_normal_equation_on_a_column_of_ones(self):
        # beta = solve(A'A, A'y) with A = [1, X] is what the docstring says the centred
        # version is algebraically equal to
        X, y = _random_regression_data(120, 4)
        A = np.column_stack([np.ones(len(X)), X])
        beta = np.linalg.solve(A.T @ A, A.T @ y)
        fit = ols_fit(X, y)
        np.testing.assert_allclose(fit.intercept, beta[0], rtol=0, atol=1e-10)
        np.testing.assert_allclose(fit.coef, beta[1:], rtol=0, atol=1e-10)

    def test_normal_equation_holds(self):
        # the residuals are orthogonal to every column of X (and sum to zero with an intercept)
        X, y = _random_regression_data(150, 7)
        fit = ols_fit(X, y)
        resid = y - ols_predict(fit, X)
        assert np.abs(X.T @ resid).max() < 1e-9
        assert abs(resid.sum()) < 1e-9

    def test_no_intercept_means_zero_intercept(self):
        X, y = _random_regression_data(80, 3)
        assert ols_fit(X, y, intercept=False).intercept == 0.0

    def test_accepts_lists_and_integers(self):
        fit = ols_fit([[1, 2], [2, 1], [3, 5], [4, 3]], [3, 4, 9, 8])
        ref = LinearRegression().fit([[1, 2], [2, 1], [3, 5], [4, 3]], [3, 4, 9, 8])
        np.testing.assert_allclose(fit.coef, ref.coef_, atol=1e-10)


class TestOLSEdgeCases:
    def test_constant_column_with_intercept_is_rejected(self):
        X, y = _random_regression_data(50, 3)
        X[:, 1] = 7.0
        with pytest.raises(ValueError, match="linearly dependent"):
            ols_fit(X, y)

    @pytest.mark.parametrize("n", [7, 30, 7000])
    @pytest.mark.parametrize("value", [0.1, 26.3, 3.7, 1e-3, 2020.0])
    def test_lone_constant_column_is_rejected_even_when_its_mean_is_inexact(self, value, n):
        # The mean of 30 copies of 0.1 (or 26.3, ...) is off by an ulp, so centring leaves rounding
        # residue of ~1e-15 instead of exact zeros. That residue must not pass for a real column:
        # a plain matrix-rank test accepted it and returned garbage coefficients.
        y = np.random.default_rng(SEED).normal(size=n)
        with pytest.raises(ValueError, match="constant"):
            ols_fit(np.full((n, 1), value), y)

    @pytest.mark.parametrize("value", [0.1, 26.3, 3.7])
    def test_inexact_constant_column_among_real_columns_is_rejected(self, value):
        # before the fix this case only produced a RuntimeWarning and a meaningless coefficient
        X, y = _random_regression_data(60, 3)
        X[:, 2] = value
        with pytest.raises(ValueError, match="linearly dependent"):
            ols_fit(X, y)

    def test_single_row_cannot_fit_a_slope(self):
        with pytest.raises(ValueError, match="linearly dependent"):
            ols_fit([[1.0, 2.0]], [3.0])

    def test_small_columns_next_to_large_offsets_are_not_mistaken_for_dependent(self):
        # Unstandardised mix as in the project: a year (~2020 +- 3), a log market cap, a feature
        # with SD 0.002 and a rare 0/1 flag. None is redundant, so the fit must go through and agree
        # with scikit-learn (the rank test must not scale its tolerance by the size of the offsets).
        rng = np.random.default_rng(SEED)
        n = 3000
        X = np.column_stack([2020 + 3 * rng.normal(size=n), 26 + 1.5 * rng.normal(size=n),
                             0.002 * rng.normal(size=n), (rng.random(n) < 0.01).astype(float)])
        y = 0.01 * X[:, 3] + 3 * X[:, 2] + rng.normal(size=n)
        fit = ols_fit(X, y)
        ref = LinearRegression().fit(X, y)
        np.testing.assert_allclose(fit.coef, ref.coef_, rtol=0, atol=1e-8)
        np.testing.assert_allclose(fit.intercept, ref.intercept_, rtol=0, atol=1e-8)

    def test_constant_column_without_intercept_is_fine(self):
        # with no intercept a constant column plays the role of one, so it is not redundant
        X, y = _random_regression_data(50, 3)
        X[:, 1] = 1.0
        ref = LinearRegression(fit_intercept=False).fit(X, y)
        np.testing.assert_allclose(ols_fit(X, y, intercept=False).coef, ref.coef_, atol=1e-8)

    def test_duplicated_column_is_rejected(self):
        X, y = _random_regression_data(50, 3)
        X = np.column_stack([X, X[:, 0]])
        with pytest.raises(ValueError, match="linearly dependent"):
            ols_fit(X, y)

    def test_dummy_variable_trap_is_rejected(self):
        # a full set of dummy columns plus an intercept (e.g. all three sessions)
        rng = np.random.default_rng(SEED)
        session = rng.integers(0, 3, size=60)
        X = np.eye(3)[session]
        with pytest.raises(ValueError, match="linearly dependent"):
            ols_fit(X, rng.normal(size=60))

    def test_fewer_samples_than_coefficients_is_rejected(self):
        X, y = _random_regression_data(5, 8)
        with pytest.raises(ValueError, match="linearly dependent"):
            ols_fit(X, y)

    def test_near_collinear_columns_warn(self):
        rng = np.random.default_rng(SEED)
        x1 = rng.normal(size=100)
        X = np.column_stack([x1, x1 + 1e-7 * rng.normal(size=100)])
        y = x1 + rng.normal(size=100)
        with pytest.warns(RuntimeWarning, match="ill-conditioned"):
            ols_fit(X, y)

    @pytest.mark.parametrize("X, y", [
        (np.ones(5), np.ones(5)),                        # X not 2-D
        (np.ones((5, 2)), np.ones(4)),                   # length mismatch
        (np.ones((5, 2)), np.ones((5, 1))),              # y not 1-D
        (np.full((5, 2), np.nan), np.ones(5)),           # NaN in X
        (np.random.default_rng(1).normal(size=(5, 2)), [1, 2, np.inf, 4, 5]),   # inf in y
        (np.empty((0, 2)), np.empty(0)),                 # no rows
    ])
    def test_bad_input_raises(self, X, y):
        with pytest.raises(ValueError):
            ols_fit(X, y)

    def test_predict_feature_mismatch_raises(self):
        X, y = _random_regression_data(40, 3)
        with pytest.raises(ValueError, match="features"):
            ols_predict(ols_fit(X, y), np.ones((4, 2)))


# --------------------------------------------------------------------------------------
# k-nearest neighbours
# --------------------------------------------------------------------------------------

def _random_knn_data(seed=SEED, n_train=120, n_query=60, n_features=4, n_classes=3):
    rng = np.random.default_rng(seed)
    X_train = rng.normal(size=(n_train, n_features))
    X_query = rng.normal(size=(n_query, n_features))
    y_reg = X_train[:, 0] - 2 * X_train[:, 1] + rng.normal(scale=0.5, size=n_train)
    y_cls = rng.integers(0, n_classes, size=n_train)
    return X_train, y_reg, y_cls, X_query


class TestKNNWorkedExamples:
    """Hand-computed answers from Detailed Notes 4.2 and the How-To Guide 4.2."""

    X = np.array([[1.23, 4.56], [1.55, 4.89], [1.87, 5.12], [2.25, 6.47], [3.01, 8.24]])
    cls = np.array(["c1", "c1", "c2", "c2", "c2"])
    out = np.array([5, 5, 6, 7, 8])
    new = np.array([[1.92, 5.55]])

    def test_classification_slide_16(self):
        assert knn_classify(self.X, self.cls, self.new, k=1)[0] == "c2"   # nearest is sample 3
        assert knn_classify(self.X, self.cls, self.new, k=3)[0] == "c2"   # votes: c2, c1, c2

    def test_k4_is_a_tie_and_goes_to_the_first_class(self):
        # k = 4 adds sample 1 (c1): 2 votes each. sklearn picks the class that sorts first.
        assert knn_classify(self.X, self.cls, self.new, k=4)[0] == "c1"
        ref = KNeighborsClassifier(n_neighbors=4, algorithm="brute").fit(self.X, self.cls)
        assert ref.predict(self.new)[0] == "c1"

    def test_regression_slide_25(self):
        assert knn_regress(self.X, self.out, self.new, k=3)[0] == pytest.approx(6.0)
        # weighted: 27.630 / 4.6547 = 5.936 (Detailed Notes: "5.936")
        assert knn_regress(self.X, self.out, self.new, k=3, weights="distance")[0] == pytest.approx(5.936, abs=1e-3)
        # all five samples weighted: 5.9248 (the number the notes mention for k = 5)
        assert knn_regress(self.X, self.out, self.new, k=5, weights="distance")[0] == pytest.approx(5.9248, abs=1e-3)

    def test_euclidean_distances_of_the_example(self):
        dist, idx = by_hand._nearest_neighbours(self.X, self.new, k=5)
        assert dist[0] == pytest.approx([0.4329, 0.7566, 0.9774, 1.2067, 2.9024], abs=1e-4)
        assert idx[0].tolist() == [2, 1, 3, 0, 4]          # sample 3, 2, 4, 1, 5

    def test_week4_practice_question(self):
        # A(1,1) c1, B(2,2) c1, C(5,5) c2, D(6,5) c2, E(5,6) c2; new point (3, 2)
        X = np.array([[1, 1], [2, 2], [5, 5], [6, 5], [5, 6]])
        y = np.array(["c1", "c1", "c2", "c2", "c2"])
        assert knn_classify(X, y, [[3, 2]], k=1)[0] == "c1"
        assert knn_classify(X, y, [[3, 2]], k=3)[0] == "c1"

    def test_how_to_guide_class_example_and_its_distance_tie(self):
        # How-To Guide 4.2: new point (8, 21); the guide's sklearn call prints class 1 for k = 5.
        x = [4, 5, 10, 4, 3, 11, 14, 8, 10, 12]
        y = [21, 19, 24, 17, 16, 25, 24, 22, 21, 21]
        classes = [0, 0, 1, 0, 0, 1, 1, 0, 1, 1]
        data = np.column_stack([x, y])
        assert knn_classify(data, classes, [[8, 21]], k=1)[0] == 0           # nearest is (8, 22)
        # k = 5 sits exactly on a distance tie: the 5th place is shared by (4, 21), class 0, and
        # (12, 21), class 1, both at distance 4, so the answer depends on the tie rule. We take
        # the row listed first, (4, 21): class 0. scikit-learn's own answer for this example
        # depends on the input dtype (float64 input uses a heap search that also keeps the
        # earlier row; integer input takes another code path and returns class 1), which is why
        # its documentation says such ties "depend on the ordering of the training data".
        dist, idx = by_hand._nearest_neighbours(data.astype(float), np.array([[8.0, 21.0]]), k=6)
        assert dist[0, 4] == dist[0, 5] == 4.0 and sorted(idx[0, 4:]) == [0, 9]
        assert knn_classify(data, classes, [[8, 21]], k=5)[0] == 0
        # either side of the tie the vote is level (2:2 and 3:3), and the smaller label wins
        assert knn_classify(data, classes, [[8, 21]], k=4)[0] == 0
        assert knn_classify(data, classes, [[8, 21]], k=6)[0] == 0


class TestKNNMatchesSklearn:
    @pytest.mark.parametrize("seed", [SEED, SEED + 1, SEED + 2])
    @pytest.mark.parametrize("weights", WEIGHTINGS)
    @pytest.mark.parametrize("k", K_VALUES)
    def test_regression(self, k, weights, seed):
        X, y, _, Xq = _random_knn_data(seed)
        ref = KNeighborsRegressor(n_neighbors=k, weights=weights, algorithm="brute").fit(X, y)
        np.testing.assert_allclose(knn_regress(X, y, Xq, k, weights), ref.predict(Xq), rtol=0, atol=1e-10)

    @pytest.mark.parametrize("seed", [SEED, SEED + 1, SEED + 2])
    @pytest.mark.parametrize("n_classes", [2, 3])
    @pytest.mark.parametrize("weights", WEIGHTINGS)
    @pytest.mark.parametrize("k", K_VALUES)
    def test_classification_is_exactly_equal(self, k, weights, n_classes, seed):
        X, _, _, Xq = _random_knn_data(seed)
        y = np.random.default_rng(seed + 100).integers(0, n_classes, size=len(X))
        ref = KNeighborsClassifier(n_neighbors=k, weights=weights, algorithm="brute").fit(X, y)
        assert np.array_equal(knn_classify(X, y, Xq, k, weights), ref.predict(Xq))

    @pytest.mark.parametrize("weights", WEIGHTINGS)
    @pytest.mark.parametrize("k", [2, 4, 6, 8])
    def test_even_k_vote_ties_break_like_sklearn(self, k, weights):
        # even k on 2-3 classes makes level votes common: the tie-break must be the same
        # (the class that sorts first). With uniform weights this is exact; with
        # distance weights a level vote is rare, so also compare there.
        for seed in (SEED, SEED + 1):
            X, _, _, Xq = _random_knn_data(seed, n_train=80, n_query=200, n_features=2)
            y = np.random.default_rng(seed).integers(0, 3, size=len(X))
            ref = KNeighborsClassifier(n_neighbors=k, weights=weights, algorithm="brute").fit(X, y)
            assert np.array_equal(knn_classify(X, y, Xq, k, weights), ref.predict(Xq))

    def test_vote_ties_really_occur_in_the_tie_test(self):
        # guard: the test above is only meaningful if ties happen
        X, _, _, Xq = _random_knn_data(SEED, n_train=80, n_query=200, n_features=2)
        y = np.random.default_rng(SEED).integers(0, 3, size=len(X))
        _, votes = by_hand._class_votes(X, y, Xq, 4, "uniform")
        top_two = np.sort(votes, axis=1)[:, -2:]
        assert (top_two[:, 0] == top_two[:, 1]).sum() >= 10

    @pytest.mark.parametrize("weights", WEIGHTINGS)
    @pytest.mark.parametrize("k", K_VALUES)
    def test_predict_proba(self, k, weights):
        X, _, y, Xq = _random_knn_data()
        ref = KNeighborsClassifier(n_neighbors=k, weights=weights, algorithm="brute").fit(X, y)
        classes, proba = knn_predict_proba(X, y, Xq, k, weights)
        assert classes.tolist() == ref.classes_.tolist()
        np.testing.assert_allclose(proba, ref.predict_proba(Xq), rtol=0, atol=1e-12)
        np.testing.assert_allclose(proba.sum(axis=1), 1.0, atol=1e-12)

    def test_default_algorithm_agrees_too(self):
        # sklearn's default 'auto' (a k-d tree in low dimensions) gives the same answers
        X, y_reg, y_cls, Xq = _random_knn_data()
        np.testing.assert_allclose(
            knn_regress(X, y_reg, Xq, 5),
            KNeighborsRegressor(n_neighbors=5).fit(X, y_reg).predict(Xq), atol=1e-10)
        assert np.array_equal(knn_classify(X, y_cls, Xq, 5),
                              KNeighborsClassifier(n_neighbors=5).fit(X, y_cls).predict(Xq))

    def test_many_features(self):
        rng = np.random.default_rng(SEED)
        X, Xq = rng.normal(size=(300, 20)), rng.normal(size=(50, 20))
        y = rng.normal(size=300)
        for k in K_VALUES:
            ref = KNeighborsRegressor(n_neighbors=k, weights="distance", algorithm="brute").fit(X, y)
            np.testing.assert_allclose(knn_regress(X, y, Xq, k, "distance"), ref.predict(Xq), atol=1e-10)

    @pytest.mark.parametrize("labels", [["no", "yes"], [False, True], [-3, 8]])
    def test_label_types_and_dtype_are_kept(self, labels):
        X, _, _, Xq = _random_knn_data()
        y = np.array(labels)[np.random.default_rng(SEED).integers(0, 2, size=len(X))]
        out = knn_classify(X, y, Xq, 5)
        ref = KNeighborsClassifier(n_neighbors=5, algorithm="brute").fit(X, y).predict(Xq)
        assert out.dtype == y.dtype
        assert np.array_equal(out, ref)

    def test_works_with_pandas_input(self):
        import pandas as pd
        X, y, _, Xq = _random_knn_data()
        got = knn_regress(pd.DataFrame(X), pd.Series(y), pd.DataFrame(Xq), 5)
        np.testing.assert_allclose(got, knn_regress(X, y, Xq, 5), rtol=0, atol=0)


class TestKNNZeroDistanceAndTies:
    def test_zero_distance_uses_only_the_identical_rows(self):
        # Integer coordinates make the zero distances exact in scikit-learn as well. Five rows
        # are duplicated (with the same output and label) so some queries have two identical
        # training rows. The guard below checks that no tie at the k-th place could change the
        # answer, so the comparison does not depend on how either library orders tied distances.
        rng = np.random.default_rng(SEED)
        X = rng.integers(0, 1000, size=(60, 3)).astype(float)
        y = rng.normal(size=60)
        labels = rng.integers(0, 3, size=60)
        X[40:45], y[40:45], labels[40:45] = X[:5], y[:5], labels[:5]
        Xq = X[:15]                                     # every query coincides with a training row
        d2 = ((Xq[:, None, :] - X[None, :, :]) ** 2).sum(axis=2)
        order = np.argsort(d2, axis=1, kind="stable")
        sorted_d2 = np.take_along_axis(d2, order, axis=1)
        for k in K_VALUES:
            tied = sorted_d2[:, k - 1] == sorted_d2[:, k]            # k-th and (k+1)-th at equal distance
            assert (y[order[tied, k - 1]] == y[order[tied, k]]).all()
            assert (labels[order[tied, k - 1]] == labels[order[tied, k]]).all()
        for k in K_VALUES:
            ref = KNeighborsRegressor(n_neighbors=k, weights="distance", algorithm="brute").fit(X, y)
            np.testing.assert_allclose(knn_regress(X, y, Xq, k, "distance"), ref.predict(Xq), rtol=0, atol=1e-10)
            refc = KNeighborsClassifier(n_neighbors=k, weights="distance", algorithm="brute").fit(X, labels)
            assert np.array_equal(knn_classify(X, labels, Xq, k, "distance"), refc.predict(Xq))
        # and the zero-distance rule really is exercised: the answer is the identical rows' mean
        got = knn_regress(X, y, Xq, 5, "distance")
        for i in range(15):
            twins = np.where((X == Xq[i]).all(axis=1))[0]                 # the identical training rows
            assert got[i] == pytest.approx(y[twins].mean(), abs=1e-12)

    def test_predicting_the_training_rows_themselves_returns_their_own_outputs(self):
        # A query equal to a training row has distance exactly 0 here, so that row gets weight 1
        # and the rest weight 0: the answer is the row's own output, exactly. scikit-learn's
        # distance has a rounding residue of ~1e-8 instead of 0 (see _inverse_distance_weights),
        # so its in-sample distance-weighted answer is only close to this, not equal to 1e-10.
        X, y, labels, _ = _random_knn_data()
        for k in K_VALUES:
            np.testing.assert_array_equal(knn_regress(X, y, X, k, "distance"), y)
            assert np.array_equal(knn_classify(X, labels, X, k, "distance"), labels)
            ref = KNeighborsRegressor(n_neighbors=k, weights="distance", algorithm="brute").fit(X, y)
            np.testing.assert_allclose(ref.predict(X), y, rtol=0, atol=1e-3)
            # with uniform weights there is no 1/d, so the comparison is exact in-sample too
            ref_u = KNeighborsRegressor(n_neighbors=k, algorithm="brute").fit(X, y)
            np.testing.assert_allclose(knn_regress(X, y, X, k), ref_u.predict(X), rtol=0, atol=1e-10)

    def test_zero_distance_prediction_is_the_mean_of_the_identical_rows(self):
        X = np.array([[0.0, 0.0], [0.0, 0.0], [1.0, 1.0], [2.0, 2.0]])
        y = np.array([10.0, 20.0, 0.0, 100.0])
        # query (0,0) equals rows 0 and 1; weights 1,1 and 0 for the rest -> mean(10, 20) = 15
        assert knn_regress(X, y, [[0.0, 0.0]], k=3, weights="distance")[0] == pytest.approx(15.0)
        # a query that is not a duplicate uses ordinary 1/d weights: nearest rows 0, 1 (d = 0.5)
        # and 2 (d = sqrt(1.25))
        got = knn_regress(X, y, [[0.5, 0.0]], k=3, weights="distance")[0]
        d = np.array([0.5, 0.5, np.sqrt(1.25)])
        expected = np.sum(np.array([10.0, 20.0, 0.0]) / d) / np.sum(1 / d)
        assert got == pytest.approx(expected)

    def test_ties_in_distance_pick_the_earlier_training_row(self):
        # rows 1 and 2 are both at distance 1 from the query; with k = 2 the nearest is row 0
        # (distance 0) and the second place goes to the one listed first (documented rule).
        # scikit-learn calls such ties order-dependent, so only our own rule is asserted here.
        X = np.array([[0.0], [1.0], [-1.0], [2.0], [-2.0]])
        y = np.array([0.0, 10.0, 20.0, 30.0, 40.0])
        assert knn_regress(X, y, [[0.0]], k=2)[0] == pytest.approx(5.0)       # mean(0, 10)
        swapped = np.array([0, 2, 1, 3, 4])
        assert knn_regress(X[swapped], y[swapped], [[0.0]], k=2)[0] == pytest.approx(10.0)  # mean(0, 20)

    def test_k_equals_n_train_is_the_overall_mean(self):
        X, y, _, Xq = _random_knn_data(n_train=25)
        np.testing.assert_allclose(knn_regress(X, y, Xq, 25), y.mean(), atol=1e-12)

    def test_single_training_sample(self):
        assert knn_regress([[1.0, 2.0]], [7.0], [[5.0, 5.0]], k=1)[0] == 7.0
        assert knn_classify([[1.0, 2.0]], ["a"], [[5.0, 5.0]], k=1)[0] == "a"


class TestKNNInternals:
    def test_result_does_not_depend_on_the_chunk_size(self, monkeypatch):
        X, y, labels, Xq = _random_knn_data(n_query=57)
        full_reg = knn_regress(X, y, Xq, 7, "distance")
        full_cls = knn_classify(X, labels, Xq, 7, "distance")
        monkeypatch.setattr(by_hand, "_CHUNK_ELEMENTS", 1)           # one query row per block
        assert np.array_equal(knn_regress(X, y, Xq, 7, "distance"), full_reg)
        assert np.array_equal(knn_classify(X, labels, Xq, 7, "distance"), full_cls)
        monkeypatch.setattr(by_hand, "_CHUNK_ELEMENTS", 120 * 4 * 5)  # five rows per block
        assert np.array_equal(knn_regress(X, y, Xq, 7, "distance"), full_reg)

    def test_inverse_distance_weights(self):
        dist = np.array([[0.5, 1.0, 2.0], [0.0, 0.0, 3.0], [0.0, 1.0, 2.0]])
        w = by_hand._inverse_distance_weights(dist.copy())
        np.testing.assert_allclose(w[0], [2.0, 1.0, 0.5])
        np.testing.assert_allclose(w[1], [1.0, 1.0, 0.0])       # zero distances: weight 1, rest 0
        np.testing.assert_allclose(w[2], [1.0, 0.0, 0.0])


class TestKNNErrors:
    X = np.arange(12, dtype=float).reshape(6, 2)
    y = np.arange(6, dtype=float)

    @pytest.mark.parametrize("k", [0, -1, 7, 2.0, "3", None, True])
    def test_bad_k(self, k):
        with pytest.raises(ValueError, match="k must be"):
            knn_regress(self.X, self.y, self.X, k)

    def test_bad_weights(self):
        with pytest.raises(ValueError, match="weights"):
            knn_regress(self.X, self.y, self.X, 3, weights="gaussian")
        with pytest.raises(ValueError, match="weights"):
            knn_classify(self.X, self.y > 2, self.X, 3, weights="gaussian")

    def test_feature_mismatch(self):
        with pytest.raises(ValueError, match="features"):
            knn_regress(self.X, self.y, np.ones((3, 5)), 3)

    def test_label_length_mismatch(self):
        with pytest.raises(ValueError):
            knn_regress(self.X, self.y[:-1], self.X, 3)
        with pytest.raises(ValueError):
            knn_classify(self.X, np.arange(5), self.X, 3)

    def test_nan_rejected(self):
        bad = self.X.copy()
        bad[0, 0] = np.nan
        with pytest.raises(ValueError, match="NaN"):
            knn_regress(bad, self.y, self.X, 3)
        with pytest.raises(ValueError, match="NaN"):
            knn_regress(self.X, self.y, bad, 3)
        y_bad = self.y.copy()
        y_bad[2] = np.nan
        with pytest.raises(ValueError, match="NaN"):
            knn_regress(self.X, y_bad, self.X, 3)
        with pytest.raises(ValueError, match="NaN"):
            knn_classify(self.X, y_bad, self.X, 3)

    def test_one_dimensional_x_rejected(self):
        with pytest.raises(ValueError, match="2-D"):
            knn_regress(self.y, self.y, self.y, 3)


# --------------------------------------------------------------------------------------
# Standardising
# --------------------------------------------------------------------------------------

class TestStandardize:
    def test_course_example_population_vs_sample_sd(self):
        # 2, 4, 6: mean 4. Population SD 1.633 -> -1.22, 0, 1.22 (what StandardScaler gives);
        # sample SD 2 -> -1, 0, 1 (Detailed Notes 3.3, Formula Sheet)
        x = np.array([[2.0], [4.0], [6.0]])
        sc = standardize_fit(x)
        assert sc.mean[0] == pytest.approx(4.0)
        assert sc.scale[0] == pytest.approx(1.633, abs=1e-3)
        z = standardize_transform(x, sc)[:, 0]
        assert z == pytest.approx([-1.2247, 0.0, 1.2247], abs=1e-4)
        assert np.std(x[:, 0], ddof=1) == pytest.approx(2.0)

    def test_sample_sd_of_the_scaled_column_is_slightly_above_one(self):
        # How-To Guide 3.3: statistics.stdev of a StandardScaler column is 1.00065, not 1
        X = np.random.default_rng(SEED).normal(size=(768, 3))
        z = standardize_transform(X, standardize_fit(X))
        n = len(X)
        np.testing.assert_allclose(z.std(axis=0, ddof=0), 1.0, atol=1e-12)
        np.testing.assert_allclose(z.std(axis=0, ddof=1), np.sqrt(n / (n - 1)), atol=1e-12)
        assert np.sqrt(n / (n - 1)) == pytest.approx(1.00065, abs=1e-5)

    def test_scale_is_the_population_sd(self):
        X = np.random.default_rng(SEED).normal(size=(50, 4)) * [1, 10, 100, 1000]
        sc = standardize_fit(X)
        np.testing.assert_allclose(sc.scale, X.std(axis=0, ddof=0), rtol=1e-12)
        np.testing.assert_allclose(sc.scale * np.sqrt(50 / 49), X.std(axis=0, ddof=1), rtol=1e-12)

    def test_matches_standard_scaler(self):
        rng = np.random.default_rng(SEED)
        X_train = rng.normal(size=(200, 6)) * rng.uniform(0.1, 50, size=6) + rng.uniform(-100, 100, size=6)
        X_test = rng.normal(size=(40, 6)) * 5 + 3
        sc = standardize_fit(X_train)
        ref = StandardScaler().fit(X_train)
        np.testing.assert_allclose(sc.mean, ref.mean_, rtol=1e-12, atol=1e-12)
        np.testing.assert_allclose(sc.scale, ref.scale_, rtol=1e-12)
        np.testing.assert_allclose(standardize_transform(X_train, sc), ref.transform(X_train), rtol=0, atol=1e-12)
        np.testing.assert_allclose(standardize_transform(X_test, sc), ref.transform(X_test), rtol=0, atol=1e-12)

    def test_train_statistics_are_applied_to_later_data(self):
        # fit on the training rows only: a shifted test set must NOT come out with mean 0 / SD 1
        rng = np.random.default_rng(SEED)
        train, test = rng.normal(size=(300, 2)), rng.normal(size=(100, 2)) + 5
        z_test = standardize_transform(test, standardize_fit(train))
        assert (z_test.mean(axis=0) > 4).all()

    def test_constant_column_becomes_zeros_like_sklearn(self):
        X = np.column_stack([np.random.default_rng(SEED).normal(size=30), np.full(30, 3.7), np.full(30, 0.1)])
        sc = standardize_fit(X)
        ref = StandardScaler().fit(X)
        assert sc.scale[1] == 1.0 and sc.scale[2] == 1.0
        np.testing.assert_allclose(sc.scale, ref.scale_, rtol=1e-12)
        z = standardize_transform(X, sc)
        np.testing.assert_allclose(z[:, 1:], 0.0, atol=1e-12)
        np.testing.assert_allclose(z, ref.transform(X), rtol=0, atol=1e-12)

    def test_single_row_is_constant(self):
        sc = standardize_fit([[5.0, 6.0]])
        assert sc.scale.tolist() == [1.0, 1.0]
        assert standardize_transform([[5.0, 6.0]], sc).tolist() == [[0.0, 0.0]]

    def test_errors(self):
        with pytest.raises(ValueError, match="2-D"):
            standardize_fit(np.arange(5.0))
        with pytest.raises(ValueError, match="NaN"):
            standardize_fit([[1.0], [np.nan]])
        sc = standardize_fit(np.ones((3, 2)) * [[1, 2], [2, 3], [3, 4]])
        with pytest.raises(ValueError, match="features"):
            standardize_transform(np.ones((3, 3)), sc)
        with pytest.raises(ValueError, match="NaN"):
            standardize_transform([[np.inf, 1.0]], sc)

    def test_standardising_first_keeps_knn_neighbours_scale_free(self):
        # kNN on standardised features is not dominated by the big-number column (Notes 4.2)
        rng = np.random.default_rng(SEED)
        X = rng.normal(size=(150, 3)) * [1.0, 1.0, 1e4]
        y = X[:, 0] + rng.normal(scale=0.1, size=150)
        Xq = rng.normal(size=(30, 3)) * [1.0, 1.0, 1e4]
        sc = standardize_fit(X)
        Z, Zq = standardize_transform(X, sc), standardize_transform(Xq, sc)
        ref = KNeighborsRegressor(n_neighbors=5, algorithm="brute").fit(Z, y).predict(Zq)
        np.testing.assert_allclose(knn_regress(Z, y, Zq, 5), ref, atol=1e-10)
