"""Download the two market-wide daily series used as features: VIX and the NASDAQ-100 index.

Why: PLAN_DETAILS section 4 lists market features measured at each event's
pre_close day (VIX close, QQQ 20-day return, NASDAQ100 20-day volatility). Both
series are free, need no key, and reach back to before the first event (Aug 2004).

Sources
  * VIX    https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv
           columns DATE (MM/DD/YYYY), OPEN, HIGH, LOW, CLOSE; 1990 onward.
  * NASDAQ100 index  https://fred.stlouisfed.org/graph/fredgraph.csv?id=NASDAQ100
           columns observation_date (older exports call it DATE) and NASDAQ100;
           1986 onward. FRED marks days without a value (market holidays) with '.'
           in the documented format; the file seen on 2026-11-04 leaves the field
           empty instead, so both are treated as missing and skipped.
  Both URLs redirect (HTTP 307) to the real host; urllib follows the redirect.

Output (dates are ISO YYYY-MM-DD, ascending, one row per date)
  data/raw/market/vix.csv         date, open, high, low, close
  data/raw/market/nasdaq100.csv   date, close
Every pull is appended to data/_provenance.csv (rows, date range, rows skipped).

Quirks found in the first pull (2026-11-04), which matter when the series are joined to events:
  * VIX has 34 rows on days the US equity market was closed (rows on holidays appear
    from 2022 on, e.g. 2022-05-30, 2025-01-09, 2026-09-07, plus 2004-06-11). Join
    by session date (an event's pre_close_day is always a session); never carry the
    latest VIX row forward across the calendar.
  * FRED's NASDAQ100 lists 362 dates without a value (holidays; skipped) but does carry a
    value for Good Friday 2019-04-19 (7689.715, about the previous close).
  * FRED's early index values look unreliable: the correlation of its daily log returns
    with Tiingo's QQQ is 0.88 in 2003, 0.86 in 2004 and 0.94 in 2005 (0.996 in 2006, 0.998+
    from 2010), while Tiingo's and Cboe's QQQ agree with each other (0.998+) even then.
    It is noise, not a shifted calendar (the correlation with a one-day lag is about 0).
    For market features before 2006 prefer QQQ prices; treat this file as a cross-check there.

Both files are complete rewrites (they are small, ~0.5 MB), so a rerun simply
refreshes them. A parse problem (unknown header, a non-numeric, non-finite or non-positive
value, an unparseable date) raises instead of silently dropping data, because a
silently shortened series would shift every market feature built from it. For the same
reason a download that would REPLACE a stored file with a shorter series (later first
date, earlier last date, or >1 % fewer rows; e.g. a vendor starting to serve only the
last ten years) is refused; delete the old file to accept a deliberate change.

Run:  python -m collectors.market [--out DIR]
"""
from __future__ import annotations

import argparse
import csv
import io
import math
import sys
from datetime import datetime
from pathlib import Path

from .common import RAW, RateLimiter, http_get, log_provenance, read_csv, write_csv

VIX_URL = "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv"
FRED_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={series}"
FRED_SERIES = "NASDAQ100"
OUT_DIR = RAW / "market"
VIX_FIELDS = ["date", "open", "high", "low", "close"]
NDX_FIELDS = ["date", "close"]
FRED_MISSING = {"", ".", "NA", "NaN", "nan"}   # FRED's marker for "no observation"
REQUEST_SPACING_S = 2.0                         # be polite to two small hosts
SHRINK_TOLERANCE = 0.01                         # a refresh may not lose more than 1 % of the rows
BOM = "\ufeff"                                  # some CSV exports start with a byte-order mark


def _iso(day: str, fmt: str) -> str:
    """Parse a date string with `fmt` and return it as ISO YYYY-MM-DD."""
    return datetime.strptime(day.strip(), fmt).date().isoformat()


def _positive(text: str, what: str) -> float:
    """Parse a price/level; raise if it is not a finite positive number (bad data must not pass)."""
    value = float(text)
    if not (math.isfinite(value) and value > 0):
        raise ValueError(f"{what}: non-positive value {text!r}")
    return value


def _sorted_unique(rows: list[dict], source: str) -> list[dict]:
    """Sort by ISO date and fail on duplicate dates (a duplicate means the file is not daily)."""
    rows = sorted(rows, key=lambda r: r["date"])
    for earlier, later in zip(rows, rows[1:]):
        if earlier["date"] == later["date"]:
            raise ValueError(f"{source}: duplicate date {later['date']}")
    return rows


def parse_vix(text: str) -> list[dict]:
    """Parse Cboe's VIX_History.csv into ISO-dated OHLC rows, oldest first.

    Cboe writes dates as MM/DD/YYYY. Rows are kept exactly as published (VIX is an
    index level, so there is nothing to adjust); only the date format changes.
    """
    reader = csv.DictReader(io.StringIO(text.lstrip(BOM)))
    wanted = {"DATE", "OPEN", "HIGH", "LOW", "CLOSE"}
    if not reader.fieldnames or not wanted <= {f.strip().upper() for f in reader.fieldnames}:
        raise ValueError(f"VIX: unexpected header {reader.fieldnames}")
    rows = []
    for raw in reader:
        # DictReader files surplus cells under the key None (hence `if k`) and gives None for the
        # cells a short row lacks (hence `v or ""`).
        rec = {k.strip().upper(): (v or "").strip() for k, v in raw.items() if k}
        if not any(rec.values()):
            continue                                  # blank line
        day = _iso(rec["DATE"], "%m/%d/%Y")
        rows.append({"date": day, **{k.lower(): _positive(rec[k], f"VIX {day} {k}")
                                      for k in ("OPEN", "HIGH", "LOW", "CLOSE")}})
    return _sorted_unique(rows, "VIX")


def parse_fred(text: str, series: str = FRED_SERIES) -> tuple[list[dict], int]:
    """Parse a FRED fredgraph.csv into (date, close) rows plus the count of missing days.

    The date column is 'observation_date' (current exports) or 'DATE' (older ones);
    the value column is named after the series id. Missing observations ('.' or an
    empty field) are skipped, not filled: a holiday has no index level, and the
    trading calendar, not this file, decides which sessions exist.
    """
    reader = csv.DictReader(io.StringIO(text.lstrip(BOM)))
    names = [f.strip() for f in (reader.fieldnames or [])]
    date_col = next((n for n in names if n.lower() in ("observation_date", "date")), None)
    if date_col is None or series not in names:
        raise ValueError(f"FRED {series}: unexpected header {names}")
    rows, missing = [], 0
    for raw in reader:
        # The same two DictReader quirks as in parse_vix.
        rec = {k.strip(): (v or "").strip() for k, v in raw.items() if k}
        if not rec.get(date_col):
            continue                                  # blank line
        if rec[series] in FRED_MISSING:
            missing += 1
            continue
        day = _iso(rec[date_col], "%Y-%m-%d")
        rows.append({"date": day, "close": _positive(rec[series], f"FRED {series} {day}")})
    return _sorted_unique(rows, f"FRED {series}"), missing


def _span(rows: list[dict]) -> str:
    """First and last date of a series, for the provenance notes."""
    return f"{rows[0]['date']}..{rows[-1]['date']}" if rows else "empty"


def _refuse_shorter(path: Path, rows: list[dict]) -> None:
    """Raise if replacing the stored file at `path` with `rows` would shrink the series.

    Why: the files are complete rewrites, so a truncated download (a vendor serving only
    recent years, a half-sent response that still parses) would otherwise silently cut
    the history that every market feature is built from. No stored file means no check.
    """
    if not path.exists():
        return
    old = [r["date"] for r in read_csv(path)]
    if not old:
        return
    # ISO dates compare correctly as text: refuse a later first date, an earlier last date or
    # more than SHRINK_TOLERANCE fewer rows.
    if (rows[0]["date"] > min(old) or rows[-1]["date"] < max(old)
            or len(rows) < len(old) * (1 - SHRINK_TOLERANCE)):
        raise ValueError(
            f"{path.name}: the download ({_span(rows)}, {len(rows)} rows) is shorter than the "
            f"stored file ({min(old)}..{max(old)}, {len(old)} rows); not replacing it")


def collect_vix(out_dir: Path, limiter: RateLimiter) -> int:
    """Download VIX history, write vix.csv and log provenance. Returns the row count."""
    rows = parse_vix(http_get(VIX_URL, limiter=limiter).decode("utf-8"))
    # An empty series is an error, not a valid download. Checked first because
    # _refuse_shorter reads rows[0].
    if not rows:
        raise ValueError("VIX: the download parsed to zero rows")
    path = out_dir / "vix.csv"
    _refuse_shorter(path, rows)
    n = write_csv(path, rows, VIX_FIELDS)
    log_provenance("market_vix", "Cboe VIX_History.csv (cdn.cboe.com)", n, path, _span(rows))
    return n


def collect_nasdaq100(out_dir: Path, limiter: RateLimiter) -> int:
    """Download the NASDAQ100 index from FRED, write nasdaq100.csv and log provenance."""
    body = http_get(FRED_URL.format(series=FRED_SERIES), limiter=limiter).decode("utf-8")
    rows, missing = parse_fred(body)
    if not rows:
        raise ValueError("FRED NASDAQ100: the download parsed to zero rows")
    path = out_dir / "nasdaq100.csv"
    _refuse_shorter(path, rows)
    n = write_csv(path, rows, NDX_FIELDS)
    log_provenance("market_nasdaq100", "FRED NASDAQ100 (fred.stlouisfed.org)", n, path,
                   f"{_span(rows)}; {missing} days without a value skipped")
    return n


def main(argv: list[str] | None = None) -> None:
    """Command line entry: fetch both series; exit 1 if either fails (the other is still saved)."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--out", type=Path, default=OUT_DIR, help="output folder")
    args = parser.parse_args(argv)
    limiter = RateLimiter(REQUEST_SPACING_S)
    failed = 0
    for name, collect in (("vix", collect_vix), ("nasdaq100", collect_nasdaq100)):
        try:
            print(f"{name}: {collect(args.out, limiter)} rows -> {args.out / (name + '.csv')}")
        except Exception as err:  # noqa: BLE001 - try the other series, then exit non-zero
            failed += 1
            print(f"{name}: FAILED {type(err).__name__}: {err}", file=sys.stderr)
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
