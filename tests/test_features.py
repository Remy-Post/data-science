"""Unit tests for src.features: window arithmetic, market lookups, fiscal quarters and splits.

Everything runs on a tiny synthetic calendar (400 weekday sessions, no holidays) with prices
that have closed-form answers (adjClose = 100 * 1.01**i, volume = i + 1), so each expected
value below is computed independently of the code under test. The leakage tests live in
tests/test_leakage.py.
"""
from __future__ import annotations

from datetime import datetime, time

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
    (90, 95, 2.0),        # count taken before the 2-for-1 split (session 101): shares doubled
    (120, 125, 1.0),      # count taken after the split: already post-split
    (None, 95, 2.0),      # no period date: the filing date is used instead
    (None, None, None),   # no date at all: market cap cannot be adjusted -> NaN
])
def test_log_mcap_adjusts_shares_for_splits_between_count_and_pre_close(shares_end, shares_filed, factor):
    i = np.arange(len(SESSIONS))
    raw = np.where(i < 101, 100.0, 50.0)                              # 2-for-1 split at session 101
    split = np.where(i == 101, 2.0, 1.0)
    prices = {"AAA": frame(50 * 1.0 + 0 * i, close=raw, split=split), "QQQ": frame(50 * 1.002 ** i)}
    ev = event("AAA", I0)
    date = lambda k: None if k is None else SESSIONS[k].date().isoformat()
    fund = pd.DataFrame([{"event_id": ev["event_id"], "fund_asof_filed": date(80),
                          "shares_outstanding": 1000.0, "shares_end": date(shares_end),
                          "shares_filed": date(shares_filed)}])
    row = build([ev], prices, fundamentals=fund).iloc[0]
    if factor is None:
        assert np.isnan(row["log_mcap"])
    else:
        assert row["log_mcap"] == pytest.approx(np.log(50.0 * 1000.0 * factor))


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
