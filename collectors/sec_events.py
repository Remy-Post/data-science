"""Find every 8-K that reports Item 2.02 (Results of Operations) for each universe company.

Source: SEC EDGAR submissions API, https://data.sec.gov/submissions/CIK##########.json.
`filings.recent` holds the latest ~1,000 filings; older ones sit in the extra pages
listed under `filings.files`. Fair access (EDGE_CASES G.37): at most 10 requests/s
with a declared User-Agent; raw JSON is cached in data/cache/sec/ (git-ignored).

`acceptanceDateTime` looks like local time but is UTC (EDGE_CASES A.1; verified on
NVDA 2026-08-26T20:21:19Z = 4:21 pm EDT), so it is stored with a trailing Z and
converted to New York time only downstream. EDGAR filing *dates* roll to the next
business day after 5:30 pm ET (A.5), so later code uses the acceptance time.

Multi-item 8-Ks (2.02 + 7.01 + 9.01) are normal, so a filing qualifies when "2.02"
appears anywhere in its items (B.9). 8-K/A amendments are kept here, flagged by
`form`, and dropped later in src/events.py (B.8). Companies with no Item 2.02
8-Ks at all (foreign private issuers filing 6-K: ARM, ASML, PDD, TRI, CCEP, FER,
AZN) are reported in the provenance notes (B.10).

GOOG and GOOGL share CIK 1652044, so filings are collected once per CIK (B.11).

Output: data/raw/sec/item202_filings.csv, one row per 8-K or 8-K/A with Item 2.02:
  cik, tickers, company, accession, form, filing_date, report_date, acceptance_utc,
  items, primary_doc, primary_doc_description, size
Run:  python -m collectors.sec_events [--max-age-hours 12] [--ciks 1045810 804328]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import time
from collections import defaultdict
from pathlib import Path

from .common import (CACHE, CONFIG, RAW, RateLimiter, SEC_USER_AGENT, http_get,
                     log_provenance, read_csv, write_csv)

CACHE_DIR = CACHE / "sec"
OUT = RAW / "sec" / "item202_filings.csv"
SUBMISSIONS = "https://data.sec.gov/submissions/{name}"
FIELDS = ["cik", "tickers", "company", "accession", "form", "filing_date", "report_date",
          "acceptance_utc", "items", "primary_doc", "primary_doc_description", "size"]
# 8-K/A amendments are kept (flagged by `form`); src/events.py drops them later (B.8).
FORMS = {"8-K", "8-K/A"}

# YYYY-MM-DDTHH:MM:SS at the start of the string (match() anchors it there). Whatever follows,
# ".000Z" or nothing, is ignored because acceptance_to_utc keeps only the first 19 characters.
_UTC_STAMP = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d")
_limiter = RateLimiter(0.15)   # ~6-7 requests/s, under the SEC's 10/s ceiling


def cached_json(name: str, max_age_hours: float) -> dict:
    """Fetch data.sec.gov/submissions/{name}, reusing the cached copy if it is fresh."""
    path = CACHE_DIR / name
    if path.exists() and (time.time() - path.stat().st_mtime) < max_age_hours * 3600:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            pass                    # a truncated cache file is fetched again, not trusted
    body = http_get(SUBMISSIONS.format(name=name), user_agent=SEC_USER_AGENT, limiter=_limiter)
    data = json.loads(body)         # an error page must not reach the cache
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(body)
    os.replace(tmp, path)           # atomic: a crash never leaves a half-written cache file
    return data


def columns_to_rows(block: dict) -> list[dict]:
    """The submissions API stores filings column-wise; turn them into row dicts."""
    keys = list(block)
    # Every column has one entry per filing, so the accession list gives the row count.
    n = len(block.get("accessionNumber", []))
    return [{k: block[k][i] for k in keys} for i in range(n)]


def acceptance_to_utc(value: str | None) -> str:
    """'2026-08-26T20:21:19.000Z' -> '2026-08-26T20:21:19Z' (the value is already UTC).

    A missing or malformed stamp gives "": src.events logs such a filing as untimed instead
    of placing it on a made-up date.
    """
    value = (value or "").strip()
    return value[:19] + "Z" if _UTC_STAMP.match(value) else ""


def item202_rows(cik: int, tickers: str, max_age_hours: float) -> tuple[list[dict], str]:
    """All Item 2.02 8-K / 8-K/A filings for one CIK, newest first. Returns (rows, company)."""
    sub = cached_json(f"CIK{cik:010d}.json", max_age_hours)
    filings = columns_to_rows(sub["filings"]["recent"])
    for extra in sub["filings"].get("files", []):
        # Older pages never change, so they can be cached for much longer.
        filings += columns_to_rows(cached_json(extra["name"], max_age_hours=24 * 365))
    out, seen = [], set()
    for f in filings:
        items = f.get("items") or ""
        # `items` is one string naming every item of the filing, so a substring test finds 2.02
        # inside a multi-item 8-K (B.9).
        if f.get("form") not in FORMS or "2.02" not in items or f["accessionNumber"] in seen:
            continue
        seen.add(f["accessionNumber"])      # the same filing must not appear twice (two pages)
        out.append({
            "cik": cik, "tickers": tickers, "company": sub.get("name", ""),
            "accession": f["accessionNumber"], "form": f["form"],
            "filing_date": f.get("filingDate", ""), "report_date": f.get("reportDate", ""),
            "acceptance_utc": acceptance_to_utc(f.get("acceptanceDateTime", "")),
            "items": items, "primary_doc": f.get("primaryDocument", ""),
            "primary_doc_description": f.get("primaryDocDescription", ""),
            "size": f.get("size", ""),
        })
    # Newest first; a filing without an acceptance time ("") sorts last.
    out.sort(key=lambda r: r["acceptance_utc"], reverse=True)
    return out, sub.get("name", "")


def universe_ciks() -> dict[int, str]:
    """CIK -> space-separated tickers (GOOG and GOOGL share one CIK)."""
    by_cik: dict[int, list[str]] = defaultdict(list)
    for row in read_csv(CONFIG / "universe.csv"):
        if row["cik"]:
            by_cik[int(row["cik"])].append(row["ticker"])
    return {cik: " ".join(sorted(t)) for cik, t in by_cik.items()}


def previous_rows_by_cik() -> dict[int, list[dict]]:
    """Rows of the existing output file grouped by CIK ({} if there is none yet)."""
    if not OUT.exists():
        return {}
    by_cik: dict[int, list[dict]] = defaultdict(list)
    for row in read_csv(OUT):
        by_cik[int(row["cik"])].append(row)
    return by_cik


def main(argv: list[str] | None = None) -> None:
    """Collect the Item 2.02 filings of every universe CIK and rewrite the output CSV."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--max-age-hours", type=float, default=12.0,
                        help="reuse cached submissions JSON younger than this")
    parser.add_argument("--ciks", nargs="*", type=int, help="default: every universe CIK")
    args = parser.parse_args(argv)

    ciks = universe_ciks()
    old = previous_rows_by_cik()
    rows: list[dict] = []
    if args.ciks:
        # A partial run must not erase the other companies from the output file.
        rows = [r for c, rs in old.items() if c not in set(args.ciks) for r in rs]
        ciks = {c: t for c, t in ciks.items() if c in set(args.ciks)}
    none_found, failed = [], []
    for cik, tickers in sorted(ciks.items(), key=lambda kv: kv[1]):
        try:
            found, _ = item202_rows(cik, tickers, args.max_age_hours)
        except Exception as err:  # noqa: BLE001 - log and keep going
            failed.append(f"{tickers}: {err}"[:120])
            rows += old.get(cik, [])    # keep the last good copy of a company that failed to refresh
            continue
        if not found:
            none_found.append(tickers)
        rows += found
    if failed and not rows:
        # No row from this run and none kept from an earlier one: stop rather than write an
        # empty file.
        raise SystemExit(f"every CIK failed, keeping the existing file: {'; '.join(failed)}")
    # A fixed order (ticker, then oldest first), so a rerun changes only the lines of new filings.
    rows.sort(key=lambda r: (r["tickers"], r["acceptance_utc"]))
    n = write_csv(OUT, rows, FIELDS)
    notes = (f"{len(ciks)} CIKs; no Item 2.02 8-Ks (foreign/6-K or none): {' '.join(none_found)}"
             + (f"; FAILED: {'; '.join(failed)}" if failed else ""))
    log_provenance("sec_item202_filings", "SEC EDGAR submissions API", n, OUT, notes)
    print(f"wrote {n} Item 2.02 filings -> {OUT}\n{notes}")


if __name__ == "__main__":
    main()
