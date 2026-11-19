"""Build config/universe.csv: every company that was in the Nasdaq-100 during 2026.

Using the whole 2026 membership (not just today's list) keeps companies that left
the index in the sample, which reduces survivorship bias.

Membership sources (checked 2026-11-04):
  * Nasdaq-100 constituents as of 2026-02-01 (topforeignstocks.com list of the index)
  * Nasdaq Inc. press releases announcing changes during 2026 (see CHANGES_2026)
  * Nasdaq-100 Technology Sector index (NDXT) constituents as of 2026-05-01 (nasdaq.com)
SEC data (CIK, SIC industry code, filer type) comes from SEC EDGAR.

Run:  python -m collectors.universe
"""
from __future__ import annotations

from .common import CONFIG, RateLimiter, SEC_USER_AGENT, get_json, log_provenance, write_csv

NDX_2026_02_01 = """
ADBE ADP AMD ABNB ALNY GOOGL GOOG AMZN AEP AMGN ADI AAPL AMAT APP ARM ASML TEAM ADSK
AXON BKR BKNG AVGO CDNS CHTR CTAS CSCO CCEP CTSH CMCSA CEG CPRT CSGP COST CRWD CSX DDOG
DXCM FANG DASH EA EXC FAST FER FTNT GEHC GILD HON IDXX INSM INTC INTU ISRG KDP KLAC KHC
LRCX LIN MAR MRVL MELI META MCHP MU MSFT MSTR MDLZ MPWR MNST NFLX NVDA NXPI ODFL ORLY PCAR
PLTR PANW PAYX PYPL PDD PEP QCOM REGN ROP ROST STX SHOP SBUX SNPS TTWO TSLA TXN TRI TMUS
VRSK VRTX WMT WBD WDC WDAY XEL ZS
""".split()

# (effective date, ticker, "added"/"removed", source)
CHANGES_2026 = [
    ("2026-01-20", "WMT", "added", "Nasdaq press release 2026-01-09"),
    ("2026-01-20", "AZN", "removed", "Nasdaq press release 2026-01-09"),
    ("2026-04-20", "SNDK", "added", "Nasdaq press release 2026-04-10"),
    ("2026-04-20", "TEAM", "removed", "Nasdaq press release 2026-04-10"),
    ("2026-06-22", "ALAB", "added", "Nasdaq press release 2026-06-11"),
    ("2026-06-22", "CRWV", "added", "Nasdaq press release 2026-06-11"),
    ("2026-06-22", "NBIS", "added", "Nasdaq press release 2026-06-11"),
    ("2026-06-22", "RKLB", "added", "Nasdaq press release 2026-06-11"),
    ("2026-06-22", "TER", "added", "Nasdaq press release 2026-06-11"),
    ("2026-06-22", "CHTR", "removed", "Nasdaq press release 2026-06-11"),
    ("2026-06-22", "CTSH", "removed", "Nasdaq press release 2026-06-11"),
    ("2026-06-22", "INSM", "removed", "Nasdaq press release 2026-06-11"),
    ("2026-06-22", "VRSK", "removed", "Nasdaq press release 2026-06-11"),
    ("2026-06-22", "ZS", "removed", "Nasdaq press release 2026-06-11"),
    ("2026-07-07", "SPCX", "added", "Nasdaq press release 2026-06-26 (fast entry)"),
    ("2026-10-09", "MRNA", "added", "Nasdaq press release 2026-10-01"),
    ("2026-10-09", "WBD", "removed", "Nasdaq press release 2026-10-01"),
]

NDXT_2026_05_01 = set("""
ADBE AMD GOOGL GOOG ADI AAPL AMAT APP ARM ASML ADSK AVGO CDNS CTSH CRWD DDOG DASH FTNT
INTC INTU KLAC LRCX MRVL META MCHP MU MSFT MPWR NVDA NXPI PLTR PANW PDD QCOM ROP SNDK STX
SHOP MSTR SNPS TXN TRI WDC WDAY ZS
""".split())

# Tickers that are no longer in SEC's current ticker list (acquired/renamed/foreign).
# CIKs looked up on EDGAR so their filing history can still be collected.
MANUAL_CIKS = {"EA": 712515, "WBD": 1437107, "AZN": 901832}

FIELDS = [
    "ticker", "cik", "company", "sic", "sic_description", "filer_category",
    "in_ndx_2026_02_01", "added_2026", "removed_2026", "member_2026_11_04",
    "in_ndxt_2026_05_01", "notes",
]


def build() -> list[dict]:
    """One row per company that was in the Nasdaq-100 at any time in 2026.

    The tickers are the February list plus every ticker added or removed since (a union, so
    companies that left the index stay in the sample). Name, CIK, SIC code and filer category
    come from SEC EDGAR; the membership flags come from the lists above. A ticker missing from
    SEC's current list takes its CIK from MANUAL_CIKS if it is there; one with no CIK at all is
    kept, with a note.
    """
    limiter = RateLimiter(0.15)  # SEC fair-access limit is 10 requests/second
    sec_map = get_json("https://www.sec.gov/files/company_tickers.json",
                       user_agent=SEC_USER_AGENT, limiter=limiter)
    # company_tickers.json is keyed by a running index; only its values (ticker, CIK) matter.
    ticker_to_cik = {v["ticker"].upper(): int(v["cik_str"]) for v in sec_map.values()}

    added = {t: d for d, t, kind, _ in CHANGES_2026 if kind == "added"}
    removed = {t: d for d, t, kind, _ in CHANGES_2026 if kind == "removed"}
    # The February list plus every later change: names that left the index are kept.
    tickers = sorted(set(NDX_2026_02_01) | set(added) | set(removed))

    rows = []
    for t in tickers:
        notes = []
        # SEC's current list wins; MANUAL_CIKS only fills the gaps.
        cik = ticker_to_cik.get(t) or MANUAL_CIKS.get(t)
        if t in MANUAL_CIKS:
            notes.append("CIK set manually (ticker not in SEC's current list)")
        company = sic = sic_desc = category = ""
        if cik:
            # The submissions API addresses a company by its CIK zero-padded to 10 digits.
            sub = get_json(f"https://data.sec.gov/submissions/CIK{cik:010d}.json",
                           user_agent=SEC_USER_AGENT, limiter=limiter)
            company = sub.get("name", "")
            sic = sub.get("sic", "")
            sic_desc = sub.get("sicDescription", "")
            category = sub.get("category", "")
        else:
            notes.append("no CIK found")
        in_feb = t in NDX_2026_02_01
        # Member on 2026-11-04: in the February list or added since, and not removed. This assumes
        # no ticker is removed and later re-added (none is in CHANGES_2026).
        is_member = (in_feb or t in added) and t not in removed
        rows.append({
            "ticker": t, "cik": cik or "", "company": company, "sic": sic,
            "sic_description": sic_desc, "filer_category": category,
            "in_ndx_2026_02_01": int(in_feb), "added_2026": added.get(t, ""),
            "removed_2026": removed.get(t, ""), "member_2026_11_04": int(is_member),
            "in_ndxt_2026_05_01": int(t in NDXT_2026_05_01), "notes": "; ".join(notes),
        })
    return rows


def main() -> None:
    """Build the universe, write config/universe.csv and log the run in the provenance file."""
    rows = build()
    out = CONFIG / "universe.csv"
    n = write_csv(out, rows, FIELDS)
    log_provenance("universe", "Nasdaq lists + SEC EDGAR submissions API", n, out,
                   "2026 Nasdaq-100 union; membership as listed in collectors/universe.py")
    print(f"wrote {n} tickers -> {out}")


if __name__ == "__main__":
    main()
