"""Print the tickers that need fresh prices during the live window.

These are the universe companies reporting between `--back` days ago and `--ahead`
days from now, plus QQQ and SPY. Report dates come from every Alpha Vantage earnings
calendar on file (each lists reports from its fetch date onward, so only older calendars
know last week's reporters) and from the SEC Item 2.02 filings, which record what was
really released (refreshed by the same job just before the price step).
The daily GitHub Actions job feeds this list to `collectors.prices_tiingo --update`,
which keeps it well inside Tiingo's 50 requests/hour.

Run:  python -m collectors.live_tickers [--back 7] [--ahead 3]
"""
from __future__ import annotations

import argparse
from datetime import date, timedelta

from .common import CONFIG, RAW, read_csv

# Market proxies: always refreshed because, as ETFs, they have no report date to key on.
MARKET = ["QQQ", "SPY"]


def live_tickers(today: date, back: int, ahead: int) -> list[str]:
    """Universe tickers with a report date in [today - back, today + ahead], plus QQQ/SPY.

    A date counts if any Alpha Vantage calendar lists it or an SEC Item 2.02 filing was made
    then. Using only the newest calendar missed the past week's reporters (it starts at its
    fetch date): AMD, ALAB, AMGN and BKNG never got their 2026-11-04 reaction-day prices.
    """
    uni_rows = read_csv(CONFIG / "universe.csv")
    universe = {row["ticker"] for row in uni_rows}
    # Filings carry a CIK, not a ticker. int() drops any zero padding so both files key it alike.
    by_cik: dict[str, set[str]] = {}
    for row in uni_rows:
        if row.get("cik"):
            by_cik.setdefault(str(int(row["cik"])), set()).add(row["ticker"])   # GOOG and GOOGL
    lo, hi = today - timedelta(days=back), today + timedelta(days=ahead)
    dated: list[tuple[str, date]] = []                  # (ticker, report or filing date)
    for calendar in sorted((RAW / "earnings_av").glob("calendar_*.csv")):
        dated += [(row["symbol"], d) for row in read_csv(calendar)
                  if row["symbol"] in universe and (d := _report_date(row, "reportDate")) is not None]
    filings = RAW / "sec" / "item202_filings.csv"
    if filings.exists():
        for row in read_csv(filings):
            d = _report_date(row, "filing_date")
            if d is not None and (row.get("cik") or "").isdigit():
                dated += [(t, d) for t in by_cik.get(str(int(row["cik"])), ())]
    # Upcoming reporters always (their features end at the latest close); past ones only until
    # their price file has a bar after the report date (the reaction day; a pre-market reporter
    # costs one spare request, as its reaction day is the report date itself). That keeps the
    # list short in peak season (Tiingo: 50 requests/hour, 75 s apart in the daily job).
    last = _LastPriceDate()
    hits = {t for t, d in dated
            if lo <= d <= hi and (d >= today or (lp := last(t)) is None or lp <= d)}
    return sorted(hits) + MARKET


class _LastPriceDate:
    """Date of the last bar in data/raw/prices/tiingo/{T}.csv.gz (None if no file), cached per ticker."""

    def __init__(self) -> None:
        """Start empty: a price file is read only when its ticker is first asked for."""
        self._cache: dict[str, date | None] = {}

    def __call__(self, ticker: str) -> date | None:
        """Date of the ticker's last stored bar; None if it has no price file, the file is empty
        or the date cannot be read. Assumes the file is oldest first, so its last row is the
        newest. A result, None included, is remembered, so each file is read once per run."""
        if ticker not in self._cache:
            path = RAW / "prices" / "tiingo" / f"{ticker}.csv.gz"
            rows = read_csv(path) if path.exists() else []
            self._cache[ticker] = _report_date(rows[-1], "date") if rows else None
        return self._cache[ticker]


def _report_date(row: dict, column: str = "reportDate") -> date | None:
    """The row's date in `column`, or None if blank or malformed (one bad row must not stop the job)."""
    try:
        return date.fromisoformat(row[column])
    except (KeyError, TypeError, ValueError):
        return None


def main(argv: list[str] | None = None) -> None:
    """Print the space-separated tickers that need fresh prices in the live window."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--back", type=int, default=7)
    parser.add_argument("--ahead", type=int, default=3)
    args = parser.parse_args(argv)
    # date.today() is the machine's local date, not New York's: on a UTC machine it is already
    # tomorrow for the last hours of the US evening, which shifts the window by one day.
    print(" ".join(live_tickers(date.today(), args.back, args.ahead)))


if __name__ == "__main__":
    main()
