"""EDGE_CASES F.30-F.34: implied move arithmetic, and evaluation_implied_move's snapshot choice.

The synthetic chains are built so that the parity forward equals the spot at every strike
(call mid = max(S-K, 0) + 3, put mid = max(K-S, 0) + 3), which makes every expected value
a number you can check by hand.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import numpy as np
import pandas as pd
import pytest

from collectors.options_snapshot import CHAIN_FIELDS, LOG_FIELDS
from collectors.common import write_csv
from src import live
from src.config import ET
from src.live import evaluation_implied_move, implied_move, list_snapshots, two_sided_mid

TIME_VALUE = 3.0


def make_chain(ticker="NVDA", spot=100.0, expiries=("2026-11-18",), strikes=(90, 95, 100, 105, 110),
               root=None, half_spread=0.05, time_value=TIME_VALUE):
    """One snapshot's rows for one ticker; forward == spot at every strike."""
    root = root or ticker
    rows = []
    for expiry in expiries:
        for k in strikes:
            for cp in ("C", "P"):
                intrinsic = max(spot - k, 0) if cp == "C" else max(k - spot, 0)
                mid = intrinsic + time_value
                rows.append({"ticker": ticker, "option": f"{root}{expiry[2:4]}{expiry[5:7]}{expiry[8:]}"
                             f"{cp}{int(k * 1000):08d}", "root": root, "expiry": expiry, "cp": cp,
                             "strike": float(k), "bid": mid - half_spread, "ask": mid + half_spread})
    return pd.DataFrame(rows)


def set_quote(chain, expiry, strike, cp, **fields):
    """Overwrite bid/ask of one contract in place."""
    mask = (chain["expiry"] == expiry) & (chain["strike"] == strike) & (chain["cp"] == cp)
    assert mask.sum() == 1
    for k, v in fields.items():
        chain.loc[mask, k] = v


RD = date(2026, 11, 18)       # reaction day used by the arithmetic tests


# ------------------------------------------------------------------ the arithmetic
def test_atm_straddle_over_forward():
    """Spot 101: the closest strike is 100; call mid 4, put mid 3, forward 100 + 4 - 3 = 101."""
    out = implied_move(make_chain(spot=101.0), RD, 101.0)
    assert out["strike"] == 100.0 and out["strike_rank"] == 0
    assert out["call_mid"] == pytest.approx(4.0) and out["put_mid"] == pytest.approx(3.0)
    assert out["forward"] == pytest.approx(101.0)
    assert out["implied_move"] == pytest.approx(7.0 / 101.0)
    assert out["note"] == ""


def test_denominator_is_the_parity_forward_not_a_stale_spot():
    """F.34: a spot that moved (after-hours print) must not change the denominator."""
    chain = make_chain(spot=101.0)
    out = implied_move(chain, RD, spot=101.0)
    stale = implied_move(chain, RD, spot=100.4)       # still picks strike 100; spot differs
    assert stale["strike"] == 100.0
    assert stale["implied_move"] == pytest.approx(out["implied_move"])
    assert stale["forward"] == pytest.approx(101.0)


def test_forward_includes_carry_when_put_call_prices_say_so():
    """Forward = K + C - P: bump the call by 0.40 and the forward rises by 0.40."""
    chain = make_chain(spot=100.0)
    set_quote(chain, "2026-11-18", 100.0, "C", bid=3.35, ask=3.45)
    out = implied_move(chain, RD, 100.0)
    assert out["forward"] == pytest.approx(100.4)
    assert out["implied_move"] == pytest.approx((3.4 + 3.0) / 100.4)


# ------------------------------------------------------------------ expiry (F.30)
def test_first_expiry_on_or_after_reaction_day_same_day_weekly_allowed():
    chain = make_chain(spot=100.0, expiries=("2026-11-17", "2026-11-18", "2026-11-20"), time_value=2.0)
    set_quote(chain, "2026-11-18", 100.0, "C", bid=3.95, ask=4.05)
    set_quote(chain, "2026-11-18", 100.0, "P", bid=3.95, ask=4.05)
    set_quote(chain, "2026-11-20", 100.0, "C", bid=5.95, ask=6.05)
    set_quote(chain, "2026-11-20", 100.0, "P", bid=5.95, ask=6.05)
    out = implied_move(chain, RD, 100.0)
    assert out["expiry"] == date(2026, 11, 18)           # expires at the close of the reaction day itself
    assert out["implied_move"] == pytest.approx(0.08)


def test_expiries_before_the_reaction_day_are_ignored():
    chain = make_chain(spot=100.0, expiries=("2026-11-16", "2026-11-17", "2026-11-20"))
    out = implied_move(chain, RD, 100.0)
    assert out["expiry"] == date(2026, 11, 20)


def test_no_expiry_on_or_after_reaction_day():
    out = implied_move(make_chain(expiries=("2026-11-16",)), RD, 100.0)
    assert "implied_move" not in out and "no expiry" in out["note"]


def test_reaction_day_accepts_strings_and_timestamps():
    chain = make_chain(spot=100.0)
    a = implied_move(chain, "2026-11-18", 100.0)["implied_move"]
    b = implied_move(chain, pd.Timestamp("2026-11-18"), 100.0)["implied_move"]
    assert a == b


# ------------------------------------------------------------------ ATM choice (F.31)
def test_falls_through_to_next_strike_when_call_has_no_bid():
    chain = make_chain(spot=101.0)
    set_quote(chain, "2026-11-18", 100.0, "C", bid=0.0, ask=4.1)
    out = implied_move(chain, RD, 101.0)
    assert out["strike"] == 105.0 and out["strike_rank"] == 1
    assert out["implied_move"] == pytest.approx(10.0 / 101.0)
    assert "used #2" in out["note"]


def test_falls_through_when_put_has_no_bid():
    chain = make_chain(spot=101.0)
    set_quote(chain, "2026-11-18", 100.0, "P", bid=0.0, ask=3.1)
    assert implied_move(chain, RD, 101.0)["strike"] == 105.0


@pytest.mark.parametrize("bid, ask, passes", [
    (3.0, 4.0, True),        # spread 1.0 on mid 3.5 = 28.6%
    (2.0, 4.0, False),       # spread 2.0 on mid 3.0 = 66.7%
    (3.0, 5.0, True),        # spread 2.0 on mid 4.0 = exactly 50%: allowed
    (3.0, 5.01, False),      # a hair over 50%
    (0.01, 0.03, False),     # penny-wide market: 100% of mid
])
def test_spread_must_be_at_most_half_of_mid(bid, ask, passes):
    chain = make_chain(spot=100.0)
    set_quote(chain, "2026-11-18", 100.0, "C", bid=bid, ask=ask)
    out = implied_move(chain, RD, 100.0)
    assert (out["strike"] == 100.0) == passes


def test_nan_and_crossed_quotes_are_rejected():
    """NaN fails every comparison, so a naive `bid <= 0` test would let it through."""
    for bad in ({"bid": np.nan, "ask": np.nan}, {"bid": np.nan, "ask": 3.1}, {"bid": 3.2, "ask": 3.0}):
        chain = make_chain(spot=100.0)
        set_quote(chain, "2026-11-18", 100.0, "C", **bad)
        out = implied_move(chain, RD, 100.0)
        assert out["strike"] != 100.0 and np.isfinite(out["implied_move"])
    assert two_sided_mid(np.nan, 1.0) is None and two_sided_mid(1.0, np.nan) is None
    assert two_sided_mid(0.0, 1.0) is None and two_sided_mid(-1.0, 1.0) is None
    assert two_sided_mid(2.0, 1.0) is None
    assert two_sided_mid(3.0, 5.0) == 4.0


def test_tie_between_equidistant_strikes_is_deterministic():
    chain = make_chain(spot=100.0, strikes=(95, 105))
    first = implied_move(chain, RD, 100.0)
    assert first["strike"] == 95.0                        # lower strike wins a tie
    assert implied_move(chain.sample(frac=1.0, random_state=42), RD, 100.0)["strike"] == 95.0


def test_no_strike_passes_the_quality_checks():
    chain = make_chain(spot=100.0)
    chain["bid"] = 0.0
    out = implied_move(chain, RD, 100.0)
    assert "implied_move" not in out and out["expiry"] == date(2026, 11, 18)
    assert "no strike" in out["note"]


def test_strike_needs_both_a_call_and_a_put():
    chain = make_chain(spot=100.0)
    chain = chain[~((chain["strike"] == 100.0) & (chain["cp"] == "P"))]
    assert implied_move(chain, RD, 100.0)["strike"] != 100.0


def test_invalid_spot():
    for spot in (np.nan, 0.0, -5.0):
        assert implied_move(make_chain(), RD, spot)["note"] == "no valid spot price"


def test_duplicate_contract_rows_do_not_crash():
    chain = make_chain(spot=100.0)
    chain = pd.concat([chain, chain.iloc[:2]])
    assert implied_move(chain, RD, 100.0)["strike"] == 100.0


# ------------------------------------------------------------------ standard root only
def test_adjusted_root_is_ignored_even_when_it_has_more_rows_and_better_quotes():
    """After a split Cboe lists leftovers as e.g. PANW1; their deliverable is not 100 shares."""
    std = make_chain("PANW", spot=100.0, strikes=(95, 100, 105))
    adj = make_chain("PANW", spot=100.0, strikes=range(80, 121), root="PANW1", time_value=9.0)
    chain = pd.concat([std, adj], ignore_index=True)
    assert (chain["root"] == "PANW1").sum() > (chain["root"] == "PANW").sum()
    out = implied_move(chain, RD, 100.0)
    assert out["root"] == "PANW"
    assert out["implied_move"] == pytest.approx(6.0 / 100.0)


def test_expiry_is_chosen_within_the_standard_root():
    """An adjusted root with an earlier weekly must not hide the standard root's real expiry."""
    std = make_chain("HON", spot=100.0, expiries=("2026-11-20",))
    adj = make_chain("HON", spot=100.0, expiries=("2026-11-18",), root="HON2", time_value=9.0)
    out = implied_move(pd.concat([std, adj], ignore_index=True), RD, 100.0)
    assert out["expiry"] == date(2026, 11, 20) and out["root"] == "HON"


def test_root_falls_back_to_most_common_when_ticker_root_differs():
    chain = make_chain("BRK.B", spot=100.0, root="BRKB")
    assert implied_move(chain, RD, 100.0)["root"] == "BRKB"


# ------------------------------------------------------------------ snapshot fixtures
def hms_utc(day: date, hms: str) -> datetime:
    return datetime(day.year, day.month, day.day, int(hms[:2]), int(hms[2:4]), int(hms[4:]), tzinfo=timezone.utc)


def log_row(ticker, run_dt, *, cboe="", status="ok", spot=100.0, underlying_trade="", option_trade="",
            collected=None):
    """One *_log.csv row; times as the collector writes them (UTC with Z, ET without)."""
    stamp = lambda dt: dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    collected = collected or run_dt + timedelta(seconds=30)
    cboe_dt = datetime.fromisoformat(cboe.replace("Z", "+00:00")) if cboe else None
    lag = round((collected - cboe_dt).total_seconds() / 60, 1) if cboe_dt else ""
    return {"run_id": run_dt.strftime("%Y-%m-%dT%H%M%SZ"), "trigger": "test", "collected_at_utc": stamp(collected),
            "cboe_timestamp_utc": cboe, "ticker": ticker, "status": status, "current_price": spot,
            "underlying_last_trade_et": underlying_trade, "latest_option_trade_et": option_trade,
            "cboe_lag_min": lag, "error": ""}


def write_snapshot(options_dir, run_dt, log_rows, chain):
    """Write <ET date>/<HHMMSSZ>_chains.csv.gz and _log.csv exactly like the collector."""
    day_dir = options_dir / run_dt.astimezone(ET).date().isoformat()
    stem = run_dt.strftime("%H%M%SZ")
    write_csv(day_dir / f"{stem}_chains.csv.gz", chain.to_dict("records"), CHAIN_FIELDS)
    write_csv(day_dir / f"{stem}_log.csv", log_rows, LOG_FIELDS)


def utc(y, mo, d, hms):
    return hms_utc(date(y, mo, d), hms)


D = date(2026, 11, 17)        # Tuesday: the after-close reporter's report date; reaction day Nov 18
RUN_MIDDAY = utc(2026, 11, 17, "193730")       # 14:37:30 EST
RUN_CLOSE = utc(2026, 11, 17, "212330")        # 16:23:30 EST


def good_row(run_dt, ticker="NVDA", **kw):
    """A fresh chain: Cboe timestamp 3 minutes before collection, trades from the same day."""
    day = run_dt.astimezone(ET).date().isoformat()
    et_clock = lambda dt: dt.astimezone(ET).strftime("%Y-%m-%dT%H:%M:%S")
    cboe = kw.pop("cboe", (run_dt - timedelta(minutes=3)).strftime("%Y-%m-%dT%H:%M:%SZ"))
    default_trade = f"{day}T15:59:58" if run_dt.astimezone(ET).hour >= 16 else et_clock(run_dt - timedelta(minutes=20))
    kw.setdefault("underlying_trade", default_trade)
    kw.setdefault("option_trade", default_trade)
    return log_row(ticker, run_dt, cboe=cboe, **kw)


@pytest.fixture
def opts(tmp_path):
    return tmp_path / "options"


def chain_for(spot=100.0, **kw):
    return make_chain("NVDA", spot=spot, expiries=("2026-11-17", "2026-11-18", "2026-11-20"), **kw)


def evaluate(opts, cal, ticker="NVDA", report=D, session="after_close", release=None):
    return evaluation_implied_move(ticker, report, session, release, options_dir=opts, cal=cal)


# ------------------------------------------------------------------ evaluation: after-close reporters
def test_after_close_uses_the_same_day_post_close_snapshot_when_it_holds_closing_quotes(opts, cal):
    write_snapshot(opts, RUN_MIDDAY, [good_row(RUN_MIDDAY)], chain_for())
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE, cboe="2026-11-17T21:17:00Z")], chain_for())
    out = evaluate(opts, cal)
    assert out["snapshot"] == "2026-11-17/212330Z_chains.csv.gz"
    assert out["snapshot_role"] == "post_close" and out["flags"] == []
    assert out["reaction_day"] == "2026-11-18" and out["expiry"] == date(2026, 11, 18)
    assert out["implied_move"] == pytest.approx(0.06) and out["rejected"] == []
    assert out["cboe_timestamp_utc"] == "2026-11-17T21:17:00Z" and out["snapshot_utc"] == "2026-11-17T21:23:30Z"


def test_after_close_falls_back_to_the_midday_run_when_the_underlying_traded_after_the_close(opts, cal):
    write_snapshot(opts, RUN_MIDDAY, [good_row(RUN_MIDDAY)], chain_for(spot=99.0))
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE, underlying_trade="2026-11-17T16:12:09")],
                   chain_for(spot=100.0))
    out = evaluate(opts, cal)
    assert out["snapshot"] == "2026-11-17/193730Z_chains.csv.gz"
    assert out["snapshot_role"] == "pre_close_fallback" and "fallback_snapshot" in out["flags"]
    assert any("underlying_traded_after_close" in r for r in out["rejected"])


def test_underlying_last_trade_exactly_at_the_close_counts_as_closing(opts, cal):
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE, underlying_trade="2026-11-17T16:00:00")], chain_for())
    assert evaluate(opts, cal)["snapshot_role"] == "post_close"


def test_after_close_rejects_post_close_snapshot_with_option_trades_after_the_release(opts, cal):
    row = good_row(RUN_CLOSE, option_trade="2026-11-17T16:03:00")
    write_snapshot(opts, RUN_MIDDAY, [good_row(RUN_MIDDAY)], chain_for())
    write_snapshot(opts, RUN_CLOSE, [row], chain_for())
    # release unknown: taken as the 16:00 close, so a 16:03 option trade is after it
    out = evaluate(opts, cal)
    assert out["snapshot_role"] == "pre_close_fallback"
    assert any("option_traded_after_release" in r for r in out["rejected"])
    # release known to be 16:21: the 16:03 trade predates it, so the closing snapshot is fine
    out = evaluate(opts, cal, release="2026-11-17T21:21:19Z")
    assert out["snapshot_role"] == "post_close" and out["release_ts_et"].startswith("2026-11-17T16:21:19-05:00")
    # a release earlier than the last option trade rejects it again
    out = evaluate(opts, cal, release=datetime(2026, 11, 17, 16, 1, tzinfo=ET))
    assert out["snapshot_role"] == "pre_close_fallback"


def test_after_close_with_only_a_midday_snapshot(opts, cal):
    write_snapshot(opts, RUN_MIDDAY, [good_row(RUN_MIDDAY)], chain_for())
    out = evaluate(opts, cal)
    assert out["snapshot_role"] == "pre_close_fallback" and out["implied_move"] == pytest.approx(0.06)


def test_after_close_never_uses_another_days_snapshot(opts, cal):
    write_snapshot(opts, utc(2026, 11, 16, "212330"), [good_row(utc(2026, 11, 16, "212330"))], chain_for())
    out = evaluate(opts, cal)
    assert out["implied_move"] is None and "no snapshot on 2026-11-17" in out["note"]


def test_after_close_on_a_non_trading_day_is_refused(opts, cal):
    out = evaluate(opts, cal, report=date(2026, 11, 28))          # a Saturday
    assert out["implied_move"] is None and "not a trading day" in out["note"]


def test_snapshot_after_midnight_utc_still_belongs_to_the_new_york_day(opts, cal):
    """A run delayed past 00:00 UTC (19:30 EST on Nov 17) sits in the Nov 17 folder."""
    late = utc(2026, 11, 18, "003000")
    write_snapshot(opts, late, [good_row(late, cboe="2026-11-18T00:27:00Z",
                                         underlying_trade="2026-11-17T15:59:59")], chain_for())
    snaps = list_snapshots(opts)
    assert [s.start_utc for s in snaps] == [late] and snaps[0].trading_day == D
    assert snaps[0].chains.parent.name == "2026-11-17"
    assert evaluate(opts, cal)["snapshot_role"] == "post_close"


def test_list_snapshots_is_sorted_by_time_not_by_name(opts):
    a, b, c = utc(2026, 11, 17, "212330"), utc(2026, 11, 17, "193730"), utc(2026, 11, 18, "003000")
    for dt in (a, b, c):
        write_snapshot(opts, dt, [good_row(dt)], make_chain())
    assert [s.start_utc for s in list_snapshots(opts)] == [b, a, c]    # the 00:30Z run is the latest


# ------------------------------------------------------------------ evaluation: stale chains
def test_chain_regenerated_once_a_day_is_rejected(opts, cal):
    """MELI-style: Cboe timestamp 06:05 EST with the previous close's trades."""
    stale = dict(cboe="2026-11-17T11:05:31Z", underlying_trade="2026-11-16T15:59:59",
                 option_trade="2026-11-16T15:59:50")
    write_snapshot(opts, RUN_MIDDAY, [good_row(RUN_MIDDAY, **stale)], chain_for())
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE, **stale)], chain_for())
    out = evaluate(opts, cal)
    assert out["implied_move"] is None and len(out["rejected"]) == 2
    text = " ".join(out["rejected"])
    assert "cboe_timestamp_before_session_open" in text
    assert "underlying_last_trade_predates_trading_day" in text
    assert "stale_chain_older_than_30min" in text            # 16:23 collection vs a 06:05 chain


def test_cboe_date_before_the_trading_day_is_rejected(opts, cal):
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE, cboe="2026-11-16T21:20:00Z")], chain_for())
    out = evaluate(opts, cal)
    assert out["implied_move"] is None
    assert "cboe_timestamp_before_session_open" in out["rejected"][0]


@pytest.mark.parametrize("run, cboe, stale", [
    # collection is 30 s after the run starts, i.e. 19:38:00Z for RUN_MIDDAY
    (RUN_MIDDAY, "2026-11-17T19:10:00Z", False),        # 28 min old: fresh
    (RUN_MIDDAY, "2026-11-17T19:08:00Z", False),        # exactly 30 minutes: not older than 30
    (RUN_MIDDAY, "2026-11-17T19:07:59Z", True),         # 30 min 1 s
    (RUN_MIDDAY, "2026-11-17T18:50:00Z", True),         # 48 min old while the market is open
    # after the close the reference is close + 15 min (21:15Z), not the 16:23 collection time
    (RUN_CLOSE, "2026-11-17T21:16:00Z", False),
    (RUN_CLOSE, "2026-11-17T20:45:00Z", False),         # 15:45 EST: 30 min before 16:15
    (RUN_CLOSE, "2026-11-17T20:44:00Z", True),
    (RUN_CLOSE, "2026-11-17T17:00:00Z", True),          # generated at noon, collected after the close
])
def test_staleness_rule(opts, cal, run, cboe, stale):
    row = good_row(run, cboe=cboe, underlying_trade="2026-11-17T15:59:59", option_trade="2026-11-17T15:59:59")
    if run == RUN_MIDDAY:
        row = good_row(run, cboe=cboe)
    write_snapshot(opts, run, [row], chain_for())
    out = evaluate(opts, cal)
    assert (out["implied_move"] is None) == stale
    if stale:
        assert "stale_chain_older_than_30min" in out["note"]


def test_no_two_sided_atm_quotes_rejects_the_snapshot_and_falls_back(opts, cal):
    empty = chain_for()
    empty["bid"] = 0.0
    write_snapshot(opts, RUN_MIDDAY, [good_row(RUN_MIDDAY)], chain_for())
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE)], empty)
    out = evaluate(opts, cal)
    assert out["snapshot_role"] == "pre_close_fallback"
    assert "no strike with two-sided quotes" in out["rejected"][0]


def test_no_usable_snapshot_returns_none_with_every_reason(opts, cal):
    empty = chain_for()
    empty["bid"] = 0.0
    write_snapshot(opts, RUN_MIDDAY, [good_row(RUN_MIDDAY)], empty)
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE)], empty)
    out = evaluate(opts, cal)
    assert out["implied_move"] is None and len(out["rejected"]) == 2
    assert out["note"].startswith("no usable snapshot")


def test_ticker_missing_or_failed_in_the_snapshot(opts, cal):
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE, ticker="AMD")], make_chain("AMD"))
    out = evaluate(opts, cal)
    assert "ticker_not_in_snapshot" in out["rejected"][0]
    failed = good_row(RUN_CLOSE, status="http_403")
    write_snapshot(opts, RUN_CLOSE, [failed], pd.DataFrame(columns=CHAIN_FIELDS))
    assert "ticker_status_http_403" in evaluate(opts, cal)["rejected"][0]


def test_flags_for_atm_fall_through_distant_forward_and_late_expiry(opts, cal):
    chain = chain_for(spot=101.0)
    set_quote(chain, "2026-11-18", 100.0, "C", bid=0.0)           # nearest strike unusable
    row = good_row(RUN_CLOSE, spot=101.0)
    write_snapshot(opts, RUN_CLOSE, [row], chain)
    out = evaluate(opts, cal)
    assert out["strike"] == 105.0 and "atm_strike_fell_through" in out["flags"]
    # spot in the log far from the parity forward (an after-hours print)
    far = good_row(RUN_CLOSE, spot=95.0)
    write_snapshot(opts, RUN_CLOSE, [far], chain_for(spot=100.0))
    assert "forward_far_from_spot" in evaluate(opts, cal)["flags"]
    # no Nov 18 expiry: the Nov 20 weekly is used and flagged as beyond the reaction day
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE)],
                   make_chain("NVDA", expiries=("2026-11-17", "2026-11-20")))
    out = evaluate(opts, cal)
    assert out["expiry"] == date(2026, 11, 20) and "expiry_after_reaction_day" in out["flags"]


# ------------------------------------------------------------------ evaluation: pre-market / intraday
PREV = date(2026, 11, 23)     # Monday; ADI reports pre-market on Tuesday Nov 24


@pytest.mark.parametrize("session", ["pre_market", "intraday"])
def test_pre_market_and_intraday_use_the_previous_sessions_latest_snapshot(opts, cal, session):
    mid, close = utc(2026, 11, 23, "193730"), utc(2026, 11, 23, "212330")
    write_snapshot(opts, mid, [good_row(mid)], make_chain("ADI", expiries=("2026-11-24", "2026-11-27")))
    write_snapshot(opts, close, [good_row(close, ticker="ADI")],
                   make_chain("ADI", expiries=("2026-11-24", "2026-11-27")))
    # today's own midday run must not be used for a pre-market or intraday release
    today = utc(2026, 11, 24, "193730")
    write_snapshot(opts, today, [good_row(today, ticker="ADI")], make_chain("ADI", spot=300.0))
    out = evaluation_implied_move("ADI", date(2026, 11, 24), session, options_dir=opts, cal=cal)
    assert out["snapshot"] == "2026-11-23/212330Z_chains.csv.gz"
    assert out["snapshot_role"] == "previous_session_latest" and out["reaction_day"] == "2026-11-24"
    assert out["expiry"] == date(2026, 11, 24) and out["implied_move"] == pytest.approx(0.06)


def test_pre_market_falls_back_to_the_earlier_snapshot_of_the_previous_session(opts, cal):
    mid, close = utc(2026, 11, 23, "193730"), utc(2026, 11, 23, "212330")
    write_snapshot(opts, mid, [good_row(mid, ticker="ADI")], make_chain("ADI", expiries=("2026-11-24",)))
    write_snapshot(opts, close, [good_row(close, ticker="ADI", cboe="2026-11-23T11:05:00Z")],
                   make_chain("ADI", expiries=("2026-11-24",)))
    out = evaluation_implied_move("ADI", date(2026, 11, 24), "pre_market", options_dir=opts, cal=cal)
    assert out["snapshot_role"] == "previous_session_earlier" and "fallback_snapshot" in out["flags"]


def test_monday_pre_market_uses_friday_and_skips_the_weekend(opts, cal):
    fri = utc(2026, 11, 20, "212330")
    sat = utc(2026, 11, 21, "212330")          # a stray weekend run must be ignored
    write_snapshot(opts, fri, [good_row(fri, ticker="ADI", spot=100.0)], make_chain("ADI", expiries=("2026-11-23",)))
    write_snapshot(opts, sat, [good_row(sat, ticker="ADI")], make_chain("ADI", spot=250.0, expiries=("2026-11-23",)))
    out = evaluation_implied_move("ADI", date(2026, 11, 23), "pre_market", options_dir=opts, cal=cal)
    assert out["snapshot"].startswith("2026-11-20/")


def test_thanksgiving_holiday_snapshots_are_never_used(opts, cal):
    """Friday Nov 27 pre-market: the previous session is Wednesday Nov 25, not closed Thursday."""
    wed, thu = utc(2026, 11, 25, "212330"), utc(2026, 11, 26, "212330")
    write_snapshot(opts, wed, [good_row(wed, ticker="ADI")], make_chain("ADI", expiries=("2026-11-27",)))
    write_snapshot(opts, thu, [good_row(thu, ticker="ADI")], make_chain("ADI", spot=250.0, expiries=("2026-11-27",)))
    out = evaluation_implied_move("ADI", date(2026, 11, 27), "pre_market", options_dir=opts, cal=cal)
    assert out["snapshot"].startswith("2026-11-25/")


def test_snapshot_run_on_a_holiday_is_rejected_if_selected_directly(opts, cal):
    """Reporting after the close on a holiday would need that day's snapshot, which is stale."""
    thu = utc(2026, 11, 26, "212330")
    write_snapshot(opts, thu, [good_row(thu)], chain_for())
    out = evaluate(opts, cal, report=date(2026, 11, 26))
    assert out["implied_move"] is None and "not a trading day" in out["note"]


def test_early_close_friday_snapshots(opts, cal):
    """Nov 27 closes at 13:00: a chain generated at 13:20 is fresh, one from 12:10 is stale."""
    fri = utc(2026, 11, 27, "193730")                       # 14:37 EST, after the 13:00 close
    ok = good_row(fri, ticker="ADI", cboe="2026-11-27T18:20:00Z", underlying_trade="2026-11-27T12:59:59",
                  option_trade="2026-11-27T12:59:50")
    write_snapshot(opts, fri, [ok], make_chain("ADI", expiries=("2026-11-30",)))
    out = evaluation_implied_move("ADI", date(2026, 11, 30), "pre_market", options_dir=opts, cal=cal)
    assert out["snapshot"].startswith("2026-11-27/") and out["implied_move"] == pytest.approx(0.06)
    old = good_row(fri, ticker="ADI", cboe="2026-11-27T17:10:00Z", underlying_trade="2026-11-27T12:59:59",
                   option_trade="2026-11-27T12:59:50")
    write_snapshot(opts, fri, [old], make_chain("ADI", expiries=("2026-11-30",)))
    out = evaluation_implied_move("ADI", date(2026, 11, 30), "pre_market", options_dir=opts, cal=cal)
    assert out["implied_move"] is None and "stale_chain_older_than_30min" in out["note"]


def test_after_close_release_on_the_early_close_day(opts, cal):
    """13:30 release on Nov 27 is after the close: the 14:37 EST run (after 13:00) is a post-close run."""
    run = utc(2026, 11, 27, "193730")
    write_snapshot(opts, run, [good_row(run, cboe="2026-11-27T18:20:00Z", underlying_trade="2026-11-27T12:59:59",
                                        option_trade="2026-11-27T12:59:50")],
                   make_chain("NVDA", expiries=("2026-11-30",)))
    out = evaluate(opts, cal, report=date(2026, 11, 27), release="2026-11-27T18:30:00Z")
    assert out["snapshot_role"] == "post_close" and out["reaction_day"] == "2026-11-30"


def test_evaluation_validates_the_session_label(opts, cal):
    with pytest.raises(ValueError):
        evaluate(opts, cal, session="after-market")


def test_evaluation_reads_the_real_snapshots_without_error():
    """Smoke test on the committed 2026-11-04 snapshots (skipped when they are absent)."""
    snaps = list_snapshots()
    if not snaps:
        pytest.skip("no live snapshots yet")
    out = evaluation_implied_move("NVDA", snaps[0].trading_day + timedelta(days=1), "pre_market")
    assert "implied_move" in out and isinstance(out["flags"], list) and isinstance(out["rejected"], list)


def test_live_module_has_the_documented_constants():
    assert live.MAX_SPREAD == 0.5 and live.MAX_CHAIN_AGE_MIN == 30
