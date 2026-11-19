"""Course-required "by hand" methods: least squares, k-nearest neighbours and standardising.

The project spec asks us to code the main models once without a library and to show that the
hand-written version gives the same numbers as scikit-learn (PLAN_DETAILS 5, EDGE_CASES 46-47).
Everything here uses NumPy only; `tests/test_by_hand.py` is the proof that each function
matches scikit-learn (the pinned course stack, see requirements.txt).

What is in here, with the course's names (Detailed Notes 3.3 and 4.2-4.5, Formula Sheet):

  ols_fit / ols_predict           multiple linear regression by the normal equation
                                  (matches sklearn.linear_model.LinearRegression)
  knn_regress / knn_classify      k-nearest neighbours, Euclidean distance, uniform or
  / knn_predict_proba             w = 1/d weighting, brute-force search
                                  (match KNeighborsRegressor / KNeighborsClassifier with
                                  algorithm='brute')
  standardize_fit / _transform    z-scores with the POPULATION SD (matches StandardScaler)

Conventions shared by all functions
  * X is a 2-D array: rows = samples, columns = features (the scikit-learn layout, Detailed
    Notes 4.4). y is 1-D.
  * Inputs must be finite. NaN or inf raise ValueError, because a missing value would otherwise
    flow silently into a distance or a normal equation and produce a plausible-looking number.
    In the project, imputation happens earlier, inside the sklearn Pipeline (EDGE_CASES 24).
  * Nothing here shuffles, samples or uses randomness, so there is no seed to set.

These functions are for the course-required check and for explaining the methods in the report.
The pipeline itself fits the sklearn estimators inside `Pipeline`s (PLAN_DETAILS 5).
"""
from __future__ import annotations

import warnings
from typing import NamedTuple

import numpy as np

# Largest temporary (queries x training rows x features) block the kNN search builds at once.
# 2**22 doubles is about 32 MB, so ~7,000 events x ~20 features never needs gigabytes.
_CHUNK_ELEMENTS = 1 << 22

# X'X squares the condition number of X. Above this the solution has fewer than ~6 reliable
# digits, so ols_fit warns (standardise the features first, or use scikit-learn's lstsq).
_ILL_CONDITIONED = 1e10


# --------------------------------------------------------------------------------------
# Input checks
# --------------------------------------------------------------------------------------

def _float_matrix(X, name: str) -> np.ndarray:
    """Return X as a finite 2-D float array (rows = samples, columns = features), or raise."""
    a = np.asarray(X, dtype=float)
    if a.ndim != 2:
        raise ValueError(f"{name} must be 2-D (rows = samples, columns = features); "
                         f"got shape {a.shape}. For one feature use X.reshape(-1, 1).")
    if a.shape[0] == 0 or a.shape[1] == 0:
        raise ValueError(f"{name} must have at least one row and one column; got shape {a.shape}.")
    if not np.isfinite(a).all():
        raise ValueError(f"{name} contains NaN or infinite values; impute or drop them first.")
    return a


def _float_vector(y, name: str, n: int) -> np.ndarray:
    """Return y as a finite 1-D float array of length n, or raise."""
    a = np.asarray(y, dtype=float)
    if a.ndim != 1 or len(a) != n:
        raise ValueError(f"{name} must be 1-D with {n} values (one per row of X); got shape {a.shape}.")
    if not np.isfinite(a).all():
        raise ValueError(f"{name} contains NaN or infinite values; drop those rows first.")
    return a


def _constant_columns(X: np.ndarray) -> np.ndarray:
    """Boolean mask of the columns of X that are constant, up to floating-point rounding.

    The test is scikit-learn's (`StandardScaler`): a column is constant when its variance is no
    larger than the rounding error of computing it, var <= n*eps*var + (n*mean*eps)^2. A plain
    `var == 0` misses columns like 26.3 repeated, whose mean is off by an ulp or two.
    """
    n = X.shape[0]
    mean = X.mean(axis=0)
    var = X.var(axis=0, ddof=0)
    eps = np.finfo(float).eps
    return var <= n * eps * var + (n * mean * eps) ** 2


# --------------------------------------------------------------------------------------
# Least squares (linear regression), Detailed Notes 4.5
# --------------------------------------------------------------------------------------

class OLSFit(NamedTuple):
    """Fitted least-squares line/plane: ŷ = intercept + X @ coef.

    Mirrors scikit-learn's `intercept_` and `coef_`. With `intercept=False` the intercept is 0.0.
    """

    intercept: float
    coef: np.ndarray


def ols_fit(X, y, intercept: bool = True) -> OLSFit:
    """Fit multiple linear regression by least squares using the normal equation.

    The model is ŷ = β̂₀ + β̂₁x₁ + ... + β̂ₚxₚ (Detailed Notes 4.5). Least squares picks the
    coefficients that minimise the residual sum of squares RSS = Σ(yᵢ − ŷᵢ)². Setting the
    gradient of RSS to zero gives the normal equation

        (XᵀX) β̂ = Xᵀy        i.e.        β̂ = (XᵀX)⁻¹ Xᵀy.

    With one input this reduces to the slope and intercept formulas on the Formula Sheet,
    β̂₁ = Σ(xᵢ − x̄)(yᵢ − ȳ) / Σ(xᵢ − x̄)² and β̂₀ = ȳ − β̂₁x̄.

    Why `np.linalg.solve` and not an explicit inverse. We never compute (XᵀX)⁻¹. We solve the
    linear system (XᵀX)β̂ = Xᵀy directly by LU factorisation. That is cheaper, and it is more
    accurate: an explicit inverse adds rounding error of its own and then multiplies it again by
    Xᵀy, while a solve touches each number once. It also fails loudly on a singular matrix
    instead of returning huge garbage values.

    The intercept. The textbook way is to add a column of ones to X. Algebraically the same
    answer comes from centring first: subtract each column's mean x̄ⱼ and the mean ȳ, solve the
    normal equation on the centred data for the slopes, then β̂₀ = ȳ − x̄ᵀβ̂ (the fitted
    plane always passes through the point of means, Detailed Notes 4.5). Centring is what
    scikit-learn does too, and it matters numerically: with a column of ones, features with a large
    mean (a log market cap near 26, a year near 2020) make XᵀX nearly singular and the intercept
    loses digits (we measured an intercept error of about 1e-5 with column means of 1,000, versus
    5e-12 when centred). With `intercept=False` no centring is done and the line passes through
    the origin.

    Accuracy limit, stated honestly. Forming XᵀX squares the condition number of X, so this
    method loses about twice as many digits as the SVD-based `lstsq` that scikit-learn uses.
    On well-scaled data they agree to about 1e-14 (the tests check 1e-8). If cond(XᵀX) exceeds
    1e10 we raise a RuntimeWarning: standardise the features first (`standardize_fit`).

    Args:
        X: array of shape (n_samples, n_features), finite.
        y: array of shape (n_samples,), finite.
        intercept: fit β̂₀ (default) or force the fit through the origin.

    Returns:
        OLSFit(intercept, coef), with coef of shape (n_features,).

    Raises:
        ValueError: bad shapes or NaN/inf; or the columns of X are linearly dependent (after
            centring when intercept=True), so the coefficients are not unique. That includes a
            constant column, a duplicated column, a full set of dummy columns plus an
            intercept, and fewer samples than coefficients. scikit-learn silently returns the
            minimum-norm solution in these cases; here the caller should drop the redundant column.
    """
    X = _float_matrix(X, "X")
    y = _float_vector(y, "y", len(X))
    n, p = X.shape

    if intercept:
        # A constant column is the intercept column in disguise, so it is collinear with the
        # intercept. It needs this exact test: centring a column such as 26.3 leaves rounding
        # residue of ~1e-15 instead of exact zeros, and next to the size of that column itself the
        # residue looks like a real column, so the rank test below would accept a lone constant
        # column and return garbage coefficients.
        constant = _constant_columns(X)
        if constant.any():
            raise ValueError(
                f"Column(s) {np.flatnonzero(constant).tolist()} of X are constant, so they are "
                "linearly dependent with the intercept; drop them (or fit with intercept=False).")
        x_mean = X.mean(axis=0)
        y_mean = float(y.mean())
        A, b = X - x_mean, y - y_mean
    else:
        A, b = X, y

    rank = np.linalg.matrix_rank(A)
    if rank < p:
        raise ValueError(
            f"The {p} columns of X are linearly dependent ({n} samples, rank {rank}"
            f"{' after centring' if intercept else ''}); the least-squares coefficients are not "
            "unique. Drop duplicated or redundant dummy columns (columns on wildly different "
            "scales can also look dependent: standardise them first).")

    gram = A.T @ A                                    # XᵀX, shape (p, p)
    condition = np.linalg.cond(gram)
    if condition > _ILL_CONDITIONED:
        warnings.warn(f"X'X is ill-conditioned (condition number {condition:.1e}); the coefficients "
                      "may have lost many digits. Standardise the features first.",
                      RuntimeWarning, stacklevel=2)
    try:
        coef = np.linalg.solve(gram, A.T @ b)         # solve (XᵀX) β = Xᵀy, no inverse
    except np.linalg.LinAlgError as err:              # numerically singular despite full rank
        raise ValueError("X'X is numerically singular; the features are (nearly) collinear.") from err

    beta0 = float(y_mean - x_mean @ coef) if intercept else 0.0
    return OLSFit(intercept=beta0, coef=coef)


def ols_predict(fit: OLSFit, X) -> np.ndarray:
    """Predict with a fitted least-squares model: ŷ = β̂₀ + X β̂ (Detailed Notes 4.5).

    Args:
        fit: the OLSFit returned by `ols_fit`.
        X: array of shape (n_samples, n_features) with the same columns, in the same order,
            as the data the model was fitted on.

    Returns:
        Array of shape (n_samples,) of predictions.
    """
    X = _float_matrix(X, "X")
    if X.shape[1] != len(fit.coef):
        raise ValueError(f"X has {X.shape[1]} features but the model was fitted with {len(fit.coef)}.")
    return fit.intercept + X @ fit.coef


# --------------------------------------------------------------------------------------
# k-nearest neighbours (kNN), Detailed Notes 4.2
# --------------------------------------------------------------------------------------

def _check_knn(X_train, X_query, k, weights) -> tuple[np.ndarray, np.ndarray]:
    """Validate the arguments shared by the kNN functions; return float X_train, X_query."""
    Xt = _float_matrix(X_train, "X_train")
    Xq = _float_matrix(X_query, "X_query")
    if Xq.shape[1] != Xt.shape[1]:
        raise ValueError(f"X_query has {Xq.shape[1]} features but X_train has {Xt.shape[1]}.")
    if isinstance(k, (bool, np.bool_)) or not isinstance(k, (int, np.integer)):
        raise ValueError(f"k must be an integer; got {k!r}.")
    if not 1 <= k <= len(Xt):
        raise ValueError(f"k must be between 1 and the number of training samples ({len(Xt)}); got {k}.")
    if weights not in ("uniform", "distance"):
        raise ValueError(f"weights must be 'uniform' or 'distance'; got {weights!r}.")
    return Xt, Xq


def _nearest_neighbours(Xt: np.ndarray, Xq: np.ndarray, k: int) -> tuple[np.ndarray, np.ndarray]:
    """Euclidean distances to, and row numbers of, the k nearest training samples of each query.

    The distance is d(p, q) = sqrt(Σ (pᵢ − qᵢ)²) over the feature columns (Formula Sheet).
    Every training sample is checked (a linear scan, "brute force", Detailed Notes 4.2), in
    blocks of queries so the temporary (queries x train x features) array stays small.

    Neighbours are ranked by distance. When two training samples are at exactly the same
    distance, the one that comes first in X_train ranks first (a stable sort), so the choice
    at the k-th place is deterministic. scikit-learn documents that such ties "depend on the ordering
    of the training data" and its brute-force search keeps the earlier row too.

    Returns:
        (dist, idx), both of shape (n_queries, k), nearest first.
    """
    n_train, n_features = Xt.shape
    n_query = len(Xq)
    # Queries per block so that rows x n_train x n_features stays within _CHUNK_ELEMENTS (at
    # least one query, however large the training set).
    rows = max(1, _CHUNK_ELEMENTS // (n_train * n_features))
    dist = np.empty((n_query, k))
    idx = np.empty((n_query, k), dtype=np.intp)
    for start in range(0, n_query, rows):
        block = Xq[start:start + rows]
        diff = block[:, None, :] - Xt[None, :, :]                  # (rows, n_train, n_features)
        d = np.sqrt(np.einsum("qtf,qtf->qt", diff, diff))           # Σ squares, then square root
        order = np.argsort(d, axis=1, kind="stable")[:, :k]         # rank, keep the k nearest
        idx[start:start + rows] = order
        dist[start:start + rows] = np.take_along_axis(d, order, axis=1)
    return dist, idx


def _inverse_distance_weights(dist: np.ndarray) -> np.ndarray:
    """Weights w = 1/d for each neighbour (Formula Sheet: "closer counts more").

    The Formula Sheet warns that "d = 0 breaks it": a query that coincides with a training
    sample has an infinite weight. scikit-learn's rule, copied here: in any row where some
    neighbour is at distance 0, those neighbours get weight 1 and every other neighbour gets
    weight 0. The prediction is then the answer of the identical training sample(s).

    Caveat when comparing with scikit-learn. We compute each distance from the coordinate
    differences, so a query that equals a training row gets exactly d = 0. scikit-learn computes
    sqrt(|p|^2 + |q|^2 - 2 p.q), which leaves a rounding residue (about 1e-8) instead of 0, so
    for such a query it does not apply the rule above: it gives the identical row the huge but
    finite weight 1/1e-8. Its answer then differs from ours by up to about 1e-2 on
    badly-scaled data. This happens only when predicting rows that are also in the training
    set (for example the in-sample error); validation and test rows do not coincide with
    training rows, and there the two agree to 1e-10 (tests/test_by_hand.py).
    """
    with np.errstate(divide="ignore"):
        w = 1.0 / dist
    infinite = np.isinf(w)
    rows = infinite.any(axis=1)
    # In a row with a zero distance, the boolean mask becomes the weights: True -> 1.0 for the
    # coinciding neighbours, False -> 0.0 for all the others.
    w[rows] = infinite[rows]
    return w


def knn_regress(X_train, y_train, X_query, k: int, weights: str = "uniform") -> np.ndarray:
    """k-nearest-neighbours regression with Euclidean distance (Detailed Notes 4.2).

    kNN has no training step: it stores the data and does the work at prediction time
    (instance-based learning). For each query row it finds the k closest training rows and
    averages their outputs vᵢ:

        weights='uniform':   ŷ = (1/k) Σ vᵢ                      (plain average)
        weights='distance':  ŷ = Σ vᵢwᵢ / Σ wᵢ,  wᵢ = 1/dᵢ      (closer neighbours count more)

    Matches `sklearn.neighbors.KNeighborsRegressor(n_neighbors=k, weights=weights,
    algorithm='brute')`, including its rule for a zero distance (see `_inverse_distance_weights`,
    which also explains why the two differ slightly when a query is a training row).
    Features on very different scales should be standardised first (`standardize_fit`), otherwise
    the biggest-numbered feature dominates the distance (Detailed Notes 4.2).

    Args:
        X_train: (n_train, n_features) training features.
        y_train: (n_train,) numeric outputs.
        X_query: (n_query, n_features) rows to predict.
        k: number of neighbours, 1 <= k <= n_train.
        weights: 'uniform' or 'distance'.

    Returns:
        (n_query,) array of predictions.
    """
    Xt, Xq = _check_knn(X_train, X_query, k, weights)
    y = _float_vector(y_train, "y_train", len(Xt))
    dist, idx = _nearest_neighbours(Xt, Xq, k)
    v = y[idx]                                                      # neighbours' outputs
    if weights == "uniform":
        return v.mean(axis=1)
    w = _inverse_distance_weights(dist)
    return (v * w).sum(axis=1) / w.sum(axis=1)


def _class_votes(X_train, y_train, X_query, k, weights) -> tuple[np.ndarray, np.ndarray]:
    """Weighted vote total per class for each query: (classes, votes[n_query, n_classes]).

    `classes` are the sorted distinct labels (like scikit-learn's `classes_`). A neighbour casts
    one vote (uniform) or a vote of weight 1/d (distance) for its own class.
    """
    Xt, Xq = _check_knn(X_train, X_query, k, weights)
    y = np.asarray(y_train)
    if y.ndim != 1 or len(y) != len(Xt):
        raise ValueError(f"y_train must be 1-D with {len(Xt)} labels (one per row of X_train); "
                         f"got shape {y.shape}.")
    if y.dtype.kind == "f" and not np.isfinite(y).all():
        raise ValueError("y_train contains NaN or infinite labels; drop those rows first.")
    classes, y_code = np.unique(y, return_inverse=True)             # labels -> 0..C-1, sorted
    dist, idx = _nearest_neighbours(Xt, Xq, k)
    w = np.ones_like(dist) if weights == "uniform" else _inverse_distance_weights(dist)
    neighbour_class = y_code.reshape(-1)[idx]                       # (n_query, k)
    votes = np.stack([np.where(neighbour_class == c, w, 0.0).sum(axis=1)
                      for c in range(len(classes))], axis=1)
    return classes, votes


def knn_classify(X_train, y_train, X_query, k: int, weights: str = "uniform") -> np.ndarray:
    """k-nearest-neighbours classification by majority vote (Detailed Notes 4.2).

    Each of the k nearest training rows votes for its own class; the class with the most votes
    wins (with weights='distance' each vote counts 1/d, so a close neighbour outweighs far ones).

    Ties. With an even k (or three or more classes) two classes can finish level: the course
    notes say to prefer an odd k for two classes and to "mention ties". scikit-learn breaks a tie
    in favour of the class that sorts first (the smallest label, or alphabetically first for
    strings), and so does this function. Which training row is the k-th nearest, when two are at the
    same distance, is described in `_nearest_neighbours`.

    Matches `sklearn.neighbors.KNeighborsClassifier(n_neighbors=k, weights=weights,
    algorithm='brute').predict`, with the same label dtype as `y_train`. Standardise features
    first if they are on different scales.

    Args:
        X_train: (n_train, n_features) training features.
        y_train: (n_train,) class labels (ints, bools or strings).
        X_query: (n_query, n_features) rows to classify.
        k: number of neighbours, 1 <= k <= n_train.
        weights: 'uniform' or 'distance'.

    Returns:
        (n_query,) array of predicted labels.
    """
    classes, votes = _class_votes(X_train, y_train, X_query, k, weights)
    return classes[np.argmax(votes, axis=1)]                        # argmax = first max = smallest label


def knn_predict_proba(X_train, y_train, X_query, k: int, weights: str = "uniform"):
    """Class shares among the k nearest neighbours, for ROC-AUC and thresholds.

    The share of the (weighted) vote each class receives: with uniform weights, count/k.
    Matches `KNeighborsClassifier.predict_proba`. kNN probabilities are coarse (only
    multiples of 1/k when unweighted), which matters when computing an AUC.

    Returns:
        (classes, proba): the sorted distinct labels, shape (n_classes,), and an array of shape
        (n_query, n_classes) whose rows sum to 1, columns in the order of `classes`.
    """
    classes, votes = _class_votes(X_train, y_train, X_query, k, weights)
    return classes, votes / votes.sum(axis=1, keepdims=True)


# --------------------------------------------------------------------------------------
# Standardising (z-scores), Detailed Notes 3.3
# --------------------------------------------------------------------------------------

class Standardizer(NamedTuple):
    """Column means and standard deviations learned by `standardize_fit` (scikit-learn's
    `mean_` and `scale_`). `scale` is the population SD (ddof=0); constant columns have scale 1.0."""

    mean: np.ndarray
    scale: np.ndarray


def standardize_fit(X) -> Standardizer:
    """Learn each column's mean and SD for z-scoring: z = (x − x̄) / s (Formula Sheet).

    Which SD. This uses the POPULATION SD, dividing by n (ddof=0), exactly like
    scikit-learn's `StandardScaler`. The course's sample statistics use the SAMPLE SD,
    dividing by n − 1 (ddof=1; EDGE_CASES 27), and the Formula Sheet says "say which one you
    used". The two differ by the factor sqrt(n/(n−1)): for 2, 4, 6 the sample SD is 2 (z = −1, 0, 1)
    and the population SD is 1.633 (z = −1.22, 0, 1.22; Detailed Notes 3.3). That is also why the
    scaler's output has a sample SD of 1.00065 rather than 1 (How-To Guide 3.3). We follow
    StandardScaler here so the hand-made version can be compared with it, and because for a
    distance-based method such as kNN the factor is the same for every column and
    changes no neighbour ranking. Use `course_stats.sample_sd` when reporting an SD.

    Fit on the TRAINING rows only and apply the result to validation and test rows with
    `standardize_transform`, so no information from later periods leaks into the scaling
    (EDGE_CASES 24; How-To Guide 3.3). In the pipeline this happens automatically because the
    scaler sits inside a `Pipeline`.

    A constant column has SD 0, which would divide by zero. Like scikit-learn (the same
    test, based on floating-point error bounds), its scale is set to 1.0, so it becomes all zeros
    after transforming instead of NaN.

    Args:
        X: (n_samples, n_features) array, finite (use X.reshape(-1, 1) for one feature).

    Returns:
        Standardizer(mean, scale), each of shape (n_features,).
    """
    X = _float_matrix(X, "X")
    mean = X.mean(axis=0)
    var = X.var(axis=0, ddof=0)                                    # population variance
    scale = np.where(_constant_columns(X), 1.0, np.sqrt(var))
    return Standardizer(mean=mean, scale=scale)


def standardize_transform(X, scaler: Standardizer) -> np.ndarray:
    """Apply learned z-scoring: (x − mean) / scale, column by column.

    Values below the learned mean become negative and values above it positive (Detailed Notes
    3.3). Rows from a later period are not re-centred: they are measured with the TRAINING
    mean and SD, so a validation or test column generally has mean ≠ 0 and SD ≠ 1.

    Args:
        X: array with the same number of columns as the data given to `standardize_fit`.
        scaler: the Standardizer returned by `standardize_fit`.

    Returns:
        Array of the same shape as X.
    """
    X = _float_matrix(X, "X")
    if X.shape[1] != len(scaler.mean):
        raise ValueError(f"X has {X.shape[1]} features but the scaler was fitted on {len(scaler.mean)}.")
    return (X - scaler.mean) / scaler.scale
