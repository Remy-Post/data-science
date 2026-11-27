"""Download daily prices (raw and split/dividend-adjusted) from Tiingo.

Returns are computed from the adjusted closes; option strikes are compared with
the raw closes (EDGE_CASES C.15), so both are kept.

Tiingo's free tier allows 50 requests/hour, 1,000/day and 500 unique symbols a
month (EDGE_CASES G.38). Requests are therefore spaced 75 s apart and the job is
resumable: a ticker whose file already reaches the requested end date is
skipped, and `--update` fetches only the days after a file's last date (plus any trailing
flat placeholder bar, which is replaced by the real one). An HTTP 429 (allocation used up)
waits 15 minutes and tries again.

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
                     read_csv, redact, write_csv)

OUT_DIR = RAW / "prices" / "tiingo"
URL = "https://api.tiingo.com/tiingo/daily/{ticker}/prices?startDate={start}&endDate={end}&format=json"
FIELDS = ["date", "open", "high", "low", "close", "volume", "adjOpen", "adjHigh", "adjLow",
          "adjClose", "adjVolume", "divCash", "splitFactor"]
DEFAULT_START = "2003-01-01"   # >= 250 sessions before the first Item 2.02 events (Aug 2004)
EXTRA_TICKERS = ["QQQ", "SPY"]
QUOTA_WAIT_S = 15 * 60   # wait after an HTTP 429 (the hourly allocation is used up)
QUOTA_RETRIES = 4        # four waits of 15 minutes span one full hour of the quota window

# Live-window reporters first (RESOURCES.md F), so baseline predictions can start early.
PRIORITY = """QCOM APP MELI ARM QQQ SPY ABNB AXON MCHP MNST TEAM VRSK CHTR MRNA CEG RKLB TTWO
CRWV CSCO AMAT NBIS NVDA PDD PANW CPRT INTU ROST WMT ADI ADSK WDAY ZS CRWD MRVL ADBE SNPS
AVGO COST""".split()


def api_key() -> str:
    """The API key from the environment (.env); exits with a message if it is missing."""
    key = os.environ.get("TIINGO_API_KEY", "")
    if not key:
        sys.exit("TIINGO_API_KEY is not set (add it to .env)")
    return key


def ordered_tickers() -> list[str]:
    """Universe + market proxies, live-window reporters first."""
    universe = [row["ticker"] for row in read_csv(CONFIG / "universe.csv")] + EXTRA_TICKERS
    return [t for t in PRIORITY if t in universe] + sorted(set(universe) - set(PRIORITY))


def stored_rows(path: Path) -> list[dict] | None:
    """Rows already stored for a ticker (strings), or None if there is no usable file.

    A missing, empty, truncated or corrupt file counts as "nothing stored", so the job
    refetches it instead of crashing or trusting it.
    """
    if not path.exists():
        return None
    try:
        rows = read_csv(path)
    except (OSError, EOFError, ValueError, zlib.error) as err:
        print(f"  {path.name}: unreadable ({type(err).__name__}); will refetch", flush=True)
        return None
    return rows or None


def last_date(path: Path) -> str | None:
    """Last date already stored for a ticker, or None if there is no usable file."""
    rows = stored_rows(path)
    return max(r["date"] for r in rows) if rows else None


def is_flat(bar: dict) -> bool:
    """True for a placeholder bar: open = high = low = close with positive volume.

    A liquid stock does not trade at one price all day; Tiingo has posted such bars (the
    previous close carried forward: ADSK 2014-08-15) in place of the real session.
    """
    try:
        o, h, lo, c, v = (float(bar[k]) for k in ("open", "high", "low", "close", "volume"))
    except (KeyError, TypeError, ValueError):
        return False
    return o == h == lo == c and v > 0


def update_start(rows: list[dict]) -> str:
    """First date an --update must request: the day after the last stored bar, or the first
    of the trailing flat placeholder bars if the file ends in some (they are refetched, so a
    provisional bar is replaced by the real one instead of staying in the file for good)."""
    start = date.fromisoformat(max(r["date"] for r in rows)) + timedelta(days=1)
    for bar in sorted(rows, key=lambda r: r["date"], reverse=True):
        if not is_flat(bar):
            break
        start = date.fromisoformat(bar["date"])
    return start.isoformat()


def _ohlcv(bar: dict) -> tuple[float, ...]:
    """The numbers that identify a bar (strings from a stored file or floats from the API)."""
    return tuple(float(bar.get(k) or 0) for k in ("open", "high", "low", "close", "volume"))


def fetch(ticker: str, start: str, end: str, limiter: RateLimiter) -> list[dict]:
    """One Tiingo request for [start, end]; waits out an hourly-quota 429.

    Every bad answer leaves as an HttpError, so run() handles them in one place: the API's own
    error status, or a synthetic 404 (an error object instead of a list of bars) or 502 (the body
    is not JSON, or its rows are not in the expected shape).
    """
    headers_key = api_key()
    # A dot in a ticker (a share class such as BRK.B) is written as a dash in Tiingo's URLs.
    url = URL.format(ticker=ticker.replace(".", "-"), start=start, end=end)
    for attempt in range(QUOTA_RETRIES + 1):
        try:
            # http_get's two quick retries come first; a 429 that survives them means the hourly
            # allocation is used up, so it is waited out below.
            body = http_get(url, limiter=limiter, retries=2, timeout=120,
                            extra_headers={"Authorization": f"Token {headers_key}",
                                           "Content-Type": "application/json"})
            break
        except HttpError as err:
            if err.status != 429 or attempt == QUOTA_RETRIES:
                raise
            print(f"  {ticker}: HTTP 429 (quota); waiting {QUOTA_WAIT_S // 60} min", flush=True)
            time.sleep(QUOTA_WAIT_S)
    try:
        data = json.loads(body)
    except ValueError:
        raise HttpError(502, url.split("?")[0], "response is not JSON") from None
    if isinstance(data, dict):  # Tiingo reports some errors as JSON objects
        raise HttpError(404, url.split("?")[0], json.dumps(data)[:200])
    try:
        # Dates arrive as timestamps (2026-11-03T00:00:00.000Z); only YYYY-MM-DD is kept.
        return [{**{k: row.get(k) for k in FIELDS}, "date": row["date"][:10]} for row in data]
    except (KeyError, TypeError, AttributeError):
        raise HttpError(502, url.split("?")[0], "unexpected row format") from None


def run(tickers: list[str], start: str, end: str, update: bool, force: bool,
        spacing: float) -> None:
    """Fetch each ticker. Default: only tickers without a file (a resumable first pull).
    --update: append the days after each file's last date (and replace trailing flat
    placeholder bars). --force: refetch everything."""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    limiter = RateLimiter(spacing)
    done = failed = skipped = 0
    for i, ticker in enumerate(tickers, 1):
        path = OUT_DIR / f"{ticker}.csv.gz"
        stored = stored_rows(path)
        if stored and not (update or force):
            skipped += 1
            continue
        incremental = bool(stored and update and not force)
        fetch_start = update_start(stored) if incremental else start
        # ISO dates compare correctly as text: a start after `end` means the file reaches `end`.
        if incremental and fetch_start > end:
            skipped += 1
            continue
        try:
            rows = fetch(ticker, fetch_start, end, limiter)
            if incremental:
                old = {r["date"]: r for r in stored}
                fresh = [r for r in rows if r["date"] >= fetch_start]
                # A bar is changed if it is new or its open/high/low/close/volume differ. A flat
                # placeholder that Tiingo has since corrected differs; one still unchanged does not
                # and is left alone.
                changed = [r for r in fresh if r["date"] not in old
                           or _ohlcv(r) != _ohlcv(old[r["date"]])]
                if not changed:             # weekend or holiday: nothing to add, keep the file
                    skipped += 1
                    continue
                # A split or dividend since the last pull rescales the whole adjusted
                # history, so refetch all of it in that case.
                if any(float(r.get("splitFactor") or 1) != 1 or float(r.get("divCash") or 0) != 0
                       for r in changed):
                    rows = fetch(ticker, start, end, limiter)
                else:
                    rows = [r for r in stored if r["date"] < fetch_start] + fresh
        except (HttpError, OSError) as err:     # OSError: network down after the retries
            failed += 1
            print(f"[{i}/{len(tickers)}] {ticker}: FAILED {redact(str(err))}", flush=True)
            log_provenance("prices_tiingo", "Tiingo EOD API", 0, path,
                           f"FAILED: {redact(str(err))}"[:300])
            continue
        n = write_csv(path, rows, FIELDS)
        done += 1
        span = f"{rows[0]['date']}..{rows[-1]['date']}" if rows else "empty"
        print(f"[{i}/{len(tickers)}] {ticker}: {n} rows {span}", flush=True)
        log_provenance("prices_tiingo", "Tiingo EOD API (daily, raw + adjusted)", n, path,
                       f"{span}; {'update' if incremental else 'full'}")
    print(f"done={done} skipped={skipped} failed={failed}")


def main(argv: list[str] | None = None) -> None:
    """Fetch (or with --update, extend) daily prices for the requested tickers."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--tickers", nargs="*")
    parser.add_argument("--start", default=DEFAULT_START)
    # date.today() is the machine's local date, not New York's.
    parser.add_argument("--end", default=date.today().isoformat())
    parser.add_argument("--update", action="store_true",
                        help="append the days after each file's last date")
    parser.add_argument("--force", action="store_true", help="refetch every ticker in full")
    # 75 s apart is 48 requests an hour, just under the free tier's 50.
    parser.add_argument("--spacing", type=float, default=75.0, help="seconds between requests")
    args = parser.parse_args(argv)
    run(args.tickers or ordered_tickers(), args.start, args.end, args.update, args.force,
        args.spacing)


if __name__ == "__main__":
    main()
