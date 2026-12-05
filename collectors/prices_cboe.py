"""Download daily bars from Cboe's free chart endpoint (no key): a second price source.

Two jobs
  1. A no-key fallback for recent closes in the live window, when Tiingo's quota
     (50 requests/hour, 1,000/day) cannot be spent on a daily refresh of ~112 tickers.
  2. An independent source for the cross-checks in src/quality.py (EDGE_CASES C.19:
     Tiingo versus a second vendor), reported in the data-robustness section.

Source: https://cdn.cboe.com/api/global/delayed_quotes/charts/historical/{TICKER}.json
(redirects with HTTP 307 to the real host). The JSON is
  {"timestamp": "YYYY-MM-DD HH:MM:SS", "symbol": "QCOM",
   "data": [{"date", "open", "high", "low", "close", "volume"}, ...]}
oldest first, from 2004-01-02 (or the listing date) up to the last *completed*
session. The files are regenerated ONCE A DAY, shortly after 12:00 UTC (07:00 ET), not
on request: on 2026-11-04 the `timestamp` (UTC) was 12:00:09 for AAPL, 12:14:00 for NVDA
and 12:16:08 for QQQ, the response header Last-Modified said 12:23 GMT, and a request at
21:11 UTC (16:11 ET, after the bell) still ended on 2026-11-03. So a session's bar is
available only from about 12:30 UTC the next day: this source cannot supply the close of
the day it is collected, only that of the day before.

Are Cboe's bars adjusted?  Measured on 2026-11-04 against the 72 Tiingo files then present
(Tiingo `close` = price as traded, `adjClose` = split- and dividend-adjusted, `splitFactor`
!= 1 marks a split day); reproduce with src/quality.py: cboe_adjustment_check (start=
'2017-01-01') and tiingo_vs_cboe_history. The pull was still growing, so the counts drift.
  * SPLIT-ADJUSTED: yes. QCOM's 2-for-1 split on 2004-08-16: on 2004-08-13 Tiingo's raw
    close is 69.17 and Cboe's is 34.58 (= 69.17 / 2); from 2004-08-16 on the two are
    identical. CPRT, MNST, PANW, WMT, NVDA (10-for-1 on 2024-06-10) behave the same way:
    Cboe restates every earlier date for every later split.
  * DIVIDEND-ADJUSTED: no. From 2017 on, Cboe's close is within 0.1 % of Tiingo's raw
    close restated for splits on 99.9 % of 149,162 ticker-days (none above 2 %), but within
    0.1 % of Tiingo's `adjClose` on a median of only 2 % of days (0.2-93 %) for the 35
    dividend payers (QCOM, CSCO, ADI, AMAT, ...).
  * Exceptions are tickers where Tiingo books a spin-off or an ADR ratio change as a
    splitFactor, which Cboe restates differently or not at all: HON (ratio 0.47-0.52 for
    its whole history), EXC (Constellation spin-off 2022-02-02: Cboe subtracts a cash-like
    amount, so the ratio moves with the price), AZN (ADR to ordinary shares 2026-02-02:
    Tiingo splitFactor 0.5, never restated by Cboe: exactly 2x before) and COST (special
    dividends: 3-6 % off until 2017-04). They make up the "2017+" share below 99.9 %.
So to compare with Tiingo, divide Tiingo's raw close by the product of the splitFactors
AFTER each date (src/quality.py: split_adjusted_close). Do not compare with `adjClose`.

The old history is NOT clean; Tiingo is right in every case below (its split-adjusted
series stays continuous, Cboe's jumps by exactly a split ratio):
  * 2004-2007 split seams: INTU is exactly half of the correct value from 2006-01-03 until
    its split on 2006-07-07 (26.65 on 2005-12-30, then 13.52 on 2006-01-03: a fake -49 %);
    MRVL the same until 2006-07-25; CPRT, MNST (8x and 4x), AXON (3x, Jan-Feb 2004) and
    NVDA (until 2007-09-10) are off by exact split multiples. Apart from the exceptions
    above, all gross errors (> 5 %) end by 2014-08-15 and the only ones after 2007 are
    single days (BKNG 2010-05-06, CMCSA, CPRT and GILD 2013-12-18, ADSK 2014-08-15).
  * 2006-01 to 2009-08: ADI and MCHP bars sit 1-2 % off and step at ex-dividend dates
    (a partly dividend-adjusted vintage); GILD 2004-2007 is quantised in steps of 0.3-0.6
    on a price of 15 (2-4 %).
  * NVDA before 2017: split-adjusted prices are below $1, so Cboe's rounding to the cent
    alone is 1-2 %.
  * Isolated bars: on volatile days Cboe's close is sometimes an intraday print (SPY and
    WMT 2009-03-23, QQQ 2010-05-06, SPY 2019-01-04; 1-2.5 % off); CPRT 2013-12-18 is
    exactly half (and GILD, CMCSA the same day).
    Tiingo has bad bars too: ADSK 2014-08-15 is a flat placeholder (open = high = low =
    close = 56.28, the previous close, with 14.3 M shares of volume), while Cboe's real
    close is 52.66 (-6.4 %); that day is the reaction day of the 2014-08-14 earnings.
    EXC 2012-08-01 (a reaction day) is another; ADP and BKNG 2010-05-06 (flash crash) are
    flat bars too. src/quality.py: bad_price_bars lists all of them for the labels step.
So use Cboe history only from about 2010 on, and from 2017 on where 0.1 % matters. The
last 30 days (what the live window needs) agree to within 0.02 % for every ticker whose
adjustment is plain, but remember the one-day publication lag described above.
Consequence for modelling: Cboe's close-to-close return is off by the dividend yield on
ex-dividend days (typically 0.1-1 %), so it is only a fallback for the most recent closes;
labels use Tiingo's adjClose. For option-strike checks (EDGE_CASES C.15) Cboe's history
is NOT a raw price for a ticker that has split since: use Tiingo's `close` or the chain
snapshot's `close`.

Delisted names: EA returns HTTP 403 (no history at all); WBD's history simply ends on its
last trading day (2026-10-05).

Output: data/raw/prices/cboe/{TICKER}.csv.gz with columns date, open, high, low, close,
volume (ISO dates, oldest first, one row per date). QQQ and SPY are included.

Operations
  * Requests are spaced 1.2 s apart. Cboe's Cloudflare answers HTTP 429
    ("error code: 1015") after roughly 100 quick requests; the block clears within a
    minute, so a 429 waits 45 s and retries the same ticker (3 times).
  * 403/404 (e.g. EA, delisted, returns 403) are logged to the provenance file and skipped.
  * Resumable: a ticker whose file was written within --max-age-hours (default 12) is
    skipped, so an interrupted run continues where it stopped and a second run the
    same day costs no requests. Use --max-age-hours 0 to refetch everything.
    (The age is the file's modification time, so it is only meaningful on the machine
    that wrote it; a fresh git checkout resets it.)
  * Files are written to a temporary name and renamed, so an interrupted run never
    leaves a half-written file that would look fresh.

Run:  python -m collectors.prices_cboe [--tickers QCOM NVDA] [--max-age-hours 12]
"""
from __future__ import annotations

import argparse
import json
import math
import os
import time
from datetime import date
from pathlib import Path

from .common import CBOE_HEADERS, RAW, HttpError, RateLimiter, http_get, log_provenance, write_csv
from .options_snapshot import universe_tickers   # universe + QQQ, SPY (same list as the chains)

OUT_DIR = RAW / "prices" / "cboe"
URL = "https://cdn.cboe.com/api/global/delayed_quotes/charts/historical/{ticker}.json"
FIELDS = ["date", "open", "high", "low", "close", "volume"]
REQUEST_SPACING_S = 1.2      # Cloudflare blocks after about 100 quick requests (module docstring)
RATE_LIMIT_WAIT_S = 45       # a block clears within a minute
RATE_LIMIT_RETRIES = 3       # retries of one ticker after its first HTTP 429
SKIP_STATUSES = (403, 404)   # no such symbol, or delisted: log and move on


def parse_history(payload: dict) -> list[dict]:
    """Turn Cboe's chart JSON into clean daily rows, oldest first, one per date.

    Bars without a valid date or a finite positive close are dropped (they would poison
    returns); if a date repeats, the last bar wins. Volume is passed through as published.
    """
    by_date: dict[str, dict] = {}
    for bar in payload.get("data") or []:
        try:
            # [:10] keeps YYYY-MM-DD, so a time of day after the date would not break the parse.
            day = date.fromisoformat(str(bar["date"])[:10]).isoformat()
            close = float(bar["close"])
        except (KeyError, TypeError, ValueError):
            continue
        if not 0 < close < math.inf:       # also rejects NaN
            continue
        # Only `close` is validated (returns are built from it); the other fields are stored as
        # published and can be None.
        by_date[day] = {
            "date": day, "open": bar.get("open"), "high": bar.get("high"), "low": bar.get("low"),
            "close": close, "volume": bar.get("volume"),
        }
    return [by_date[d] for d in sorted(by_date)]


def fetch_one(ticker: str, limiter: RateLimiter) -> dict:
    """GET one ticker's history, waiting out Cloudflare's short 429 blocks."""
    # Attempt 1 is the first try; up to RATE_LIMIT_RETRIES more follow a 429. http_get's own
    # back-off (retries=1) lasts seconds, far less than the minute a Cloudflare block takes to
    # clear, so the real wait for a 429 is the sleep below.
    for attempt in range(1, RATE_LIMIT_RETRIES + 2):
        try:
            body = http_get(URL.format(ticker=ticker), limiter=limiter, retries=1, timeout=120,
                            extra_headers=CBOE_HEADERS)
            return json.loads(body)
        except HttpError as err:
            if err.status != 429 or attempt > RATE_LIMIT_RETRIES:
                raise
            print(f"  {ticker}: HTTP 429; waiting {RATE_LIMIT_WAIT_S} s", flush=True)
            time.sleep(RATE_LIMIT_WAIT_S)
    raise RuntimeError("unreachable")


def is_fresh(path: Path, max_age_hours: float) -> bool:
    """True if the file exists and was written less than `max_age_hours` ago.

    A `max_age_hours` of 0 (or less) never counts as fresh: that is how --max-age-hours 0
    forces a refetch of everything.
    """
    return (max_age_hours > 0 and path.exists()
            and (time.time() - path.stat().st_mtime) < max_age_hours * 3600)


def write_atomic(path: Path, rows: list[dict]) -> int:
    """Write the gzip CSV under a temporary name, then rename it into place."""
    # The temporary name must still end in .gz, or write_csv would write it uncompressed.
    tmp = path.with_name(path.name + ".tmp.gz")
    n = write_csv(tmp, rows, FIELDS)
    os.replace(tmp, path)
    return n


def run(tickers: list[str], out_dir: Path = OUT_DIR, max_age_hours: float = 12.0) -> dict:
    """Fetch every ticker that is not fresh; returns counts and the failed tickers."""
    limiter = RateLimiter(REQUEST_SPACING_S)
    counts = {"fetched": 0, "skipped_fresh": 0, "failed": 0}
    failures: dict[str, str] = {}
    for i, ticker in enumerate(tickers, 1):
        path = out_dir / f"{ticker}.csv.gz"
        if is_fresh(path, max_age_hours):
            counts["skipped_fresh"] += 1
            continue
        try:
            payload = fetch_one(ticker, limiter)
            rows = parse_history(payload)
            # A response with no usable bars is handled like a 404: there is nothing to store.
            if not rows:
                raise HttpError(404, URL.format(ticker=ticker), "no bars in response")
        except HttpError as err:
            counts["failed"] += 1
            failures[ticker] = f"HTTP {err.status}"
            print(f"[{i}/{len(tickers)}] {ticker}: skipped, HTTP {err.status}", flush=True)
            log_provenance("prices_cboe", "Cboe chart history (cdn.cboe.com)", 0, path,
                           f"SKIPPED: HTTP {err.status}" if err.status in SKIP_STATUSES
                           else f"FAILED: {err}"[:300])
            continue
        except Exception as err:  # noqa: BLE001 - one bad ticker must never stop the run
            counts["failed"] += 1
            failures[ticker] = f"{type(err).__name__}"
            print(f"[{i}/{len(tickers)}] {ticker}: FAILED {type(err).__name__}: {err}", flush=True)
            log_provenance("prices_cboe", "Cboe chart history (cdn.cboe.com)", 0, path,
                           f"FAILED: {type(err).__name__}: {err}"[:300])
            continue
        n = write_atomic(path, rows)
        counts["fetched"] += 1
        span = f"{rows[0]['date']}..{rows[-1]['date']}"
        dropped = len(payload.get("data") or []) - n    # bad date or close, or a repeated date
        print(f"[{i}/{len(tickers)}] {ticker}: {n} rows {span}", flush=True)
        # The source label carries the caveat from the module docstring: split-adjusted, but not
        # dividend-adjusted.
        log_provenance("prices_cboe", "Cboe chart history (cdn.cboe.com), split-adjusted only",
                       n, path, f"{span}; cboe timestamp {payload.get('timestamp', '')}; "
                                f"{dropped} unusable bars dropped")
    counts["failures"] = failures
    return counts


def main(argv: list[str] | None = None) -> None:
    """Command line entry: fetch the universe (or --tickers) and print the run counts as JSON."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--tickers", nargs="*", help="default: universe + QQQ, SPY")
    parser.add_argument("--max-age-hours", type=float, default=12.0,
                        help="skip tickers whose file is newer than this (0 = refetch all)")
    parser.add_argument("--out", type=Path, default=OUT_DIR)
    args = parser.parse_args(argv)
    result = run(args.tickers or universe_tickers(), args.out, args.max_age_hours)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
