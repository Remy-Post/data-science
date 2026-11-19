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
            collected=None, close=""):
    """One *_log.csv row; times as the collector writes them (UTC with Z, ET without).

    `close` is Cboe's regular-session close of the underlying (blank by default, as when Cboe
    sends none); `spot` is its `current_price`, which includes after-hours trades.
    """
    stamp = lambda dt: dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    collected = collected or run_dt + timedelta(seconds=30)
    cboe_dt = datetime.fromisoformat(cboe.replace("Z", "+00:00")) if cboe else None
    lag = round((collected - cboe_dt).total_seconds() / 60, 1) if cboe_dt else ""
    return {"run_id": run_dt.strftime("%Y-%m-%dT%H%M%SZ"), "trigger": "test", "collected_at_utc": stamp(collected),
            "cboe_timestamp_utc": cboe, "ticker": ticker, "status": status, "current_price": spot,
            "close": close, "underlying_last_trade_et": underlying_trade, "latest_option_trade_et": option_trade,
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


# ------------------------------------------------------------------ which underlying price centres the ATM search (F.34)
def spot_row(cboe, current=95.0, close=100.0):
    return pd.Series({"cboe_timestamp_utc": cboe, "collected_at_utc": cboe, "current_price": current, "close": close})


@pytest.mark.parametrize("cboe, expected", [
    ("2026-11-17T21:17:00Z", (100.0, "close")),            # 16:17 ET: after the close -> regular close
    ("2026-11-17T21:00:00Z", (100.0, "close")),            # 16:00:00 ET exactly: the close
    ("2026-11-17T20:59:59Z", (95.0, "current_price")),     # 15:59:59 ET: still in the session
    ("2026-11-17T17:03:29Z", (95.0, "current_price")),     # midday chain collected late: its own price
    ("2026-11-27T18:10:00Z", (100.0, "close")),            # 13:10 ET on the early-close day after Thanksgiving
    ("2026-11-27T17:59:00Z", (95.0, "current_price")),     # 12:59 ET that day
])
def test_snapshot_spot_is_the_regular_close_for_chains_generated_after_the_close(cal, cboe, expected):
    assert live.snapshot_spot(spot_row(cboe), cal) == expected


@pytest.mark.parametrize("close", ["", np.nan, 0.0, -1.0])
def test_snapshot_spot_without_a_usable_close_keeps_the_current_price(cal, close):
    assert live.snapshot_spot(spot_row("2026-11-17T21:17:00Z", close=close), cal) == (95.0, "current_price")


def test_snapshot_spot_uses_the_collection_time_when_cboe_sent_no_timestamp(cal):
    row = spot_row("", close=100.0)
    row["collected_at_utc"] = "2026-11-17T21:23:30Z"
    assert live.snapshot_spot(row, cal) == (100.0, "close")


def test_post_close_snapshot_centres_on_the_close_not_the_after_hours_price(opts, cal):
    """The MELI case of 2026-11-04: after-hours trades at 90 after the release, closing quotes centred on 100.

    Centring on 90 would pick the 90 strike, whose straddle carries 10 of intrinsic value
    (16 / 100 = 0.16 instead of 6 / 100 = 0.06).
    """
    row = good_row(RUN_CLOSE, cboe="2026-11-17T21:17:00Z", spot=90.0, close=100.0)
    write_snapshot(opts, RUN_CLOSE, [row], chain_for(spot=100.0))
    out = evaluate(opts, cal)
    assert out["snapshot_role"] == "post_close" and out["spot_source"] == "close"
    assert out["strike"] == 100.0 and out["spot"] == 100.0 and out["implied_move"] == pytest.approx(0.06)
    assert "forward_far_from_spot" not in out["flags"]


def test_midday_snapshot_still_centres_on_the_current_price(opts, cal):
    write_snapshot(opts, RUN_MIDDAY, [good_row(RUN_MIDDAY, spot=100.0, close=100.0)], chain_for(spot=100.0))
    out = evaluate(opts, cal)
    assert out["snapshot_role"] == "pre_close_fallback" and out["spot_source"] == "current_price"


def test_prediction_from_a_post_close_snapshot_uses_the_close(sandbox, cal):
    run = utc(2026, 11, 17, "212330")
    row = good_row(run, ticker="BBB", cboe="2026-11-17T21:17:00Z", spot=90.0, close=100.0)
    write_snapshot(sandbox.live_dir / "options", run, [row], make_chain("BBB", expiries=("2026-11-18",)))
    sandbox.upcoming = schedule(cal, ("BBB", date(2026, 11, 18), "pre_market"))
    live.predict(now_utc=at(2026, 11, 17, 21, 40))
    got = written(sandbox).iloc[0]
    assert got["snapshot_spot"] == 100.0 and got["implied_strike"] == 100.0
    assert got["implied_move_at_prediction"] == pytest.approx(0.06)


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


# ================================================================== release_deadline and the pre-registration guard
from datetime import time as dtime            # noqa: E402  (kept next to the tests that use it)
from types import SimpleNamespace             # noqa: E402


def et_dt(y, mo, d, h, mi=0, s=0):
    return datetime(y, mo, d, h, mi, s, tzinfo=ET)


@pytest.mark.parametrize("report, session, deadline", [
    (date(2026, 11, 17), "after_close", et_dt(2026, 11, 17, 16)),
    (date(2026, 11, 27), "after_close", et_dt(2026, 11, 27, 13)),       # day after Thanksgiving closes at 1 pm
    (date(2026, 12, 24), "after_close", et_dt(2026, 12, 24, 13)),       # Christmas Eve too
    (date(2026, 11, 28), "after_close", et_dt(2026, 11, 28, 16)),       # not a session: the usual 4 pm
    (date(2026, 11, 18), "pre_market", et_dt(2026, 11, 18, 6)),
    (date(2026, 11, 18), "intraday", et_dt(2026, 11, 18, 9, 30)),
])
def test_release_deadline_per_session(cal, report, session, deadline):
    assert live.release_deadline(report, session, cal) == deadline


def test_release_deadline_is_new_york_time_in_both_seasons(cal):
    """4 pm is 21:00Z in winter and 20:00Z in summer: the offset must come from zoneinfo."""
    winter = live.release_deadline(date(2026, 11, 17), "after_close", cal)
    summer = live.release_deadline(date(2026, 7, 15), "after_close", cal)
    assert winter.astimezone(timezone.utc).hour == 21 and summer.astimezone(timezone.utc).hour == 20
    assert winter.tzinfo.key == "America/New_York" == summer.tzinfo.key


@pytest.fixture
def sandbox(tmp_path, monkeypatch, cal):
    """Everything predict() reads or writes redirected to a temp folder (never data/live/)."""
    live_dir, processed = tmp_path / "live", tmp_path / "processed"
    live_dir.mkdir(), processed.mkdir()
    (processed / "events.csv").write_text("ticker,session,release_ts_et\nAAA,after_close,2025-01-10T16:05:00-05:00\n")
    history = pd.DataFrame([
        {"ticker": t, "label_status": "ok", "reaction_day": (date(2025, 1, 10) + timedelta(days=90 * i)).isoformat(),
         "abs_move": 0.01 * (i + 1), "event_source": "sec"} for t in ("AAA", "BBB", "CCC") for i in range(8)])
    state = SimpleNamespace(upcoming=pd.DataFrame(), predictions=live_dir / "predictions.csv", live_dir=live_dir)
    monkeypatch.setattr(live, "LIVE", live_dir)
    monkeypatch.setattr(live, "PREDICTIONS", state.predictions)
    monkeypatch.setattr(live, "PROCESSED", processed)
    monkeypatch.setattr(live.TradingCalendar, "from_prices", classmethod(lambda c, *a, **k: cal))
    monkeypatch.setattr(live, "history_table", lambda c: (history, pd.DataFrame()))
    monkeypatch.setattr(live, "sigma20_asof", lambda t, a: (0.02, a))
    monkeypatch.setattr(live, "live_calendar", lambda c, e, a: state.upcoming)
    return state


def schedule(cal, *reports):
    """The live calendar frame for (ticker, report_date, session) triples."""
    return pd.DataFrame([{"ticker": t, "report_date": d, "expected_session": s, "session_source": "av_calendar",
                          "expected_reaction_day": cal.reaction_day_from_session(d, s),
                          "fiscal_period_end": "2026-09-30", "calendar_file": "calendar_x.csv"}
                         for t, d, s in reports])


def written(state) -> pd.DataFrame:
    return pd.read_csv(state.predictions) if state.predictions.exists() else pd.DataFrame()


def at(y, mo, d, h, mi=0, s=0):
    return datetime(y, mo, d, h, mi, s, tzinfo=timezone.utc)


@pytest.mark.parametrize("now, predicted", [
    (at(2026, 11, 17, 19, 37), True),          # the 14:37 ET run: before the close
    (at(2026, 11, 17, 20, 59, 59), True),      # 15:59:59 ET
    (at(2026, 11, 17, 21, 0, 0), False),       # 16:00:00 ET: the release may be out
    (at(2026, 11, 17, 21, 23), False),         # the 16:23 ET run must not "predict" a report from the same evening
])
def test_after_close_prediction_is_refused_from_the_close_on(sandbox, cal, capsys, now, predicted):
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 17), "after_close"))
    out = live.predict(now_utc=now)
    assert (len(out) == 1) == predicted and len(written(sandbox)) == int(predicted)
    err = capsys.readouterr().err
    assert ("not predicted" in err and "AAA 2026-11-17 after_close" in err) == (not predicted)


@pytest.mark.parametrize("now, predicted", [
    (at(2026, 11, 17, 21, 23), True),          # the evening before
    (at(2026, 11, 18, 10, 59, 59), True),      # 05:59:59 ET on the day
    (at(2026, 11, 18, 11, 0, 0), False),       # 06:00 ET: earliest pre-market releases
    (at(2026, 11, 18, 14, 0), False),          # 09:00 ET
])
def test_pre_market_prediction_is_refused_from_six_am_on(sandbox, cal, now, predicted):
    sandbox.upcoming = schedule(cal, ("BBB", date(2026, 11, 18), "pre_market"))
    assert (len(live.predict(now_utc=now)) == 1) == predicted


@pytest.mark.parametrize("now, predicted", [(at(2026, 11, 18, 14, 29, 59), True), (at(2026, 11, 18, 14, 30), False)])
def test_intraday_prediction_is_refused_from_the_open_on(sandbox, cal, now, predicted):
    sandbox.upcoming = schedule(cal, ("CCC", date(2026, 11, 18), "intraday"))
    assert (len(live.predict(now_utc=now)) == 1) == predicted


def test_early_close_day_deadline_is_one_pm(sandbox, cal):
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 27), "after_close"))
    assert len(live.predict(now_utc=at(2026, 11, 27, 17, 59, 59))) == 1          # 12:59:59 ET
    sandbox.predictions.unlink()
    assert len(live.predict(now_utc=at(2026, 11, 27, 18, 0, 0))) == 0            # 13:00 ET


def test_guard_filters_each_event_on_its_own_session(sandbox, cal, capsys):
    """At 14:37 ET on Nov 18: today's after-close reporter is fine, today's pre-market reporter is not."""
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 18), "after_close"), ("BBB", date(2026, 11, 18), "pre_market"),
                                ("CCC", date(2026, 11, 19), "pre_market"))
    out = live.predict(now_utc=at(2026, 11, 18, 19, 37))
    assert list(out["ticker"]) == ["AAA", "CCC"] and "BBB 2026-11-18 pre_market" in capsys.readouterr().err


def test_horizon_is_counted_in_sessions(sandbox, cal):
    """Friday's run with horizon 1 reaches Monday (the next session) but not Tuesday."""
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 20), "after_close"), ("BBB", date(2026, 11, 23), "pre_market"),
                                ("CCC", date(2026, 11, 24), "pre_market"))
    out = live.predict(now_utc=at(2026, 11, 20, 19, 37))
    assert list(out["ticker"]) == ["AAA", "BBB"]
    sandbox.predictions.unlink()
    assert list(live.predict(horizon_days=2, now_utc=at(2026, 11, 20, 19, 37))["ticker"]) == ["AAA", "BBB", "CCC"]


def test_past_reports_are_never_predicted(sandbox, cal):
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 16), "after_close"))
    assert live.predict(now_utc=at(2026, 11, 17, 15, 0)).empty and not sandbox.predictions.exists()


def test_existing_predictions_are_never_rewritten_or_duplicated(sandbox, cal):
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 17), "after_close"), ("BBB", date(2026, 11, 18), "pre_market"))
    first = live.predict(now_utc=at(2026, 11, 17, 18, 0))
    assert len(first) == 2
    text = sandbox.predictions.read_text()
    # a later run (even a different time) adds nothing for the same (ticker, report date, model, version)
    assert live.predict(now_utc=at(2026, 11, 17, 19, 0)).empty and sandbox.predictions.read_text() == text
    # a new model version is a new pre-registration and is appended after the old rows
    third = live.predict(version="v1", now_utc=at(2026, 11, 17, 19, 0))
    assert len(third) == 2
    assert sandbox.predictions.read_text().startswith(text)
    frame = written(sandbox)
    assert len(frame) == 4 and frame["prediction_id"].is_unique


def test_rows_pre_seeded_in_the_file_are_left_byte_for_byte(sandbox, cal):
    old_row = ",".join(["OLD_20261104_B0_x", "2026-11-04T18:04:34Z", "B0", "b0-2026-11-04", "OLD", "2026-11-04", "after_close"]
                       + [""] * (len(live.PRED_FIELDS) - 7))
    sandbox.predictions.write_text(",".join(live.PRED_FIELDS) + "\n" + old_row + "\n")
    before = sandbox.predictions.read_text()
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 17), "after_close"))
    live.predict(now_utc=at(2026, 11, 17, 18, 0))
    after = sandbox.predictions.read_text()
    assert after.startswith(before) and after.count("\n") == before.count("\n") + 1
    assert after.splitlines().count(",".join(live.PRED_FIELDS)) == 1            # no second header


def test_dry_run_writes_nothing(sandbox, cal):
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 17), "after_close"))
    assert len(live.predict(dry_run=True, now_utc=at(2026, 11, 17, 18, 0))) == 1
    assert not sandbox.predictions.exists()


def test_prediction_row_content(sandbox, cal):
    """B0 of the 8 stored moves is their mean (0.045); big_move compares it with 2 x sigma20 (0.04)."""
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 17), "after_close"))
    live.predict(now_utc=at(2026, 11, 17, 18, 0))
    row = written(sandbox).iloc[0]
    assert list(written(sandbox).columns) == live.PRED_FIELDS
    assert row["prediction_id"] == "AAA_20261117_B0_b0-2026-11-04" and row["created_at_utc"] == "2026-11-17T18:00:00Z"
    assert row["predicted_abs_move"] == pytest.approx(0.045) and row["predicted_big_move"] == 1
    assert row["sigma20_asof"] == pytest.approx(0.02) and row["n_history_events"] == 8
    assert row["expected_reaction_day"] == "2026-11-18" and row["asof_close_date"] == "2026-11-16"   # 13:00 ET: last close = Monday's
    assert row["history_source"] == "sec" and pd.isna(row["implied_move_at_prediction"])


def test_asof_close_is_today_only_after_five_pm_new_york(sandbox, cal):
    sandbox.upcoming = schedule(cal, ("BBB", date(2026, 11, 18), "pre_market"))
    live.predict(now_utc=at(2026, 11, 17, 21, 23))                             # 16:23 ET: today's bar is not loaded yet
    assert written(sandbox).iloc[0]["asof_close_date"] == "2026-11-16"
    sandbox.predictions.unlink()
    live.predict(now_utc=at(2026, 11, 17, 22, 30))                             # 17:30 ET
    assert written(sandbox).iloc[0]["asof_close_date"] == "2026-11-17"


def test_prediction_records_the_snapshot_and_implied_move_it_used(sandbox, cal):
    run = utc(2026, 11, 17, "193730")
    write_snapshot(sandbox.live_dir / "options", run, [good_row(run, ticker="AAA")], make_chain("AAA", expiries=("2026-11-18",)))
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 17), "after_close"))
    live.predict(now_utc=at(2026, 11, 17, 20, 30))
    row = written(sandbox).iloc[0]
    assert row["implied_snapshot"] == "2026-11-17/193730Z_chains.csv.gz" and row["implied_move_at_prediction"] == pytest.approx(0.06)
    assert row["implied_expiry"] == "2026-11-18" and row["implied_strike"] == 100.0


def test_short_history_gives_a_blank_prediction_not_a_zero(sandbox, cal):
    sandbox.upcoming = schedule(cal, ("NEW", date(2026, 11, 17), "after_close"))
    live.predict(now_utc=at(2026, 11, 17, 18, 0))
    row = written(sandbox).iloc[0]
    assert pd.isna(row["predicted_abs_move"]) and pd.isna(row["predicted_big_move"]) and row["n_history_events"] == 0


# ------------------------------------------------------------------ the baseline B0
def history_rows(ticker, moves, start=date(2025, 1, 10), status="ok"):
    return pd.DataFrame([{"ticker": ticker, "label_status": status, "abs_move": m, "event_source": "sec",
                          "reaction_day": (start + timedelta(days=90 * i)).isoformat()} for i, m in enumerate(moves)])


def test_b0_is_the_mean_of_the_last_eight_labelled_moves():
    moves = [0.50, 0.40] + [0.01 * k for k in range(1, 9)]                    # ten events; only the last eight count
    out = live.b0_prediction("AAA", date(2035, 1, 1), history_rows("AAA", moves))
    assert out["predicted_abs_move"] == pytest.approx(sum(0.01 * k for k in range(1, 9)) / 8) and out["n_history_events"] == 8


@pytest.mark.parametrize("n, ok", [(3, False), (4, True), (7, True)])
def test_b0_needs_at_least_four_events_and_falls_back_to_what_exists(n, ok):
    out = live.b0_prediction("AAA", date(2027, 1, 1), history_rows("AAA", [0.02] * n))
    assert out["n_history_events"] == n and np.isfinite(out["predicted_abs_move"]) == ok


def test_b0_with_four_to_seven_events_averages_only_the_last_four():
    moves = [0.40, 0.30, 0.01, 0.02, 0.03, 0.04]                              # six events: the first two do not count
    out = live.b0_prediction("AAA", date(2035, 1, 1), history_rows("AAA", moves))
    assert out["predicted_abs_move"] == pytest.approx(0.025) and out["n_history_events"] == 6


@pytest.mark.parametrize("n", range(4, 11))
def test_live_b0_matches_the_backtest_b0(n):
    """The live baseline must be the one validation scored: models.b0_predict on hist_mean8 / hist_mean4."""
    from src import models
    moves = list(np.random.default_rng(n).uniform(0.0, 0.2, n))
    row = pd.DataFrame({"hist_mean8": [np.mean(moves[-8:]) if n >= 8 else np.nan],
                        "hist_mean4": [np.mean(moves[-4:])]})
    out = live.b0_prediction("AAA", date(2035, 1, 1), history_rows("AAA", moves))
    assert out["predicted_abs_move"] == pytest.approx(models.b0_predict(row).iloc[0])


def test_b0_uses_only_events_whose_reaction_day_precedes_the_report_date():
    """No look-ahead: an event reacting on or after the report date (this one, or later) is excluded."""
    h = history_rows("AAA", [0.01, 0.02, 0.03, 0.04, 0.99])                  # the fifth reacts 2025-01-10 + 360 days
    day5 = date.fromisoformat(h["reaction_day"].iloc[4])
    assert live.b0_prediction("AAA", day5, h)["predicted_abs_move"] == pytest.approx(0.025)        # same day: excluded
    assert live.b0_prediction("AAA", day5 + timedelta(days=1), h)["n_history_events"] == 5


def test_b0_ignores_other_tickers_unlabelled_events_and_file_order():
    h = pd.concat([history_rows("AAA", [0.01, 0.02, 0.03, 0.04]), history_rows("BBB", [0.9] * 8),
                   history_rows("AAA", [0.5], start=date(2024, 1, 1), status="dropped: missing reaction-day price")])
    out = live.b0_prediction("AAA", date(2027, 1, 1), h.sample(frac=1.0, random_state=42))
    assert out["predicted_abs_move"] == pytest.approx(0.025) and out["n_history_events"] == 4


# ------------------------------------------------------------------ sigma20 as of the last close in the file
def returns_frame(last_day: date, n=30, sd=0.01):
    idx = pd.bdate_range(end=last_day, periods=n)
    r = np.random.default_rng(42).normal(0, sd, n)
    return pd.DataFrame({"ret": r}, index=idx.rename("date"))


def test_sigma20_asof_uses_the_last_close_on_or_before_asof_and_says_which(monkeypatch):
    frame = returns_frame(date(2026, 11, 13))
    monkeypatch.setattr(live, "load_prices", lambda t: frame)
    sigma, used = live.sigma20_asof("AAA", date(2026, 11, 13))
    assert used == date(2026, 11, 13) and sigma == pytest.approx(float(frame["ret"].iloc[-20:].std(ddof=1)))
    sigma_late, used_late = live.sigma20_asof("AAA", date(2026, 11, 17))      # file ends Friday: stale by two sessions
    assert used_late == date(2026, 11, 13) and sigma_late == sigma
    _, used_earlier = live.sigma20_asof("AAA", date(2026, 11, 6))
    assert used_earlier == date(2026, 11, 6)


def test_sigma20_asof_short_or_missing_history(monkeypatch):
    monkeypatch.setattr(live, "load_prices", lambda t: returns_frame(date(2026, 11, 13), n=15))
    sigma, used = live.sigma20_asof("AAA", date(2026, 11, 13))
    assert np.isnan(sigma) and used == date(2026, 11, 13)
    monkeypatch.setattr(live, "load_prices", lambda t: None)
    assert live.sigma20_asof("AAA", date(2026, 11, 13)) == (pytest.approx(np.nan, nan_ok=True), None)
    monkeypatch.setattr(live, "load_prices", lambda t: returns_frame(date(2026, 11, 13)))
    sigma, used = live.sigma20_asof("AAA", date(2020, 1, 1))                  # asof before the file starts
    assert np.isnan(sigma) and used is None


def test_prediction_records_the_close_actually_used_when_prices_are_stale(sandbox, cal, monkeypatch):
    monkeypatch.setattr(live, "sigma20_asof", lambda t, a: (0.02, date(2026, 11, 12)))
    sandbox.upcoming = schedule(cal, ("AAA", date(2026, 11, 17), "after_close"))
    live.predict(now_utc=at(2026, 11, 17, 18, 0))
    assert written(sandbox).iloc[0]["asof_close_date"] == "2026-11-12"


# ------------------------------------------------------------------ the live calendar
@pytest.fixture
def av_world(tmp_path, monkeypatch):
    av_dir, config = tmp_path / "av", tmp_path / "config"
    av_dir.mkdir(), config.mkdir()
    (config / "universe.csv").write_text("ticker,cik\nAAA,1\nBBB,2\nCCC,3\n")
    monkeypatch.setattr(live, "AV_DIR", av_dir)
    monkeypatch.setattr(live, "CONFIG", config)

    def write(rows, name="calendar_2026-11-04.csv"):
        head = "symbol,name,reportDate,fiscalDateEnding,estimate,currency,timeOfTheDay\n"
        (av_dir / name).write_text(head + "".join(f"{s},{s},{d},2026-09-30,1.0,USD,{t}\n" for s, d, t in rows))
    return write


def history_events():
    return pd.DataFrame({"ticker": ["BBB"] * 3 + ["CCC"], "session": ["pre_market", "after_close", "pre_market", "after_close"],
                         "release_ts_et": ["2026-01-01", "2026-04-01", "2026-07-01", "2026-07-01"]})


def test_live_calendar_sessions_from_av_then_from_history(cal, av_world):
    av_world([("AAA", "2026-11-17", "post-market"), ("BBB", "2026-11-18", ""), ("CCC", "2026-11-19", "pre-market"),
              ("ZZZ", "2026-11-17", "post-market")])                          # ZZZ is not in the universe
    out = live.live_calendar(cal, history_events(), pd.DataFrame())
    assert list(out["ticker"]) == ["AAA", "BBB", "CCC"]
    assert list(out["expected_session"]) == ["after_close", "pre_market", "pre_market"]      # BBB: the mode of its history
    assert list(out["session_source"]) == ["av_calendar", "history", "av_calendar"]
    assert list(out["expected_reaction_day"]) == [date(2026, 11, 18), date(2026, 11, 18), date(2026, 11, 19)]


def test_live_calendar_drops_duplicates_unknown_sessions_and_out_of_window_rows(cal, av_world):
    av_world([("AAA", "2026-11-17", "post-market"), ("AAA", "2026-11-17", "post-market"),     # repeated row
              ("CCC", "2026-11-05", ""), ("BBB", "2026-12-14", "post-market"), ("BBB", "2026-11-03", "post-market"),
              ("AAA", "2026-11-04", "pre-market"), ("BBB", "2026-11-04", "post-market")])      # Nov 4 pre-market already happened
    out = live.live_calendar(cal, history_events().iloc[:0], pd.DataFrame())
    assert list(zip(out["ticker"], out["report_date"].astype(str))) == [("BBB", "2026-11-04"), ("AAA", "2026-11-17")]


def test_live_calendar_with_nothing_in_the_window_is_an_empty_frame_not_a_crash(cal, av_world):
    av_world([("AAA", "2027-02-01", "post-market")])
    out = live.live_calendar(cal, history_events(), pd.DataFrame())
    assert out.empty and {"ticker", "report_date", "expected_session", "expected_reaction_day"} <= set(out.columns)


def test_live_calendar_without_a_calendar_file_says_what_to_run(cal, av_world):
    with pytest.raises(FileNotFoundError, match="av_earnings"):
        live.live_calendar(cal, history_events(), pd.DataFrame())


def test_historical_session_is_the_mode_of_the_last_eight():
    ev = pd.DataFrame({"ticker": ["AAA"] * 10, "session": ["pre_market"] * 5 + ["after_close"] * 5,
                       "release_ts_et": [f"2025-{m:02d}-01" for m in range(1, 11)]})
    assert live.historical_session("AAA", ev) == "after_close"               # last 8: 3 pre-market, 5 after close
    assert live.historical_session("ZZZ", ev) is None


# ------------------------------------------------------------------ naive release times and junk folders
def test_naive_release_time_is_new_york_wall_clock_and_aware_ones_are_converted(opts, cal):
    write_snapshot(opts, RUN_MIDDAY, [good_row(RUN_MIDDAY)], chain_for())
    write_snapshot(opts, RUN_CLOSE, [good_row(RUN_CLOSE, option_trade="2026-11-17T16:03:00")], chain_for())
    naive = evaluate(opts, cal, release=datetime(2026, 11, 17, 16, 21, 19))             # 16:21 New York, no tzinfo
    aware = evaluate(opts, cal, release=datetime(2026, 11, 17, 21, 21, 19, tzinfo=timezone.utc))
    text = evaluate(opts, cal, release="2026-11-17T21:21:19Z")
    for out in (naive, aware, text):
        assert out["release_ts_et"].startswith("2026-11-17T16:21:19-05:00") and out["snapshot_role"] == "post_close"


def test_list_snapshots_skips_folders_and_files_that_do_not_belong(opts):
    run = utc(2026, 11, 17, "193730")
    write_snapshot(opts, run, [good_row(run)], make_chain())
    (opts / "not-a-date").mkdir()
    (opts / "not-a-date" / "193730Z_log.csv").write_text("x\n")
    (opts / "2026-11-17" / "junk_log.csv").write_text("x\n")
    assert [s.start_utc for s in list_snapshots(opts)] == [run]
