"""Alpha Vantage earnings history (EARNINGS) and upcoming report dates (EARNINGS_CALENDAR).

EARNINGS gives, per fiscal quarter:
    fiscalDateEnding,
    reportedDate,
    reportTime ("pre-market" / "post-market"),
    reportedEPS,
    estimatedEPS,
    surprise,
    surprisePercentage.
(A) We use it for the past-|surprise| feature (prior quarters
only),
(B) Cross-checking the session we derive from SEC acceptance times
(EDGE_CASES A.6)
(C) Report dates of foreign filers with no 8-Ks (ARM, PDD).

Free tier: 25 requests/day. Alpha Vantage signals a rate limit with HTTP 200 and an
"Information" or "Note" key (EDGE_CASES G.39), so every response is checked and the
run stops at the first one. The job is resumable (tickers with a file are skipped),
so the whole universe takes about five days of runs. The key has to go in the URL
(Alpha Vantage accepts nothing else), so URLs are never logged and errors are redacted.

Output:
  data/raw/earnings_av/{TICKER}.json             raw EARNINGS response
  data/raw/earnings_av/calendar_YYYY-MM-DD.csv   EARNINGS_CALENDAR, 3-month horizon

Run:  python -m collectors.av_earnings [--calendar] [--tickers QCOM ARM] [--max-requests 25]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date
from pathlib import Path

from .common import (CONFIG, RAW, HttpError, RateLimiter, http_get, log_provenance,
                     read_csv, redact)

OUT_DIR = RAW / "earnings_av"
BASE_URL = "https://www.alphavantage.co/query"
# Live-window reporters (RESOURCES.md F) first, then the rest of the universe.
PRIORITY = """ARM QCOM APP MELI ABNB AXON MCHP MNST TEAM VRSK CHTR MRNA CEG RKLB TTWO CRWV
CSCO AMAT NBIS NVDA PDD PANW CPRT INTU ROST WMT ADI ADSK WDAY ZS CRWD MRVL ADBE SNPS AVGO
COST""".split()
SKIP = {"GOOG"}   # same company as GOOGL (one CIK); one request is enough


class RateLimited(RuntimeError):
    """Alpha Vantage answered with an 'Information'/'Note' message instead of data."""


def api_key() -> str:
    """The API key from the environment (.env); exits with a message if it is missing."""
    key = os.environ.get("ALPHAVANTAGE_API_KEY", "")
    if not key:
        sys.exit("ALPHAVANTAGE_API_KEY is missing" + f"\n" + "Please add your key to .env file")
    return key


def query(params: str, limiter: RateLimiter) -> bytes:
    """One Alpha Vantage call. Raises RateLimited on its HTTP-200 rate-limit messages."""
    # retries=2 covers network errors and 429/5xx only: Alpha Vantage's rate-limit answer is an
    # HTTP 200, so http_get cannot see it and it is detected below instead.
    body = http_get(f"{BASE_URL}?{params}&apikey={api_key()}", limiter=limiter, retries=2)
    # Only a JSON body can carry the 'Information', 'Note' and 'Error Message' keys; the CSV of
    # EARNINGS_CALENDAR passes through untouched.
    if body.lstrip().startswith(b"{"):
        try:
            data = json.loads(body)
        except ValueError:      # not JSON after all: let the caller decide what to do with it
            return body
        for key in ("Information", "Note"):
            if key in data:
                raise RateLimited(redact(str(data[key]))[:200])
        # A rejected request also comes back as HTTP 200, with an 'Error Message' key. It is raised
        # as a non-retryable 400 so callers treat it like any other client error.
        if "Error Message" in data:
            raise HttpError(400, BASE_URL, redact(str(data["Error Message"])))
    return body


def ordered_tickers() -> list[str]:
    """Universe tickers, live-window reporters first (GOOG skipped: same company as GOOGL)."""
    universe = [r["ticker"] for r in read_csv(CONFIG / "universe.csv")]
    first = [t for t in PRIORITY if t in universe]
    return [t for t in first + sorted(set(universe) - set(first)) if t not in SKIP]


def fetch_calendar(limiter: RateLimiter) -> Path:
    """Save the 3-month EARNINGS_CALENDAR CSV (upcoming report dates) for today."""
    body = query("function=EARNINGS_CALENDAR&horizon=3month", limiter)
    if not body.lstrip().startswith(b"symbol,"):
        # Anything else (an error page, plain-text notice) must not become the "newest calendar".
        raise ValueError("EARNINGS_CALENDAR did not return a CSV: " + redact(body[:80].decode("utf-8", "replace")))
    # One file per fetch day, never replaced by a later day's: an older calendar still lists
    # reporters that the newest one (it starts at its fetch date) no longer does, and
    # live_tickers reads them all. The date is the machine's local date.
    path = OUT_DIR / f"calendar_{date.today().isoformat()}.csv"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)
    # Lines minus the header; max() keeps a header-only file at 0.
    rows = max(0, body.count(b"\n") - 1)
    log_provenance("av_earnings_calendar", "Alpha Vantage EARNINGS_CALENDAR (3month)", rows, path)
    print(f"calendar: {rows} rows -> {path}")
    return path


def fetch_earnings(ticker: str, limiter: RateLimiter) -> int:
    """Save one ticker's EARNINGS history as raw JSON; returns the number of quarters."""
    body = query(f"function=EARNINGS&symbol={ticker}", limiter)
    data = json.loads(body)
    if not isinstance(data, dict):
        raise ValueError(f"EARNINGS for {ticker} is not a JSON object")
    quarters = data.get("quarterlyEarnings") or []
    path = OUT_DIR / f"{ticker}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    # The parsed response is stored re-serialised (indent=1: readable, diffs line by line), not
    # byte for byte as it arrived.
    path.write_text(json.dumps(data, indent=1), encoding="utf-8")
    # Oldest..newest: this assumes Alpha Vantage lists the quarters newest first.
    span = (f"{quarters[-1].get('reportedDate')}..{quarters[0].get('reportedDate')}"
            if quarters else "no quarters")
    log_provenance("av_earnings", "Alpha Vantage EARNINGS", len(quarters), path, span)
    return len(quarters)


def main(argv: list[str] | None = None) -> None:
    """Fetch earnings histories (and with --calendar the upcoming calendar) within the daily request budget."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--calendar", action="store_true", help="also fetch EARNINGS_CALENDAR")
    parser.add_argument("--tickers", nargs="*")
    parser.add_argument("--max-requests", type=int, default=25)
    parser.add_argument("--refresh", action="store_true", help="refetch tickers that have a file")
    args = parser.parse_args(argv)

    # The spacing is a courtesy only; the real limit is the free tier's 25 requests a day, which
    # the budget guards. Every fetch spends one unit, a failed one too (it was still a request).
    limiter = RateLimiter(2.0)
    budget = args.max_requests
    try:
        if args.calendar and budget > 0:
            fetch_calendar(limiter)
            budget -= 1
        for ticker in args.tickers or ordered_tickers():
            if budget <= 0:
                break
            if (OUT_DIR / f"{ticker}.json").exists() and not args.refresh:
                continue
            try:
                n = fetch_earnings(ticker, limiter)
                print(f"{ticker}: {n} quarters", flush=True)
            except (HttpError, ValueError) as err:     # ValueError: unreadable JSON body
                # No file is written, so this ticker is tried again on the next run.
                print(f"{ticker}: FAILED {redact(str(err))}", flush=True)
                log_provenance("av_earnings", "Alpha Vantage EARNINGS", 0,
                               OUT_DIR / f"{ticker}.json", f"FAILED: {redact(str(err))}"[:300])
            budget -= 1
    # The per-ticker handler above does not catch RateLimited, on purpose: once the quota is
    # used up every further call would fail the same way, so the whole run stops here and
    # resumes tomorrow.
    except RateLimited as err:
        print(f"Stopped: Alpha Vantage rate limit reached ({err}). Resume tomorrow.")
    # Counted from the files on disk, so a ticker that failed in this run is included.
    remaining = [t for t in ordered_tickers() if not (OUT_DIR / f"{t}.json").exists()]
    print(f"{len(remaining)} tickers still to fetch")


if __name__ == "__main__":
    main()
