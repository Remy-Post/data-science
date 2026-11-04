"""EDGE_CASES C.15-C.17 and PLAN_DETAILS 2: move, sigma, big_move, beta, abnormal move.

Prices are synthetic and seeded (seed 42); expected values are recomputed with plain NumPy
from the raw price arrays, never with the module under test.
"""
from __future__ import annotations

from datetime import date

import numpy as np
import pandas as pd
import pytest

from src import labels
from src.config import PRICES_DIR, PROCESSED, SEED
from src.labels import LABEL_COLUMNS, MIN_BETA_OBS, label_event, ols_beta, trailing_sd
from src.tradingcal import TradingCalendar

N_SESSIONS = 400                     # enough history for sigma60 and a 250-day beta window
START = date(2025, 1, 2)


def sessions(cal, n=N_SESSIONS, start=START):
    """The first n sessions from `start` on."""
    i = cal.index(cal.session_on_or_after(start))
    return cal.sessions[i:i + n]


def price_frame(days, returns, base=100.0, volume=1_000_000):
    """Tiingo-like frame whose adjusted returns are exactly `returns` (first return unused)."""
    adj = base * np.concatenate([[1.0], np.cumprod(1 + np.asarray(returns[1:], dtype=float))])
    p = pd.DataFrame({"close": adj, "adjClose": adj, "volume": volume},
                     index=pd.DatetimeIndex(pd.to_datetime(days), name="date"))
    p["ret"] = p["adjClose"].pct_change()
    return p


def event_at(cal, rd: date, eid="T_1"):
    """Event row whose reaction day is rd (pre_close = the session before)."""
    return pd.Series({"event_id": eid, "reaction_day": rd.isoformat(),
                      "pre_close_day": cal.prev_session(rd).isoformat()})


@pytest.fixture
def rng():
    return np.random.default_rng(SEED)


@pytest.fixture
def market(cal, rng):
    days = sessions(cal)
    return price_frame(days, rng.normal(0.0005, 0.01, len(days)), base=400.0)


def stock_like(cal, market, beta=1.5, noise=0.0, rng=None):
    """A stock whose returns are beta x the market's (+ optional noise)."""
    r = beta * market["ret"].fillna(0).to_numpy()
    if noise:
        r = r + rng.normal(0, noise, len(r))
    return price_frame(list(market.index.date), r)


# ------------------------------------------------------------------ move (adjusted closes)
def test_move_is_computed_from_adjusted_closes_across_a_split(cal, market, rng):
    """C.15: a 2-for-1 split on the reaction day halves the raw price; the move must ignore it."""
    p = stock_like(cal, market, noise=0.01, rng=rng)
    rd = cal.sessions[cal.index(START) + 300]
    pc = cal.prev_session(rd)
    adj_pre = p.at[pd.Timestamp(pc), "adjClose"]
    p.loc[pd.Timestamp(rd):, "adjClose"] = p.loc[pd.Timestamp(rd):, "adjClose"] \
        * (adj_pre * 1.05) / p.at[pd.Timestamp(rd), "adjClose"]          # +5% on the reaction day
    p["ret"] = p["adjClose"].pct_change()
    p["close"] = p["adjClose"] * 2                                       # raw = pre-split scale ...
    p.loc[pd.Timestamp(rd):, "close"] = p.loc[pd.Timestamp(rd):, "adjClose"]   # ... then halves
    out = label_event(event_at(cal, rd), p, market, cal)
    assert out["label_status"] == "ok"
    assert out["move"] == pytest.approx(0.05)
    assert out["abs_move"] == pytest.approx(0.05)
    raw_move = out["react_close_raw"] / out["pre_close_raw"] - 1
    assert raw_move == pytest.approx(0.525 - 1, abs=0.01)                # raw would say about -47%
    assert out["pre_close"] == pytest.approx(adj_pre) and out["react_close"] == pytest.approx(adj_pre * 1.05)


def test_negative_move_and_abs_move(cal, market):
    p = stock_like(cal, market, beta=1.0)
    rd = cal.sessions[cal.index(START) + 320]
    p.loc[pd.Timestamp(rd):, "adjClose"] *= 0.9 / (p.at[pd.Timestamp(rd), "adjClose"]
                                                   / p.at[pd.Timestamp(cal.prev_session(rd)), "adjClose"])
    out = label_event(event_at(cal, rd), p, market, cal)
    assert out["move"] == pytest.approx(-0.10)
    assert out["abs_move"] == pytest.approx(0.10)


# ------------------------------------------------------------------ sigma20 / sigma60 windows
def expected_sd(adj: np.ndarray, end_idx: int, n: int) -> float:
    """SD (ddof=1) of the n returns whose last return is on row end_idx."""
    r = adj[end_idx - n + 1:end_idx + 1] / adj[end_idx - n:end_idx] - 1
    return float(np.std(r, ddof=1))


def test_sigma_windows_end_at_pre_close_inclusive_with_ddof_1(cal, market, rng):
    p = stock_like(cal, market, beta=1.0, noise=0.015, rng=rng)
    rd = cal.sessions[cal.index(START) + 330]
    out = label_event(event_at(cal, rd), p, market, cal)
    adj = p["adjClose"].to_numpy()
    k = p.index.get_loc(pd.Timestamp(cal.prev_session(rd)))             # row of pre_close
    assert out["sigma20"] == pytest.approx(expected_sd(adj, k, 20), rel=1e-12)
    assert out["sigma60"] == pytest.approx(expected_sd(adj, k, 60), rel=1e-12)
    # not the population SD
    r20 = adj[k - 19:k + 1] / adj[k - 20:k] - 1
    assert out["sigma20"] == pytest.approx(np.std(r20, ddof=0) * np.sqrt(20 / 19), rel=1e-12)
    assert out["sigma20"] != pytest.approx(np.std(r20, ddof=0), rel=1e-6)
    # off-by-one windows would give different numbers (window ending a day late or a day early)
    assert out["sigma20"] != pytest.approx(expected_sd(adj, k + 1, 20), rel=1e-6)
    assert out["sigma20"] != pytest.approx(expected_sd(adj, k - 1, 20), rel=1e-6)
    assert out["sigma60"] != pytest.approx(expected_sd(adj, k + 1, 60), rel=1e-6)


def test_sigma_ignores_the_reaction_day_return(cal, market, rng):
    """D.20: changing the reaction-day price must not change sigma (no look-ahead)."""
    p = stock_like(cal, market, beta=1.0, noise=0.015, rng=rng)
    rd = cal.sessions[cal.index(START) + 330]
    before = label_event(event_at(cal, rd), p, market, cal)
    p.loc[pd.Timestamp(rd):, "adjClose"] *= 1.5
    p["ret"] = p["adjClose"].pct_change()
    after = label_event(event_at(cal, rd), p, market, cal)
    assert after["sigma20"] == before["sigma20"] and after["sigma60"] == before["sigma60"]
    assert after["move"] != before["move"]


def test_sigma_needs_n_plus_one_consecutive_prices(cal, market, rng):
    """21 prices give 20 returns (valid); 20 prices do not (NaN, but the event is still labelled)."""
    p = stock_like(cal, market, beta=1.0, noise=0.01, rng=rng)
    for n_rows, valid in ((21, True), (20, False)):
        rd = cal.next_session(p.index[n_rows - 1].date())               # pre_close = row n_rows-1
        q = p.iloc[:n_rows + 5]
        out = label_event(event_at(cal, rd), q, market, cal)
        assert out["label_status"] == "ok"
        assert np.isfinite(out["sigma20"]) == valid
        assert np.isnan(out["sigma60"])
        if not valid:
            assert np.isnan(out["big_move"])


def test_sigma_is_nan_when_the_price_file_has_a_gap_in_the_window(cal, market, rng):
    """A missing day stretches 20 rows over 21 sessions; that must not pass for 20 sessions."""
    p = stock_like(cal, market, beta=1.0, noise=0.01, rng=rng)
    rd = cal.sessions[cal.index(START) + 330]
    pc = cal.prev_session(rd)
    gap_day = pd.Timestamp(cal.offset(pc, -7))
    gappy = p.drop(gap_day)
    gappy["ret"] = gappy["adjClose"].pct_change()
    out = label_event(event_at(cal, rd), gappy, market, cal)
    assert out["label_status"] == "ok"
    assert np.isnan(out["sigma20"]) and np.isnan(out["sigma60"])
    assert np.isnan(out["big_move"])
    # the same gap outside the 20-day window leaves sigma20 intact
    far = p.drop(pd.Timestamp(cal.offset(pc, -30)))
    far["ret"] = far["adjClose"].pct_change()
    out = label_event(event_at(cal, rd), far, market, cal)
    assert np.isfinite(out["sigma20"]) and np.isnan(out["sigma60"])


def test_trailing_sd_helper_matches_numpy(cal, market, rng):
    p = stock_like(cal, market, beta=1.0, noise=0.01, rng=rng)
    pc = pd.Timestamp(cal.sessions[cal.index(START) + 100])
    k = p.index.get_loc(pc)
    assert trailing_sd(p, pc, 20, cal) == pytest.approx(expected_sd(p["adjClose"].to_numpy(), k, 20))
    assert np.isnan(trailing_sd(p, pd.Timestamp(date(2026, 8, 29)), 20, cal))   # not a session


# ------------------------------------------------------------------ big_move
@pytest.mark.parametrize("factor, expected", [(2.0001, 1), (1.9999, 0), (3.0, 1), (0.0, 0)])
def test_big_move_is_strictly_more_than_two_sigma(cal, market, rng, factor, expected):
    p = stock_like(cal, market, beta=1.0, noise=0.015, rng=rng)
    rd = cal.sessions[cal.index(START) + 330]
    pc = pd.Timestamp(cal.prev_session(rd))
    sigma = label_event(event_at(cal, rd), p, market, cal)["sigma20"]
    scale = p.at[pc, "adjClose"] * (1 - factor * sigma) / p.at[pd.Timestamp(rd), "adjClose"]
    p.loc[pd.Timestamp(rd):, "adjClose"] *= scale                       # a down move of factor x sigma
    p["ret"] = p["adjClose"].pct_change()
    out = label_event(event_at(cal, rd), p, market, cal)
    assert out["abs_move"] == pytest.approx(factor * sigma)
    assert out["big_move"] == expected


# ------------------------------------------------------------------ beta250 and abnormal move
def test_beta_window_ends_two_sessions_before_reaction_day(cal, market):
    """250 sessions ending rd-2: later days (pre_close, reaction) and earlier ones are excluded."""
    rd = cal.sessions[cal.index(START) + 330]
    i = market.index.get_loc(pd.Timestamp(rd))
    r = 1.5 * market["ret"].fillna(0).to_numpy()
    r[:i - 2 - 249] *= 2.0 / 1.5                       # before the window: a different beta (2.0)
    r[i - 1] = 0.30                                    # pre_close day, outside the window
    r[i] = 0.08                                        # reaction day, outside the window
    p = price_frame(list(market.index.date), r)
    out = label_event(event_at(cal, rd), p, market, cal)
    assert out["beta_n"] == 250
    assert out["beta250"] == pytest.approx(1.5, abs=1e-9)
    # an off-by-one window (ending rd-1 or rd) would pick up the outliers and move the estimate
    window_end_1 = slice(i - 1 - 249, i)
    y, x = p["ret"].to_numpy()[window_end_1], market["ret"].to_numpy()[window_end_1]
    assert np.cov(x, y, ddof=1)[0, 1] / np.var(x, ddof=1) != pytest.approx(1.5, abs=1e-3)


def test_abnormal_move_subtracts_beta_times_qqq_move(cal, market):
    rd = cal.sessions[cal.index(START) + 330]
    i = market.index.get_loc(pd.Timestamp(rd))
    r = 1.5 * market["ret"].fillna(0).to_numpy()
    r[i] = 0.08
    m = market.copy()
    m_adj = m["adjClose"].to_numpy().copy()
    m_adj[i:] *= 1.02 / (m_adj[i] / m_adj[i - 1])      # QQQ +2% on the reaction day
    m["adjClose"] = m_adj
    m["ret"] = m["adjClose"].pct_change()
    r_beta = 1.5 * m["ret"].fillna(0).to_numpy()
    r_beta[i] = 0.08
    p = price_frame(list(m.index.date), r_beta)
    out = label_event(event_at(cal, rd), p, m, cal)
    assert out["beta250"] == pytest.approx(1.5, abs=1e-9)
    assert out["qqq_move"] == pytest.approx(0.02)
    assert out["move"] == pytest.approx(0.08)
    assert out["abnormal_move"] == pytest.approx(0.08 - 1.5 * 0.02)
    assert out["abs_abnormal_move"] == pytest.approx(0.05)


@pytest.mark.parametrize("history_rows, n_expected, valid", [
    (MIN_BETA_OBS + 1, MIN_BETA_OBS, True),           # 121 prices -> 120 returns
    (MIN_BETA_OBS, MIN_BETA_OBS - 1, False),          # 120 prices -> 119 returns
    (60, 59, False),
])
def test_beta_needs_at_least_120_observations(cal, market, history_rows, n_expected, valid):
    p = stock_like(cal, market, beta=1.2)
    rd = cal.sessions[cal.index(START) + 330]
    beta_end = pd.Timestamp(cal.offset(rd, -2))
    start = len(p.loc[:beta_end]) - history_rows           # keep exactly `history_rows` rows up to beta_end
    q = p.iloc[start:p.index.get_loc(pd.Timestamp(rd)) + 1].copy()
    q["ret"] = q["adjClose"].pct_change()
    out = label_event(event_at(cal, rd), q, market, cal)
    assert out["beta_n"] == n_expected
    assert np.isfinite(out["beta250"]) == valid
    assert np.isfinite(out["abnormal_move"]) == valid
    assert out["label_status"] == "ok"


def test_ols_beta_matches_numpy_and_aligns_on_dates():
    idx = pd.bdate_range("2025-01-01", periods=200)
    rng = np.random.default_rng(SEED)
    x = pd.Series(rng.normal(0, 0.01, 200), index=idx)
    y = 0.7 * x + rng.normal(0, 0.005, 200)
    beta, n = ols_beta(y, x)
    assert n == 200
    assert beta == pytest.approx(np.polyfit(x, y, 1)[0], rel=1e-10)
    beta_shifted, n2 = ols_beta(y.iloc[10:], x.iloc[:150])           # overlap = 140 dates only
    assert n2 == 140
    y_nan = y.copy()
    y_nan.iloc[:60] = np.nan                                         # 140 usable pairs left
    assert ols_beta(y_nan, x)[1] == 140
    assert np.isnan(ols_beta(y.iloc[:119], x)[0])                    # below 120 -> NaN, n still reported
    assert ols_beta(y.iloc[:119], x)[1] == 119


# ------------------------------------------------------------------ statuses
def test_pending_when_reaction_day_is_after_the_last_market_price(cal, market):
    p = stock_like(cal, market)
    rd = cal.next_session(market.index[-1].date())
    out = label_event(event_at(cal, rd), p, market, cal)
    assert out == {"event_id": "T_1", "label_status": "pending"}


def test_dropped_not_pending_when_only_the_stock_file_is_stale(cal, market):
    """Market prices exist for the reaction day but the company file ends earlier: a data gap."""
    p = stock_like(cal, market).iloc[:370]      # last price: the pre-close day
    rd = cal.sessions[cal.index(START) + 370]
    assert pd.Timestamp(rd) <= market.index[-1] and pd.Timestamp(rd) > p.index[-1]
    out = label_event(event_at(cal, rd), p, market, cal)
    assert out["label_status"] == "dropped: missing reaction-day price"


def test_dropped_when_pre_close_price_is_missing(cal, market):
    p = stock_like(cal, market)
    rd = cal.sessions[cal.index(START) + 330]
    q = p.drop(pd.Timestamp(cal.prev_session(rd)))
    out = label_event(event_at(cal, rd), q, market, cal)
    assert out["label_status"] == "dropped: missing pre-close price"


def test_dropped_when_reaction_day_price_is_missing_or_not_a_number(cal, market):
    p = stock_like(cal, market)
    rd = cal.sessions[cal.index(START) + 330]
    assert label_event(event_at(cal, rd), p.drop(pd.Timestamp(rd)), market, cal)["label_status"] \
        == "dropped: missing reaction-day price"
    q = p.copy()
    q.loc[pd.Timestamp(rd), "adjClose"] = np.nan                      # C.16: a data gap, not a 0 move
    assert label_event(event_at(cal, rd), q, market, cal)["label_status"] \
        == "dropped: missing reaction-day price"
    q = p.copy()
    q.loc[pd.Timestamp(cal.prev_session(rd)), "adjClose"] = np.nan
    assert label_event(event_at(cal, rd), q, market, cal)["label_status"] \
        == "dropped: missing pre-close price"


def test_event_before_the_price_history_is_dropped(cal, market):
    p = stock_like(cal, market).iloc[100:]
    rd = cal.sessions[cal.index(START) + 50]
    assert label_event(event_at(cal, rd), p, market, cal)["label_status"] \
        == "dropped: missing pre-close price"


def test_zero_volume_reaction_day_is_flagged_not_dropped(cal, market):
    p = stock_like(cal, market)
    rd = cal.sessions[cal.index(START) + 330]
    p.loc[pd.Timestamp(rd), "volume"] = 0
    out = label_event(event_at(cal, rd), p, market, cal)
    assert out["label_status"] == "ok" and out["zero_volume"] == 1 and out["react_volume"] == 0
    p.loc[pd.Timestamp(rd), "volume"] = 5
    assert label_event(event_at(cal, rd), p, market, cal)["zero_volume"] == 0


def test_market_move_missing_gives_nan_abnormal(cal, market):
    p = stock_like(cal, market)
    rd = cal.sessions[cal.index(START) + 330]
    m = market.drop(pd.Timestamp(cal.prev_session(rd)))
    out = label_event(event_at(cal, rd), p, m, cal)
    assert out["label_status"] == "ok" and np.isnan(out["qqq_move"]) and np.isnan(out["abnormal_move"])


# ------------------------------------------------------------------ build_labels / files
def write_prices(directory, ticker, p):
    out = p.reset_index()
    out["date"] = out["date"].dt.strftime("%Y-%m-%d")
    out = out.drop(columns=["ret"])
    out.to_csv(directory / f"{ticker}.csv.gz", index=False)


def test_build_labels_end_to_end(cal, market, rng, tmp_path, monkeypatch):
    monkeypatch.setattr(labels, "PRICES_DIR", tmp_path)
    write_prices(tmp_path, "QQQ", market)
    stock = stock_like(cal, market, beta=1.3, noise=0.01, rng=rng)
    write_prices(tmp_path, "AAA", stock)
    i = cal.index(START)
    events = pd.DataFrame({
        "event_id": ["AAA_1", "AAA_2", "BBB_1", "AAA_3"],
        "ticker": ["AAA", "AAA", "BBB", "AAA"],
        "pre_close_day": [cal.sessions[i + 329].isoformat(), cal.sessions[i + 349].isoformat(),
                          cal.sessions[i + 329].isoformat(),
                          market.index[-1].date().isoformat()],
        "reaction_day": [cal.sessions[i + 330].isoformat(), cal.sessions[i + 350].isoformat(),
                         cal.sessions[i + 330].isoformat(),
                         cal.next_session(market.index[-1].date()).isoformat()],
    })
    lab = labels.build_labels(events, cal)
    assert list(lab.columns) == LABEL_COLUMNS
    assert lab.set_index("event_id")["label_status"].to_dict() == {
        "AAA_1": "ok", "AAA_2": "ok", "BBB_1": "dropped: no price file", "AAA_3": "pending"}
    row = lab.set_index("event_id").loc["AAA_1"]
    d1, d0 = cal.sessions[i + 330], cal.sessions[i + 329]
    expected = stock.at[pd.Timestamp(d1), "adjClose"] / stock.at[pd.Timestamp(d0), "adjClose"] - 1
    assert row["move"] == pytest.approx(expected)


def test_load_prices_sorts_dedupes_and_adds_returns(tmp_path, monkeypatch):
    monkeypatch.setattr(labels, "PRICES_DIR", tmp_path)
    pd.DataFrame({"date": ["2026-01-06", "2026-01-05", "2026-01-06"],
                  "close": [10.0, 9.0, 11.0], "adjClose": [10.0, 9.0, 11.0], "volume": [1, 1, 1]}
                 ).to_csv(tmp_path / "ZZZ.csv.gz", index=False)
    p = labels.load_prices("ZZZ")
    assert list(p.index) == [pd.Timestamp("2026-01-05"), pd.Timestamp("2026-01-06")]
    assert p.at[pd.Timestamp("2026-01-06"), "adjClose"] == 11.0           # the later duplicate wins
    assert p["ret"].iloc[1] == pytest.approx(11 / 9 - 1)
    assert labels.load_prices("NOPE") is None


# ------------------------------------------------------------------ the committed labels.csv
def test_existing_labels_match_independent_recomputation():
    """Spot-check built labels against the raw price files with separate code."""
    events_path, labels_path = PROCESSED / "events.csv", PROCESSED / "labels.csv"
    if not (events_path.exists() and labels_path.exists()):
        pytest.skip("events/labels not built")
    m = pd.read_csv(events_path, usecols=["event_id", "ticker", "pre_close_day", "reaction_day"]) \
        .merge(pd.read_csv(labels_path), on="event_id")
    ok = m[m["label_status"] == "ok"]
    if ok.empty:
        pytest.skip("no labelled events")
    checked = 0
    for ticker, grp in ok.groupby("ticker"):
        path = PRICES_DIR / f"{ticker}.csv.gz"
        if not path.exists():
            continue
        px = pd.read_csv(path).set_index("date")
        adj = px["adjClose"]
        for _, r in grp.sample(min(len(grp), 5), random_state=SEED).iterrows():
            k = px.index.get_loc(r["pre_close_day"])
            move = adj.iloc[k + 1] / adj.iloc[k] - 1
            assert px.index[k + 1] == r["reaction_day"]
            assert r["move"] == pytest.approx(move, rel=1e-9)
            assert r["abs_move"] == pytest.approx(abs(move), rel=1e-9)
            if k >= 20 and np.isfinite(r["sigma20"]):
                rets = (adj.iloc[k - 19:k + 1].to_numpy() / adj.iloc[k - 20:k].to_numpy()) - 1
                assert r["sigma20"] == pytest.approx(np.std(rets, ddof=1), rel=1e-9)
                assert r["big_move"] == int(abs(move) > 2 * np.std(rets, ddof=1))
            assert r["pre_close_raw"] == pytest.approx(px["close"].iloc[k])
            checked += 1
    assert checked > 0


# ================================================================== suspect price bars (C.16)
def realistic(p, spread=0.01):
    """Add the columns a Tiingo file has: an intraday range around the close and splitFactor = 1."""
    q = p.copy()
    q["open"], q["high"] = q["close"] * (1 - spread / 2), q["close"] * (1 + spread)
    q["low"], q["splitFactor"] = q["close"] * (1 - spread), 1.0
    return q


def make_flat(p, day):
    """Turn one bar into a placeholder: open = high = low = close (the previous close), volume kept."""
    price = p.at[pd.Timestamp(day), "close"]
    p.loc[pd.Timestamp(day), ["open", "high", "low", "close"]] = price


def cboe_like(p, factor=1.0):
    """A Cboe frame whose close is Tiingo's close times `factor` (1.0: the two sources agree)."""
    return pd.DataFrame({"close": p["close"] * factor}, index=p.index)


def status(cal, p, market, rd, check=None):
    return label_event(event_at(cal, rd), p, market, cal, check)["label_status"]


def test_flat_reaction_day_bar_drops_the_event(cal, market):
    """The ADSK 2014-08-15 pattern: a placeholder carrying the previous close, with real volume."""
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    assert status(cal, p, market, rd) == "ok"
    make_flat(p, rd)
    assert status(cal, p, market, rd) == "dropped: suspect price bar (reaction-day flat bar)"


def test_flat_pre_close_bar_drops_the_event(cal, market):
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    make_flat(p, cal.prev_session(rd))
    assert status(cal, p, market, rd) == "dropped: suspect price bar (pre-close flat bar)"


def test_flat_bar_elsewhere_in_the_history_does_not_matter(cal, market):
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    make_flat(p, cal.offset(rd, -5))
    assert status(cal, p, market, rd) == "ok"


def test_a_bar_with_no_trades_is_flagged_by_volume_not_called_a_placeholder(cal, market):
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    make_flat(p, rd)
    p.loc[pd.Timestamp(rd), "volume"] = 0
    out = label_event(event_at(cal, rd), p, market, cal)
    assert out["label_status"] == "ok" and out["zero_volume"] == 1


def test_a_bar_that_is_only_partly_flat_is_a_real_bar(cal, market):
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    day = pd.Timestamp(rd)
    p.loc[day, ["open", "high", "low"]] = p.at[day, "close"]
    p.loc[day, "close"] = p.at[day, "close"] + 0.01                      # one cent off: it traded
    assert status(cal, p, market, rd) == "ok"


def test_frames_without_an_intraday_range_are_not_flat_checked(cal, market):
    """Only the columns present are used: a file lacking open/high/low cannot be tested for flatness."""
    p = stock_like(cal, market)
    assert {"open", "high", "low"}.isdisjoint(p.columns)
    assert status(cal, p, market, cal.sessions[cal.index(START) + 330]) == "ok"


def test_missing_price_takes_precedence_over_a_suspect_bar(cal, market):
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    make_flat(p, cal.prev_session(rd))
    assert status(cal, p.drop(pd.Timestamp(rd)), market, rd) == "dropped: missing reaction-day price"
    assert status(cal, p.drop(pd.Timestamp(cal.prev_session(rd))), market, rd) == "dropped: missing pre-close price"


# ---- the Cboe cross-check
def test_cboe_check_aligns_splits_before_comparing():
    """Tiingo's raw close before a 2-for-1 split is twice Cboe's (which restates history); after it they match."""
    idx = pd.DatetimeIndex(pd.to_datetime(["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08"]), name="date")
    tiingo = pd.DataFrame({"close": [200.0, 202.0, 101.0, 102.0], "splitFactor": [1.0, 1.0, 2.0, 1.0]}, index=idx)
    cboe = pd.DataFrame({"close": [100.0, 101.0, 101.0, 102.0]}, index=idx)
    check = labels.cboe_check(tiingo, cboe)
    assert list(check["ratio"]) == pytest.approx([1.0, 1.0, 1.0, 1.0])            # raw / cboe would give [2, 2, 1, 1]
    assert list(check["tol"]) == pytest.approx([0.02 + 0.01 / c for c in cboe["close"]])


def test_cboe_check_without_cboe_data_or_with_unusable_closes():
    idx = pd.bdate_range("2026-01-05", periods=3, name="date")
    tiingo = pd.DataFrame({"close": [10.0, 0.0, 10.0], "splitFactor": 1.0}, index=idx)
    assert labels.cboe_check(tiingo, None) is None
    cboe = pd.DataFrame({"close": [10.0, 10.0, np.nan]}, index=idx)
    assert list(labels.cboe_check(tiingo, cboe).index) == [idx[0]]               # zero close and NaN close are not compared


def test_isolated_gap_to_cboe_drops_the_event(cal, market):
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    cboe = cboe_like(p)
    check = labels.cboe_check(p, cboe)
    assert status(cal, p, market, rd, check) == "ok"
    cboe.loc[pd.Timestamp(rd), "close"] *= 1.07                                  # Cboe's real close is 7% higher
    assert status(cal, p, market, rd, labels.cboe_check(p, cboe)) == "dropped: suspect price bar (reaction-day Cboe mismatch)"
    cboe = cboe_like(p)
    cboe.loc[pd.Timestamp(cal.prev_session(rd)), "close"] *= 0.93
    assert status(cal, p, market, rd, labels.cboe_check(p, cboe)) == "dropped: suspect price bar (pre-close Cboe mismatch)"


def test_two_percent_boundary_and_a_deviation_just_inside_it(cal, market):
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    results = {}
    for bump in (1.015, 1.03):
        cboe = cboe_like(p)
        cboe.loc[pd.Timestamp(rd), "close"] *= bump
        results[bump] = status(cal, p, market, rd, labels.cboe_check(p, cboe))
    assert results[1.015] == "ok" and results[1.03].startswith("dropped: suspect price bar")


def test_a_constant_vendor_offset_is_not_a_bad_bar(cal, market):
    """COST sits ~5% off Cboe for years (dividend-adjusted vintage); INTU 2006 is off by exactly 2x: not Tiingo's fault."""
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    for factor in (0.95, 1.05, 0.5, 2.0):
        assert status(cal, p, market, rd, labels.cboe_check(p, cboe_like(p, factor))) == "ok", factor


def test_the_offset_is_measured_from_the_neighbouring_bars_not_assumed_to_be_one(cal, market):
    """With a steady 5% offset, a further 7% gap on one bar still stands out."""
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    cboe = cboe_like(p, 0.95)
    cboe.loc[pd.Timestamp(rd), "close"] *= 1.07
    assert status(cal, p, market, rd, labels.cboe_check(p, cboe)).endswith("Cboe mismatch)")


def test_cboe_cent_rounding_on_sub_dollar_prices_is_tolerated(cal, market):
    """NVDA's split-adjusted 2005-2010 prices are ~$0.30: one cent is already 3%, which is rounding, not a bad bar."""
    p = realistic(stock_like(cal, market).assign(close=0.35, adjClose=0.35))
    p["ret"] = p["adjClose"].pct_change()
    rd = cal.sessions[cal.index(START) + 330]
    cboe = cboe_like(p)
    cboe.loc[pd.Timestamp(rd), "close"] = 0.34
    assert status(cal, p, market, rd, labels.cboe_check(p, cboe)) == "ok"
    cboe.loc[pd.Timestamp(rd), "close"] = 0.28                                    # 20% is not rounding
    assert status(cal, p, market, rd, labels.cboe_check(p, cboe)).endswith("Cboe mismatch)")


def test_no_cboe_close_for_the_day_means_no_cboe_test(cal, market):
    p = realistic(stock_like(cal, market))
    rd = cal.sessions[cal.index(START) + 330]
    cboe = cboe_like(p).drop(pd.Timestamp(rd))
    assert status(cal, p, market, rd, labels.cboe_check(p, cboe)) == "ok"


def test_with_too_few_neighbours_the_plain_level_difference_is_used(cal, market):
    p = realistic(stock_like(cal, market)).iloc[:3]                               # three bars: two neighbours at most
    rd = p.index[2].date()
    check = labels.cboe_check(p, cboe_like(p, 1.10))                              # a 10% offset cannot be told from a bad bar
    assert label_event(event_at(cal, rd), p, market, cal, check)["label_status"].startswith("dropped: suspect")


def test_the_reaction_day_must_not_be_judged_by_bars_after_it_only(cal, market):
    """Neighbours are taken on both sides, but a bad bar must still be found at the very end of the file."""
    p = realistic(stock_like(cal, market))
    rd = p.index[-1].date()
    cboe = cboe_like(p)
    cboe.loc[p.index[-1], "close"] *= 1.08
    assert status(cal, p, market, rd, labels.cboe_check(p, cboe)).endswith("Cboe mismatch)")


# ---- build_labels reads the Cboe folder
def test_build_labels_applies_the_cboe_check_per_ticker(cal, market, rng, tmp_path, monkeypatch):
    tiingo, cboe_dir = tmp_path / "tiingo", tmp_path / "cboe"
    tiingo.mkdir(), cboe_dir.mkdir()
    monkeypatch.setattr(labels, "PRICES_DIR", tiingo)
    monkeypatch.setattr(labels, "CBOE_DIR", cboe_dir)
    write_prices(tiingo, "QQQ", market)
    i = cal.index(START)
    rd_bad, rd_ok = cal.sessions[i + 330], cal.sessions[i + 350]
    for ticker in ("AAA", "BBB", "NOC"):
        stock = realistic(stock_like(cal, market, beta=1.2, noise=0.01, rng=np.random.default_rng(SEED)))
        if ticker == "BBB":
            make_flat(stock, rd_bad)
        write_prices(tiingo, ticker, stock)
        if ticker != "NOC":                                                        # NOC has no Cboe file at all
            cboe = cboe_like(stock)
            if ticker == "AAA":
                cboe.loc[pd.Timestamp(rd_bad), "close"] *= 1.10
            out = cboe.reset_index()
            out["date"] = out["date"].dt.strftime("%Y-%m-%d")
            out.to_csv(cboe_dir / f"{ticker}.csv.gz", index=False)
    events = pd.DataFrame({
        "event_id": ["AAA_1", "AAA_2", "BBB_1", "NOC_1"], "ticker": ["AAA", "AAA", "BBB", "NOC"],
        "pre_close_day": [cal.prev_session(rd_bad).isoformat(), cal.prev_session(rd_ok).isoformat(),
                          cal.prev_session(rd_bad).isoformat(), cal.prev_session(rd_bad).isoformat()],
        "reaction_day": [rd_bad.isoformat(), rd_ok.isoformat(), rd_bad.isoformat(), rd_bad.isoformat()]})
    got = labels.build_labels(events, cal).set_index("event_id")["label_status"].to_dict()
    assert got == {"AAA_1": "dropped: suspect price bar (reaction-day Cboe mismatch)", "AAA_2": "ok",
                   "BBB_1": "dropped: suspect price bar (reaction-day flat bar)", "NOC_1": "ok"}


# ---- the known real case
def test_adsk_2014_08_15_placeholder_bar_is_dropped_on_the_real_files():
    """Tiingo posted the previous close (56.28, 14.3 M shares) for 2014-08-15; Cboe's real close was 52.66."""
    tiingo_path, cboe_path = PRICES_DIR / "ADSK.csv.gz", labels.CBOE_DIR / "ADSK.csv.gz"
    if not (tiingo_path.exists() and cboe_path.exists()):
        pytest.skip("ADSK prices not downloaded")
    p = labels.load_prices("ADSK")
    cboe = pd.read_csv(cboe_path, parse_dates=["date"]).set_index("date")
    check = labels.cboe_check(p, cboe)
    assert labels.bar_problem(p, check, pd.Timestamp("2014-08-15")) == "flat bar"
    assert labels.bar_problem(p, check, pd.Timestamp("2014-08-14")) is None       # the pre-close bar is a normal one
    assert labels.bar_problem(p, check, pd.Timestamp("2014-08-18")) is None
    mkt = labels.load_prices("QQQ")
    ev = pd.Series({"event_id": "ADSK_20140814", "pre_close_day": "2014-08-14", "reaction_day": "2014-08-15"})
    cal = TradingCalendar.from_prices()
    assert label_event(ev, p, mkt, cal, check)["label_status"] == "dropped: suspect price bar (reaction-day flat bar)"
