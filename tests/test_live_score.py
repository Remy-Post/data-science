"""src.live.score: dedupe, filing-based reaction day, exclusions and the score table on a tiny synthetic live test.

No network, no real data: closes, filings and implied moves are injected.
"""
from __future__ import annotations

from datetime import date

import numpy as np
import pandas as pd
import pytest

from src import live
from src.tradingcal import TradingCalendar

CAL = TradingCalendar(d.date() for d in pd.bdate_range("2026-11-02", "2026-11-13"))
REALIZED = {"AAA": 0.10, "BBB": 0.05, "CCC": 0.02, "DDD": 0.08, "ZS": 0.03}
IMPLIED = {"AAA": 0.06, "BBB": 0.07, "CCC": 0.04, "DDD": 0.10, "ZS": 0.09}
B0 = {"AAA": 0.08, "BBB": 0.06, "CCC": 0.05, "DDD": 0.04, "ZS": 0.05}
V0 = {"AAA": 0.09, "BBB": 0.05, "CCC": 0.03, "DDD": 0.07, "ZS": 0.05}


def _row(ticker: str, model: str, created: str, move: float) -> dict:
    return {"prediction_id": f"{ticker}_{model}", "created_at_utc": created, "model": model, "ticker": ticker,
            "report_date": "2026-11-04", "expected_session": "after_close", "expected_reaction_day": "2026-11-05",
            "predicted_abs_move": move, "implied_move_at_prediction": 0.5}


def _pred() -> pd.DataFrame:
    rows = []
    for t in REALIZED:
        rows += [_row(t, "B0", "2026-11-04T10:00:00Z", B0[t]), _row(t, "v0", "2026-11-04T12:00:00Z", V0[t])]
    dup = _row("AAA", "B0", "2026-11-04T15:00:00Z", 0.555)           # same id, later: must lose
    return pd.DataFrame(rows + [dup])


def _filings() -> pd.DataFrame:
    stamps = {"AAA": "2026-11-04T21:30:00Z",        # after the lock, 16:30 ET: filing basis
              "BBB": "2026-11-04T09:30:00Z",        # before the lock: never counts
              "CCC": "2026-11-20T21:30:00Z"}        # 16 days from the report date: out of the window
    return pd.DataFrame({"ticker": list(stamps), "accepted": pd.to_datetime(list(stamps.values()), utc=True)})


def _closes(ticker: str) -> pd.Series:
    return pd.Series([100.0, 100.0 * (1 + REALIZED[ticker])],
                     index=pd.to_datetime(["2026-11-04", "2026-11-05"]))


def _implied(ticker, report_date, session, release):
    return {"implied_move": IMPLIED[ticker], "snapshot": "s", "flags": []}


def _universe() -> pd.DataFrame:
    tickers = list(REALIZED)
    return pd.DataFrame({"ticker": tickers, "cik": range(len(tickers)), "in_ndxt_2026_05_01": [1, 0, 1, 0, 1]})


def _press() -> pd.DataFrame:
    rates = [5.0, 1.0, 4.0, 2.0, 3.0]            # one release per company, before the report date
    return pd.DataFrame({"cik": range(5), "acceptance_utc": "2026-08-01T12:00:00Z", "ai_rate_per_1k": rates,
                         "status": "ok"})


@pytest.fixture
def events() -> pd.DataFrame:
    return live.build_events(_pred(), _filings(), CAL, _closes, _implied, _universe(), _press())


def test_dedupe_keeps_earliest_created_per_prediction_id():
    out = live.dedupe_predictions(_pred())
    assert out["prediction_id"].is_unique
    assert out.loc[out["prediction_id"] == "AAA_B0", "predicted_abs_move"].iloc[0] == B0["AAA"]


def test_lock_time_is_earliest_row_of_the_event():
    ev = live.locked_events(live.dedupe_predictions(_pred()))
    aaa = ev[ev["ticker"] == "AAA"].iloc[0]
    assert aaa["locked_at"] == pd.Timestamp("2026-11-04T10:00:00Z")


def test_filing_must_be_after_lock_and_inside_window():
    lock, rd = pd.Timestamp("2026-11-04T10:00:00Z"), date(2026, 11, 4)
    assert live.reaction_filing(_filings(), "AAA", rd, lock) is not None
    assert live.reaction_filing(_filings(), "BBB", rd, lock) is None
    assert live.reaction_filing(_filings(), "CCC", rd, lock) is None


def test_basis_and_reaction_day(events):
    by = events.set_index("ticker")
    assert by.loc["AAA", "basis"] == "filing" and by.loc["AAA", "reaction_day"] == date(2026, 11, 5)
    assert by.loc["AAA", "session"] == "after_close"
    assert by.loc["BBB", "basis"] == "calendar" and by.loc["CCC", "basis"] == "calendar"


def test_exclusions_and_missed_rows(events):
    by = events.set_index("ticker")
    assert not by.loc["ZS", "valid"] and by.loc["ZS", "status"] == "excluded"
    assert by.loc["ZS", "reason"] == live.EXCLUDED["ZS"]
    assert by.loc[["CRWD", "MRVL"], "status"].eq("missed").all() and not by.loc[["CRWD", "MRVL"], "valid"].any()
    assert list(live.common_events(events)["ticker"]) == ["AAA", "BBB", "CCC", "DDD"]


def test_ai_heavy_is_above_median_rate(events):
    by = events.set_index("ticker")
    assert [bool(by.loc[t, "ai_heavy"]) for t in ("AAA", "BBB", "CCC", "DDD", "ZS")] == [True, False, True, False, False]
    assert by.loc["AAA", "tech"] == 1 and by.loc["BBB", "tech"] == 0


def test_scores_match_hand_numbers(events):
    s = live.score_table(events)
    allg = s[s["group"] == "all"].set_index(["metric", "model"])
    assert allg.loc[("mae", "B0"), "value"] == pytest.approx(0.025)
    assert allg.loc[("mae", "v0"), "value"] == pytest.approx(0.0075)
    assert allg.loc[("mae", "implied"), "value"] == pytest.approx(0.025)
    assert allg.loc[("share_implied_gt_realized", "implied"), "value"] == pytest.approx(0.75)
    assert allg.loc[("straddle_pnl_mean", "implied"), "value"] == pytest.approx(-0.005)
    assert allg.loc[("straddle_pnl_sd", "implied"), "value"] == pytest.approx(0.03)
    t = allg.loc[("ttest_abs_error", "v0 vs B0")]
    assert t["value"] == pytest.approx(-0.0175)
    assert t["t"] == pytest.approx(-0.0175 / (np.sqrt(0.000275 / 3) / 2))
    assert 0.02 < t["p"] < 0.05
    assert allg.loc[("ttest_abs_error", "B0 vs implied"), "t"] == pytest.approx(0.0, abs=1e-9)
    assert allg.loc[("ttest_straddle_pnl", "implied"), "t"] == pytest.approx(-0.005 / (0.03 / 2))
    c = live.common_events(events)
    d = (c["implied"] - c["realized"]).abs() - (c["B0"] - c["realized"]).abs()
    half = 3.182446305 * d.std(ddof=1) / np.sqrt(len(d))          # t quantile, 3 degrees of freedom
    assert allg.loc[("ci95_low_abs_error", "implied vs B0"), "value"] == pytest.approx(d.mean() - half)
    assert allg.loc[("ci95_high_abs_error", "implied vs B0"), "value"] == pytest.approx(d.mean() + half)
    ratio = (c["realized"] - c["implied"]) / c["implied"]
    rhalf = 3.182446305 * ratio.std(ddof=1) / np.sqrt(len(ratio))
    assert allg.loc[("straddle_ratio_mean", "implied"), "value"] == pytest.approx(ratio.mean())
    assert allg.loc[("ci95_low_straddle_ratio", "implied"), "value"] == pytest.approx(ratio.mean() - rhalf)
    assert allg.loc[("ci95_high_straddle_ratio", "implied"), "value"] == pytest.approx(ratio.mean() + rhalf)
    rt = allg.loc[("ttest_straddle_ratio", "implied")]
    assert rt["t"] == pytest.approx(ratio.mean() / (ratio.std(ddof=1) / 2))
    assert rt["value"] == pytest.approx(ratio.mean()) and 0 < rt["p"] < 1


def test_small_groups_are_descriptive(events):
    s = live.score_table(events)
    heavy = s[(s["group"] == "ai_heavy") & (s["metric"] == "mae") & (s["model"] == "v0")].iloc[0]
    assert heavy["n"] == 2 and heavy["descriptive"]
    assert heavy["value"] == pytest.approx((0.01 + 0.01) / 2)
