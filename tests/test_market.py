"""Tests for collectors/market.py (VIX, FRED) and collectors/prices_cboe.py (Cboe daily bars).

Everything runs on small synthetic inputs and temporary folders: no network, and nothing
is ever written to the project's real data/ folder (provenance logging is replaced by a
list). The formats mirror what the real hosts returned on 2026-11-04.
"""
import gzip
import json
import os
import time

import pytest

from collectors import market, prices_cboe
from collectors.common import HttpError, read_csv


@pytest.fixture(autouse=True)
def no_real_provenance(monkeypatch):
    """Capture provenance lines instead of appending to data/_provenance.csv."""
    calls = []

    def fake(dataset, source, rows, path, notes=""):
        calls.append({"dataset": dataset, "rows": rows, "path": str(path), "notes": notes})

    monkeypatch.setattr(market, "log_provenance", fake)
    monkeypatch.setattr(prices_cboe, "log_provenance", fake)
    return calls


# --------------------------------------------------------------------------------- VIX
VIX_TEXT = (
    "DATE,OPEN,HIGH,LOW,CLOSE\n"
    "01/03/1990,18.190000,18.190000,18.190000,18.190000\n"
    "01/02/1990,17.240000,17.240000,17.240000,17.240000\n"     # out of order on purpose
    "11/03/2026,21.660000,21.910000,20.290000,20.830000\n"
)


def test_parse_vix_converts_us_dates_to_iso_and_sorts():
    rows = market.parse_vix(VIX_TEXT)
    assert [r["date"] for r in rows] == ["1990-01-02", "1990-01-03", "2026-11-03"]
    assert rows[-1] == {"date": "2026-11-03", "open": 21.66, "high": 21.91, "low": 20.29,
                        "close": 20.83}


def test_parse_vix_tolerates_bom_blank_lines_and_header_case():
    text = "﻿date,open,high,low,close\n\n12/31/2025,14.0,15.0,13.5,14.2\n\n"
    rows = market.parse_vix(text)
    assert rows == [{"date": "2025-12-31", "open": 14.0, "high": 15.0, "low": 13.5,
                     "close": 14.2}]


@pytest.mark.parametrize("bad_line", [
    "11/03/2026,0.0,21.9,20.3,20.8",       # zero level
    "11/03/2026,21.6,21.9,20.3,-1.0",      # negative level
    "11/03/2026,21.6,21.9,20.3,abc",       # not a number
    "13/45/2026,21.6,21.9,20.3,20.8",      # impossible date
    "11/03/2026,21.6,21.9,20.3,",          # empty value
])
def test_parse_vix_rejects_bad_rows_instead_of_dropping_them(bad_line):
    with pytest.raises(ValueError):
        market.parse_vix("DATE,OPEN,HIGH,LOW,CLOSE\n" + bad_line + "\n")


@pytest.mark.parametrize("bad_value", ["inf", "-inf", "nan", "NaN"])
def test_parse_rejects_non_finite_levels(bad_value):
    with pytest.raises(ValueError):
        market.parse_vix(f"DATE,OPEN,HIGH,LOW,CLOSE\n11/03/2026,1,1,1,{bad_value}\n")
    if bad_value.lower() != "nan":              # FRED treats NaN/nan as a missing observation
        with pytest.raises(ValueError):
            market.parse_fred(f"observation_date,NASDAQ100\n2026-11-03,{bad_value}\n")


def test_parse_vix_rejects_a_row_with_missing_fields_and_ignores_extra_columns():
    with pytest.raises(ValueError):             # short row: HIGH, LOW, CLOSE empty
        market.parse_vix("DATE,OPEN,HIGH,LOW,CLOSE\n11/03/2026,21.6\n")
    rows = market.parse_vix("DATE,OPEN,HIGH,LOW,CLOSE,NOTE\n11/03/2026,1,2,0.5,1.5,x\n")
    assert rows == [{"date": "2026-11-03", "open": 1.0, "high": 2.0, "low": 0.5, "close": 1.5}]


def test_parse_vix_rejects_unknown_header_and_duplicate_dates():
    with pytest.raises(ValueError, match="header"):
        market.parse_vix("Date,Price\n01/02/1990,17.2\n")
    dup = "DATE,OPEN,HIGH,LOW,CLOSE\n01/02/1990,1,1,1,1\n01/02/1990,2,2,2,2\n"
    with pytest.raises(ValueError, match="duplicate"):
        market.parse_vix(dup)


# -------------------------------------------------------------------------------- FRED
def test_parse_fred_skips_dot_and_empty_missing_values_and_counts_them():
    text = ("observation_date,NASDAQ100\n"
            "2026-10-30,28384.850\n"
            "2026-11-02,.\n"                      # documented FRED marker
            "2026-11-03,28180.260\n"
            "2026-11-04,\n")                      # what the live file actually uses
    rows, missing = market.parse_fred(text)
    assert rows == [{"date": "2026-10-30", "close": 28384.85},
                    {"date": "2026-11-03", "close": 28180.26}]
    assert missing == 2


def test_parse_fred_accepts_the_older_DATE_header():
    rows, missing = market.parse_fred("DATE,NASDAQ100\n1986-01-02,131.25\n1986-01-03,.\n")
    assert rows == [{"date": "1986-01-02", "close": 131.25}]
    assert missing == 1


def test_parse_fred_rejects_wrong_series_zero_values_and_duplicates():
    with pytest.raises(ValueError, match="header"):
        market.parse_fred("observation_date,SP500\n2026-11-03,6000\n")
    with pytest.raises(ValueError):
        market.parse_fred("observation_date,NASDAQ100\n2026-11-03,0\n")
    with pytest.raises(ValueError, match="duplicate"):
        market.parse_fred("observation_date,NASDAQ100\n2026-11-03,1\n2026-11-03,2\n")


def test_parse_fred_sorts_by_date():
    rows, _ = market.parse_fred("DATE,NASDAQ100\n2020-01-03,2\n2020-01-02,1\n")
    assert [r["date"] for r in rows] == ["2020-01-02", "2020-01-03"]


# ------------------------------------------------------------------------- collectors
class FakeLimiter:
    def wait(self):
        pass


def test_collect_vix_and_nasdaq100_write_files_and_log_provenance(
        tmp_path, monkeypatch, no_real_provenance):
    bodies = {market.VIX_URL: VIX_TEXT.encode(),
              market.FRED_URL.format(series="NASDAQ100"):
                  b"observation_date,NASDAQ100\n2026-11-02,.\n2026-11-03,28180.26\n"}
    monkeypatch.setattr(market, "http_get", lambda url, **kw: bodies[url])

    assert market.collect_vix(tmp_path, FakeLimiter()) == 3
    assert market.collect_nasdaq100(tmp_path, FakeLimiter()) == 1

    vix = read_csv(tmp_path / "vix.csv")
    assert list(vix[0]) == ["date", "open", "high", "low", "close"]
    assert vix[0]["date"] == "1990-01-02" and float(vix[-1]["close"]) == 20.83
    ndx = read_csv(tmp_path / "nasdaq100.csv")
    assert ndx == [{"date": "2026-11-03", "close": "28180.26"}]
    datasets = {c["dataset"]: c for c in no_real_provenance}
    assert datasets["market_vix"]["rows"] == 3
    assert "1 days without a value skipped" in datasets["market_nasdaq100"]["notes"]


def test_empty_download_is_an_error_not_an_empty_file(tmp_path, monkeypatch):
    monkeypatch.setattr(market, "http_get", lambda url, **kw: b"DATE,OPEN,HIGH,LOW,CLOSE\n")
    with pytest.raises(ValueError, match="zero rows"):
        market.collect_vix(tmp_path, FakeLimiter())
    assert not (tmp_path / "vix.csv").exists()


def test_main_keeps_the_good_series_and_exits_nonzero_when_one_fails(tmp_path, monkeypatch):
    def fake_get(url, **kw):
        if "fredgraph" in url:
            raise HttpError(500, url)
        return VIX_TEXT.encode()

    monkeypatch.setattr(market, "http_get", fake_get)
    with pytest.raises(SystemExit) as exit_info:
        market.main(["--out", str(tmp_path)])
    assert exit_info.value.code == 1
    assert (tmp_path / "vix.csv").exists()
    assert not (tmp_path / "nasdaq100.csv").exists()


def history_text(first_year, last_year):
    """VIX text with one row per year, so series of different length are easy to build."""
    return "DATE,OPEN,HIGH,LOW,CLOSE\n" + "".join(
        f"01/04/{y},10,12,9,11\n" for y in range(first_year, last_year + 1))


def test_a_shorter_download_never_replaces_a_stored_series(tmp_path, monkeypatch):
    body = {"text": history_text(1990, 2026)}
    monkeypatch.setattr(market, "http_get", lambda url, **kw: body["text"].encode())
    assert market.collect_vix(tmp_path, FakeLimiter()) == 37
    before = read_csv(tmp_path / "vix.csv")

    for truncated in (history_text(2017, 2026),       # later first date (a "last ten years" feed)
                      history_text(1990, 2020),       # ends earlier
                      history_text(1990, 2026).replace("01/04/2000,10,12,9,11\n", "")
                                              .replace("01/04/2001,10,12,9,11\n", "")):  # 2 rows lost
        body["text"] = truncated
        with pytest.raises(ValueError, match="shorter"):
            market.collect_vix(tmp_path, FakeLimiter())
        assert read_csv(tmp_path / "vix.csv") == before          # the good file is untouched

    body["text"] = history_text(1989, 2027)                      # longer: a normal refresh
    assert market.collect_vix(tmp_path, FakeLimiter()) == 39


def test_a_tiny_loss_of_rows_is_tolerated_and_the_nasdaq100_file_is_guarded_too(
        tmp_path, monkeypatch):
    days = [f"2020-{m:02d}-{d:02d}" for m in range(1, 11) for d in range(1, 29)]   # 280 rows
    text = lambda rows: "observation_date,NASDAQ100\n" + "".join(  # noqa: E731
        f"{day},{100 + i}\n" for i, day in enumerate(rows))
    body = {"text": text(days)}
    monkeypatch.setattr(market, "http_get", lambda url, **kw: body["text"].encode())
    assert market.collect_nasdaq100(tmp_path, FakeLimiter()) == 280
    body["text"] = text(days[:100] + days[102:])                 # 2 of 280 rows missing: < 1 %
    assert market.collect_nasdaq100(tmp_path, FakeLimiter()) == 278
    body["text"] = text(days[:100] + days[110:])                 # 12 rows missing: truncated
    with pytest.raises(ValueError, match="shorter"):
        market.collect_nasdaq100(tmp_path, FakeLimiter())
    assert len(read_csv(tmp_path / "nasdaq100.csv")) == 278


def test_main_writes_both_series_and_returns_normally(tmp_path, monkeypatch, capsys):
    def fake_get(url, **kw):
        return (b"observation_date,NASDAQ100\n2026-11-03,28180.26\n" if "fredgraph" in url
                else VIX_TEXT.encode())

    monkeypatch.setattr(market, "http_get", fake_get)
    market.main(["--out", str(tmp_path)])                        # no SystemExit
    assert sorted(p.name for p in tmp_path.iterdir()) == ["nasdaq100.csv", "vix.csv"]
    out = capsys.readouterr().out
    assert "vix: 3 rows" in out and "nasdaq100: 1 rows" in out


# ----------------------------------------------------------------------- Cboe history
PAYLOAD = {
    "timestamp": "2026-11-04 12:15:59", "symbol": "QCOM",
    "data": [
        {"date": "2004-01-06", "volume": 32325200, "open": 27.24, "high": 27.42, "low": 26.88,
         "close": 27.11},
        {"date": "2004-01-02", "volume": 27410000, "open": 27.01, "high": 27.5, "low": 26.67,
         "close": 26.81},
        {"date": "2004-01-05", "volume": 1, "open": 1.0, "high": 1.0, "low": 1.0, "close": 0},
        {"date": "2004-01-07", "volume": 5, "open": 1.0, "high": 1.0, "low": 1.0, "close": None},
        {"date": "not-a-date", "close": 5.0},
        {"volume": 5, "close": 5.0},
        {"date": "2004-01-06", "volume": 99, "open": 27.0, "high": 27.5, "low": 26.9,
         "close": 27.2},                                   # duplicate date: last one wins
    ],
}


def test_parse_history_sorts_dedupes_and_drops_unusable_bars():
    rows = prices_cboe.parse_history(PAYLOAD)
    assert [r["date"] for r in rows] == ["2004-01-02", "2004-01-06"]
    assert rows[1]["close"] == 27.2 and rows[1]["volume"] == 99
    assert rows[0] == {"date": "2004-01-02", "open": 27.01, "high": 27.5, "low": 26.67,
                       "close": 26.81, "volume": 27410000}
    assert prices_cboe.parse_history({}) == []
    assert prices_cboe.parse_history({"data": None}) == []


def test_is_fresh_uses_file_age_and_zero_means_always_refetch(tmp_path):
    path = tmp_path / "A.csv.gz"
    assert not prices_cboe.is_fresh(path, 12)               # no file
    path.write_bytes(b"x")
    assert prices_cboe.is_fresh(path, 12)
    assert not prices_cboe.is_fresh(path, 0)                # --max-age-hours 0
    old = time.time() - 13 * 3600
    os.utime(path, (old, old))
    assert not prices_cboe.is_fresh(path, 12)               # 13 h old
    assert prices_cboe.is_fresh(path, 24)


def test_fetch_one_waits_45s_on_429_then_succeeds(monkeypatch):
    waits, attempts = [], []

    def fake_get(url, **kw):
        attempts.append(url)
        if len(attempts) < 3:
            raise HttpError(429, url, "error code: 1015")
        return b'{"data": []}'

    monkeypatch.setattr(prices_cboe, "http_get", fake_get)
    monkeypatch.setattr(prices_cboe.time, "sleep", waits.append)
    assert prices_cboe.fetch_one("AAPL", FakeLimiter()) == {"data": []}
    assert waits == [prices_cboe.RATE_LIMIT_WAIT_S] * 2 and len(attempts) == 3
    assert prices_cboe.RATE_LIMIT_WAIT_S == 45


def test_fetch_one_gives_up_after_the_retry_budget_and_never_retries_403(monkeypatch):
    waits, calls = [], []

    def always_429(url, **kw):
        calls.append(url)
        raise HttpError(429, url)

    monkeypatch.setattr(prices_cboe, "http_get", always_429)
    monkeypatch.setattr(prices_cboe.time, "sleep", waits.append)
    with pytest.raises(HttpError):
        prices_cboe.fetch_one("AAPL", FakeLimiter())
    assert len(calls) == prices_cboe.RATE_LIMIT_RETRIES + 1
    assert len(waits) == prices_cboe.RATE_LIMIT_RETRIES

    calls.clear(), waits.clear()
    monkeypatch.setattr(prices_cboe, "http_get",
                        lambda url, **kw: (calls.append(url), (_ for _ in ()).throw(
                            HttpError(403, url)))[1])
    with pytest.raises(HttpError):
        prices_cboe.fetch_one("EA", FakeLimiter())
    assert len(calls) == 1 and waits == []


def test_run_writes_good_tickers_skips_403_and_empty_and_is_resumable(
        tmp_path, monkeypatch, no_real_provenance):
    def fake_fetch(ticker, limiter):
        if ticker == "EA":
            raise HttpError(403, "url")                       # delisted
        if ticker == "NONE":
            return {"timestamp": "x", "data": []}             # nothing to store
        if ticker == "BOOM":
            raise RuntimeError("bad json")                    # one bad ticker must not stop us
        return PAYLOAD

    monkeypatch.setattr(prices_cboe, "fetch_one", fake_fetch)
    result = prices_cboe.run(["QCOM", "EA", "NONE", "BOOM", "NVDA"], tmp_path, 12)
    assert result["fetched"] == 2 and result["failed"] == 3 and result["skipped_fresh"] == 0
    assert result["failures"] == {"EA": "HTTP 403", "NONE": "HTTP 404", "BOOM": "RuntimeError"}

    rows = read_csv(tmp_path / "QCOM.csv.gz")
    assert [r["date"] for r in rows] == ["2004-01-02", "2004-01-06"]
    assert list(rows[0]) == prices_cboe.FIELDS
    assert sorted(p.name for p in tmp_path.iterdir()) == ["NVDA.csv.gz", "QCOM.csv.gz"]
    with gzip.open(tmp_path / "QCOM.csv.gz", "rt") as fh:    # a real, complete gzip file
        assert fh.read().startswith("date,open,high,low,close,volume")

    notes = [c["notes"] for c in no_real_provenance if c["path"].endswith("EA.csv.gz")]
    assert notes == ["SKIPPED: HTTP 403"]

    # second run: fresh files are skipped, only the failures are tried again
    again = prices_cboe.run(["QCOM", "NVDA", "EA"], tmp_path, 12)
    assert again["skipped_fresh"] == 2 and again["fetched"] == 0 and again["failed"] == 1
    # --max-age-hours 0 refetches everything that works
    forced = prices_cboe.run(["QCOM", "NVDA"], tmp_path, 0)
    assert forced["fetched"] == 2 and forced["skipped_fresh"] == 0


def test_failed_refresh_does_not_clobber_an_existing_file(tmp_path, monkeypatch):
    prices_cboe.write_atomic(tmp_path / "QCOM.csv.gz", prices_cboe.parse_history(PAYLOAD))
    before = read_csv(tmp_path / "QCOM.csv.gz")

    def boom(ticker, limiter):
        raise HttpError(500, "url")

    monkeypatch.setattr(prices_cboe, "fetch_one", boom)
    prices_cboe.run(["QCOM"], tmp_path, 0)
    assert read_csv(tmp_path / "QCOM.csv.gz") == before


def test_parse_history_rejects_non_finite_closes_and_malformed_bars():
    payload = {"data": [
        {"date": "2024-01-02", "close": float("inf")},
        {"date": "2024-01-03", "close": float("nan")},
        {"date": "2024-01-04", "close": "12.5"},               # numeric text is fine
        {"date": "2024-01-05", "close": "n/a"},
        "not a bar", None, 7,
        {"date": "2024-13-45", "close": 5.0},                  # impossible date
    ]}
    rows = prices_cboe.parse_history(payload)
    assert [(r["date"], r["close"]) for r in rows] == [("2024-01-04", 12.5)]


def test_run_logs_how_many_bars_were_dropped(tmp_path, monkeypatch, no_real_provenance):
    monkeypatch.setattr(prices_cboe, "fetch_one", lambda ticker, limiter: PAYLOAD)
    prices_cboe.run(["QCOM"], tmp_path, 12)
    note = next(c["notes"] for c in no_real_provenance if c["path"].endswith("QCOM.csv.gz"))
    # PAYLOAD has 7 bars: 2 usable dates remain (2 unusable closes, 2 malformed, 1 duplicate date)
    assert "2004-01-02..2004-01-06" in note and "5 unusable bars dropped" in note


def test_write_atomic_replaces_the_file_and_leaves_no_temporary_one(tmp_path):
    path = tmp_path / "QCOM.csv.gz"
    prices_cboe.write_atomic(path, [{"date": "2024-01-02", "open": 1, "high": 1, "low": 1,
                                     "close": 1, "volume": 1}])
    first = read_csv(path)
    n = prices_cboe.write_atomic(path, prices_cboe.parse_history(PAYLOAD))
    assert n == 2 and read_csv(path) != first
    assert [p.name for p in tmp_path.iterdir()] == ["QCOM.csv.gz"]


def test_main_passes_tickers_and_max_age_to_run_and_prints_json(tmp_path, monkeypatch, capsys):
    seen = {}

    def fake_run(tickers, out_dir, max_age_hours):
        seen.update(tickers=tickers, out_dir=out_dir, max_age=max_age_hours)
        return {"fetched": 0, "failures": {}}

    monkeypatch.setattr(prices_cboe, "run", fake_run)
    monkeypatch.setattr(prices_cboe, "universe_tickers", lambda: ["AAA", "BBB", "QQQ", "SPY"])
    prices_cboe.main(["--tickers", "QCOM", "NVDA", "--out", str(tmp_path),
                      "--max-age-hours", "0"])
    assert seen == {"tickers": ["QCOM", "NVDA"], "out_dir": tmp_path, "max_age": 0.0}
    assert json.loads(capsys.readouterr().out.strip().splitlines()[-1])["fetched"] == 0

    prices_cboe.main(["--out", str(tmp_path)])                    # default: the whole universe
    assert seen["tickers"] == ["AAA", "BBB", "QQQ", "SPY"] and seen["max_age"] == 12.0
