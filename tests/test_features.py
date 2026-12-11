"""Unit tests for src.features: window arithmetic, market lookups, fiscal quarters and splits.

Everything runs on a tiny synthetic calendar (400 weekday sessions, no holidays) with prices
that have closed-form answers (adjClose = 100 * 1.01**i, volume = i + 1), so each expected
value below is computed independently of the code under test. Where a constant move would hide
a wrong window length (move history), random-walk prices or hand-written moves are used instead.
The second half covers the data-quality rules found on the real inputs: VIX rows on holidays,
FRED's NASDAQ-100 before 2006, stale or mis-scaled XBRL share counts, duplicate keys, and the
whole build() / main() path on files. The leakage tests live in tests/test_leakage.py.
"""
from __future__ import annotations

import json
from datetime import datetime, time, timedelta

import numpy as np
import pandas as pd
import pytest

from src import features as F
from src.config import ET
from src.tradingcal import TradingCalendar

SESSIONS = pd.bdate_range("2023-01-03", periods=400)
CAL = TradingCalendar([d.date() for d in SESSIONS])
I0 = 150                          # session index of the pre-close day in the closed-form tests


def frame(adj, volume=None, close=None, split=None) -> pd.DataFrame:
    """A Tiingo-shaped price frame on SESSIONS."""
    adj = np.asarray(adj, dtype=float)
    volume = np.full(len(adj), 1e6) if volume is None else np.asarray(volume, dtype=float)
    close = adj if close is None else np.asarray(close, dtype=float)
    return pd.DataFrame({"open": close, "high": close, "low": close, "close": close,
                         "volume": volume, "adjClose": adj, "adjVolume": volume, "divCash": 0.0,
                         "splitFactor": 1.0 if split is None else split}, index=SESSIONS)


def event(ticker: str, i: int, hhmm=(16, 5), cik: int = 1, **extra) -> dict:
    """An events.csv-style row released on session number `i` at hh:mm New York time."""
    d = SESSIONS[i].date()
    ts = datetime.combine(d, time(*hhmm), tzinfo=ET)
    rd = CAL.reaction_day(ts)
    session, _ = CAL.session_of(ts)
    row = {"event_id": f"{ticker}_{d:%Y%m%d}", "ticker": ticker, "cik": cik,
           "accession": f"acc-{ticker}-{d:%Y%m%d}", "release_ts_et": ts.isoformat(),
           "release_date_et": d.isoformat(), "reaction_day": rd.isoformat(),
           "pre_close_day": CAL.pre_close_day(rd).isoformat(), "session": session,
           "intraday": int(session == "intraday"), "timing_conflict": 0,
           "fiscal_period_end": None, "surprise_pct": 5.0, "tech": 1,
           "member_2026_11_04": 1, "sic": 7372}
    return {**row, **extra}


def labels_for(events: pd.DataFrame, prices: dict, status: dict | None = None) -> pd.DataFrame:
    """Labels computed straight from the synthetic prices (beta fixed at 1)."""
    rows = []
    for e in events.itertuples():
        p, q = prices[e.ticker], prices["QQQ"]
        pc, rd = pd.Timestamp(e.pre_close_day), pd.Timestamp(e.reaction_day)
        ret = p["adjClose"].pct_change().loc[:pc]
        move = p.at[rd, "adjClose"] / p.at[pc, "adjClose"] - 1
        abn = move - (q.at[rd, "adjClose"] / q.at[pc, "adjClose"] - 1)
        s20 = ret.iloc[-20:].std(ddof=1)
        rows.append({"event_id": e.event_id, "label_status": (status or {}).get(e.event_id, "ok"),
                     "move": move, "abs_move": abs(move), "big_move": int(abs(move) > 2 * s20),
                     "abnormal_move": abn, "abs_abnormal_move": abs(abn), "sigma20": s20,
                     "sigma60": ret.iloc[-60:].std(ddof=1), "beta250": 1.0})
    return pd.DataFrame(rows)


def build(events: list[dict], prices: dict, status=None, **kw) -> pd.DataFrame:
    ev = pd.DataFrame(events)
    return F.build_model_table(ev, labels_for(ev, prices, status), prices, CAL, **kw)


def closed_form_prices() -> dict:
    i = np.arange(len(SESSIONS))
    return {"AAA": frame(100 * 1.01 ** i, volume=i + 1.0), "QQQ": frame(50 * 1.002 ** i)}


# ----------------------------------------------------------------- price features
def test_runup_momentum_and_volume_ratio_use_exactly_the_window_ending_at_pre_close():
    prices = closed_form_prices()
    row = build([event("AAA", I0)], prices).iloc[0]
    assert row["pre_close_day"] == SESSIONS[I0].date().isoformat()   # after-close: same day
    assert row["runup20"] == pytest.approx(1.01 ** 20 - 1)           # adj[pc] / adj[pc-20] - 1
    assert row["mom60"] == pytest.approx(1.01 ** 60 - 1)
    vol = np.arange(len(SESSIONS)) + 1.0
    assert row["vol_ratio_5_60"] == pytest.approx(vol[I0 - 4:I0 + 1].mean() / vol[I0 - 59:I0 + 1].mean())


def test_windows_with_a_missing_price_day_are_nan_not_shifted():
    prices = closed_form_prices()
    prices["AAA"] = prices["AAA"].drop(SESSIONS[I0 - 20])           # base day of runup20 is missing
    row = build([event("AAA", I0)], prices).iloc[0]
    assert np.isnan(row["runup20"])
    assert row["mom60"] == pytest.approx(1.01 ** 60 - 1)            # other windows unaffected


def test_short_price_history_gives_nan_instead_of_partial_windows():
    prices = closed_form_prices()
    row = build([event("AAA", 50)], prices).iloc[0]                  # only 51 rows of history
    assert np.isfinite(row["runup20"]) and np.isnan(row["mom60"]) and np.isnan(row["vol_ratio_5_60"])


def test_qqq_return_vix_lookup_and_index_volatility():
    prices = closed_form_prices()
    rng = np.random.default_rng(42)
    ndx_level = pd.Series(10_000 * np.cumprod(1 + rng.normal(0, 0.01, len(SESSIONS))), index=SESSIONS)
    ndx_level[pd.Timestamp("2023-07-01")] = 1.0                      # a Saturday: not a session
    vix = pd.Series(np.arange(len(SESSIONS)) + 10.0, index=SESSIONS)
    vix = vix.drop(SESSIONS[I0])                                     # no VIX close on pc itself
    vix[SESSIONS[I0 + 1]] = 999.0                                    # after pc: must be ignored
    row = build([event("AAA", I0)], prices, vix=vix, ndx=ndx_level.sort_index()).iloc[0]

    assert row["qqq_ret20"] == pytest.approx(1.002 ** 20 - 1)
    assert row["vix_close"] == pytest.approx(10.0 + I0 - 1)          # last close on or before pc
    grid = ndx_level[ndx_level.index.isin(SESSIONS)]
    returns = grid.pct_change().iloc[I0 - 19:I0 + 1]
    assert row["ndx_vol20"] == pytest.approx(returns.std(ddof=1))   # 20 returns, sample SD


def test_stale_vix_is_missing_and_absent_inputs_give_nan_columns():
    prices = closed_form_prices()
    vix = pd.Series(15.0, index=SESSIONS[:I0 - 30])                  # file ends ~6 weeks before pc
    row = build([event("AAA", I0)], prices, vix=vix).iloc[0]
    assert np.isnan(row["vix_close"])                                # older than 7 days
    bare = build([event("AAA", I0)], prices)
    assert list(bare.columns) == F.TABLE_COLUMNS                     # schema is stable without inputs
    for col in ["vix_close", "ndx_vol20", "revenue_yoy_growth", "log_mcap",
                "prev_ai_rate_per_1k", "prev_n_words"]:
        assert bare[col].isna().all(), col


def test_index_volatility_needs_a_complete_window():
    prices = closed_form_prices()
    ndx = pd.Series(np.linspace(10_000, 11_000, len(SESSIONS)), index=SESSIONS)
    row = build([event("AAA", I0)], prices, ndx=ndx.drop(SESSIONS[I0 - 5])).iloc[0]
    assert np.isnan(row["ndx_vol20"])                                # a missing session breaks 20 returns


# ------------------------------------------------------------------- market cap
@pytest.mark.parametrize("shares_end,shares_filed,factor", [
    (90, 95, 2.0),        # filed before the 2-for-1 split (session 101): shares doubled
    (120, 125, 1.0),      # filed after the split: already post-split
    (90, 110, 1.0),       # dated before the split but filed after it: restated, as Alphabet's 2022-06-30 count
    (None, 95, 2.0),      # no count date: the filing date is used
    (95, None, 2.0),      # no filing date: the count date is used
    (None, None, None),   # no date at all: market cap cannot be adjusted -> NaN
])
def test_log_mcap_adjusts_shares_for_splits_between_filing_and_pre_close(shares_end, shares_filed, factor):
    i = np.arange(len(SESSIONS))
    raw = np.where(i < 101, 100.0, 50.0)                              # 2-for-1 split at session 101
    split = np.where(i == 101, 2.0, 1.0)
    prices = {"AAA": frame(50 * 1.0 + 0 * i, close=raw, split=split), "QQQ": frame(50 * 1.002 ** i)}
    ev = event("AAA", I0)
    date = lambda k: None if k is None else SESSIONS[k].date().isoformat()
    fund = pd.DataFrame([{"event_id": ev["event_id"], "fund_asof_filed": date(80),
                          "shares_outstanding": 1e8, "shares_end": date(shares_end),
                          "shares_filed": date(shares_filed)}])
    row = build([ev], prices, fundamentals=fund).iloc[0]
    if factor is None:
        assert np.isnan(row["log_mcap"])
    else:
        assert row["log_mcap"] == pytest.approx(np.log(50.0 * 1e8 * factor))


def test_fundamentals_are_joined_by_event_and_keep_their_filed_dates():
    prices = closed_form_prices()
    ev = event("AAA", I0)
    fund = pd.DataFrame([{"event_id": ev["event_id"], "fund_asof_filed": SESSIONS[100].date().isoformat(),
                          "revenue_yoy_growth": 0.12, "rnd_to_revenue": 0.2, "gross_margin": 0.6,
                          "loss_maker": False, "shares_outstanding": 1e9,
                          "shares_end": SESSIONS[99].date().isoformat(),
                          "shares_filed": SESSIONS[100].date().isoformat()}])
    row = build([ev], prices, fundamentals=fund).iloc[0]
    assert (row["revenue_yoy_growth"], row["rnd_to_revenue"], row["gross_margin"],
            row["loss_maker"]) == (0.12, 0.2, 0.6, 0)
    assert row["fund_asof_filed"] == SESSIONS[100].date().isoformat()
    assert row["max_feature_date"] == row["pre_close_day"]           # filings are earlier than pc


# ------------------------------------------------------------- history and cadence
def test_history_columns_cadence_and_short_history_flag():
    prices = closed_form_prices()
    events = [event("AAA", 100 + 20 * k) for k in range(7)]
    table = build(events, prices).set_index("event_id")
    moves = labels_for(pd.DataFrame(events), prices).set_index("event_id")["abs_move"]
    ids = [e["event_id"] for e in events]
    assert table.loc[ids[:4], "short_history"].tolist() == [1, 1, 1, 1]   # 0..3 prior events
    assert table.loc[ids[4:], "short_history"].tolist() == [0, 0, 0]      # 4 or more prior events
    assert table["n_prior_events"].tolist() == list(range(7))
    assert table.loc[ids[4], "hist_mean4"] == pytest.approx(moves.iloc[0:4].mean())
    assert table.loc[ids[6], "hist_max4"] == pytest.approx(moves.iloc[2:6].max())
    assert table.loc[ids[:4], "hist_mean4"].isna().all()
    assert table["hist_mean8"].isna().all()                              # never 8 prior events here
    assert table.loc[ids[1], "days_since_prev_event"] == 28              # 20 sessions = 4 weeks
    assert np.isnan(table.loc[ids[0], "days_since_prev_event"])


def test_pending_and_dropped_events_are_not_rows_and_not_history():
    prices = closed_form_prices()
    events = [event("AAA", 100 + 20 * k) for k in range(8)]
    status = {events[3]["event_id"]: "dropped: missing reaction-day price",
              events[7]["event_id"]: "pending"}
    table = build(events, prices, status=status).set_index("event_id")
    assert events[3]["event_id"] not in table.index and events[7]["event_id"] not in table.index
    assert len(table) == 6 and (table["label_status"] == "ok").all()
    after = table.loc[events[4]["event_id"]]
    assert after["n_prior_events"] == 3                                  # the dropped event has no move
    assert after["days_since_prev_event"] == 20 * 7 / 5                  # but its release date counts
    assert np.isnan(after["hist_mean4"])


def test_abnormal_move_history_needs_eight_events_and_four_values():
    prices = closed_form_prices()
    events = [event("AAA", 70 + 20 * k) for k in range(10)]
    table = build(events, prices).set_index("event_id")
    lab = labels_for(pd.DataFrame(events), prices).set_index("event_id")
    ids = [e["event_id"] for e in events]
    assert table.loc[ids[7], "hist_mean_abn8"] != table.loc[ids[7], "hist_mean_abn8"]   # NaN: 7 prior
    assert table.loc[ids[8], "hist_mean_abn8"] == pytest.approx(lab["abs_abnormal_move"].iloc[0:8].mean())
    assert table.loc[ids[9], "hist_mean8"] == pytest.approx(lab["abs_move"].iloc[1:9].mean())


# ------------------------------------------------------------- surprise and text
def test_hist_abs_surprise4_uses_previous_events_only():
    prices = closed_form_prices()
    surprises = [3.0, -6.0, 9.0, -12.0, 1000.0, 2.0]                     # event 4's own surprise is huge
    events = [event("AAA", 100 + 20 * k, surprise_pct=s) for k, s in enumerate(surprises)]
    table = build(events, prices).set_index("event_id")
    ids = [e["event_id"] for e in events]
    assert np.isnan(table.loc[ids[0], "hist_abs_surprise4"])
    assert np.isnan(table.loc[ids[1], "hist_abs_surprise4"])             # one prior value: below minimum of 2
    assert table.loc[ids[2], "hist_abs_surprise4"] == pytest.approx(np.mean([3, 6]))
    assert table.loc[ids[4], "hist_abs_surprise4"] == pytest.approx(np.mean([3, 6, 9, 12]))
    assert table.loc[ids[5], "hist_abs_surprise4"] == pytest.approx(np.mean([6, 9, 12, 1000]))
    assert not set(F.FORBIDDEN_FEATURES) & set(table.reset_index().columns)


def test_text_features_come_from_the_previous_events_press_release():
    prices = closed_form_prices()
    events = [event("AAA", 100 + 20 * k) for k in range(4)]
    ids = [e["event_id"] for e in events]
    press = pd.DataFrame({"accession": [e["accession"] for e in events], "cik": 1,
                          "n_words": [1000, 2000, 0, 4000], "ai_terms_total": [1, 2, 0, 4],
                          "ai_rate_per_1k": [1.0, 2.0, np.nan, 40.0], "status": ["ok"] * 4})
    table = build(events, prices, press=press).set_index("event_id")
    assert np.isnan(table.loc[ids[0], "prev_ai_rate_per_1k"])            # nothing before the first event
    assert table.loc[ids[1], ["prev_ai_rate_per_1k", "prev_n_words"]].tolist() == [1.0, 1000.0]
    assert table.loc[ids[2], ["prev_ai_rate_per_1k", "prev_n_words"]].tolist() == [2.0, 2000.0]
    # event 3's previous release has no usable text (0 words, no rate): NaN, not 0
    assert np.isnan(table.loc[ids[3], "prev_ai_rate_per_1k"]) and np.isnan(table.loc[ids[3], "prev_n_words"])
    # the last event's own press release (40 per 1k, 4000 words) is never used
    assert 40.0 not in table["prev_ai_rate_per_1k"].tolist()
    assert 4000.0 not in table["prev_n_words"].tolist()

    failed = press.assign(status=["ok", "failed: no exhibit", "ok", "ok"])
    t2 = build(events, prices, press=failed).set_index("event_id")
    assert np.isnan(t2.loc[ids[2], "prev_ai_rate_per_1k"])               # previous release's parse failed
    assert t2.loc[ids[1], "prev_ai_rate_per_1k"] == 1.0


# -------------------------------------------------------------------- calendar
def test_calendar_columns_for_each_session_type():
    prices = closed_form_prices()
    fri = next(i for i in range(100, 200) if SESSIONS[i].weekday() == 4)   # a Friday
    events = [event("AAA", fri, (16, 5)), event("AAA", fri + 5, (8, 0)), event("AAA", fri + 10, (11, 0))]
    table = build(events, prices).set_index("session")
    after, pre, intra = table.loc["after_close"], table.loc["pre_market"], table.loc["intraday"]
    assert after[["sess_pre_market", "sess_intraday", "sess_after_close"]].tolist() == [0, 0, 1]
    assert pre[["sess_pre_market", "sess_intraday", "sess_after_close"]].tolist() == [1, 0, 0]
    assert intra[["sess_pre_market", "sess_intraday", "sess_after_close"]].tolist() == [0, 1, 0]
    assert after["weekday"] == 0 and after["reaction_day"] == SESSIONS[fri + 1].date().isoformat()  # Friday -> Monday
    assert pre["weekday"] == 4 and intra["weekday"] == 4
    assert after["month"] == SESSIONS[fri].month
    assert (table["sic2"] == 73).all()


# --------------------------------------------------------------- fiscal quarters
def test_nominal_month_snaps_52_53_week_year_ends():
    assert F.nominal_month("2026-01-25") == 1       # NVIDIA, last Sunday of January
    assert F.nominal_month("2026-01-03") == 12      # a 52/53-week December year ending in early January
    assert F.nominal_month("2025-12-27") == 12
    assert F.nominal_month("2026-10-02") == 9


@pytest.mark.parametrize("fye,period_end,expected", [
    (1, "2026-04-26", 1), (1, "2026-07-26", 2), (1, "2026-10-25", 3), (1, "2026-01-25", 4),  # NVIDIA
    (12, "2026-03-31", 1), (12, "2026-06-30", 2), (12, "2026-09-30", 3), (12, "2026-12-31", 4),
    (9, "2026-12-27", 1), (9, "2026-09-26", 4),                                              # Apple-like
])
def test_fiscal_quarter_from_period_end(fye, period_end, expected):
    assert F.fiscal_quarter(fye, period_end=period_end) == expected


@pytest.mark.parametrize("fye,release,expected", [
    (1, "2024-05-22", 1), (1, "2024-08-28", 2), (1, "2024-11-20", 3), (1, "2024-02-21", 4),
    (12, "2024-04-18", 1), (12, "2024-01-30", 4), (3, "2024-02-06", 3),
])
def test_fiscal_quarter_inferred_from_release_date_when_period_end_missing(fye, release, expected):
    assert F.fiscal_quarter(fye, period_end=None, release_date=release) == expected


def test_fiscal_quarter_unknown_without_fiscal_year_end():
    assert np.isnan(F.fiscal_quarter(None, period_end="2026-04-26"))
    assert np.isnan(F.fiscal_quarter(1))


def test_fye_month_is_the_mode_and_ties_go_to_older_years():
    nvda = ["2026-10-31", "2026-01-25", "2025-01-26", "2024-01-28", "2023-01-29"]   # newest row is partial
    assert F.fye_month_from_annual(nvda) == 1
    assert F.fye_month_from_annual(["2026-09-30", "2025-12-31"]) == 12              # tie: the older row wins
    assert F.fye_month_from_annual([]) is None


def test_fiscal_q_column_uses_fye_month_and_falls_back_to_release_date():
    prices = closed_form_prices()
    events = [event("AAA", 120, fiscal_period_end="2023-06-30"), event("AAA", 160)]
    table = build(events, prices, fye_months={"AAA": 12}).set_index("event_id")
    first, second = events[0]["event_id"], events[1]["event_id"]
    assert table.loc[first, "fiscal_q"] == 2                    # period end given: June of a December year
    assert table.loc[second, "fiscal_q"] == F.fiscal_quarter(
        12, release_date=events[1]["release_date_et"])           # inferred from the release date
    assert build(events, prices)["fiscal_q"].isna().all()       # no fiscal-year end known -> NaN


# ------------------------------------------------------------------------ split
def test_split_assignment_boundaries():
    dates = ["2004-08-23", "2021-12-30", "2021-12-31", "2022-01-01", "2023-12-30", "2023-12-31",
             "2024-01-01", "2026-11-04"]
    got = F.assign_split(dates).tolist()
    assert got == ["train", "train", "train", "val", "val", "val", "test", "test"]


def test_split_uses_the_release_date_not_the_reaction_day():
    # released after the close on the last day of 2023: reaction day is in 2024, split stays 'val'
    d = pd.Timestamp("2023-12-29")                             # Friday
    sessions = pd.bdate_range("2023-01-02", "2024-02-29")
    cal = TradingCalendar([x.date() for x in sessions])
    ts = datetime.combine(d.date(), time(16, 30), tzinfo=ET)
    assert cal.reaction_day(ts).year == 2024
    assert F.assign_split([d.date().isoformat()]).iloc[0] == "val"


def test_split_column_in_the_table_follows_release_date():
    prices = closed_form_prices()                              # sessions in 2023-2024
    events = [event("AAA", 100), event("AAA", 300)]            # mid-2023 and ~early 2024
    table = build(events, prices)
    assert table["split"].tolist() == F.assign_split(table["release_date_et"]).tolist()
    assert set(table["split"]) <= {"val", "test"}


# ------------------------------------------------------------------ file helpers
def test_load_close_series_skips_blanks_and_a_missing_file(tmp_path):
    path = tmp_path / "ndx.csv"
    path.write_text("date,close\n2023-01-03,100.5\n2023-01-04,\n2023-01-05,101.5\n")
    s = F.load_close_series(path)
    assert s.index.tolist() == [pd.Timestamp("2023-01-03"), pd.Timestamp("2023-01-05")]
    assert s.tolist() == [100.5, 101.5]
    assert F.load_close_series(tmp_path / "missing.csv") is None


def test_summarize_reports_split_counts_and_non_null_share():
    table = build([event("AAA", 100), event("AAA", 300)], closed_form_prices())
    s = F.summarize(table)
    assert s["split_counts"]["rows"].to_dict() == {"train": 0, "val": 1, "test": 1}
    share = s["non_null_share"]["non_null_share"]
    assert share["sigma20"] == 1.0 and share["log_mcap"] == 0.0
    assert set(share.index) == set(F.FEATURE_COLUMNS + F.FLAG_COLUMNS)


# ============================================================ additional tests (2026-11-04)
def random_prices(seed: int = 42) -> dict:
    """Random-walk prices, so event moves differ and a wrong window length changes the answer."""
    rng = np.random.default_rng(seed)
    n = len(SESSIONS)
    return {"AAA": frame(100 * np.cumprod(1 + rng.normal(0, 0.02, n)), volume=rng.integers(1, 9, n) * 1e5),
            "QQQ": frame(50 * np.cumprod(1 + rng.normal(0, 0.01, n)))}


def history_input(moves, abnormal=None, surprises=None, cik: int = 1) -> pd.DataFrame:
    """events.csv-style rows (one every 20 sessions, after the close) with chosen moves, for prior_event_features."""
    ev = pd.DataFrame([event("AAA", 60 + 20 * k, cik=cik) for k in range(len(moves))])
    ev["label_status"] = "ok"
    ev["abs_move"] = moves
    ev["abs_abnormal_move"] = np.asarray(moves, dtype=float) / 2 if abnormal is None else abnormal
    if surprises is not None:
        ev["surprise_pct"] = surprises
    return ev


# ------------------------------------------------------------- history windows (exact values)
def test_history_windows_cover_exactly_the_previous_four_and_eight_events():
    # the oldest of the eight (0.50) is the maximum, so a window of 7 or 9 events gives a different answer
    moves = [0.50, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.09]
    res = F.prior_event_features(history_input(moves))
    assert res.loc[8, "hist_mean8"] == pytest.approx(np.mean(moves[0:8]))
    assert res.loc[8, "hist_max8"] == 0.50
    assert res.loc[9, "hist_max8"] == 0.08 and res.loc[9, "hist_mean8"] == pytest.approx(np.mean(moves[1:9]))
    assert res.loc[8, "hist_mean4"] == pytest.approx(np.mean(moves[4:8])) and res.loc[8, "hist_max4"] == 0.07
    assert res["hist_mean8"].iloc[:8].isna().all() and res["hist_mean4"].iloc[:4].isna().all()
    assert res["n_prior_events"].tolist() == list(range(10))


def test_history_features_on_random_prices_match_the_labelled_moves():
    prices = random_prices()
    events = [event("AAA", 70 + 20 * k) for k in range(12)]
    table = build(events, prices).set_index("event_id")
    lab = labels_for(pd.DataFrame(events), prices).set_index("event_id")
    mv, ab = lab["abs_move"].to_numpy(), lab["abs_abnormal_move"].to_numpy()
    assert len(set(mv.round(8))) == 12                                  # moves differ
    for k, e in enumerate(events):
        row = table.loc[e["event_id"]]
        assert row["n_prior_events"] == k
        if k >= 8:
            assert row["hist_mean8"] == pytest.approx(mv[k - 8:k].mean())
            assert row["hist_max8"] == pytest.approx(mv[k - 8:k].max())
            assert row["hist_mean_abn8"] == pytest.approx(ab[k - 8:k].mean())
        if k >= 4:
            assert row["hist_mean4"] == pytest.approx(mv[k - 4:k].mean())


def test_abnormal_history_needs_four_finite_values_in_the_window():
    nan = np.nan
    four = F.prior_event_features(history_input([0.1] * 9, abnormal=[nan, nan, nan, nan, .2, .2, .2, .2, .2]))
    three = F.prior_event_features(history_input([0.1] * 9, abnormal=[nan, nan, nan, nan, nan, .2, .2, .2, .2]))
    assert four.loc[8, "hist_mean_abn8"] == pytest.approx(0.2)           # 4 finite values: mean of those
    assert np.isnan(three.loc[8, "hist_mean_abn8"])                      # 3 finite values: unknown, not a mean


def test_days_since_previous_event_counts_release_dates_not_reaction_days():
    fri = next(i for i in range(100, 200) if SESSIONS[i].weekday() == 4)
    a = event("AAA", fri, (16, 5))                                       # Friday after the close, reacts on Monday
    b = event("AAA", fri + 5, (8, 0))                                    # next Friday... pre-market
    c = event("AAA", fri + 7, (8, 0))                                    # Tuesday after that, pre-market
    ev = pd.DataFrame([a, b, c])
    ev["label_status"], ev["abs_move"], ev["abs_abnormal_move"] = "ok", 0.1, 0.1
    res = F.prior_event_features(ev)
    assert res.loc[1, "days_since_prev_event"] == 7                      # Friday -> Friday, not Monday -> Friday (4)
    assert res.loc[2, "days_since_prev_event"] == 4                      # Friday -> Tuesday


def test_surprise_history_needs_two_values_and_ignores_missing_ones():
    nan = np.nan
    res = F.prior_event_features(history_input([0.1] * 6, surprises=[nan, nan, nan, 4.0, -8.0, 5.0]))
    assert np.isnan(res.loc[4, "hist_abs_surprise4"])                    # one finite value in the window
    assert res.loc[5, "hist_abs_surprise4"] == pytest.approx(6.0)        # |4| and |-8|: two values are enough


# ------------------------------------------------------------------ VIX and index volatility
def test_vix_comes_from_sessions_only_never_from_a_holiday_or_weekend_row():
    prices = closed_form_prices()
    monday = next(i for i in range(120, 200) if SESSIONS[i].weekday() == 0)
    vix = pd.Series({SESSIONS[monday - 1]: 20.0, SESSIONS[monday] - timedelta(days=1): 999.0})   # Fri, then a Sunday row
    row = build([event("AAA", monday)], prices, vix=vix).iloc[0]
    assert row["pre_close_day"] == SESSIONS[monday].date().isoformat()
    assert row["vix_close"] == 20.0                                      # Friday's close, not Sunday's 999
    assert row["max_feature_date"] == row["pre_close_day"]


def test_asof_lookup_takes_the_last_observation_on_or_before_and_drops_old_ones():
    s = pd.Series([10.0, 11.0, 12.0], index=pd.to_datetime(["2023-03-01", "2023-03-02", "2023-03-10"]))
    dates = pd.to_datetime(["2023-02-28", "2023-03-02", "2023-03-09", "2023-03-10", "2023-03-17", "2023-03-18"])
    values, seen = F.asof_lookup(s, dates)
    assert np.isnan(values[0]) and pd.isna(seen[0])                      # before the first observation
    assert values[1] == 11.0 and values[2] == 11.0 and values[3] == 12.0
    assert seen[2] == pd.Timestamp("2023-03-02")
    assert values[4] == 12.0                                             # 7 days old: still allowed
    assert np.isnan(values[5]) and pd.isna(seen[5])                      # 8 days old: missing
    empty_values, empty_seen = F.asof_lookup(pd.Series(dtype=float), dates)
    assert np.isnan(empty_values).all() and empty_seen.isna().all()


def test_ndx_volatility_uses_qqq_before_2006_and_the_fred_index_afterwards():
    sessions = pd.bdate_range("2005-06-01", "2006-09-29")
    grid = pd.DatetimeIndex(sessions).astype("datetime64[ns]")
    rng = np.random.default_rng(42)
    qqq = pd.DataFrame({"adjClose": 100 * np.cumprod(1 + rng.normal(0, 0.01, len(grid)))}, index=grid)
    noise = np.where(grid < pd.Timestamp("2006-01-01"), 0.03, 0.01)      # FRED far too noisy before 2006
    ndx = pd.Series(1000 * np.cumprod(1 + rng.normal(0, 1, len(grid)) * noise), index=grid)
    pcs = pd.Series(pd.to_datetime(["2005-12-15", "2006-06-15"]))
    out = F.market_features(pcs, {"QQQ": qqq}, None, ndx, grid)
    qqq_ret, ndx_ret = qqq["adjClose"].pct_change(), ndx.pct_change()
    assert out["ndx_vol20"].iloc[0] == pytest.approx(qqq_ret.loc[:"2005-12-15"].iloc[-20:].std(ddof=1))
    assert out["ndx_vol20"].iloc[1] == pytest.approx(ndx_ret.loc[:"2006-06-15"].iloc[-20:].std(ddof=1))
    assert out["ndx_vol20"].iloc[0] < ndx_ret.loc[:"2005-12-15"].iloc[-20:].std(ddof=1) / 2
    no_qqq = F.market_features(pcs, {}, None, ndx, grid)                 # without QQQ the untrusted years are missing
    # approx, not ==: pandas' rolling SD carries running sums along the whole series, so the
    # earlier (QQQ vs missing) values change the last bits of later results on some CPUs (Linux CI).
    assert np.isnan(no_qqq["ndx_vol20"].iloc[0])
    assert no_qqq["ndx_vol20"].iloc[1] == pytest.approx(out["ndx_vol20"].iloc[1], rel=1e-12)


# ------------------------------------------------- fundamentals and share counts: unusable values
def days_before(ev: dict, n: int) -> str:
    """ISO date n calendar days before the event's pre_close_day."""
    return (pd.Timestamp(ev["pre_close_day"]) - pd.Timedelta(days=n)).date().isoformat()


def fund_row(ev: dict, **kw) -> pd.DataFrame:
    """One fundamentals_pit-style row for `ev`, filed 3 days before pre_close_day; keywords override."""
    filed = days_before(ev, 3)
    row = {"event_id": ev["event_id"], "fund_asof_filed": filed, "revenue_yoy_growth": 0.1,
           "rnd_to_revenue": 0.2, "gross_margin": 0.6, "loss_maker": 0.0, "shares_outstanding": 1e9,
           "shares_end": filed, "shares_filed": filed}
    return pd.DataFrame([{**row, **kw}])


@pytest.mark.parametrize("shares,age,usable", [
    (1e9, 3, True), (1e9, 200, True), (1e9, 201, False),               # a count more than 200 days old is stale
    (1e6, 50, True), (5e10, 50, True),                                 # the ends of the plausible range
    (9.9e5, 50, False), (5.1e10, 50, False),
    (0.0, 50, False), (1.0, 50, False), (1.68e12, 50, False), (4.8e14, 50, False),   # unit errors seen in XBRL
])
def test_stale_or_implausible_share_counts_give_no_market_cap(shares, age, usable):
    ev = event("AAA", 300)
    day = days_before(ev, age)
    row = build([ev], closed_form_prices(),
                fundamentals=fund_row(ev, shares_outstanding=shares, shares_end=day, shares_filed=day)).iloc[0]
    if usable:
        assert np.isfinite(row["log_mcap"]) and row["shares_filed"] == day
    else:
        assert np.isnan(row["log_mcap"]) and pd.isna(row["shares_filed"])   # and the audit date is cleared too


@pytest.mark.parametrize("age,usable", [(4, True), (200, True), (201, False), (525, False)])
def test_fundamentals_older_than_two_quarters_are_unknown_not_stale_values(age, usable):
    ev = event("AAA", 300)
    day = days_before(ev, age)
    row = build([ev], closed_form_prices(), fundamentals=fund_row(ev, fund_asof_filed=day)).iloc[0]
    cols = ["revenue_yoy_growth", "rnd_to_revenue", "gross_margin", "loss_maker"]
    if usable:
        assert row[cols].tolist() == [0.1, 0.2, 0.6, 0.0] and row["fund_asof_filed"] == day
    else:
        assert row[cols].isna().all() and pd.isna(row["fund_asof_filed"])
        assert np.isfinite(row["log_mcap"])                              # the share count has its own date


def test_impossible_gross_margin_is_unknown_and_a_negative_one_is_kept():
    ev = event("AAA", 300)
    assert np.isnan(build([ev], closed_form_prices(), fundamentals=fund_row(ev, gross_margin=7.1)).iloc[0]["gross_margin"])
    assert np.isnan(build([ev], closed_form_prices(), fundamentals=fund_row(ev, gross_margin=1.5)).iloc[0]["gross_margin"])
    assert build([ev], closed_form_prices(), fundamentals=fund_row(ev, gross_margin=-2.3)).iloc[0]["gross_margin"] == -2.3
    assert build([ev], closed_form_prices(), fundamentals=fund_row(ev, gross_margin=1.0)).iloc[0]["gross_margin"] == 1.0


def test_share_count_dated_after_pre_close_day_is_not_split_adjusted_backwards():
    i = np.arange(len(SESSIONS))
    split = np.where(i == I0 + 10, 2.0, 1.0)                           # a 2-for-1 split 10 sessions after pc
    prices = {"AAA": frame(50.0 + 0 * i, split=split), "QQQ": frame(50 * 1.002 ** i)}
    ev = event("AAA", I0)
    late = SESSIONS[I0 + 20].date().isoformat()                        # count dated after the split and after pc
    row = build([ev], prices, fundamentals=fund_row(ev, shares_end=late, shares_filed=None)).iloc[0]
    assert row["log_mcap"] == pytest.approx(np.log(50.0 * 1e9))        # the count is used as of pc: no 1/2 factor


def test_loss_maker_text_and_booleans_become_flags_and_missing_stays_missing():
    prices = closed_form_prices()
    events = [event("AAA", 200 + 20 * k) for k in range(4)]
    fund = pd.concat([fund_row(e, loss_maker=v) for e, v in zip(events, [True, "False", None, "True"])])
    table = build(events, prices, fundamentals=fund)
    assert table["loss_maker"].tolist()[:2] == [1.0, 0.0] and np.isnan(table["loss_maker"].iloc[2])
    assert table["loss_maker"].iloc[3] == 1.0


def test_duplicate_events_labels_or_fundamentals_are_rejected_not_deduplicated():
    prices = closed_form_prices()
    ev = event("AAA", I0)
    frame_ev, lab = pd.DataFrame([ev]), labels_for(pd.DataFrame([ev]), prices)
    with pytest.raises(ValueError, match="event_id is not unique"):
        F.build_model_table(pd.concat([frame_ev, frame_ev]), lab, prices, CAL)
    with pytest.raises(ValueError, match="many-to-one"):                # pandas MergeError (a ValueError)
        F.build_model_table(frame_ev, pd.concat([lab, lab]), prices, CAL)
    with pytest.raises(ValueError, match="one-to-one"):
        F.build_model_table(frame_ev, lab, prices, CAL,
                            fundamentals=pd.concat([fund_row(ev), fund_row(ev, shares_outstanding=2e9)]))


def test_events_without_a_label_row_are_not_in_the_table():
    prices = closed_form_prices()
    events = pd.DataFrame([event("AAA", 100), event("AAA", 140)])
    labels = labels_for(events, prices).iloc[:1]                        # the second event has no label row at all
    table = F.build_model_table(events, labels, prices, CAL)
    assert table["event_id"].tolist() == [events["event_id"].iloc[0]]


# ------------------------------------------------------------------ split, summary, files
def test_split_rejects_a_missing_release_date_instead_of_calling_it_test():
    with pytest.raises(ValueError, match="missing"):
        F.assign_split(["2022-01-01", None])


def test_summarize_gives_non_null_shares_per_split():
    prices = closed_form_prices()
    events = [event("AAA", 100), event("AAA", 300)]                    # one val and one test event
    fund = fund_row(events[1])                                          # fundamentals only for the test event
    s = F.summarize(build(events, prices, fundamentals=fund))["non_null_share"]
    assert list(s.columns) == ["non_null_share", "train", "val", "test"]
    assert s.loc["revenue_yoy_growth", ["val", "test", "non_null_share"]].tolist() == [0.0, 1.0, 0.5]
    assert s.loc["sigma20", ["val", "test"]].tolist() == [1.0, 1.0] and s["train"].isna().all()


def test_load_close_series_keeps_the_last_of_duplicate_dates(tmp_path):
    path = tmp_path / "vix.csv"
    path.write_text("date,open,high,low,close\n2023-01-03,1,1,1,20.0\n2023-01-03,1,1,1,21.0\n2023-01-04,1,1,1,22.0\n")
    s = F.load_close_series(path)
    assert s.tolist() == [21.0, 22.0] and s.index.is_unique


def test_load_fye_months_reads_alpha_vantage_annual_dates(tmp_path, monkeypatch):
    monkeypatch.setattr(F, "AV_DIR", tmp_path)
    (tmp_path / "NVDA.json").write_text(json.dumps({"annualEarnings": [
        {"fiscalDateEnding": "2026-10-31"}, {"fiscalDateEnding": "2026-01-25"},
        {"fiscalDateEnding": "2025-01-26"}, {"fiscalDateEnding": None}]}))
    (tmp_path / "EMPTY.json").write_text(json.dumps({"quarterlyEarnings": []}))
    assert F.load_fye_months(["NVDA", "EMPTY", "NOFILE"]) == {"NVDA": 1}


def test_an_all_pending_input_gives_an_empty_table_with_the_full_schema():
    prices = closed_form_prices()
    ev = pd.DataFrame([event("AAA", 100)])
    table = build([ev.iloc[0].to_dict()], prices, status={ev["event_id"].iloc[0]: "pending"})
    assert table.empty and list(table.columns) == F.TABLE_COLUMNS


# ------------------------------------------------- the whole pipeline on files (build + main)
def test_build_and_main_write_a_table_that_passes_the_leakage_check_from_disk(tmp_path, monkeypatch, capsys):
    from src import labels as L, tradingcal as TC
    prices = random_prices()
    prices["SPY"] = prices["QQQ"]
    price_dir = tmp_path / "prices"
    price_dir.mkdir()
    for ticker, p in prices.items():
        p.rename_axis("date").to_csv(price_dir / f"{ticker}.csv.gz")
    events = pd.DataFrame([event("AAA", 100 + 25 * k, fiscal_period_end=None) for k in range(8)])
    labels = labels_for(events, prices)
    fund = pd.concat([fund_row(e) for e in events.to_dict("records")])
    fund["loss_maker"] = fund["loss_maker"].astype(float)
    press = pd.DataFrame({"accession": events["accession"], "n_words": 1000, "ai_rate_per_1k": range(8),
                          "status": "ok"})
    vix = pd.DataFrame({"date": SESSIONS.strftime("%Y-%m-%d"), "close": 20.0})
    ndx = pd.DataFrame({"date": SESSIONS.strftime("%Y-%m-%d"), "close": 1000.0 * 1.001 ** np.arange(len(SESSIONS))})
    (tmp_path / "av").mkdir()
    (tmp_path / "av" / "AAA.json").write_text(json.dumps({"annualEarnings": [{"fiscalDateEnding": "2022-12-31"}]}))
    for name, df in {"events": events, "labels": labels, "fundamentals_pit": fund, "press_text_features": press}.items():
        df.to_csv(tmp_path / f"{name}.csv", index=False)
    vix.to_csv(tmp_path / "vix.csv", index=False)
    ndx.to_csv(tmp_path / "nasdaq100.csv", index=False)
    for module, name, value in [(TC, "PRICES_DIR", price_dir), (L, "PRICES_DIR", price_dir), (F, "PROCESSED", tmp_path),
                                (F, "TABLE_PATH", tmp_path / "model_table.csv"),
                                (F, "FUNDAMENTALS_PATH", tmp_path / "fundamentals_pit.csv"),
                                (F, "PRESS_PATH", tmp_path / "press_text_features.csv"),
                                (F, "VIX_PATH", tmp_path / "vix.csv"), (F, "NDX_PATH", tmp_path / "nasdaq100.csv"),
                                (F, "AV_DIR", tmp_path / "av")]:
        monkeypatch.setattr(module, name, value)

    F.main()
    out = pd.read_csv(tmp_path / "model_table.csv")
    assert list(out.columns) == F.TABLE_COLUMNS and len(out) == 8
    assert out["prev_ai_rate_per_1k"].tolist()[1:] == list(range(7)) and np.isnan(out["prev_ai_rate_per_1k"].iloc[0])
    assert out["fiscal_q"].notna().all() and out["vix_close"].eq(20.0).all() and out["revenue_yoy_growth"].eq(0.1).all()
    F.assert_no_leakage(out, TC.TradingCalendar.from_prices())
    assert "model_table.csv: 8 rows, 1 tickers" in capsys.readouterr().out

    bad = fund.drop(columns="shares_outstanding")                       # a renamed column must not silently become NaN
    bad.to_csv(tmp_path / "fundamentals_pit.csv", index=False)
    with pytest.raises(ValueError, match="shares_outstanding"):
        F.build(write=False)


def test_an_unsorted_price_file_gives_the_same_table():
    prices = closed_form_prices()
    events = [event("AAA", I0)]
    shuffled = {k: v.iloc[::-1] for k, v in prices.items()}              # newest row first
    pd.testing.assert_frame_equal(build(events, prices), build(events, shuffled))
