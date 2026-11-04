"""Print the tickers that need fresh prices during the live window.

These are the universe companies reporting between `--back` days ago and `--ahead`
days from now (from the newest Alpha Vantage earnings calendar), plus QQQ and SPY.
The daily GitHub Actions job feeds this list to `collectors.prices_tiingo --update`,
which keeps it well inside Tiingo's 50 requests/hour.

Run:  python -m collectors.live_tickers [--back 7] [--ahead 3]
"""
from __future__ import annotations

import argparse
from datetime import date, timedelta

from .common import CONFIG, RAW, read_csv

MARKET = ["QQQ", "SPY"]


def live_tickers(today: date, back: int, ahead: int) -> list[str]:
    """Universe tickers with a report date in [today - back, today + ahead], plus QQQ/SPY."""
    calendars = sorted((RAW / "earnings_av").glob("calendar_*.csv"))
    if not calendars:
        return MARKET
    universe = {row["ticker"] for row in read_csv(CONFIG / "universe.csv")}
    lo, hi = today - timedelta(days=back), today + timedelta(days=ahead)
    hits = sorted({
        row["symbol"] for row in read_csv(calendars[-1])
        if row["symbol"] in universe and (d := _report_date(row)) is not None and lo <= d <= hi
    })
    return hits + MARKET


def _report_date(row: dict) -> date | None:
    """The row's reportDate, or None if it is blank or malformed (one bad row must not stop the job)."""
    try:
        return date.fromisoformat(row["reportDate"])
    except (KeyError, TypeError, ValueError):
        return None


def main(argv: list[str] | None = None) -> None:
    """Print the space-separated tickers that need fresh prices in the live window."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--back", type=int, default=7)
    parser.add_argument("--ahead", type=int, default=3)
    args = parser.parse_args(argv)
    print(" ".join(live_tickers(date.today(), args.back, args.ahead)))


if __name__ == "__main__":
    main()
