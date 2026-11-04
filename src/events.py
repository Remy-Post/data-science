"""Build the event table: one earnings release per company and fiscal quarter.

Inputs
  data/raw/sec/item202_filings.csv   every 8-K / 8-K/A with Item 2.02 (collectors.sec_events)
  data/raw/earnings_av/{T}.json      Alpha Vantage report dates and times (collectors.av_earnings)
  config/universe.csv                tickers, CIKs, membership and NDXT (tech) flags
  data/raw/prices/tiingo/QQQ|SPY     the trading calendar (src.tradingcal)

Rules (EDGE_CASES B and A)
  * Item 2.02 also covers preliminary results, guidance updates, restatements and investor
    days (B.7). Each filing is matched to the Alpha Vantage report date within +-1 trading
    session; the first matched 8-K per (CIK, fiscal quarter) is the event. Filings with no
    report date within +-1 session are dropped as non-earnings 2.02s.
  * Companies (or years) not covered by Alpha Vantage fall back to a gap rule: a filing
    starts a new event only if no event was kept in the previous 45 days.
  * 8-K/A amendments are dropped unless the quarter has no original 8-K (B.8).
  * GOOG/GOOGL share CIK 1652044: one event per CIK, priced with GOOGL (B.11).
  * Release time = SEC acceptanceDateTime, which is UTC, converted with zoneinfo (A.1-A.2);
    never the filing date, which rolls over after 5:30 pm (A.5).
  * The 8-K can lag the press release (A.6). Alpha Vantage's date + reportTime give a
    second reaction day, used only as a cross-check: SEC acceptance times are the
    authoritative timestamp. A first build (2026-11-04) showed why: 38 of 93 conflicts were
    NVDA quarters that Alpha Vantage tags "pre-market" although NVIDIA always reports
    after the close. Conflicting events are flagged timing_conflict=1, the agreement rate
    is reported, and results are re-run without them as a robustness check.
  * Foreign private issuers (6-K filers: ARM, ASML, PDD, TRI, CCEP, FER, AZN) have no
    8-Ks and so no events here (B.10); `build_av_events` gives report-date events for
    the live test only.

Outputs
  data/processed/events.csv           one row per event
  data/processed/events_dropped.csv   every filing not used, with the reason
  data/processed/events_summary.json  counts at each step

Run:  python -m src.events
"""
from __future__ import annotations

import json
from datetime import date, datetime, time

import numpy as np
import pandas as pd

from .config import AV_DIR, CONFIG, ET, PRICE_TICKER_FOR_CIK, PROCESSED, SEC_FILINGS
from .tradingcal import TradingCalendar, to_et

MATCH_WINDOW = 1      # sessions between the 8-K and Alpha Vantage's reportedDate
GAP_DAYS = 45         # gap rule: a new event needs 45+ days since the previous one
AV_SESSION = {"pre-market": "pre_market", "post-market": "after_close"}
# Synthetic release times when only Alpha Vantage's date + session are known.
AV_RELEASE_TIME = {"pre_market": time(8, 0), "after_close": time(16, 5)}

EVENT_COLUMNS = [
    "event_id", "ticker", "cik", "company", "accession", "form", "items", "acceptance_utc",
    "release_ts_et", "release_date_et", "session", "intraday", "non_trading_day",
    "reaction_day", "pre_close_day", "sec_session", "sec_reaction_day",
    "av_reported_date", "av_report_time", "av_session", "av_reaction_day",
    "fiscal_period_end", "eps_reported", "eps_estimated", "surprise_pct",
    "timing_source", "timing_agree", "timing_conflict", "dedupe_method",
    "n_filings_in_quarter", "amended_only", "tech", "member_2026_11_04", "in_ndx_2026_02_01",
    "sic", "event_source",
]


# --------------------------------------------------------------------------- inputs
def load_universe() -> pd.DataFrame:
    return pd.read_csv(CONFIG / "universe.csv", dtype={"cik": "Int64", "sic": "string"})


def price_ticker(cik: int, tickers: list[str]) -> str:
    """The one ticker whose prices represent this company (GOOGL for Alphabet)."""
    return PRICE_TICKER_FOR_CIK.get(int(cik), sorted(tickers)[0])


def load_av_quarters(ticker: str) -> pd.DataFrame | None:
    """Alpha Vantage quarterlyEarnings for one ticker, oldest first (None if not fetched)."""
    path = AV_DIR / f"{ticker}.json"
    if not path.exists():
        return None
    q = pd.DataFrame(json.loads(path.read_text(encoding="utf-8")).get("quarterlyEarnings", []))
    if q.empty or "reportedDate" not in q:
        return None
    q = q[q["reportedDate"].notna() & (q["reportedDate"] != "None")].copy()
    q["reportedDate"] = pd.to_datetime(q["reportedDate"]).dt.date
    for col in ("reportedEPS", "estimatedEPS", "surprisePercentage"):
        q[col] = pd.to_numeric(q.get(col), errors="coerce")
    q["av_session"] = q.get("reportTime", pd.Series(index=q.index, dtype="object")).map(AV_SESSION)
    return q.sort_values("reportedDate").reset_index(drop=True)


def load_filings(cal: TradingCalendar) -> pd.DataFrame:
    """SEC filings with New York release times, sessions and SEC-based reaction days."""
    f = pd.read_csv(SEC_FILINGS, dtype={"cik": int, "items": str, "accession": str})
    f = f[f["acceptance_utc"].notna()].copy()
    ets = [to_et(x) for x in f["acceptance_utc"]]
    f["release_ts_et"] = ets
    f["release_date_et"] = [x.date() for x in ets]
    sessions = [cal.session_of(x) for x in ets]
    f["sec_session"] = [s for s, _ in sessions]
    f["non_trading_day"] = [n for _, n in sessions]
    f["sec_reaction_day"] = [cal.reaction_day(x) for x in ets]
    return f.sort_values(["cik", "acceptance_utc"]).reset_index(drop=True)


# ------------------------------------------------------------------- dedupe logic
def match_to_av(fil: pd.DataFrame, av: pd.DataFrame, cal: TradingCalendar) -> pd.Series:
    """Index into `av` of the report date within +-1 session of each filing (or -1)."""
    def sidx(d: date) -> int:
        return cal.index(cal.session_on_or_after(d))
    av_idx = np.array([sidx(d) for d in av["reportedDate"]])
    out = []
    for d in fil["release_date_et"]:
        dist = np.abs(av_idx - sidx(d))
        j = int(np.argmin(dist))
        out.append(j if dist[j] <= MATCH_WINDOW else -1)
    return pd.Series(out, index=fil.index)


def gap_rule(fil: pd.DataFrame) -> tuple[list[int], dict[int, str]]:
    """Fallback dedupe: originals first; a new event needs GAP_DAYS since the last one."""
    keep: list[int] = []
    reasons: dict[int, str] = {}
    kept_dates: list[date] = []
    for form_pass in ("8-K", "8-K/A"):
        for i, row in fil[fil["form"] == form_pass].iterrows():
            d = row["release_date_et"]
            near = [k for k in kept_dates if abs((d - k).days) < GAP_DAYS]
            if near:
                reasons[i] = (f"gap rule: within {GAP_DAYS} days of an event kept on {near[0]}"
                              if form_pass == "8-K" else "8-K/A of an event already kept")
                continue
            keep.append(i)
            kept_dates.append(d)
    return keep, reasons


def build_events(cal: TradingCalendar | None = None) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    """Return (events, dropped filings, summary counts)."""
    cal = cal or TradingCalendar.from_prices()
    uni = load_universe()
    fil = load_filings(cal)
    summary: dict = {"filings": int(len(fil)), "filings_8k": int((fil.form == "8-K").sum()),
                     "filings_8ka": int((fil.form == "8-K/A").sum())}

    events, dropped = [], []
    for cik, grp in fil.groupby("cik", sort=False):
        members = uni[uni["cik"] == cik]
        ticker = price_ticker(cik, members["ticker"].tolist())
        meta = members[members["ticker"] == ticker].iloc[0]
        av = load_av_quarters(ticker)
        grp = grp.copy()
        grp["av_j"] = -1
        method = pd.Series("gap_rule", index=grp.index)
        if av is not None:
            first_av = av["reportedDate"].min()
            covered = grp["release_date_et"].map(lambda d: (d - first_av).days >= -7)
            grp.loc[covered, "av_j"] = match_to_av(grp[covered], av, cal)
            method[covered] = "av_match"

        keep_idx: list[int] = []
        # (1) Alpha Vantage-covered filings: first original per matched quarter.
        av_rows = grp[method == "av_match"]
        for i in av_rows.index[av_rows["av_j"] < 0]:
            dropped.append((i, "no Alpha Vantage report date within +-1 session "
                               "(non-earnings Item 2.02)"))
        for j, qgrp in av_rows[av_rows["av_j"] >= 0].groupby("av_j"):
            originals = qgrp[qgrp["form"] == "8-K"]
            pick = (originals if len(originals) else qgrp).index[0]
            keep_idx.append(pick)
            grp.loc[pick, "n_in_q"] = len(qgrp)
            grp.loc[pick, "amended_only"] = int(len(originals) == 0)
            for i in qgrp.index:
                if i != pick:
                    dropped.append((i, "8-K/A with an original in the same quarter"
                                    if qgrp.loc[i, "form"] == "8-K/A"
                                    else "later Item 2.02 in the same fiscal quarter"))
        # (2) Not covered by Alpha Vantage: gap rule.
        gap_rows = grp[method == "gap_rule"]
        if len(gap_rows):
            keep_gap, reasons = gap_rule(gap_rows)
            keep_idx += keep_gap
            grp.loc[keep_gap, "n_in_q"] = 1
            grp.loc[keep_gap, "amended_only"] = (gap_rows.loc[keep_gap, "form"] == "8-K/A").astype(int)
            dropped += list(reasons.items())

        for i in keep_idx:
            row = grp.loc[i]
            q = av.iloc[int(row["av_j"])] if (av is not None and row["av_j"] >= 0) else None
            events.append(make_event(row, q, ticker, meta, method[i], cal))

    ev = pd.DataFrame(events)
    ev = ev.sort_values(["release_ts_et", "ticker"]).reset_index(drop=True)
    dup = ev.duplicated("event_id", keep="first")
    ev.loc[dup, "event_id"] = ev.loc[dup, "event_id"] + "b"
    drop_df = fil.loc[[i for i, _ in dropped], ["cik", "accession", "form", "items",
                                                 "acceptance_utc", "release_ts_et"]].copy()
    drop_df["reason"] = [r for _, r in dropped]
    tick = {int(c): price_ticker(c, uni[uni["cik"] == c]["ticker"].tolist())
            for c in uni["cik"].dropna().unique()}
    drop_df.insert(0, "ticker", drop_df["cik"].map(tick))

    both = ev["av_reaction_day"].notna()
    summary.update({
        "events": int(len(ev)), "companies": int(ev["cik"].nunique()),
        "dropped_filings": int(len(drop_df)),
        "dropped_by_reason": drop_df["reason"].str.replace(r"on \d{4}-\d\d-\d\d", "on <date>",
                                                           regex=True).value_counts().to_dict(),
        "dedupe_method": ev["dedupe_method"].value_counts().to_dict(),
        "timing_checked": int(both.sum()),
        "timing_agree_rate": float(ev.loc[both, "timing_agree"].mean()) if both.any() else None,
        "timing_conflicts": int(ev["timing_conflict"].sum()),
        "session_counts": ev["session"].value_counts().to_dict(),
        "tech_session_share": ev[ev["tech"] == 1]["session"].value_counts(normalize=True).round(4).to_dict(),
        "no_8k_companies": sorted(set(uni["ticker"]) - set(ev["ticker"]) - {"GOOG"}),
    })
    return ev[EVENT_COLUMNS], drop_df, summary


def make_event(row: pd.Series, q: pd.Series | None, ticker: str, meta: pd.Series,
               method: str, cal: TradingCalendar) -> dict:
    """One event row: SEC timing, Alpha Vantage cross-check and the final reaction day."""
    sec_rd = row["sec_reaction_day"]
    av_session = q["av_session"] if q is not None and isinstance(q["av_session"], str) else None
    av_rd = cal.reaction_day_from_session(q["reportedDate"], av_session) if av_session else None
    agree = None if av_rd is None else int(av_rd == sec_rd)
    use_av = False   # SEC acceptance time is authoritative; Alpha Vantage is a cross-check
    reaction = av_rd if use_av else sec_rd
    if use_av:
        session = av_session
        release_et = datetime.combine(q["reportedDate"], AV_RELEASE_TIME[av_session], tzinfo=ET)
        non_trading = 0
    else:
        session = row["sec_session"]
        release_et = row["release_ts_et"]
        non_trading = int(row["non_trading_day"])
    return {
        "event_id": f"{ticker}_{release_et:%Y%m%d}",
        "ticker": ticker, "cik": int(row["cik"]), "company": row["company"],
        "accession": row["accession"], "form": row["form"], "items": row["items"],
        "acceptance_utc": row["acceptance_utc"],
        "release_ts_et": release_et.isoformat(), "release_date_et": release_et.date().isoformat(),
        "session": session, "intraday": int(session == "intraday"),
        "non_trading_day": non_trading,
        "reaction_day": reaction.isoformat(), "pre_close_day": cal.pre_close_day(reaction).isoformat(),
        "sec_session": row["sec_session"], "sec_reaction_day": sec_rd.isoformat(),
        "av_reported_date": q["reportedDate"].isoformat() if q is not None else None,
        "av_report_time": q.get("reportTime") if q is not None else None,
        "av_session": av_session,
        "av_reaction_day": av_rd.isoformat() if av_rd else None,
        "fiscal_period_end": q.get("fiscalDateEnding") if q is not None else None,
        "eps_reported": q.get("reportedEPS") if q is not None else None,
        "eps_estimated": q.get("estimatedEPS") if q is not None else None,
        "surprise_pct": q.get("surprisePercentage") if q is not None else None,
        "timing_source": "av" if use_av else "sec",
        "timing_agree": agree, "timing_conflict": int(agree == 0),
        "dedupe_method": method, "n_filings_in_quarter": int(row.get("n_in_q", 1) or 1),
        "amended_only": int(row.get("amended_only", 0) or 0),
        "tech": int(meta["in_ndxt_2026_05_01"]), "member_2026_11_04": int(meta["member_2026_11_04"]),
        "in_ndx_2026_02_01": int(meta["in_ndx_2026_02_01"]), "sic": meta["sic"],
        "event_source": "sec",
    }


def build_av_events(tickers: list[str], cal: TradingCalendar | None = None) -> pd.DataFrame:
    """Report-date events from Alpha Vantage alone, for companies without 8-Ks (ARM, PDD).

    Used only for the live test's baseline (their past moves), never in the model sample.
    """
    cal = cal or TradingCalendar.from_prices()
    uni = load_universe().set_index("ticker")
    rows = []
    for t in tickers:
        av = load_av_quarters(t)
        if av is None:
            continue
        for _, q in av.iterrows():
            s = q["av_session"] if isinstance(q["av_session"], str) else "after_close"
            if q["reportedDate"] > cal.sessions[-1]:
                continue
            rd = cal.reaction_day_from_session(q["reportedDate"], s)
            rel = datetime.combine(q["reportedDate"], AV_RELEASE_TIME[s], tzinfo=ET)
            rows.append({
                "event_id": f"{t}_{rel:%Y%m%d}", "ticker": t, "cik": int(uni.loc[t, "cik"]),
                "company": uni.loc[t, "company"], "release_ts_et": rel.isoformat(),
                "release_date_et": rel.date().isoformat(), "session": s,
                "intraday": 0, "non_trading_day": 0, "reaction_day": rd.isoformat(),
                "pre_close_day": cal.pre_close_day(rd).isoformat(),
                "av_reported_date": q["reportedDate"].isoformat(),
                "av_report_time": q.get("reportTime"), "av_session": q["av_session"],
                "fiscal_period_end": q.get("fiscalDateEnding"),
                "eps_reported": q.get("reportedEPS"), "eps_estimated": q.get("estimatedEPS"),
                "surprise_pct": q.get("surprisePercentage"), "timing_source": "av",
                "tech": int(uni.loc[t, "in_ndxt_2026_05_01"]),
                "member_2026_11_04": int(uni.loc[t, "member_2026_11_04"]),
                "in_ndx_2026_02_01": int(uni.loc[t, "in_ndx_2026_02_01"]),
                "sic": uni.loc[t, "sic"], "event_source": "av",
            })
    return pd.DataFrame(rows)


def main() -> None:
    cal = TradingCalendar.from_prices()
    ev, dropped, summary = build_events(cal)
    PROCESSED.mkdir(parents=True, exist_ok=True)
    ev.to_csv(PROCESSED / "events.csv", index=False)
    dropped.to_csv(PROCESSED / "events_dropped.csv", index=False)
    (PROCESSED / "events_summary.json").write_text(json.dumps(summary, indent=2, default=str))
    print(json.dumps(summary, indent=2, default=str))


if __name__ == "__main__":
    main()
