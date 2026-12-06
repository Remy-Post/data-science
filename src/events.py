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
  * Alpha Vantage's date can itself be wrong (it lists Applied Materials' fiscal Q4 2025 on
    2025-12-12, a month after the 8-K) or the 8-K can be filed days late. An unmatched
    filing that is at least 80 days away from every kept event is therefore rescued
    (dedupe_method=gap_rescue): it is a quarter away from its neighbours, so it is an
    earnings release, not a mid-quarter guidance update.
  * Companies (or years) not covered by Alpha Vantage fall back to a gap rule: a filing
    starts a new event only if no event was kept in the previous 45 days. It is a weaker
    rule (about 96% agreement with the Alpha Vantage rule on covered companies, lower for
    utilities that file many 2.02s), so rebuild once Alpha Vantage covers every ticker and
    prefer dedupe_method=av_match for the analysis sample.
  * A filing with no acceptance timestamp cannot be placed in time and is dropped (logged).
  * 8-K/A amendments are dropped unless the quarter has no original 8-K (B.8).
  * GOOG/GOOGL share CIK 1652044: one event per CIK, priced with GOOGL (B.11).
  * Release time = SEC acceptanceDateTime, which is UTC, converted with zoneinfo (A.1-A.2);
    never the filing date, which rolls over after 5:30 pm (A.5).
  * The 8-K can lag the press release (A.6). Alpha Vantage's date + reportTime give a
    second reaction day, used only as a cross-check: SEC acceptance times are the
    authoritative timestamp. A first build (2026-11-04) showed why: 38 of 93 conflicts were
    NVDA quarters that Alpha Vantage tags "pre-market" although NVIDIA always reports
    after the close. Conflicting events are flagged timing_conflict=1, the agreement rate
    is reported, and results are re-run without them as a robustness check. (The SEC
    field report_date is not usable as a lateness check: filers often put the fiscal
    period end or an earlier meeting date in it; 39 of 1,257 matched events show a gap of
    2+ sessions although Alpha Vantage confirms the acceptance date.)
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

from .config import AV_DIR, CONFIG, ET, PRICE_TICKER_FOR_CIK, PROCESSED, SEC_FILINGS, TEST_END
from .tradingcal import TradingCalendar, to_et

MATCH_WINDOW = 1      # sessions between the 8-K and Alpha Vantage's reportedDate
GAP_DAYS = 45         # gap rule: a new event needs 45+ days since the previous one
RESCUE_DAYS = 80      # an Alpha-Vantage-unmatched 8-K this far from every kept event is kept
AV_COVERAGE_SLACK = 7  # days either side of Alpha Vantage's first/last report that still count as covered
# Alpha Vantage's reportTime vocabulary -> ours. It has no intraday value, so AV-only events are
# never intraday.
AV_SESSION = {"pre-market": "pre_market", "post-market": "after_close"}
# Synthetic release times when only Alpha Vantage's date + session are known. The real minute is
# unknown; these only have to fall on the right side of the session boundaries (< 09:30 and
# >= 16:00 ET, or the 13:00 early close).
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
    """config/universe.csv with CIK and SIC kept exact (SIC codes can have leading zeros)."""
    # Nullable Int64 for the CIK: if a row has none, a plain int column cannot hold the gap and
    # read_csv would fall back to float, turning every CIK into e.g. 1652044.0.
    return pd.read_csv(CONFIG / "universe.csv", dtype={"cik": "Int64", "sic": "string"})


def price_ticker(cik: int, tickers: list[str]) -> str:
    """The one ticker whose prices represent this company (GOOGL for Alphabet)."""
    # Any other CIK with several tickers falls back to the alphabetically first, so the choice
    # is deterministic rather than dependent on row order.
    return PRICE_TICKER_FOR_CIK.get(int(cik), sorted(tickers)[0])


def load_av_quarters(ticker: str) -> pd.DataFrame | None:
    """Alpha Vantage quarterlyEarnings for one ticker, oldest first (None if not fetched)."""
    path = AV_DIR / f"{ticker}.json"
    if not path.exists():
        return None
    q = pd.DataFrame(json.loads(path.read_text(encoding="utf-8")).get("quarterlyEarnings", []))
    if q.empty or "reportedDate" not in q:
        return None
    # Alpha Vantage writes the string "None" (not null) for a quarter it has no report date for.
    q = q[q["reportedDate"].notna() & (q["reportedDate"] != "None")].copy()
    q["reportedDate"] = pd.to_datetime(q["reportedDate"]).dt.date
    # The same "None" strings appear in the EPS fields; coerce turns them into NaN.
    for col in ("reportedEPS", "estimatedEPS", "surprisePercentage"):
        q[col] = pd.to_numeric(q.get(col), errors="coerce")
    # Unknown or absent reportTime maps to NaN, which make_event reads as "no AV session".
    q["av_session"] = q.get("reportTime", pd.Series(index=q.index, dtype="object")).map(AV_SESSION)
    return q.sort_values("reportedDate").reset_index(drop=True)


def load_filings(cal: TradingCalendar) -> tuple[pd.DataFrame, pd.DataFrame]:
    """SEC filings as (timed, untimed).

    `timed` has New York release times, sessions and SEC-based reaction days, for releases up to
    TEST_END (later filings belong to the live test and are left out); `untimed`
    holds filings with no acceptance timestamp, which cannot be placed in a session and are
    logged as dropped.
    """
    f = pd.read_csv(SEC_FILINGS, dtype={"cik": int, "items": str, "accession": str})
    untimed = f[f["acceptance_utc"].isna()].copy()
    f = f[f["acceptance_utc"].notna()].copy()
    ets = [to_et(x) for x in f["acceptance_utc"]]
    f["release_ts_et"] = ets
    f["release_date_et"] = [x.date() for x in ets]
    f = f[f["release_date_et"] <= date.fromisoformat(TEST_END)].copy()
    ets = list(f["release_ts_et"])
    sessions = [cal.session_of(x) for x in ets]
    f["sec_session"] = [s for s, _ in sessions]
    f["non_trading_day"] = [n for _, n in sessions]
    f["sec_reaction_day"] = [cal.reaction_day(x) for x in ets]
    # ISO-8601 UTC strings sort chronologically, so within a CIK the first row is the earliest
    # filing, which the "first 2.02 per quarter" rule (B.7) and the gap rule rely on.
    return f.sort_values(["cik", "acceptance_utc"]).reset_index(drop=True), untimed


# ------------------------------------------------------------------- dedupe logic
def match_to_av(fil: pd.DataFrame, av: pd.DataFrame, cal: TradingCalendar) -> pd.Series:
    """Index into `av` of the report date within +-1 session of each filing (or -1)."""
    def sidx(d: date) -> int:
        """Position of the session on or after d (so weekend dates compare by sessions)."""
        return cal.index(cal.session_on_or_after(d))
    av_idx = np.array([sidx(d) for d in av["reportedDate"]])
    out = []
    for d in fil["release_date_et"]:
        # Distance in sessions, not calendar days, so a Friday report and a Monday filing are 1 apart.
        dist = np.abs(av_idx - sidx(d))
        # Nearest report date; `av` is sorted by date and argmin returns the first minimum,
        # so a tie between two report dates goes to the earlier one.
        j = int(np.argmin(dist))
        out.append(j if dist[j] <= MATCH_WINDOW else -1)
    return pd.Series(out, index=fil.index, dtype="int64")      # int dtype even when `fil` is empty


def gap_rule(fil: pd.DataFrame, already_kept: tuple[date, ...] = (),
             gap_days: int = GAP_DAYS) -> tuple[list[int], dict[int, str], dict[int, int]]:
    """Fallback dedupe: originals first; a new event needs `gap_days` since the last one.

    `already_kept` are dates of events kept earlier by another rule (used for the rescue
    pass). Returns (kept row labels, {dropped label: reason}, {kept label: filings in its
    cluster, itself included}); a cluster larger than 1 means the kept filing is ambiguous.
    """
    keep: list[int] = []
    reasons: dict[int, str] = {}
    cluster: dict[int, int] = {}
    # (date, row label) of kept events; label None marks one kept by another rule, which has no
    # cluster here to count into.
    kept: list[tuple[date, int | None]] = [(d, None) for d in already_kept]
    # Two passes so every original 8-K is placed before any amendment is considered: an 8-K/A
    # only survives when no original claims its quarter (B.8).
    for form_pass in ("8-K", "8-K/A"):
        for i, row in fil[fil["form"] == form_pass].iterrows():
            d = row["release_date_et"]
            # abs(): `already_kept` and the originals kept in pass one can lie after this filing.
            near = [(k, j) for k, j in kept if abs((d - k).days) < gap_days]
            if near:
                k, j = near[0]
                reasons[i] = (f"gap rule: within {gap_days} days of an event kept on {k}"
                              if form_pass == "8-K" else "8-K/A of an event already kept")
                if j is not None:
                    cluster[j] += 1
                continue
            keep.append(i)
            kept.append((d, i))
            cluster[i] = 1
    return keep, reasons, cluster


def build_events(cal: TradingCalendar | None = None) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    """Return (events, dropped filings, summary counts).

    Per company, three passes over its Item 2.02 filings (see the module docstring):
    (1) filings inside Alpha Vantage's coverage are matched to report dates, first original
    per matched quarter; (2) filings outside it use the 45-day gap rule; (3) unmatched
    filings that are 80+ days from every kept event are rescued as earnings releases.
    """
    cal = cal or TradingCalendar.from_prices()
    uni = load_universe()
    fil, untimed = load_filings(cal)
    forms = pd.concat([fil["form"], untimed["form"]])
    summary: dict = {"filings": int(len(forms)), "filings_8k": int((forms == "8-K").sum()),
                     "filings_8ka": int((forms == "8-K/A").sum())}

    events, dropped = [], []
    for cik, grp in fil.groupby("cik", sort=False):
        members = uni[uni["cik"] == cik]
        ticker = price_ticker(cik, members["ticker"].tolist())
        meta = members[members["ticker"] == ticker].iloc[0]
        av = load_av_quarters(ticker)
        grp = grp.copy()
        # Per-filing defaults, overwritten for the kept filings: av_j = position of the matched
        # Alpha Vantage quarter (-1 none), n_in_q = filings in its quarter, amended_only = the
        # quarter has no original 8-K.
        grp["av_j"], grp["n_in_q"], grp["amended_only"] = -1, 1, 0
        method = pd.Series("gap_rule", index=grp.index)
        if av is not None:
            first_av, last_av = av["reportedDate"].min(), av["reportedDate"].max()
            # "Covered" = within AV_COVERAGE_SLACK days of AV's first..last report date. Outside
            # that span AV has no quarter to match against, so such filings take the gap rule
            # instead of being dropped as unmatched.
            covered = grp["release_date_et"].map(
                lambda d: (d - first_av).days >= -AV_COVERAGE_SLACK
                and (d - last_av).days <= AV_COVERAGE_SLACK)
            grp.loc[covered, "av_j"] = match_to_av(grp[covered], av, cal)
            method[covered] = "av_match"

        keep_idx: list[int] = []
        # (1) Alpha Vantage-covered filings: first original per matched quarter.
        av_rows = grp[method == "av_match"]
        for j, qgrp in av_rows[av_rows["av_j"] >= 0].groupby("av_j"):
            originals = qgrp[qgrp["form"] == "8-K"]
            # Earliest original (rows are in acceptance order); an amendment only when the
            # quarter has no original, which amended_only records.
            pick = (originals if len(originals) else qgrp).index[0]
            keep_idx.append(pick)
            grp.loc[pick, "n_in_q"] = len(qgrp)
            grp.loc[pick, "amended_only"] = int(len(originals) == 0)
            for i in qgrp.index:
                if i != pick:
                    dropped.append((i, "8-K/A of an event already kept"
                                    if qgrp.loc[i, "form"] == "8-K/A"
                                    else "later Item 2.02 in the same fiscal quarter"))
        # (2) Not covered by Alpha Vantage: gap rule.
        gap_rows = grp[method == "gap_rule"]
        if len(gap_rows):
            keep_gap, reasons, cluster = gap_rule(gap_rows)
            keep_idx += keep_gap
            for i in keep_gap:
                grp.loc[i, "n_in_q"] = cluster[i]
                grp.loc[i, "amended_only"] = int(gap_rows.loc[i, "form"] == "8-K/A")
            dropped += list(reasons.items())
        # (3) Covered but unmatched: keep only those a full quarter away from every kept event.
        unmatched = av_rows[av_rows["av_j"] < 0]
        if len(unmatched):
            kept_dates = tuple(grp.loc[i, "release_date_et"] for i in keep_idx)
            keep_r, reasons, cluster = gap_rule(unmatched, kept_dates, RESCUE_DAYS)
            keep_idx += keep_r
            for i in keep_r:
                method[i] = "gap_rescue"
                grp.loc[i, "n_in_q"] = cluster[i]
                grp.loc[i, "amended_only"] = int(unmatched.loc[i, "form"] == "8-K/A")
            dropped += [(i, f"no Alpha Vantage report date within +-{MATCH_WINDOW} session and "
                            f"within {RESCUE_DAYS} days of a kept event (non-earnings Item 2.02)")
                        for i in reasons]

        for i in keep_idx:
            row = grp.loc[i]
            q = av.iloc[int(row["av_j"])] if (av is not None and row["av_j"] >= 0) else None
            events.append(make_event(row, q, ticker, meta, method[i], cal))

    ev = pd.DataFrame(events)
    ev = ev.sort_values(["release_ts_et", "ticker"]).reset_index(drop=True)
    # Two events for one company on one New York date get distinct ids: the second gets the
    # suffix "b", the third "c", ... appended directly (no underscore), e.g. NVDA_20260826b.
    # The sort above puts the earlier release first, and it keeps the plain id.
    n_same = ev.groupby("event_id").cumcount()
    ev["event_id"] += n_same.map(lambda k: "" if k == 0 else chr(ord("a") + k))
    drop_df = fil.loc[[i for i, _ in dropped], ["cik", "accession", "form", "items",
                                                 "acceptance_utc", "release_ts_et"]].copy()
    # explicit text dtype: an empty list would become float64 and break the .str summary below
    drop_df["reason"] = pd.Series([r for _, r in dropped], index=drop_df.index, dtype="object")
    if len(untimed):
        no_time = untimed[["cik", "accession", "form", "items", "acceptance_utc"]].copy()
        no_time["release_ts_et"], no_time["reason"] = None, "no acceptance timestamp"
        drop_df = pd.concat([drop_df, no_time], ignore_index=True)
    tick = {int(c): price_ticker(c, uni[uni["cik"] == c]["ticker"].tolist())
            for c in uni["cik"].dropna().unique()}
    drop_df.insert(0, "ticker", drop_df["cik"].map(tick))

    both = ev["av_reaction_day"].notna()
    summary.update({
        "events": int(len(ev)), "companies": int(ev["cik"].nunique()),
        "dropped_filings": int(len(drop_df)),
        # The gap-rule reason embeds the kept event's date ("... kept on 2025-08-27"); masking it
        # lets identical reasons collapse into one count.
        "dropped_by_reason": drop_df["reason"].str.replace(r"on \d{4}-\d\d-\d\d", "on <date>",
                                                           regex=True).value_counts().to_dict(),
        "dedupe_method": ev["dedupe_method"].value_counts().to_dict(),
        "timing_checked": int(both.sum()),
        "timing_agree_rate": float(ev.loc[both, "timing_agree"].mean()) if both.any() else None,
        "timing_conflicts": int(ev["timing_conflict"].sum()),
        "session_counts": ev["session"].value_counts().to_dict(),
        "tech_session_share": ev[ev["tech"] == 1]["session"].value_counts(normalize=True).round(4).to_dict(),
        # GOOG is excluded: it shares Alphabet's CIK and is represented by GOOGL (B.11), so its
        # lack of events of its own is expected.
        "no_8k_companies": sorted(set(uni["ticker"]) - set(ev["ticker"]) - {"GOOG"}),
    })
    return ev[EVENT_COLUMNS], drop_df, summary


def make_event(row: pd.Series, q: pd.Series | None, ticker: str, meta: pd.Series,
               method: str, cal: TradingCalendar) -> dict:
    """One event row: SEC timing, Alpha Vantage cross-check and the final reaction day."""
    sec_rd = row["sec_reaction_day"]
    av_session = q["av_session"] if q is not None and isinstance(q["av_session"], str) else None
    av_rd = cal.reaction_day_from_session(q["reportedDate"], av_session) if av_session else None
    # None (not 0) when AV gave no session, so an unchecked event is not counted as a conflict
    # (timing_conflict below is int(agree == 0)).
    agree = None if av_rd is None else int(av_rd == sec_rd)
    # SEC acceptance time is authoritative; Alpha Vantage only feeds the cross-check columns.
    session, release_et, reaction = row["sec_session"], row["release_ts_et"], sec_rd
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
        "timing_source": "sec",
        "timing_agree": agree, "timing_conflict": int(agree == 0),
        "dedupe_method": method, "n_filings_in_quarter": int(row["n_in_q"]),
        "amended_only": int(row["amended_only"]),
        "tech": int(meta["in_ndxt_2026_05_01"]), "member_2026_11_04": int(meta["member_2026_11_04"]),
        "in_ndx_2026_02_01": int(meta["in_ndx_2026_02_01"]), "sic": meta["sic"],
        "event_source": "sec",
    }


def build_av_events(tickers: list[str], cal: TradingCalendar | None = None) -> pd.DataFrame:
    """Report-date events from Alpha Vantage alone, for companies without 8-Ks (ARM, PDD).

    Used only for the live test's baseline (their past moves), never in the model sample.
    Quarters the calendar cannot place are skipped: Alpha Vantage histories reach back to the
    1990s (ASML from 1996, AZN from 2001) while the calendar, built from the price files, starts
    on 2003-01-02, so those reports have no pre-close session (and no prices to label them).
    """
    cal = cal or TradingCalendar.from_prices()
    uni = load_universe().set_index("ticker")
    rows = []
    for t in tickers:
        av = load_av_quarters(t)
        if av is None:
            continue
        for _, q in av.iterrows():
            # Assumption: a report with no usable reportTime is treated as after_close. It only
            # places the reaction day; the event row keeps the raw av_session so the guess is visible.
            s = q["av_session"] if isinstance(q["av_session"], str) else "after_close"
            try:
                rd = cal.reaction_day_from_session(q["reportedDate"], s)
                pre_close = cal.pre_close_day(rd)
            except ValueError:                       # before the first or after the last session
                continue
            rel = datetime.combine(q["reportedDate"], AV_RELEASE_TIME[s], tzinfo=ET)
            rows.append({
                "event_id": f"{t}_{rel:%Y%m%d}", "ticker": t, "cik": int(uni.loc[t, "cik"]),
                "company": uni.loc[t, "company"], "release_ts_et": rel.isoformat(),
                "release_date_et": rel.date().isoformat(), "session": s,
                "intraday": 0, "non_trading_day": 0, "reaction_day": rd.isoformat(),
                "pre_close_day": pre_close.isoformat(),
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
    """Build events.csv, events_dropped.csv and events_summary.json from the raw SEC and AV files."""
    cal = TradingCalendar.from_prices()
    ev, dropped, summary = build_events(cal)
    PROCESSED.mkdir(parents=True, exist_ok=True)
    ev.to_csv(PROCESSED / "events.csv", index=False)
    dropped.to_csv(PROCESSED / "events_dropped.csv", index=False)
    (PROCESSED / "events_summary.json").write_text(json.dumps(summary, indent=2, default=str))
    print(json.dumps(summary, indent=2, default=str))


if __name__ == "__main__":
    main()
