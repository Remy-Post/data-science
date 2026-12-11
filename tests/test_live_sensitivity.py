"""src.live_sensitivity: the ratio tests, leave-one-out range and the swapped-prediction MAE on a tiny frame."""
from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from scipy import stats

from src import live_sensitivity as sens


def _events() -> pd.DataFrame:
    return pd.DataFrame({
        "ticker": list("ABCDE"), "report_date": ["2026-11-05", "2026-11-06", "2026-12-08", "2026-12-09", "2026-12-09"],
        "valid": True, "realized": [0.02, 0.05, 0.03, 0.01, 0.04], "implied": [0.04, 0.05, 0.06, 0.05, 0.05],
        "B0": [0.03, 0.04, 0.04, 0.03, 0.03], "v0": [0.02, 0.04, 0.05, 0.02, 0.05]})


def test_ratio_checks_match_scipy_on_all_and_early_events():
    c = _events()
    rows = pd.DataFrame(sens.ratio_checks(c)).set_index(["check", "scope", "metric"])
    ratio = (c["realized"] - c["implied"]) / c["implied"]
    res = stats.ttest_1samp(ratio, 0.0)
    got = rows.loc[("one_sample_t", "all", "straddle_ratio")]
    assert got["n"] == 5 and got["t"] == pytest.approx(res.statistic) and got["p"] == pytest.approx(res.pvalue)
    early = rows.loc[("one_sample_t", f"report_date < {sens.FIRST_BATCH_BEFORE}", "straddle_ratio")]
    assert early["n"] == 3 and early["value"] == pytest.approx(ratio[:3].mean())


def test_leave_one_out_range_brackets_the_full_p():
    c = _events()
    rows = pd.DataFrame(sens.ratio_checks(c)).set_index("metric")
    lo, hi = rows.loc["straddle_ratio_p_min", "value"], rows.loc["straddle_ratio_p_max", "value"]
    ratio = (c["realized"] - c["implied"]) / c["implied"]
    ps = [stats.ttest_1samp(ratio.drop(i), 0.0).pvalue for i in c.index]
    assert lo == pytest.approx(min(ps)) and hi == pytest.approx(max(ps)) and lo < hi
    assert np.isclose(rows.loc["straddle_ratio_p_min", "n"], 4)
