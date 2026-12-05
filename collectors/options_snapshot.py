"""Snapshot Cboe's delayed option chains for every ticker in the universe.

Why: the live test compares our predicted earnings-day move with the move the
options market implies just before each release. Nobody publishes those
pre-release chains for free, so we record them ourselves. The GitHub Actions
workflow (.github/workflows/options-snapshot.yml) runs this at 19:37 and 21:23
UTC on weekdays (2:37 and 4:23 pm EST) and commits the output, so each commit's
timestamp shows when the quotes were captured.

Source: https://cdn.cboe.com/api/global/delayed_quotes/options/{TICKER}.json
(no key; quotes are delayed about 15 minutes). Its clocks are not labelled:
the top-level `timestamp` is UTC, while every `last_trade_time` is US Eastern
(checked on NVDA and QCOM, 2026-11-04). We store both, plus our own collection
time, so later code can reject stale or post-release quotes (EDGE_CASES F.33).

Output (one pair of files per run, so concurrent runs never edit the same file):
  data/live/options/YYYY-MM-DD/HHMMSSZ_chains.csv.gz  trimmed chains, one row per contract
  data/live/options/YYYY-MM-DD/HHMMSSZ_log.csv        one row per ticker: status, spot, clocks
The folder date is the US Eastern trading date of the run.

Trimming keeps the repository small (EDGE_CASES G.44): expiries at most 45
days after the snapshot and strikes within +-30% of the underlying price.

A failed ticker (HTTP 404, no options, bad JSON) is logged and skipped; it
never stops the run (EDGE_CASES F.35).

Two quirks seen on the first test run (2026-11-04):
  * Cboe's CDN (Cloudflare) answers HTTP 429 "error code: 1015" after about 100
    quick requests; the block clears within a minute. So requests are spaced
    1 s apart, a 429 waits 45 s and retries, and failures get a second pass.
  * Some chains are regenerated only once a day at Cboe's end (MELI, ALNY,
    INSM, AZN, CCEP, FER had a 06:05 ET timestamp and last trades from the
    previous close). Cache-busting does not help (Last-Modified is at the
    origin). The log's `cboe_lag_min` column records how old each file was, so
    stale chains can be flagged later instead of silently used.

Run:  python -m collectors.options_snapshot [--tickers NVDA QCOM] [--out DIR] [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import os
import time
from datetime import date, datetime, timedelta
from pathlib import Path

from .common import (CBOE_HEADERS, CONFIG, ET, LIVE, UTC, HttpError, RateLimiter, http_get,
                     log_provenance, now_utc, read_csv, utc_stamp, write_csv)

URL = "https://cdn.cboe.com/api/global/delayed_quotes/options/{ticker}.json"
EXTRA_TICKERS = ["QQQ", "SPY"]   # market proxies (beta, abnormal moves)
MAX_DAYS_OUT = 45                # keep expiries <= 45 calendar days after the snapshot
STRIKE_BAND = 0.30               # keep strikes within +-30% of the underlying price
REQUEST_SPACING_S = 1.0          # Cboe's CDN rate-limits bursts of ~100 requests
RATE_LIMIT_WAIT_S = 45           # wait after an HTTP 429 before retrying the same ticker
RATE_LIMIT_RETRIES = 3
RETRY_PASS_WAIT_S = 60           # pause before the second pass over failed tickers

CHAIN_FIELDS = [
    "collected_at_utc", "cboe_timestamp_utc", "ticker", "option", "root", "expiry", "cp",
    "strike", "bid", "ask", "bid_size", "ask_size", "iv", "delta", "gamma", "vega", "theta",
    "theo", "open_interest", "volume", "last_trade_price", "last_trade_time_et",
]
LOG_FIELDS = [
    "run_id", "trigger", "github_run_id", "collected_at_utc", "cboe_timestamp_utc", "ticker",
    "status", "current_price", "bid", "ask", "open", "high", "low", "close", "prev_day_close",
    "volume", "iv30", "underlying_last_trade_et", "latest_option_trade_et", "cboe_lag_min",
    "n_contracts", "n_kept", "n_expiries_kept", "bytes", "attempts", "seconds", "error",
]
# Copied as they are from Cboe's `data` object into every ticker's log row.
UNDERLYING_FIELDS = ["current_price", "bid", "ask", "open", "high", "low", "close",
                     "prev_day_close", "volume", "iv30"]


def universe_tickers() -> list[str]:
    """Every ticker in config/universe.csv plus the market proxies, in a stable order."""
    tickers = [row["ticker"] for row in read_csv(CONFIG / "universe.csv")]
    return tickers + [t for t in EXTRA_TICKERS if t not in tickers]


def parse_occ(symbol: str) -> tuple[str, date, str, float]:
    """Split an OCC option symbol into (root, expiry, C/P, strike).

    The format is root + YYMMDD + C/P + strike x 1000 (8 digits), parsed from the
    right so adjusted roots such as 'NVDA1' also work:
    'NVDA261104C00120000' -> ('NVDA', date(2026, 11, 4), 'C', 120.0).
    Anything that is not such a symbol (None, too short, bad date) raises ValueError.
    """
    if not isinstance(symbol, str) or len(symbol) < 16:     # 1-character root + 15 fixed characters
        raise ValueError(f"not an OCC option symbol: {symbol!r}")
    root, yymmdd, cp, strike = symbol[:-15], symbol[-15:-9], symbol[-9], symbol[-8:]
    if not root or cp not in ("C", "P") or not (yymmdd.isdigit() and strike.isdigit()):
        raise ValueError(f"not an OCC option symbol: {symbol!r}")
    expiry = date(2000 + int(yymmdd[:2]), int(yymmdd[2:4]), int(yymmdd[4:]))
    return root, expiry, cp, int(strike) / 1000


def cboe_time_to_utc(stamp: str | None) -> str:
    """Cboe's top-level 'YYYY-MM-DD HH:MM:SS' is UTC; return it as ISO-8601 with a Z.

    Only this top-level clock is UTC; every per-option and underlying `last_trade_time` is
    US Eastern and is stored untouched in the *_et columns. An unreadable stamp gives ""
    (the chain is still saved, just without a lag) instead of losing the whole ticker.
    """
    if not stamp:
        return ""
    try:
        parsed = datetime.fromisoformat(str(stamp).strip())
    except ValueError:
        return ""
    # A stamp without a zone is taken as UTC (Cboe's top-level clock), not as local time.
    parsed = parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC)
    return parsed.strftime("%Y-%m-%dT%H:%M:%SZ")


def trim_chain(payload: dict, ticker: str, collected_at: datetime) -> tuple[list[dict], dict]:
    """Turn one Cboe JSON payload into trimmed contract rows plus a per-ticker summary."""
    data = payload.get("data") or {}
    options = data.get("options") or []
    spot = data.get("current_price") or data.get("close") or data.get("prev_day_close")
    # Expiries are US exchange dates, so the 45-day window starts at the New York calendar day,
    # which differs from the UTC day in the evening.
    snap_day = collected_at.astimezone(ET).date()
    last_expiry = snap_day + timedelta(days=MAX_DAYS_OUT)
    collected = utc_stamp(collected_at)
    cboe_ts = cboe_time_to_utc(payload.get("timestamp"))

    rows, expiries, latest_trade = [], set(), ""
    for opt in options:
        trade_time = str(opt.get("last_trade_time") or "")
        # Taken over every contract, also those trimmed away below, so the log shows how fresh the
        # whole chain is. The stamps are ISO text, so max() on strings is chronological.
        latest_trade = max(latest_trade, trade_time)
        try:
            root, expiry, cp, strike = parse_occ(opt["option"])
        except (KeyError, ValueError):
            continue
        if expiry < snap_day or expiry > last_expiry:
            continue
        # With no underlying price at all the band cannot be applied, so every strike is kept.
        if spot and round(abs(strike / spot - 1), 9) > STRIKE_BAND:    # rounding: 130/100-1 is 0.30000000000000004
            continue
        expiries.add(expiry)
        rows.append({
            "collected_at_utc": collected, "cboe_timestamp_utc": cboe_ts, "ticker": ticker,
            "option": opt["option"], "root": root, "expiry": expiry.isoformat(), "cp": cp,
            "strike": strike, "bid": opt.get("bid"), "ask": opt.get("ask"),
            "bid_size": opt.get("bid_size"), "ask_size": opt.get("ask_size"),
            "iv": opt.get("iv"), "delta": opt.get("delta"), "gamma": opt.get("gamma"),
            "vega": opt.get("vega"), "theta": opt.get("theta"), "theo": opt.get("theo"),
            "open_interest": opt.get("open_interest"), "volume": opt.get("volume"),
            "last_trade_price": opt.get("last_trade_price"), "last_trade_time_et": trade_time,
        })

    # Minutes between Cboe's file clock and our download, i.e. how old the quotes are: a large value
    # flags a stale chain (some are regenerated only once a day, see the module docstring). Blank
    # if the stamp is unknown.
    lag = ""
    if cboe_ts:
        cboe_dt = datetime.strptime(cboe_ts, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)
        lag = round((collected_at - cboe_dt).total_seconds() / 60, 1)
    summary = {k: data.get(k) for k in UNDERLYING_FIELDS}
    summary.update({
        "collected_at_utc": collected, "cboe_timestamp_utc": cboe_ts,
        "underlying_last_trade_et": data.get("last_trade_time") or "",
        "latest_option_trade_et": latest_trade, "cboe_lag_min": lag,
        "n_contracts": len(options), "n_kept": len(rows), "n_expiries_kept": len(expiries),
    })
    return rows, summary


def fetch_one(ticker: str, limiter: RateLimiter) -> tuple[bytes, int]:
    """GET one chain, waiting out Cloudflare's short 429 blocks. Returns (body, attempts)."""
    # Attempt 1 is the first try; up to RATE_LIMIT_RETRIES more follow a 429. http_get's own
    # back-off lasts seconds, far less than the minute a Cloudflare block takes to clear, so the
    # real wait for a 429 is the sleep below.
    for attempt in range(1, RATE_LIMIT_RETRIES + 2):
        try:
            return http_get(URL.format(ticker=ticker), limiter=limiter, retries=2,
                            timeout=60, extra_headers=CBOE_HEADERS), attempt
        except HttpError as err:
            if err.status != 429 or attempt > RATE_LIMIT_RETRIES:
                raise
            time.sleep(RATE_LIMIT_WAIT_S)
    raise RuntimeError("unreachable")


def snapshot_ticker(ticker: str, limiter: RateLimiter, base_log: dict) -> tuple[list[dict], dict]:
    """Fetch and trim one ticker; every failure is caught and recorded in the log row."""
    log = dict(base_log, ticker=ticker)
    rows: list[dict] = []
    t0 = time.monotonic()
    try:
        body, attempts = fetch_one(ticker, limiter)
        # collected_at is taken per ticker, after its download, so it dates each chain; the run's
        # start time only names the run (run_id) and the output files.
        rows, summary = trim_chain(json.loads(body), ticker, now_utc())
        log.update(summary, bytes=len(body), attempts=attempts,
                   status="ok" if rows else "no_options")
    except HttpError as err:
        log.update(status=f"http_{err.status}", error=str(err)[:200])
    except Exception as err:  # noqa: BLE001 - one bad ticker must never stop the run
        log.update(status="error", error=f"{type(err).__name__}: {err}"[:200])
    log["seconds"] = round(time.monotonic() - t0, 2)
    return rows, log


def snapshot(tickers: list[str], out_root: Path = LIVE / "options", dry_run: bool = False) -> dict:
    """Fetch every ticker, retry the failures once, write the chain and log files."""
    tickers = list(dict.fromkeys(tickers))    # a repeated ticker would be written twice
    started = now_utc()
    run_id = started.strftime("%Y-%m-%dT%H%M%SZ")
    trigger = os.environ.get("GITHUB_EVENT_NAME", "local")
    base_log = {"run_id": run_id, "trigger": trigger,
                "github_run_id": os.environ.get("GITHUB_RUN_ID", "")}
    limiter = RateLimiter(REQUEST_SPACING_S)

    results: dict[str, tuple[list[dict], dict]] = {}
    for ticker in tickers:
        results[ticker] = snapshot_ticker(ticker, limiter, base_log)
    # The second pass is only for failures that may be transient (network error, 429, 5xx); a
    # 404 or a chain with no options is a final answer.
    retry = [t for t, (_, log) in results.items()
             if log["status"] in ("error", "http_429") or log["status"].startswith("http_5")]
    if retry:
        time.sleep(RETRY_PASS_WAIT_S)
        for ticker in retry:
            results[ticker] = snapshot_ticker(ticker, limiter, base_log)

    chain_rows = [row for t in tickers for row in results[t][0]]
    log_rows = [results[t][1] for t in tickers]
    ok = sum(r["status"] == "ok" for r in log_rows)
    totals = {"run_id": run_id, "tickers": len(tickers), "ok": ok,
              "failed": len(tickers) - ok, "contracts": len(chain_rows)}
    if dry_run:
        return totals

    # The folder is the New York date of the run; the file name carries its UTC start time (the Z).
    day_dir = out_root / started.astimezone(ET).date().isoformat()
    stem = started.strftime("%H%M%SZ")
    chains = day_dir / f"{stem}_chains.csv.gz"
    write_csv(chains, chain_rows, CHAIN_FIELDS)
    write_csv(day_dir / f"{stem}_log.csv", log_rows, LOG_FIELDS)
    totals["path"] = str(chains)
    if os.environ.get("GITHUB_ACTIONS") != "true":
        # In Actions the per-run *_log.csv is the provenance record; only data/live/ is committed.
        log_provenance("options_snapshot", "Cboe delayed quotes (cdn.cboe.com)", len(chain_rows),
                       chains, f"{ok}/{len(tickers)} tickers ok; trigger={trigger}")
    return totals


def main(argv: list[str] | None = None) -> None:
    """Take one snapshot of every ticker's option chain and print the totals as JSON."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--tickers", nargs="*", help="default: universe + QQQ, SPY")
    parser.add_argument("--out", type=Path, default=LIVE / "options")
    parser.add_argument("--dry-run", action="store_true", help="fetch but write nothing")
    args = parser.parse_args(argv)
    totals = snapshot(args.tickers or universe_tickers(), args.out, args.dry_run)
    print(json.dumps(totals))
    # Every ticker failing means the source is blocked (Cboe returned 403 for 16 days from
    # 2026-11-19 while the runs stayed green). The log is written first, then the run fails.
    if totals["ok"] == 0:
        raise SystemExit(f"no ticker succeeded ({totals['failed']} failed); see the run's _log.csv")


if __name__ == "__main__":
    main()
