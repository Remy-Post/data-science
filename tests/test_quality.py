"""Tests for src/quality.py: the data cross-checks used in the robustness section.

Synthetic prices, snapshot logs and events in temporary folders; the real data/ folder is
never read or written. Hand-computed expected values are in the comments.
"""
import numpy as np
import pandas as pd
import pytest

from src import quality


# ------------------------------------------------------------------------------ helpers
def write_prices(directory, ticker, rows):
    """Write {ticker}.csv.gz with Tiingo-style columns from a list of dicts."""
    directory.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(rows).to_csv(directory / f"{ticker}.csv.gz", index=False)


def tiingo_rows(dates, closes, splits=None, divs=None, adj=None, volume=1_000_000, flat=()):
    """Tiingo-like rows. `flat` lists dates whose open/high/low are all set to the close."""
    splits, divs = splits or {}, divs or {}
    out = []
    for i, (d, c) in enumerate(zip(dates, closes)):
        flat_bar = d in flat
        out.append({"date": d, "open": c if flat_bar else c * 0.99,
                    "high": c if flat_bar else c * 1.01, "low": c if flat_bar else c * 0.98,
                    "close": c, "volume": volume, "adjClose": c if adj is None else adj[i],
                    "divCash": divs.get(d, 0.0), "splitFactor": splits.get(d, 1.0)})
    return out


def cboe_rows(dates, closes):
    return [{"date": d, "open": c, "high": c, "low": c, "close": c, "volume": 1}
            for d, c in zip(dates, closes)]


DATES = ["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05", "2024-01-08"]


# ------------------------------------------------------------------- split adjustment
def split_frame(closes, factors):
    return pd.DataFrame({"close": closes, "splitFactor": factors},
                        index=pd.to_datetime(DATES[:len(closes)]))


def test_split_adjusted_close_one_split_matches_the_qcom_pattern():
    # 2-for-1 on day 3: raw 100,100 before, 50,50,50 after -> all 50 in post-split terms
    adj = quality.split_adjusted_close(split_frame([100, 100, 50, 50, 50], [1, 1, 2, 1, 1]))
    assert adj.tolist() == [50, 50, 50, 50, 50]


def test_split_adjusted_close_two_splits_multiply():
    # 2:1 on day 2 and 3:1 on day 4: day 1 is divided by 2*3, day 2-3 by 3, day 4+ by 1
    adj = quality.split_adjusted_close(split_frame([600, 300, 300, 100, 100], [1, 2, 1, 3, 1]))
    assert adj.tolist() == [100, 100, 100, 100, 100]


def test_split_adjusted_close_reverse_split_and_missing_factor():
    # 1-for-2 reverse split (factor 0.5) on day 2: earlier closes are divided by 0.5
    adj = quality.split_adjusted_close(split_frame([10, 20, 20], [1, 0.5, np.nan]))
    assert adj.tolist() == [20, 20, 20]


def test_split_adjusted_close_does_not_touch_the_current_or_later_days():
    adj = quality.split_adjusted_close(split_frame([5, 5, 5], [1, 1, 1]))
    assert adj.tolist() == [5, 5, 5]


def test_abs_pct_diff_uses_shared_dates_and_skips_non_positive():
    idx = pd.to_datetime(["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05"])
    a = pd.Series([100.0, 101.0, 0.0, 7.0], index=idx)
    b = pd.Series([100.0, 100.0, 5.0], index=idx[:3])
    out = quality.abs_pct_diff(a, b)
    assert out.index.tolist() == [idx[0], idx[1]]            # 01-04 has a zero, 01-05 no b
    assert out.tolist() == pytest.approx([0.0, 1.0])


def test_read_prices_sorts_and_keeps_the_last_duplicate(tmp_path):
    write_prices(tmp_path, "AAA", [
        {"date": "2024-01-03", "close": 2.0}, {"date": "2024-01-02", "close": 1.0},
        {"date": "2024-01-03", "close": 3.0}])
    prices = quality.read_prices(tmp_path / "AAA.csv.gz")
    assert prices["close"].tolist() == [1.0, 3.0]
    assert quality.read_prices(tmp_path / "missing.csv.gz") is None


# ------------------------------------------------------------ Tiingo vs Cboe history
@pytest.fixture
def price_dirs(tmp_path):
    """AAA: split on day 3, Cboe split-adjusted and exact. BBB: one 0.05 % day, one gross error."""
    tiingo, cboe = tmp_path / "tiingo", tmp_path / "cboe"
    write_prices(tiingo, "AAA", tiingo_rows(DATES, [100, 100, 50, 50, 50],
                                            splits={"2024-01-04": 2.0}))
    write_prices(cboe, "AAA", cboe_rows(DATES, [50, 50, 50, 50, 50]))
    write_prices(tiingo, "BBB", tiingo_rows(DATES, [20.00, 20.00, 20.00, 20.00, 20.00],
                                            flat={"2024-01-05"}))
    write_prices(cboe, "BBB", cboe_rows(DATES, [20.00, 20.01, 20.00, 21.50, 20.00]))
    write_prices(tiingo, "ONLYT", tiingo_rows(DATES, [1, 1, 1, 1, 1]))   # no Cboe file
    return tiingo, cboe


def test_history_per_ticker_and_pooled_numbers(price_dirs):
    tiingo, cboe = price_dirs
    out = quality.tiingo_vs_cboe_history(tiingo_dir=tiingo, cboe_dir=cboe)
    assert out["ticker"].tolist() == ["AAA", "BBB", "ALL"]       # ONLYT has no Cboe file
    assert list(out.columns) == quality.HISTORY_COLUMNS
    aaa, bbb, pooled = (out.iloc[i] for i in range(3))
    # AAA: the split is handled, so every day agrees exactly
    assert aaa["n_days"] == 5 and aaa["median_abs_pct_diff"] == 0
    assert aaa["share_within_0.1pct"] == 1.0 and aaa["n_gt_5pct"] == 0
    # BBB diffs in %, as |tiingo / cboe - 1|: 0, 0.04998, 0, 6.97674 (20 / 21.5), 0
    bbb_pct = [0.0, abs(20 / 20.01 - 1) * 100, 0.0, abs(20 / 21.5 - 1) * 100, 0.0]
    assert bbb["median_abs_pct_diff"] == 0
    assert bbb["max_abs_pct_diff"] == pytest.approx(6.976744, rel=1e-6)
    assert bbb["p99_abs_pct_diff"] == pytest.approx(np.quantile(bbb_pct, 0.99))
    assert bbb["share_within_0.1pct"] == pytest.approx(0.8)    # 0.05 % is within 0.1 %
    assert bbb["n_gt_5pct"] == 1
    # pooled: ten ticker-days, nine within 0.1 %, same single gross error
    assert pooled["n_days"] == 10 and pooled["share_within_0.1pct"] == pytest.approx(0.9)
    assert pooled["n_gt_5pct"] == 1
    assert aaa["first_date"] == pd.Timestamp("2024-01-02")
    assert aaa["last_date"] == pd.Timestamp("2024-01-08")


def test_history_without_the_split_adjustment_would_have_failed(price_dirs):
    # guards the core claim: comparing Tiingo's RAW close with Cboe is wrong around a split
    tiingo, cboe = price_dirs
    raw = quality.read_prices(tiingo / "AAA.csv.gz")["close"]
    cboe_close = quality.read_prices(cboe / "AAA.csv.gz")["close"]
    assert quality.abs_pct_diff(raw, cboe_close).max() == pytest.approx(100.0)


def test_history_start_filters_dates(price_dirs):
    tiingo, cboe = price_dirs
    out = quality.tiingo_vs_cboe_history(["BBB"], start="2024-01-05",
                                         tiingo_dir=tiingo, cboe_dir=cboe)
    assert out.iloc[0]["n_days"] == 2 and out.iloc[0]["n_gt_5pct"] == 1
    assert out.iloc[0]["first_date"] == pd.Timestamp("2024-01-05")


def test_history_explicit_tickers_report_missing_data_as_zero_days(price_dirs):
    tiingo, cboe = price_dirs
    out = quality.tiingo_vs_cboe_history(["AAA", "ONLYT", "NOPE"], tiingo_dir=tiingo,
                                         cboe_dir=cboe)
    rows = out.set_index("ticker")
    assert rows.loc["ONLYT", "n_days"] == 0 and np.isnan(rows.loc["ONLYT", "median_abs_pct_diff"])
    assert rows.loc["NOPE", "n_days"] == 0
    assert rows.loc["ALL", "n_days"] == 5                        # only AAA contributes


def test_history_with_no_files_returns_a_pooled_row_with_nan(tmp_path):
    out = quality.tiingo_vs_cboe_history(tiingo_dir=tmp_path / "a", cboe_dir=tmp_path / "b")
    assert out["ticker"].tolist() == ["ALL"] and out.iloc[0]["n_days"] == 0
    assert np.isnan(out.iloc[0]["share_within_0.1pct"])


def test_history_detail_lists_days_and_flags_flat_placeholder_bars(price_dirs):
    tiingo, cboe = price_dirs
    d = quality.tiingo_vs_cboe_history(["BBB"], detail=True, tiingo_dir=tiingo, cboe_dir=cboe)
    assert list(d.columns) == quality.HISTORY_DETAIL and len(d) == 5
    worst = d.loc[d["abs_pct_diff"].idxmax()]
    assert worst["date"] == pd.Timestamp("2024-01-05") and worst["cboe_close"] == 21.5
    assert bool(worst["tiingo_flat_bar"])                         # the ADSK-style placeholder
    assert d["tiingo_flat_bar"].sum() == 1


def test_flat_bar_needs_positive_volume(tmp_path):
    tiingo, cboe = tmp_path / "t", tmp_path / "c"
    write_prices(tiingo, "ZZZ", tiingo_rows(DATES, [10] * 5, flat=set(DATES), volume=0))
    write_prices(cboe, "ZZZ", cboe_rows(DATES, [10] * 5))
    d = quality.tiingo_vs_cboe_history(["ZZZ"], detail=True, tiingo_dir=tiingo, cboe_dir=cboe)
    assert not d["tiingo_flat_bar"].any()                        # zero volume: a no-trade day


# ------------------------------------------------------------ Cboe adjustment check
def test_cboe_adjustment_check_identifies_split_adjusted_not_dividend_adjusted(tmp_path):
    tiingo, cboe = tmp_path / "t", tmp_path / "c"
    split_adj = np.array([50.0, 50.0, 50.0, 50.0, 50.0])
    raw = [100.0, 100.0, 50.0, 50.0, 50.0]
    # dividend of $1 on 2024-01-08 (last day): earlier adjClose are scaled by (1 - 1/50) = 0.98
    adj = list(split_adj * np.array([0.98, 0.98, 0.98, 0.98, 1.0]))
    write_prices(tiingo, "AAA", tiingo_rows(DATES, raw, splits={"2024-01-04": 2.0},
                                            divs={"2024-01-08": 1.0}, adj=adj))
    write_prices(cboe, "AAA", cboe_rows(DATES, list(split_adj)))
    out = quality.cboe_adjustment_check(tiingo_dir=tiingo, cboe_dir=cboe).set_index("convention")
    assert list(quality.cboe_adjustment_check(tiingo_dir=tiingo, cboe_dir=cboe).columns) \
        == quality.ADJUSTMENT_COLUMNS
    assert out.loc["split_adjusted", "median_abs_pct_diff"] == 0
    assert out.loc["split_adjusted", "share_within_0.1pct"] == 1.0
    assert out.loc["raw", "median_abs_pct_diff"] == pytest.approx(0.0)       # 3 of 5 days equal
    assert out.loc["raw", "share_within_0.1pct"] == pytest.approx(0.6)       # 2 split-day misses
    # dividend-adjusted: 4 of 5 days are 2 % lower, so the median is 2 % and nothing matches
    assert out.loc["split_and_dividend_adjusted", "median_abs_pct_diff"] == pytest.approx(2.0)
    assert out.loc["split_and_dividend_adjusted", "share_within_0.1pct"] == pytest.approx(0.2)
    assert out["n_splits"].iloc[0] == 1 and out["n_dividends"].iloc[0] == 1


# -------------------------------------------------------- snapshot logs and helpers
def write_log(root, day, stem, rows):
    """Write one options-snapshot log file shaped like data/live/options/DAY/STEM_log.csv."""
    folder = root / day
    folder.mkdir(parents=True, exist_ok=True)
    frame = pd.DataFrame(rows)
    frame.insert(0, "run_id", f"{day}T{stem}")
    frame["trigger"] = "schedule"
    frame.to_csv(folder / f"{stem}_log.csv", index=False)


def snap(utc, ticker, close=None, status="ok", lag=5.0):
    return {"collected_at_utc": utc, "ticker": ticker, "status": status, "close": close,
            "cboe_lag_min": lag}


def test_snapshot_close_is_empty_without_logs_or_matching_prices(tmp_path):
    out = quality.tiingo_vs_snapshot_close(snapshot_dir=tmp_path / "none",
                                           tiingo_dir=tmp_path / "t")
    assert out.empty and list(out.columns) == quality.SNAPSHOT_CLOSE_COLUMNS
    detail = quality.tiingo_vs_snapshot_close(detail=True, snapshot_dir=tmp_path / "none",
                                              tiingo_dir=tmp_path / "t")
    assert detail.empty and list(detail.columns) == quality.SNAPSHOT_CLOSE_DETAIL

    # a log that exists but only holds a midday run and no Tiingo file yet: still empty
    snaps = tmp_path / "snaps"
    write_log(snaps, "2026-11-04", "174029Z", [snap("2026-11-04T17:40:30Z", "AAA", 100.0)])
    assert quality.tiingo_vs_snapshot_close(snapshot_dir=snaps, tiingo_dir=tmp_path / "t").empty
    # an after-close run but Tiingo has not reached that date yet: still empty
    write_log(snaps, "2026-11-04", "212305Z", [snap("2026-11-04T21:23:05Z", "AAA", 100.0)])
    write_prices(tmp_path / "t", "AAA", tiingo_rows(["2026-11-03"], [99.0]))
    assert quality.tiingo_vs_snapshot_close(snapshot_dir=snaps, tiingo_dir=tmp_path / "t").empty


def test_snapshot_close_uses_after_close_ok_rows_and_computes_dollar_and_percent(tmp_path):
    snaps, tiingo = tmp_path / "snaps", tmp_path / "t"
    write_log(snaps, "2026-11-04", "174029Z", [snap("2026-11-04T17:40:30Z", "AAA", 90.0)])
    write_log(snaps, "2026-11-04", "212305Z", [
        snap("2026-11-04T21:23:05Z", "AAA", 100.05),       # 0.05 USD, 0.05 %
        snap("2026-11-04T21:23:06Z", "BBB", 50.00),        # 0.50 USD, 0.990099 %
        snap("2026-11-04T21:23:07Z", "CCC", 10.0),         # no Tiingo file
        snap("2026-11-04T21:23:08Z", "DDD", 10.0, status="http_404"),
        snap("2026-11-04T21:23:09Z", "EEE", 10.0)])        # Tiingo has no bar for that date
    write_prices(tiingo, "AAA", tiingo_rows(["2026-11-04"], [100.0]))
    write_prices(tiingo, "BBB", tiingo_rows(["2026-11-04"], [50.5]))
    write_prices(tiingo, "DDD", tiingo_rows(["2026-11-04"], [10.0]))
    write_prices(tiingo, "EEE", tiingo_rows(["2026-11-03"], [10.0]))
    out = quality.tiingo_vs_snapshot_close(snapshot_dir=snaps, tiingo_dir=tiingo)
    assert out["run_id"].tolist() == ["2026-11-04T212305Z", "ALL"]
    row = out.iloc[0]
    assert row["n"] == 2 and row["date_et"] == "2026-11-04"
    assert row["median_abs_diff_usd"] == pytest.approx(0.275)                    # (0.05+0.5)/2
    assert row["median_abs_pct_diff"] == pytest.approx((0.05 + 0.990099) / 2, rel=1e-5)
    assert row["max_abs_pct_diff"] == pytest.approx(0.990099, rel=1e-5)
    assert row["share_within_0.1pct"] == pytest.approx(0.5)
    assert out.iloc[1]["n"] == 2 and out.iloc[1]["date_et"] == "2026-11-04..2026-11-04"

    detail = quality.tiingo_vs_snapshot_close(detail=True, snapshot_dir=snaps, tiingo_dir=tiingo)
    assert detail["ticker"].tolist() == ["AAA", "BBB"]
    assert detail["abs_diff_usd"].tolist() == pytest.approx([0.05, 0.5])


def test_after_close_cut_follows_new_york_time_across_dst(tmp_path):
    # 20:23 UTC is 16:23 EDT in July (after the bell) but 15:23 EST in December (before it)
    snaps, tiingo = tmp_path / "snaps", tmp_path / "t"
    write_log(snaps, "2026-07-15", "202305Z", [snap("2026-07-15T20:23:05Z", "AAA", 10.0)])
    write_log(snaps, "2026-12-15", "202305Z", [snap("2026-12-15T20:23:05Z", "AAA", 10.0)])
    write_log(snaps, "2026-12-15", "212305Z", [snap("2026-12-15T21:23:05Z", "AAA", 10.0)])
    write_prices(tiingo, "AAA", tiingo_rows(["2026-07-15", "2026-12-15"], [10.0, 10.0]))
    detail = quality.tiingo_vs_snapshot_close(detail=True, snapshot_dir=snaps, tiingo_dir=tiingo)
    assert detail["run_id"].tolist() == ["2026-07-15T202305Z", "2026-12-15T212305Z"]


def test_snapshot_date_is_the_new_york_date_not_the_utc_date(tmp_path):
    # 01:30 UTC on Nov 5 is 20:30 EST on Nov 4: it belongs to the Nov 4 trading day
    snaps, tiingo = tmp_path / "snaps", tmp_path / "t"
    write_log(snaps, "2026-11-04", "013000Z", [snap("2026-11-05T01:30:00Z", "AAA", 10.0)])
    write_prices(tiingo, "AAA", tiingo_rows(["2026-11-04", "2026-11-05"], [10.0, 99.0]))
    detail = quality.tiingo_vs_snapshot_close(detail=True, snapshot_dir=snaps, tiingo_dir=tiingo)
    assert detail["date_et"].tolist() == ["2026-11-04"] and detail["abs_diff_usd"].iloc[0] == 0


# -------------------------------------------------------------------- snapshot health
def test_snapshot_health_counts_failures_and_stale_chains_only_when_market_open(tmp_path):
    snaps = tmp_path / "snaps"
    # Wed 2026-11-04 19:37 UTC = 14:37 EST: market open. 4 ok (lags 5, 10, 45, 600), 1 failed
    write_log(snaps, "2026-11-04", "193700Z", [
        snap("2026-11-04T19:37:00Z", "AAA", lag=5.0), snap("2026-11-04T19:37:01Z", "BBB", lag=10.0),
        snap("2026-11-04T19:37:02Z", "CCC", lag=45.0), snap("2026-11-04T19:37:03Z", "DDD", lag=600.0),
        snap("2026-11-04T19:37:04Z", "EEE", status="http_404", lag=np.nan)])
    # 21:23 UTC = 16:23 EST: market closed, large lag is normal and must not count as stale share
    write_log(snaps, "2026-11-04", "212300Z", [
        snap("2026-11-04T21:23:00Z", "AAA", lag=23.0), snap("2026-11-04T21:23:01Z", "BBB", lag=400.0)])
    # Saturday 19:37 UTC: weekday check says closed
    write_log(snaps, "2026-11-07", "193700Z", [snap("2026-11-07T19:37:00Z", "AAA", lag=2000.0)])
    out = quality.snapshot_health(snaps)
    assert list(out.columns) == quality.HEALTH_COLUMNS
    assert out["run_id"].tolist() == ["2026-11-04T193700Z", "2026-11-04T212300Z",
                                      "2026-11-07T193700Z"]
    first, second, weekend = (out.iloc[i] for i in range(3))
    assert first["market_open"] and first["n_tickers"] == 5
    assert first["n_ok"] == 4 and first["n_failed"] == 1 and first["failed_tickers"] == "EEE"
    assert first["median_lag_min"] == pytest.approx(27.5)         # median of 5, 10, 45, 600
    assert first["max_lag_min"] == 600.0
    assert first["n_lag_gt_30min"] == 2 and first["share_stale"] == pytest.approx(0.5)
    assert first["date_et"] == "2026-11-04" and first["trigger"] == "schedule"
    assert not second["market_open"] and second["n_lag_gt_30min"] == 1
    assert np.isnan(second["share_stale"])
    assert not weekend["market_open"] and np.isnan(weekend["share_stale"])


def test_snapshot_health_market_hours_follow_dst(tmp_path):
    # 13:45 UTC is 9:45 EDT in July (open) but 8:45 EST in December (not yet open)
    snaps = tmp_path / "snaps"
    write_log(snaps, "2026-07-15", "134500Z", [snap("2026-07-15T13:45:00Z", "AAA", lag=60.0)])
    write_log(snaps, "2026-12-15", "134500Z", [snap("2026-12-15T13:45:00Z", "AAA", lag=60.0)])
    out = quality.snapshot_health(snaps).set_index("run_id")
    assert out.loc["2026-07-15T134500Z", "market_open"]
    assert out.loc["2026-07-15T134500Z", "share_stale"] == 1.0
    assert not out.loc["2026-12-15T134500Z", "market_open"]


def test_snapshot_health_is_empty_without_logs(tmp_path):
    out = quality.snapshot_health(tmp_path / "none")
    assert out.empty and list(out.columns) == quality.HEALTH_COLUMNS


# ---------------------------------------------------------------------- event timing
def make_events():
    cols = ["event_id", "ticker", "release_date_et", "sec_session", "av_session",
            "sec_reaction_day", "av_reaction_day", "timing_conflict"]
    rows = [
        # agree, same session labels
        ["AAPL_1", "AAPL", "2020-02-01", "after_close", "after_close", "2020-02-03", "2020-02-03", 0],
        # conflict: SEC puts the reaction a day after Alpha Vantage
        ["AAPL_2", "AAPL", "2021-03-01", "after_close", "pre_market", "2021-03-02", "2021-03-01", 1],
        # no Alpha Vantage data: not compared
        ["MSFT_1", "MSFT", "2020-04-01", "after_close", None, "2020-04-02", None, 0],
        # same reaction day but different session labels: a mismatch that changes nothing
        ["MSFT_2", "MSFT", "2020-05-05", "intraday", "pre_market", "2020-05-05", "2020-05-05", 0],
        ["NVDA_1", "NVDA", "2022-08-01", "pre_market", None, "2022-08-01", None, 0],
    ]
    return pd.DataFrame(rows, columns=cols)


def test_timing_agreement_overall_by_ticker_year_and_session():
    out = quality.timing_agreement(make_events())
    assert list(out.columns) == quality.TIMING_COLUMNS
    row = lambda level, key: out[(out["level"] == level) & (out["key"] == key)].iloc[0]  # noqa: E731
    overall = row("overall", "all")
    assert (overall["n_events"], overall["n_compared"], overall["n_agree"],
            overall["n_disagree"]) == (5, 3, 2, 1)
    assert overall["agree_rate"] == pytest.approx(2 / 3)
    assert overall["n_session_mismatch"] == 2                  # AAPL_2 and MSFT_2
    assert row("ticker", "AAPL")["agree_rate"] == pytest.approx(0.5)
    assert row("ticker", "MSFT")["n_compared"] == 1 and row("ticker", "MSFT")["agree_rate"] == 1.0
    assert np.isnan(row("ticker", "NVDA")["agree_rate"])        # nothing compared: no 0/0 error
    assert row("year", "2020")["n_events"] == 3 and row("year", "2020")["agree_rate"] == 1.0
    assert row("year", "2021")["agree_rate"] == 0.0
    sessions = out[out["level"] == "sec_session"]["key"].tolist()
    assert sessions == ["pre_market", "intraday", "after_close"]
    assert row("sec_session", "after_close")["n_disagree"] == 1


def test_a_conflict_in_either_direction_is_a_disagreement():
    # SEC one day EARLIER than Alpha Vantage (e.g. AV says post-market, SEC says pre-market)
    ev = pd.DataFrame([["AMD_1", "AMD", "2023-02-01", "pre_market", "after_close",
                        "2023-02-01", "2023-02-02"]],
                      columns=["event_id", "ticker", "release_date_et", "sec_session",
                               "av_session", "sec_reaction_day", "av_reaction_day"])
    overall = quality.timing_agreement(ev).query("level == 'overall'").iloc[0]
    assert (overall["n_compared"], overall["n_agree"], overall["n_disagree"]) == (1, 0, 1)
    assert quality.timing_conflicts(ev).iloc[0]["days_apart"] == -1


def test_timing_agreement_accepts_timestamps_as_well_as_strings():
    ev = make_events()
    for col in ("release_date_et", "sec_reaction_day", "av_reaction_day"):
        ev[col] = pd.to_datetime(ev[col])
    out = quality.timing_agreement(ev)
    assert out[out["level"] == "overall"].iloc[0]["n_agree"] == 2


def test_timing_conflicts_lists_the_flagged_events_with_signed_days_apart():
    out = quality.timing_conflicts(make_events())
    assert out["event_id"].tolist() == ["AAPL_2"]
    assert out.iloc[0]["days_apart"] == 1                       # SEC is a day later than AV
    assert "sec_session" in out.columns and "av_session" in out.columns
    # without the flag column the conflicts are recomputed from the two reaction days
    again = quality.timing_conflicts(make_events().drop(columns="timing_conflict"))
    assert again["event_id"].tolist() == ["AAPL_2"]
    # no conflicts at all gives an empty frame, not an error
    clean = make_events().iloc[[0, 2, 3]]
    assert quality.timing_conflicts(clean).empty


# ------------------------------------------------------------------------ missingness
def test_missingness_overall_and_by_split():
    df = pd.DataFrame({
        "split": ["train", "train", "val", "test", None],
        "x": [1.0, np.nan, 3.0, np.nan, np.nan],
        "name": ["a", "", "  ", None, "e"],                     # blank strings count as missing
        "full": [1, 2, 3, 4, 5],
    })
    out = quality.missingness(df, ["x", "name", "full"])
    assert list(out.columns) == quality.MISSING_COLUMNS
    assert "split" not in out["column"].tolist()
    get = lambda col, split: out[(out["column"] == col) & (out["split"] == split)].iloc[0]  # noqa: E731
    assert (get("x", "all")["n_rows"], get("x", "all")["n_missing"]) == (5, 3)
    assert get("x", "all")["share_missing"] == pytest.approx(0.6)
    assert get("x", "train")["share_missing"] == pytest.approx(0.5)
    assert get("x", "val")["share_missing"] == 0.0
    assert get("x", "test")["share_missing"] == 1.0
    assert get("x", "(none)")["n_rows"] == 1                    # row without a split is kept visible
    assert get("name", "all")["n_missing"] == 3                 # '', '  ', None
    assert get("full", "all")["share_missing"] == 0.0
    # splits keep their order of first appearance (chronological in the model table)
    assert out[out["column"] == "x"]["split"].tolist() == ["all", "train", "val", "test", "(none)"]


def test_missingness_without_split_column_and_default_columns():
    df = pd.DataFrame({"a": [1, np.nan], "b": ["x", "y"]})
    out = quality.missingness(df)
    assert out["split"].unique().tolist() == ["all"]
    assert out["column"].tolist() == ["a", "b"]
    assert out.set_index("column")["share_missing"].to_dict() == {"a": 0.5, "b": 0.0}


def test_missingness_empty_frame_gives_nan_shares():
    out = quality.missingness(pd.DataFrame({"a": pd.Series(dtype=float)}))
    assert out.iloc[0]["n_rows"] == 0 and np.isnan(out.iloc[0]["share_missing"])
