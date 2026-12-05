"""collectors.options_snapshot: OCC symbols, Cboe's two clocks, trimming, rate-limit back-off.

Standard library + collectors only (no pandas, no conftest fixtures, no pytest import), so the
file also runs on a CPython pre-release that the scientific stack does not support yet:
    python -m pytest --noconftest tests/test_snapshot.py
No test touches the network, the real data folder or the real provenance log.
"""
from __future__ import annotations

import csv
import gzip
import json
import os
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from collectors import options_snapshot as snap
from collectors.common import HttpError, UTC

_t = unittest.TestCase()
COLLECTED = datetime(2026, 11, 4, 17, 25, 20, tzinfo=UTC)     # 12:25 pm EST on Wednesday Nov 4


def read_gz_csv(path: Path) -> list[dict]:
    with gzip.open(path, "rt", newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


def read_plain_csv(path: Path) -> list[dict]:
    with open(path, newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


def option(symbol: str, bid=1.0, ask=1.2, trade="2026-11-04T11:55:19", **extra) -> dict:
    """One element of Cboe's data.options."""
    return {"option": symbol, "bid": bid, "ask": ask, "last_trade_time": trade, "iv": 0.5, **extra}


def payload(options: list[dict], spot: float | None = 100.0, stamp="2026-11-04 17:10:20", **data) -> dict:
    """A Cboe chain response: `timestamp` is UTC, `data.current_price` the underlying."""
    return {"timestamp": stamp, "symbol": "NVDA",
            "data": {"current_price": spot, "options": options, "last_trade_time": "2026-11-04T11:59:58", **data}}


def occ(root: str, expiry: date, cp: str, strike: float) -> str:
    return f"{root}{expiry:%y%m%d}{cp}{round(strike * 1000):08d}"


# ------------------------------------------------------------------ OCC symbols
def test_parse_occ_standard_symbol():
    assert snap.parse_occ("NVDA261104C00120000") == ("NVDA", date(2026, 11, 4), "C", 120.0)
    assert snap.parse_occ("NVDA261120P00187500") == ("NVDA", date(2026, 11, 20), "P", 187.5)


def test_parse_occ_one_letter_root_and_fractional_strike():
    assert snap.parse_occ("F261120C00012500") == ("F", date(2026, 11, 20), "C", 12.5)
    assert snap.parse_occ("QQQ261231P00500000") == ("QQQ", date(2026, 12, 31), "P", 500.0)


def test_parse_occ_adjusted_roots_keep_their_digit():
    """After a split or spin-off Cboe lists leftovers under roots like PANW1 or HON2."""
    assert snap.parse_occ("PANW1261120C00187500") == ("PANW1", date(2026, 11, 20), "C", 187.5)
    assert snap.parse_occ("HON2261204P00210000") == ("HON2", date(2026, 12, 4), "P", 210.0)
    assert snap.parse_occ("NVDA1261104C00120000")[0] == "NVDA1"


def test_parse_occ_strike_is_in_thousandths_and_keeps_sub_dollar_strikes():
    assert snap.parse_occ("SIRI261120C00000500")[3] == 0.5
    assert snap.parse_occ("AMZN261120C01234567")[3] == 1234.567


def test_parse_occ_rejects_anything_that_is_not_an_option_symbol():
    bad = ["", None, "NVDA", "ABC", "261104C00120000", "NVDA261304C00120000",    # no root, month 13
           "NVDA261104X00120000", "NVDA26110CC00120000", "NVDA261104C0012000X", 12345, b"NVDA261104C00120000"]
    for symbol in bad:
        with _t.assertRaises(ValueError, msg=repr(symbol)):
            snap.parse_occ(symbol)


# ------------------------------------------------------------------ Cboe's two clocks (F.33)
def test_cboe_time_to_utc_top_level_stamp_is_already_utc():
    assert snap.cboe_time_to_utc("2026-11-04 17:10:20") == "2026-11-04T17:10:20Z"
    assert snap.cboe_time_to_utc(" 2026-11-04 17:10:20 ") == "2026-11-04T17:10:20Z"
    assert snap.cboe_time_to_utc("2026-11-04T17:10:20") == "2026-11-04T17:10:20Z"


def test_cboe_time_to_utc_is_not_shifted_by_the_new_york_offset():
    """17:10:20 is 12:10 EST (NVDA, verified): the stamp must stay 17:10Z, not become 22:10Z."""
    out = snap.cboe_time_to_utc("2026-11-04 17:10:20")
    assert datetime.strptime(out, "%Y-%m-%dT%H:%M:%SZ").hour == 17
    summer = snap.cboe_time_to_utc("2026-07-15 17:10:20")           # EDT: still no shift, whatever the season
    assert summer == "2026-07-15T17:10:20Z"


def test_cboe_time_to_utc_converts_an_aware_stamp_and_survives_garbage():
    assert snap.cboe_time_to_utc("2026-11-04T12:10:20-05:00") == "2026-11-04T17:10:20Z"
    assert snap.cboe_time_to_utc("2026-11-04T17:10:20+00:00") == "2026-11-04T17:10:20Z"
    for junk in (None, "", "   ", "not a time", "2026-13-45 99:99:99", 0):
        assert snap.cboe_time_to_utc(junk) == "", junk


def test_the_two_clocks_are_stored_apart_and_per_option_times_stay_eastern():
    """NVDA at 12:10 pm EST (verified): timestamp 17:10:20 is UTC, latest trade 11:55:19 is ET.

    The ET trade time is stored untouched; the lag uses only the UTC clock. Read as UTC, the
    11:55 trade would look five hours old, and read against the UTC stamp the feed would
    look 5 h 15 min behind: neither is true. 11:55:19 EST = 16:55:19Z, 15 minutes before the stamp.
    """
    options = [option(occ("NVDA", date(2026, 11, 20), "C", 100), trade="2026-11-04T11:55:19"),
               option(occ("NVDA", date(2026, 11, 20), "P", 100), trade="2026-11-04T11:41:02")]
    rows, summary = snap.trim_chain(payload(options), "NVDA", COLLECTED)
    assert {r["cboe_timestamp_utc"] for r in rows} == {"2026-11-04T17:10:20Z"}
    assert {r["collected_at_utc"] for r in rows} == {"2026-11-04T17:25:20Z"}
    assert [r["last_trade_time_et"] for r in rows] == ["2026-11-04T11:55:19", "2026-11-04T11:41:02"]
    assert summary["latest_option_trade_et"] == "2026-11-04T11:55:19"
    assert summary["underlying_last_trade_et"] == "2026-11-04T11:59:58"
    assert summary["cboe_lag_min"] == 15.0                         # collected 17:25:20Z vs chain 17:10:20Z
    trade_utc = datetime.fromisoformat(summary["latest_option_trade_et"]).replace(
        tzinfo=snap.ET).astimezone(UTC)
    chain_utc = datetime.fromisoformat(rows[0]["cboe_timestamp_utc"].replace("Z", "+00:00"))
    assert trade_utc == datetime(2026, 11, 4, 16, 55, 19, tzinfo=UTC) and trade_utc < chain_utc


def test_unreadable_cboe_timestamp_keeps_the_chain_without_a_lag():
    rows, summary = snap.trim_chain(payload([option(occ("NVDA", date(2026, 11, 20), "C", 100))],
                                            stamp="garbage"), "NVDA", COLLECTED)
    assert len(rows) == 1 and rows[0]["cboe_timestamp_utc"] == "" and summary["cboe_lag_min"] == ""


def test_stale_once_a_day_chain_shows_a_large_lag():
    """MELI-style: Cboe's file is stamped 06:05 ET (11:05Z) but collected at 17:25Z."""
    rows, summary = snap.trim_chain(payload([option(occ("NVDA", date(2026, 11, 20), "C", 100))],
                                            stamp="2026-11-04 11:05:31"), "NVDA", COLLECTED)
    assert summary["cboe_lag_min"] == 379.8


# ------------------------------------------------------------------ trimming (G.44)
def test_expiry_horizon_is_45_calendar_days_inclusive():
    day = date(2026, 11, 4)
    keep, drop = day + timedelta(days=45), day + timedelta(days=46)
    rows, summary = snap.trim_chain(payload([option(occ("NVDA", keep, "C", 100)),
                                             option(occ("NVDA", drop, "C", 100))]), "NVDA", COLLECTED)
    assert [r["expiry"] for r in rows] == [keep.isoformat()]
    assert summary["n_contracts"] == 2 and summary["n_kept"] == 1 and summary["n_expiries_kept"] == 1


def test_same_day_expiry_is_kept_and_expired_contracts_are_not():
    rows, _ = snap.trim_chain(payload([option(occ("NVDA", date(2026, 11, 4), "C", 100)),
                                       option(occ("NVDA", date(2026, 11, 3), "C", 100))]), "NVDA", COLLECTED)
    assert [r["expiry"] for r in rows] == ["2026-11-04"]


def test_snapshot_day_is_the_new_york_date_not_the_utc_date():
    """01:30Z on Nov 5 is 20:30 EST on Nov 4: a Nov 4 expiry is still live, the 45-day cap counts from Nov 4."""
    late = datetime(2026, 11, 5, 1, 30, tzinfo=UTC)
    rows, _ = snap.trim_chain(payload([option(occ("NVDA", date(2026, 11, 4), "C", 100)),
                                       option(occ("NVDA", date(2026, 12, 19), "C", 100)),
                                       option(occ("NVDA", date(2026, 12, 20), "C", 100))]), "NVDA", late)
    assert [r["expiry"] for r in rows] == ["2026-11-04", "2026-12-19"]


def test_strike_band_is_plus_minus_30_percent_inclusive():
    expiry = date(2026, 11, 20)
    strikes = [69.9, 70.0, 100.0, 130.0, 130.1]
    rows, _ = snap.trim_chain(payload([option(occ("NVDA", expiry, "C", k)) for k in strikes]), "NVDA", COLLECTED)
    assert [r["strike"] for r in rows] == [70.0, 100.0, 130.0]


def test_spot_falls_back_to_close_then_previous_close_and_without_spot_nothing_is_trimmed():
    wide = [option(occ("NVDA", date(2026, 11, 20), "C", k)) for k in (10, 100, 500)]
    rows, _ = snap.trim_chain(payload(wide, spot=None, close=100.0), "NVDA", COLLECTED)
    assert [r["strike"] for r in rows] == [100.0]
    rows, _ = snap.trim_chain(payload(wide, spot=None, prev_day_close=100.0), "NVDA", COLLECTED)
    assert [r["strike"] for r in rows] == [100.0]
    rows, _ = snap.trim_chain(payload(wide, spot=None), "NVDA", COLLECTED)
    assert len(rows) == 3


def test_unparseable_symbols_are_skipped_not_fatal_but_still_counted():
    options = [option(occ("NVDA", date(2026, 11, 20), "C", 100)), option("garbage"), option(None),
               {"bid": 1, "ask": 2}, option("")]
    rows, summary = snap.trim_chain(payload(options), "NVDA", COLLECTED)
    assert len(rows) == 1 and summary["n_contracts"] == 5 and summary["n_kept"] == 1


def test_row_fields_and_adjusted_root_are_preserved():
    symbol = occ("PANW1", date(2026, 11, 20), "P", 187.5)
    rows, summary = snap.trim_chain(payload([option(symbol, bid=3.1, ask=3.3, delta=-0.4, open_interest=7)],
                                            spot=190.0), "PANW", COLLECTED)
    row = rows[0]
    assert (row["ticker"], row["root"], row["cp"], row["strike"]) == ("PANW", "PANW1", "P", 187.5)
    assert (row["bid"], row["ask"], row["delta"], row["open_interest"]) == (3.1, 3.3, -0.4, 7)
    assert set(row) == set(snap.CHAIN_FIELDS) and summary["current_price"] == 190.0


def test_empty_or_odd_payloads_give_no_rows_and_no_crash():
    for odd in ({}, {"data": None}, {"data": {}}, {"data": {"options": None}}, {"data": {"options": []}}):
        rows, summary = snap.trim_chain(odd, "NVDA", COLLECTED)
        assert rows == [] and summary["n_contracts"] == 0 and summary["n_kept"] == 0


# ------------------------------------------------------------------ the 429 back-off path
class FakeGet:
    """Stands in for http_get: pops scripted outcomes (an exception to raise, or a body to return)."""

    def __init__(self, *outcomes):
        self.outcomes, self.calls = list(outcomes), []

    def __call__(self, url, **kwargs):
        self.calls.append((url, kwargs))
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def throttled() -> HttpError:
    return HttpError(429, "https://cdn.cboe.com/x.json", "error code: 1015")


def test_fetch_one_waits_45_seconds_after_each_429_and_then_succeeds():
    fake, sleeps, limiter = FakeGet(throttled(), throttled(), b"{}"), [], object()
    with mock.patch.object(snap, "http_get", fake), mock.patch.object(snap.time, "sleep", sleeps.append):
        body, attempts = snap.fetch_one("NVDA", limiter)
    assert (body, attempts) == (b"{}", 3) and sleeps == [snap.RATE_LIMIT_WAIT_S] * 2 == [45, 45]
    assert len(fake.calls) == 3
    url, kwargs = fake.calls[0]
    assert url == "https://cdn.cboe.com/api/global/delayed_quotes/options/NVDA.json"
    assert kwargs["limiter"] is limiter                           # the shared 1 s spacing is kept
    assert kwargs["extra_headers"]["Referer"] == "https://www.cboe.com/"   # 403 without it


def test_fetch_one_gives_up_after_the_retry_budget():
    fake, sleeps = FakeGet(*[throttled() for _ in range(10)]), []
    with mock.patch.object(snap, "http_get", fake), mock.patch.object(snap.time, "sleep", sleeps.append):
        with _t.assertRaises(HttpError) as ctx:
            snap.fetch_one("NVDA", None)
    assert ctx.exception.status == 429
    assert len(fake.calls) == snap.RATE_LIMIT_RETRIES + 1 and len(sleeps) == snap.RATE_LIMIT_RETRIES


def test_fetch_one_does_not_wait_for_other_errors():
    for status in (403, 404):
        fake, sleeps = FakeGet(HttpError(status, "u")), []
        with mock.patch.object(snap, "http_get", fake), mock.patch.object(snap.time, "sleep", sleeps.append):
            with _t.assertRaises(HttpError) as ctx:
                snap.fetch_one("EA", None)
        assert ctx.exception.status == status and sleeps == [] and len(fake.calls) == 1


def test_snapshot_ticker_logs_every_failure_kind_and_never_raises():
    base = {"run_id": "r", "trigger": "test", "github_run_id": ""}
    good = json.dumps(payload([option(occ("NVDA", date(2026, 11, 20), "C", 100))])).encode()
    cases = {
        "ok": (good, "ok"),
        "empty": (json.dumps(payload([])).encode(), "no_options"),
        "bad_json": (b"<html>maintenance</html>", "error"),
        "not_an_object": (b"[1, 2]", "error"),
        "http_404": (HttpError(404, "u", "not found"), "http_404"),
        "http_429": (throttled(), "http_429"),
        "network": (ConnectionError("reset"), "error"),
    }
    for name, (outcome, status) in cases.items():
        with mock.patch.object(snap, "fetch_one", lambda t, lim, o=outcome: _raise_or_return(o)), \
                mock.patch.object(snap, "now_utc", lambda: COLLECTED):
            rows, log = snap.snapshot_ticker("NVDA", None, base)
        assert log["status"] == status and log["ticker"] == "NVDA", name
        assert (len(rows) == 1) == (status == "ok"), name
        if status != "ok" and status != "no_options":
            assert log["error"], name
    assert log["error"].startswith("ConnectionError")


def _raise_or_return(outcome):
    if isinstance(outcome, Exception):
        raise outcome
    return outcome, 1


def test_snapshot_retries_throttled_tickers_once_after_a_pause():
    calls, sleeps = [], []

    def fake_ticker(ticker, limiter, base_log):
        calls.append(ticker)
        throttled_now = ticker == "BBB" and calls.count("BBB") == 1
        status = "http_429" if throttled_now else "ok"
        row = {"ticker": ticker, "option": f"{ticker}-row"}
        return ([] if throttled_now else [row]), dict(base_log, ticker=ticker, status=status)

    with tempfile.TemporaryDirectory() as tmp, mock.patch.object(snap, "snapshot_ticker", fake_ticker), \
            mock.patch.object(snap.time, "sleep", sleeps.append), \
            mock.patch.object(snap, "log_provenance", lambda *a, **k: None):
        totals = snap.snapshot(["AAA", "BBB", "CCC"], Path(tmp))
    assert calls == ["AAA", "BBB", "CCC", "BBB"] and sleeps == [snap.RETRY_PASS_WAIT_S]
    assert totals["ok"] == 3 and totals["failed"] == 0 and totals["contracts"] == 3


def test_snapshot_does_not_retry_permanent_failures():
    calls, sleeps = [], []

    def fake_ticker(ticker, limiter, base_log):
        calls.append(ticker)
        return [], dict(base_log, ticker=ticker, status="http_403" if ticker == "EA" else "no_options")

    with mock.patch.object(snap, "snapshot_ticker", fake_ticker), mock.patch.object(snap.time, "sleep", sleeps.append):
        totals = snap.snapshot(["EA", "WBD"], dry_run=True)
    assert calls == ["EA", "WBD"] and sleeps == [] and totals["ok"] == 0 and totals["failed"] == 2


def test_main_fails_after_writing_the_log_when_no_ticker_succeeds():
    def blocked(ticker, limiter, base_log):
        return [], dict(base_log, ticker=ticker, status="http_403")

    with tempfile.TemporaryDirectory() as tmp, mock.patch.object(snap, "snapshot_ticker", blocked), \
            mock.patch.object(snap, "log_provenance", lambda *a, **k: None):
        with _t.assertRaises(SystemExit) as ctx:
            snap.main(["--tickers", "AAA", "BBB", "--out", tmp])
        assert "no ticker succeeded (2 failed)" in str(ctx.exception.code)
        assert len(list(Path(tmp).rglob("*_log.csv"))) == 1


def test_main_succeeds_when_some_tickers_fail():
    def mixed(ticker, limiter, base_log):
        ok = ticker == "AAA"
        return ([{"ticker": ticker}] if ok else []), dict(base_log, ticker=ticker,
                                                         status="ok" if ok else "http_404")

    with tempfile.TemporaryDirectory() as tmp, mock.patch.object(snap, "snapshot_ticker", mixed), \
            mock.patch.object(snap, "log_provenance", lambda *a, **k: None):
        snap.main(["--tickers", "AAA", "BBB", "--out", tmp])


# ------------------------------------------------------------------ one request and one row set per ticker
def test_repeated_tickers_are_fetched_and_written_once():
    calls = []

    def fake_ticker(ticker, limiter, base_log):
        calls.append(ticker)
        return ([{"ticker": ticker, "option": f"{ticker}261120C00100000", "root": ticker}],
                dict(base_log, ticker=ticker, status="ok"))

    totals = None
    with mock.patch.object(snap, "snapshot_ticker", fake_ticker):
        totals = snap.snapshot(["NVDA", "QQQ", "NVDA", "SPY", "QQQ"], dry_run=True)
    assert calls == ["NVDA", "QQQ", "SPY"]                          # first-seen order, no repeats
    assert totals == {"run_id": totals["run_id"], "tickers": 3, "ok": 3, "failed": 0, "contracts": 3}


def test_universe_tickers_adds_the_market_proxies_once():
    tickers = snap.universe_tickers()
    assert len(tickers) == len(set(tickers)) and tickers[-2:] == ["QQQ", "SPY"] and "NVDA" in tickers
    assert tickers.count("GOOG") == 1 and tickers.count("GOOGL") == 1     # share classes are separate chains


# ------------------------------------------------------------------ whole run, files on disk
def run_snapshot(responses: dict, out_root: Path, now: datetime, env: dict | None = None):
    """snapshot() with a fake http_get keyed by ticker and a fixed clock; returns (totals, provenance calls)."""
    def fake_get(url, **kwargs):
        ticker = url.rsplit("/", 1)[1].removesuffix(".json")
        outcome = responses[ticker]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    provenance = []
    with mock.patch.object(snap, "http_get", fake_get), mock.patch.object(snap, "now_utc", lambda: now), \
            mock.patch.object(snap.time, "sleep", lambda s: None), \
            mock.patch.object(snap, "log_provenance", lambda *a, **k: provenance.append(a)), \
            mock.patch.dict(os.environ, env or {}, clear=False):
        os.environ.pop("GITHUB_ACTIONS", None) if not env else None
        return snap.snapshot(list(responses), out_root), provenance


def test_snapshot_writes_chain_and_log_files_under_the_new_york_date():
    good = json.dumps(payload([option(occ("NVDA", date(2026, 11, 20), "C", 100)),
                               option(occ("NVDA", date(2026, 11, 20), "P", 100))])).encode()
    responses = {"NVDA": good, "EA": HttpError(403, "u", "forbidden"), "ZZZ": b"not json"}
    late = datetime(2026, 11, 5, 1, 30, 5, tzinfo=UTC)               # 20:30:05 EST on Nov 4
    with tempfile.TemporaryDirectory() as tmp:
        totals, provenance = run_snapshot(responses, Path(tmp), late)
        chains = Path(tmp) / "2026-11-04" / "013005Z_chains.csv.gz"
        log = Path(tmp) / "2026-11-04" / "013005Z_log.csv"
        assert totals["path"] == str(chains) and chains.exists() and log.exists()
        rows = read_gz_csv(chains)
        assert [r["option"] for r in rows] == ["NVDA261120C00100000", "NVDA261120P00100000"]
        assert list(rows[0]) == snap.CHAIN_FIELDS
        status = {r["ticker"]: r["status"] for r in read_plain_csv(log)}
        assert status == {"NVDA": "ok", "EA": "http_403", "ZZZ": "error"}
        assert list(read_plain_csv(log)[0]) == snap.LOG_FIELDS
        assert not list(Path(tmp).rglob("*.tmp"))                    # atomic writes leave no partial files
    assert totals["ok"] == 1 and totals["failed"] == 2 and totals["contracts"] == 2
    assert len(provenance) == 1 and "1/3 tickers ok" in provenance[0][4]


def test_snapshot_in_github_actions_skips_the_provenance_file():
    good = json.dumps(payload([option(occ("NVDA", date(2026, 11, 20), "C", 100))])).encode()
    with tempfile.TemporaryDirectory() as tmp:
        _, provenance = run_snapshot({"NVDA": good}, Path(tmp), COLLECTED, env={"GITHUB_ACTIONS": "true"})
    assert provenance == []


def test_dry_run_fetches_but_writes_nothing():
    good = json.dumps(payload([option(occ("NVDA", date(2026, 11, 20), "C", 100))])).encode()
    with tempfile.TemporaryDirectory() as tmp, mock.patch.object(snap, "http_get", lambda *a, **k: good), \
            mock.patch.object(snap, "now_utc", lambda: COLLECTED), \
            mock.patch.object(snap, "log_provenance", lambda *a, **k: _t.fail("dry run must not log")):
        totals = snap.snapshot(["NVDA"], Path(tmp), dry_run=True)
        assert totals["ok"] == 1 and "path" not in totals and list(Path(tmp).iterdir()) == []
