"""Download SEC XBRL "company facts" and keep the few tags we need as one long table.

Source: https://data.sec.gov/api/xbrl/companyfacts/CIK##########.json. One call returns every
fact a company ever tagged in its 10-Q / 10-K filings, and each fact carries the date it
was *filed*. That date is what makes point-in-time fundamentals possible (EDGE_CASES D.21):
src/fundamentals.py only uses a fact for an event if it was filed strictly before the
release, because the current quarter's numbers come out *at* the event.

Fair access (G.37): at most 10 requests/s with a declared User-Agent, so a RateLimiter(0.15)
paces the calls. The raw JSON (several MB per company) is cached in data/cache/xbrl/ (git-ignored,
restored between GitHub Actions runs by actions/cache) and reused while younger than
--max-age-hours, so a re-run only downloads what is missing or stale and a crashed run resumes
where it stopped. One company failing (HTTP 404, malformed JSON) is logged and skipped; its rows
from the previous run, if any, are kept (G.35, G.40).

GOOG and GOOGL share CIK 1652044, so it is requested once (B.11). Companies that file 20-F/40-F
instead of 10-Q/10-K (ARM, ASML, PDD, ...) simply have no rows: their fundamentals stay NaN.

Only the tags listed below are extracted (the rest of a companyfacts file is ~95% noise for this
project) and only facts that came from a 10-Q, 10-K, 10-Q/A, 10-K/A or 10-KT. Every reported
version of a value is kept (the same quarter appears again as a comparative in later filings and
may have been restated); choosing the right version is the job of src/fundamentals.py.

Tag gaps: a company that tags an item with a name outside the lists below gets NaN in the matching
column of src/fundamentals.py. After every run coverage_gaps() prints "GAP <ticker>: no recent
revenue / net income / shares fact" for active companies in that position (the first pull listed
XEL for revenue and MNST, BKNG, EXC for net income), so the missing tag name can be added here.

Output: data/raw/xbrl/facts_long.csv.gz, one row per fact version:
  cik, taxonomy, tag, unit, start, end, val, accn, fy, fp, form, filed, frame
`start` is empty for point-in-time (instant) facts such as share counts; `frame` is empty unless
SEC assigned one. `fy`/`fp` describe the filing, not the period, so downstream code never uses them.

Run:  python -m collectors.xbrl [--max-age-hours 24] [--ciks 1045810 789019]
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import date, timedelta

from .common import (CACHE, RAW, RateLimiter, SEC_USER_AGENT, http_get, log_provenance,
                     read_csv, write_csv)
from .sec_events import universe_ciks

CACHE_DIR = CACHE / "xbrl"
OUT = RAW / "xbrl" / "facts_long.csv.gz"
COMPANYFACTS = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json"
FIELDS = ["cik", "taxonomy", "tag", "unit", "start", "end", "val", "accn", "fy", "fp",
          "form", "filed", "frame"]
FORMS = {"10-Q", "10-K", "10-Q/A", "10-K/A", "10-KT"}

# Tags, each list in priority order (src/fundamentals.py takes the first tag that has a value
# for a period: companies switched tags when ASC 606 replaced SalesRevenueNet in 2018).
#
# Goods-only / services-only revenue: a company that tags one of them next to a total is
# reporting a component, so src/fundamentals.py trusts them only when nothing else exists.
REVENUE_PART_TAGS = ["SalesRevenueGoodsNet", "SalesRevenueServicesNet"]
REVENUE_TAGS = [
    "RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet",
    "RevenueFromContractWithCustomerIncludingAssessedTax", "RevenuesNetOfInterestExpense",
] + REVENUE_PART_TAGS
COST_TAGS = ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold",
             "CostOfGoodsAndServiceExcludingDepreciationDepletionAndAmortization"]
GROSS_PROFIT_TAGS = ["GrossProfit"]
# Adobe and other software companies tag R&D with the Software variant (no R&D rows at all in the
# first real pull for ADBE); it is the last fallback.
RND_TAGS = ["ResearchAndDevelopmentExpense",
            "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost",
            "ResearchAndDevelopmentExpenseSoftwareExcludingAcquiredInProcessCost"]
# In the first real pull NetIncomeLoss was missing for whole years of BKNG, MNST, AVGO, AEP and
# EXC (loss_maker was empty for them). ProfitLoss (net income incl. non-controlling interests)
# and the to-common-shareholders line are the usual alternatives; only the sign is used
# (loss_maker), so the fallbacks are safe. coverage_gaps() reports who is still empty.
NET_INCOME_TAGS = ["NetIncomeLoss", "ProfitLoss",
                   "NetIncomeLossAvailableToCommonStockholdersBasic"]
OPERATING_INCOME_TAGS = ["OperatingIncomeLoss"]
# Share counts: (taxonomy, tag) in fallback order. The cover-page count (dei) is the newest
# and most direct; the other two only matter when it is missing.
SHARE_TAGS = [("dei", "EntityCommonStockSharesOutstanding"),
              ("us-gaap", "CommonStockSharesOutstanding"),
              ("us-gaap", "WeightedAverageNumberOfDilutedSharesOutstanding")]

TAGS: dict[str, list[str]] = {
    "us-gaap": (REVENUE_TAGS + COST_TAGS + GROSS_PROFIT_TAGS + RND_TAGS + NET_INCOME_TAGS
                + OPERATING_INCOME_TAGS
                + [tag for taxonomy, tag in SHARE_TAGS if taxonomy == "us-gaap"]),
    "dei": [tag for taxonomy, tag in SHARE_TAGS if taxonomy == "dei"],
}

_limiter = RateLimiter(0.15)   # ~6-7 requests/s, under the SEC's 10/s ceiling


def cached_companyfacts(cik: int, max_age_hours: float) -> tuple[dict, bool]:
    """Company facts for one CIK as parsed JSON, plus whether the cache served it.

    A cached file younger than `max_age_hours` is reused. The body is parsed *before* it is
    written to the cache, and written via a temporary file, so a malformed response or an
    interrupted run can never leave a corrupt file that every later run would trip over.
    A cached file that fails to parse is simply downloaded again.
    """
    path = CACHE_DIR / f"CIK{cik:010d}.json"
    if path.exists() and (time.time() - path.stat().st_mtime) < max_age_hours * 3600:
        try:
            return json.loads(path.read_text(encoding="utf-8")), True
        except ValueError:
            pass   # corrupt cache entry: fall through and download again
    body = http_get(COMPANYFACTS.format(cik=cik), user_agent=SEC_USER_AGENT, limiter=_limiter)
    data = json.loads(body)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_bytes(body)
    tmp.replace(path)
    return data, False


def extract_rows(cik: int, companyfacts: dict) -> list[dict]:
    """Pull the wanted tags out of one companyfacts document into flat rows.

    companyfacts nests facts as facts[taxonomy][tag]["units"][unit] = [fact, ...] where each fact
    has end, val, accn, fy, fp, form, filed (+ start for durations, frame sometimes). Facts that
    did not come from a 10-Q/10-K family form, or that lack an end date, value or filed date
    (a fact with no filed date cannot be placed in time), are skipped. Nothing is aggregated or
    de-duplicated: e.g. a multi-class company reports one cover-page share count per class with
    the same accn and end, and src/fundamentals.py needs all of them.
    """
    rows = []
    for taxonomy, tags in TAGS.items():
        block = companyfacts.get("facts", {}).get(taxonomy, {})
        for tag in tags:
            for unit, facts in block.get(tag, {}).get("units", {}).items():
                for f in facts:
                    # `val is None`, not `not val`: a reported 0 is a real value.
                    if (f.get("form") not in FORMS or not f.get("end") or not f.get("filed")
                            or f.get("val") is None):
                        continue
                    rows.append({
                        "cik": cik, "taxonomy": taxonomy, "tag": tag, "unit": unit,
                        "start": f.get("start") or "", "end": f["end"], "val": f["val"],
                        "accn": f.get("accn") or "", "fy": f.get("fy") or "",
                        "fp": f.get("fp") or "", "form": f["form"], "filed": f["filed"],
                        "frame": f.get("frame") or "",
                    })
    return rows


def sort_key(row: dict) -> tuple:
    """Stable order for the output file, so reruns give small, readable git diffs."""
    return (int(row["cik"]), row["taxonomy"], row["tag"], row["unit"], row["end"],
            row["start"], row["filed"], row["accn"])


def merge_with_previous(previous: list[dict], new: list[dict], refreshed: set[int],
                        keep: set[int]) -> list[dict]:
    """New rows for the CIKs refreshed in this run, previous rows for the other CIKs in `keep`.

    This is what makes partial runs (--ciks) and failures safe: a CIK that failed to download,
    or was not asked for, keeps what the last successful run stored instead of vanishing from
    the file. CIKs outside `keep` (no longer in the universe) are dropped.
    """
    kept = [r for r in previous if int(r["cik"]) in keep and int(r["cik"]) not in refreshed]
    return sorted(kept + new, key=sort_key)


def coverage_gaps(rows: list[dict], years: int = 2) -> dict[int, list[str]]:
    """Active companies whose recent facts lack revenue, net income or a share count.

    A company that filed facts during the last `years` years (counted back from the newest filing
    in `rows`) but has none for one of these items uses a tag that is not in the lists above, and
    the matching columns of src/fundamentals.py are empty for it. The run prints them, so a
    missing tag shows up as a name to fix here instead of as silent NaN. Returns {cik: items}.
    """
    if not rows:
        return {}
    cutoff = (date.fromisoformat(max(r["filed"] for r in rows)) - timedelta(days=365 * years)
              ).isoformat()
    wanted = {"revenue": set(REVENUE_TAGS), "net income": set(NET_INCOME_TAGS),
              "shares": {tag for _, tag in SHARE_TAGS}}
    seen: dict[int, set[str]] = {}
    for r in rows:
        if r["filed"] >= cutoff:
            seen.setdefault(int(r["cik"]), set()).add(r["tag"])
    # `tags & present` is empty when the company filed none of the tags wanted for that item.
    return {cik: [item for item, tags in wanted.items() if not tags & present]
            for cik, present in sorted(seen.items())
            if any(not tags & present for tags in wanted.values())}


def main(argv: list[str] | None = None) -> None:
    """Download (or reuse cached) companyfacts for the universe and rewrite facts_long.csv.gz."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--max-age-hours", type=float, default=24.0,
                        help="reuse cached companyfacts JSON younger than this")
    parser.add_argument("--ciks", nargs="*", type=int, help="default: every universe CIK")
    args = parser.parse_args(argv)

    universe = universe_ciks()
    ciks = sorted(universe)
    if args.ciks:
        unknown = sorted(set(args.ciks) - set(universe))
        if unknown:
            print(f"ignoring CIKs not in config/universe.csv: {unknown}")
        ciks = [c for c in ciks if c in set(args.ciks)]

    new_rows: list[dict] = []
    refreshed: set[int] = set()
    cached = 0
    failed: list[str] = []
    for cik in ciks:
        try:
            data, from_cache = cached_companyfacts(cik, args.max_age_hours)
            rows = extract_rows(cik, data)
        except Exception as err:  # noqa: BLE001 - one bad CIK must not stop the run
            failed.append(f"{universe[cik]}: {err}"[:120])
            continue
        new_rows += rows
        refreshed.add(cik)
        cached += from_cache
        print(f"{universe[cik]:<12} CIK {cik:>7}  {len(rows):>6} fact rows"
              f"{'  (cache)' if from_cache else ''}")

    if ciks and not refreshed:
        # Nothing downloaded (SEC unreachable, blocked User-Agent, ...): keep the old file.
        notes = f"no CIK could be fetched; FAILED {len(failed)}: {'; '.join(failed)}"
        log_provenance("sec_xbrl_facts", "SEC EDGAR XBRL companyfacts API", 0, OUT, notes)
        sys.exit(notes)

    previous = read_csv(OUT) if OUT.exists() else []
    rows = merge_with_previous(previous, new_rows, refreshed, keep=set(universe))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT.with_name("facts_long.tmp.csv.gz")   # keeps .gz so write_csv compresses it
    n = write_csv(tmp, rows, FIELDS)
    tmp.replace(OUT)
    gaps = coverage_gaps(rows)
    for cik, items in gaps.items():
        print(f"GAP {universe.get(cik, cik)}: no recent {', '.join(items)} fact; "
              "check which tag the company uses")
    notes = (f"{len(refreshed)}/{len(ciks)} CIKs refreshed ({cached} from cache), "
             f"{len(new_rows)} new fact rows, {len(rows)} total"
             + (f"; FAILED {len(failed)}: {'; '.join(failed)}" if failed else "")
             + (f"; tag gaps: {', '.join(str(universe.get(c, c)) for c in gaps)}" if gaps else ""))
    log_provenance("sec_xbrl_facts", "SEC EDGAR XBRL companyfacts API", n, OUT, notes)
    print(f"wrote {n} fact rows -> {OUT}\n{notes}")


if __name__ == "__main__":
    main()
