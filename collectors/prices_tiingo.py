"""Download daily prices (raw and split/dividend-adjusted) from Tiingo.

Returns are computed from the adjusted closes; option strikes are compared with
the raw closes (EDGE_CASES C.15), so both are kept.

Tiingo's free tier allows 50 requests/hour, 1,000/day and 500 unique symbols a
month (EDGE_CASES G.38). Requests are therefore spaced 75 s apart and the job is
resumable: a ticker whose file already reaches the requested end date is
skipped, and `--update` fetches only the days after a file's last date. An
HTTP 429 (allocation used up) waits 15 minutes and tries again.

The key travels in the Authorization header, never in the URL, so it cannot
leak into logs or the provenance file.

Output: data/raw/prices/tiingo/{TICKER}.csv.gz with Tiingo's columns
  date, open, high, low, close, volume, adjOpen, adjHigh, adjLow, adjClose,
  adjVolume, divCash, splitFactor
Tickers are Tiingo's (GOOG and GOOGL are separate share classes; events use GOOGL).

Run:  python -m collectors.prices_tiingo [--tickers QCOM APP] [--start 2003-01-01]
                                          [--update] [--spacing 75]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import zlib
from datetime import date, timedelta
from pathlib import Path

from .common import (CONFIG, RAW, HttpError, RateLimiter, http_get, log_provenance,
                     read_csv, write_csv)

OUT_DIR = RAW / "prices" / "tiingo"
URL = "https://api.tiingo.com/tiingo/daily/{ticker}/prices?startDate={start}&endDate={end}&format=json"
FIELDS = ["date", "open", "high", "low", "close", "volume", "adjOpen", "adjHigh", "adjLow",
          "adjClose", "adjVolume", "divCash", "splitFactor"]
DEFAULT_START = "2003-01-01"   # >= 250 sessions before the first Item 2.02 events (Aug 2004)
EXTRA_TICKERS = ["QQQ", "SPY"]
QUOTA_WAIT_S = 15 * 60
QUOTA_RETRIES = 4

# Live-window reporters first (RESOURCES.md F), so baseline predictions can start early.
PRIORITY = """QCOM APP MELI ARM QQQ SPY ABNB AXON MCHP MNST TEAM VRSK CHTR MRNA CEG RKLB TTWO
CRWV CSCO AMAT NBIS NVDA PDD PANW CPRT INTU ROST WMT ADI ADSK WDAY ZS CRWD MRVL ADBE SNPS
AVGO COST""".split()


def api_key() -> str:
    key = os.environ.get("TIINGO_API_KEY", "")
    if not key:
        sys.exit("TIINGO_API_KEY is not set (add it to .env)")
    return key


def ordered_tickers() -> list[str]:
    """Universe + market proxies, live-window reporters first."""
    universe = [row["ticker"] for row in read_csv(CONFIG / "universe.csv")] + EXTRA_TICKERS
    return [t for t in PRIORITY if t in universe] + sorted(set(universe) - set(PRIORITY))


def last_date(path: Path) -> str | None:
    """Last date already stored for a ticker, or None if there is no file."""
    if not path.exists():
        return None
    try:
        rows = read_csv(path)
    except (OSError, EOFError, ValueError, zlib.error) as err:
        # A truncated or corrupt file counts as missing, so the job refetches it instead of crashing.
        print(f"  {path.name}: unreadable ({type(err).__name__}); will refetch", flush=True)
        return None
    return max(r["date"] for r in rows) if rows else None


def fetch(ticker: str, start: str, end: str, limiter: RateLimiter) -> list[dict]:
    """One Tiingo request for [start, end]; waits out an hourly-quota 429."""
    headers_key = api_key()
    url = URL.format(ticker=ticker.replace(".", "-"), start=start, end=end)
    for attempt in range(QUOTA_RETRIES + 1):
        try:
            body = http_get(url, limiter=limiter, retries=2, timeout=120,
                            extra_headers={"Authorization": f"Token {headers_key}",
                                           "Content-Type": "application/json"})
            break
        except HttpError as err:
            if err.status != 429 or attempt == QUOTA_RETRIES:
                raise
            print(f"  {ticker}: HTTP 429 (quota); waiting {QUOTA_WAIT_S // 60} min", flush=True)
            time.sleep(QUOTA_WAIT_S)
    data = json.loads(body)
    if isinstance(data, dict):  # Tiingo reports some errors as JSON objects
        raise HttpError(404, url.split("?")[0], json.dumps(data)[:200])
    return [{**{k: row.get(k) for k in FIELDS}, "date": row["date"][:10]} for row in data]


def run(tickers: list[str], start: str, end: str, update: bool, force: bool,
        spacing: float) -> None:
    """Fetch each ticker. Default: only tickers without a file (a resumable first pull).
    --update: append the days after each file's last date. --force: refetch everything."""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    limiter = RateLimiter(spacing)
    done = failed = skipped = 0
    for i, ticker in enumerate(tickers, 1):
        path = OUT_DIR / f"{ticker}.csv.gz"
        have = last_date(path)
        if have and not (update or force):
            skipped += 1
            continue
        if have and update and not force and have >= end:
            skipped += 1
            continue
        incremental = bool(have and update and not force)
        fetch_start = ((date.fromisoformat(have) + timedelta(days=1)).isoformat()
                       if incremental else start)
        try:
            rows = fetch(ticker, fetch_start, end, limiter)
            if incremental:
                new = [r for r in rows if r["date"] > have]
                if not new:                 # weekend or holiday: nothing to add, keep the file
                    skipped += 1
                    continue
                # A split or dividend since the last pull rescales the whole adjusted
                # history, so refetch all of it in that case.
                if any(float(r.get("splitFactor") or 1) != 1 or float(r.get("divCash") or 0) != 0
                       for r in new):
                    rows = fetch(ticker, start, end, limiter)
                else:
                    rows = read_csv(path) + new
        except HttpError as err:
            failed += 1
            print(f"[{i}/{len(tickers)}] {ticker}: FAILED {err}", flush=True)
            log_provenance("prices_tiingo", "Tiingo EOD API", 0, path, f"FAILED: {err}"[:300])
            continue
        n = write_csv(path, rows, FIELDS)
        done += 1
        span = f"{rows[0]['date']}..{rows[-1]['date']}" if rows else "empty"
        print(f"[{i}/{len(tickers)}] {ticker}: {n} rows {span}", flush=True)
        log_provenance("prices_tiingo", "Tiingo EOD API (daily, raw + adjusted)", n, path,
                       f"{span}; {'update' if incremental else 'full'}")
    print(f"done={done} skipped={skipped} failed={failed}")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--tickers", nargs="*")
    parser.add_argument("--start", default=DEFAULT_START)
    parser.add_argument("--end", default=date.today().isoformat())
    parser.add_argument("--update", action="store_true",
                        help="append the days after each file's last date")
    parser.add_argument("--force", action="store_true", help="refetch every ticker in full")
    parser.add_argument("--spacing", type=float, default=75.0, help="seconds between requests")
    args = parser.parse_args(argv)
    run(args.tickers or ordered_tickers(), args.start, args.end, args.update, args.force,
        args.spacing)


if __name__ == "__main__":
    main()
