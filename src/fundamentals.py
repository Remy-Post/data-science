"""Point-in-time company fundamentals for every earnings event (no look-ahead).

Why point in time. A company's quarterly numbers become public with its 10-Q/10-K, and the
numbers for the quarter being reported *come out at the event itself* (EDGE_CASES D.21). A
feature such as "revenue growth" is therefore only legitimate if it is built from facts that
were already filed before the release. Every fact in SEC's XBRL company facts has a `filed`
date, so the rule here is mechanical and the same for every event:

    an event released on date R may use a fact only if  filed < R  (strictly).

A 10-Q filed on the release day is not visible. Facts are never selected by period end alone.
When a period was restated, the latest version filed before R is used, not the latest version
that exists today.

Input
  data/raw/xbrl/facts_long.csv.gz   long table from collectors.xbrl (needs SEC access, so it is
                                    built by the sec-collect GitHub Actions workflow)
  data/processed/events.csv         event_id, cik, release_date_et

Method (per event, with the visible facts only)
  1. Quarterly values are durations of 80-100 days. Fiscal Q4 is rarely reported on its own in
     a 10-K, so it is derived as FY (350-380 days) minus the year-to-date at Q3 (245-290 days:
     36 weeks for 12-12-12-16 week retailers such as Costco, 39 weeks for most companies) that
     starts with the same fiscal year and ends 80-125 days before the FY end. The derived value
     is visible from the later of the two filing dates and uses the versions known at R. A
     quarter reported directly always beats a derived one (10-Ks are often recast while the
     9-month figure is not, which makes FY minus 9M wrong), and a derived revenue, cost or R&D
     below zero is dropped.
  2. Revenue uses, for each period, the first tag in collectors.xbrl.REVENUE_TAGS that has a
     visible value (companies switched tags over the years); goods-only and services-only
     tags come last and never beat a total. The other items use their own tag lists.
  3. The quarter used is the latest visible quarter with revenue (`fund_period_end`), unless it
     ended more than MAX_AGE_DAYS (200) before the release: then every quarterly column is NaN.
       revenue_yoy_growth = revenue(quarter) / revenue(quarter ending 365 +- 20 days earlier) - 1
       rnd_to_revenue     = R&D(quarter) / revenue(quarter)
       gross_margin       = GrossProfit / revenue, else (revenue - cost of revenue) / revenue
       loss_maker         = 1 if net income (NetIncomeLoss, else ProfitLoss, ...) < 0, else 0
  4. Shares: the cover-page count (dei:EntityCommonStockSharesOutstanding) with the newest date
     among visible filings. If it is missing or older than MAX_AGE_DAYS, fall back to the
     us-gaap CommonStockSharesOutstanding balance-sheet count, then to the diluted weighted
     average of the quarter, then of the fiscal year. Counts of zero, dated after their filing,
     or more than 100x away from the company's median count are tagging errors and dropped
     (the real data has AMD at 7e14 shares, CSX at 1, VRSK at 0). Values of several classes
     filed together would be added up; the SEC file has none (it carries only undimensioned
     facts), so Alphabet's 12.1bn comes from its balance-sheet total.
  Anything that cannot be computed is NaN, never 0 (a company without R&D has no ratio).

Known limits
  * Before about 2010 almost nothing is available (XBRL phase-in: large filers from mid-2009, all
    others from mid-2011), so those events are NaN and the models must impute them or be trained
    on later years. Real coverage of revenue by release year: 0% to 2008, 12% 2009, 61% 2010,
    90% 2011, 96-99% from 2012; of share counts 94-100% from 2012 (the rest tag no recent
    count, e.g. Baker Hughes before 2023 and Discovery's weighted averages before 2021).
  * Gaps come from tags outside collectors.xbrl: Xcel Energy has no revenue fact after 2019,
    Alnylam 2012-2017 and Diamondback 2013-2017 none at all, and utilities / services firms
    report no R&D or cost of revenue (so rnd_to_revenue and gross_margin are structurally
    empty for them). `python -m collectors.xbrl` lists such companies ("GAP ...").
  * Values are as filed. A reclassification (discontinued operations, new segment definitions)
    can still make a derived Q4 or a year-over-year ratio compare unlike numbers; growth of
    +24,000% for Moderna Q1 2021 or R&D of 67x revenue for Alnylam Q3 2018 are real, so the
    models winsorize these columns rather than the code clipping them.
  * Share counts are as reported on their date. Stock splits are handled where market cap is
    built (src/features.py applies Tiingo's splitFactor from `shares_filed` on, or from
    `shares_end` when the filing date is missing).
  * The median that identifies unit errors uses the whole history of a company, but only to
    decide which values are garbage; it never becomes a feature value.

Output: data/processed/fundamentals_pit.csv, one row per event_id in events.csv:
  event_id, fund_asof_filed, fund_period_end, revenue_q, revenue_yoy_growth, rnd_to_revenue,
  gross_margin, loss_maker, shares_outstanding, shares_end, shares_filed
`fund_asof_filed` is the filed date of the newest fact behind the quarterly columns; `shares_end`
and `shares_filed` are the date the share count refers to and the date it was filed.

Run:  python -m src.fundamentals [--facts PATH] [--events PATH] [--out PATH]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from collectors.xbrl import (COST_TAGS, GROSS_PROFIT_TAGS, NET_INCOME_TAGS, REVENUE_PART_TAGS,
                             REVENUE_TAGS, RND_TAGS, SHARE_TAGS)
from collectors.xbrl import OUT as FACTS_PATH

from .config import PROCESSED

EVENTS_PATH = PROCESSED / "events.csv"
OUT_PATH = PROCESSED / "fundamentals_pit.csv"

COLUMNS = [
    "event_id", "fund_asof_filed", "fund_period_end", "revenue_q", "revenue_yoy_growth",
    "rnd_to_revenue", "gross_margin", "loss_maker", "shares_outstanding", "shares_end",
    "shares_filed",
]
DATE_COLUMNS = ["fund_asof_filed", "fund_period_end", "shares_end", "shares_filed"]

# Period lengths in days. They are ranges because of 52/53-week fiscal years and because some
# retailers (Costco, PepsiCo, Marriott) use 12-12-12-16 week quarters: their year-to-date at Q3
# is 36 weeks (252 days) and their Q4 is 16-17 weeks (112-119 days).
QUARTER_DAYS = (80, 100)                  # a reported quarter (12 to 14 weeks)
YEAR_DAYS = (350, 380)
NINE_MONTH_DAYS = (245, 290)              # year-to-date at the end of Q3 (36 to 41 weeks)
Q4_DAYS = (80, 125)                       # gap between the Q3 end and the fiscal year end
START_TOLERANCE = pd.Timedelta(days=7)    # FY and 9M start dates may differ by a day or two
YOY_DAYS, YOY_TOLERANCE = 365, 20         # year-ago quarter ends 365 +- 20 days earlier
LOOKBACK = pd.Timedelta(days=3 * 365)     # speed only: older facts are never needed
# A quarter or share count whose period ended more than this long before the release is not "the
# latest" any more (the company stopped filing, or stopped tagging that item): NaN, not stale.
# Normal ages are 30-160 days: the quarter reported in the last 10-Q/10-K ended about 3-4 months
# before the next release.
MAX_AGE_DAYS = 200
# Share counts in the SEC data contain unit errors (a count of 7e14 for a company with 7e8
# shares, or 1.7e5 for one with 1.7e8). Real stock splits stay below 50:1, so a count more than
# 100x away from the company's median count is an error, not a split.
SCALE_LIMIT = 100

# Income-statement items (USD durations): metric -> tags in priority order.
METRIC_TAGS = {
    "revenue": REVENUE_TAGS, "cost": COST_TAGS, "gross_profit": GROSS_PROFIT_TAGS,
    "rnd": RND_TAGS, "net_income": NET_INCOME_TAGS,
}
_TAG_RANK = pd.DataFrame(
    [(metric, tag, rank, tag in REVENUE_PART_TAGS)
     for metric, tags in METRIC_TAGS.items() for rank, tag in enumerate(tags)],
    columns=["metric", "tag", "rank", "part"])
_SHARE_RANK = pd.DataFrame(
    [(taxonomy, tag, rank) for rank, (taxonomy, tag) in enumerate(SHARE_TAGS)],
    columns=["taxonomy", "tag", "rank"])


# ------------------------------------------------------------------------------ input
def load_events(path: Path = EVENTS_PATH) -> pd.DataFrame:
    """event_id, cik and the release date (an ET calendar date) of every event."""
    ev = pd.read_csv(path, usecols=["event_id", "cik", "release_date_et"])
    ev["release_date"] = pd.to_datetime(ev["release_date_et"])
    return ev.drop(columns="release_date_et")


def load_facts(path: Path = FACTS_PATH) -> pd.DataFrame:
    """The long facts table from collectors.xbrl, with dates and values parsed."""
    facts = pd.read_csv(path, usecols=["cik", "taxonomy", "tag", "unit", "start", "end", "val",
                                       "accn", "filed"])
    for col in ("start", "end", "filed"):
        facts[col] = pd.to_datetime(facts[col], errors="coerce")
    facts["val"] = pd.to_numeric(facts["val"], errors="coerce")
    facts["accn"] = facts["accn"].fillna("")
    return facts


# ------------------------------------------------------------------ fact versions
def duration_versions(facts: pd.DataFrame) -> pd.DataFrame:
    """Every reported version of the quarterly, 9-month and full-year income-statement values.

    Adds `metric` (revenue, cost, ...), `rank` (position of the tag in its priority list),
    `part` (True for a goods-only / services-only revenue tag) and `kind`: Q (3 months), YTD9
    (9 months) or FY (a year). Other durations (6-month year-to-date, trailing twelve months at a
    quarter end, ...) are not needed and are dropped. A fact whose period ends after its filing
    date is a tagging error and is dropped.
    """
    f = facts[(facts["taxonomy"] == "us-gaap") & (facts["unit"] == "USD")]
    # Inner join: a tag that is on none of the priority lists is not an item we use.
    f = f.merge(_TAG_RANK, on="tag").dropna(subset=["start", "end", "filed", "val"])
    f = f[f["end"] <= f["filed"]]
    days = (f["end"] - f["start"]).dt.days
    # The three day ranges do not overlap, so np.select's first-match rule cannot misclassify.
    f["kind"] = np.select([days.between(*QUARTER_DAYS), days.between(*YEAR_DAYS),
                           days.between(*NINE_MONTH_DAYS)], ["Q", "FY", "YTD9"], default="")
    return f.loc[f["kind"] != "",
                 ["cik", "metric", "rank", "part", "kind", "start", "end", "filed", "accn",
                  "val"]]


def _filing_total(values: pd.Series) -> float:
    """Share count of one company in one filing and date, from the values tagged for it.

    Normally one value. If a filing tags one value per class (A, B, C) they are added up. If it
    also tags the total, that value equals the sum of all the others, so adding everything would
    count the company twice: the total alone is returned then. (The SEC companyfacts file
    carries only undimensioned facts, so in the real data every group has one value; this is
    protection for per-class rows.)
    """
    total = float(values.sum())
    # Classes plus their total sum to twice the total, so 2 * max == sum identifies it. It needs
    # three or more values: with two, the same equation also holds for two equal classes.
    if len(values) > 2 and np.isclose(2 * values.max(), total, rtol=1e-3):
        return float(values.max())
    return total


def share_versions(facts: pd.DataFrame) -> pd.DataFrame:
    """Share counts, one row per (source, filing, date), classes of one company added up.

    `rank` is the fallback order: 0 cover-page count, 1 balance-sheet count, 2 diluted weighted
    average of a quarter, 3 diluted weighted average of a fiscal year. The year figure matters
    because the 10-K reports no separate Q4 average: without it, companies that tag no outstanding
    count (Meta, Comcast, ...) would have nothing newer than the Q3 average for every Q1 release.
    Weighted averages of 6 and 9 months are dropped.

    Dropped as errors: counts that are zero or negative, counts dated after the filing that
    reports them, and counts more than SCALE_LIMIT times away from the company's median count
    (unit errors; the median uses every source and year of the company, so a handful of bad
    values cannot move it, and genuine splits stay far inside the limit). The median only decides
    which values are garbage; it never becomes a feature value.
    """
    f = facts[facts["unit"] == "shares"].merge(_SHARE_RANK, on=["taxonomy", "tag"])
    f = f.dropna(subset=["end", "filed", "val"])
    f["start"] = f["start"].fillna(f["end"])          # instants: start = end
    days = (f["end"] - f["start"]).dt.days
    is_year = days.between(*YEAR_DAYS)
    # Ranks 0 and 1 are point-in-time counts. The only rank-2 tag is the diluted weighted average,
    # and a year-long one is split off as rank 3 (2 + True), so the two can be ordered separately.
    f["rank"] = f["rank"].where(f["rank"] < 2, 2 + is_year)
    # Counts at an instant (ranks 0, 1) are always kept; averages only over a quarter or a year,
    # which drops the 6- and 9-month averages.
    keep = (f["rank"] < 2) | (f["rank"] == 3) | days.between(*QUARTER_DAYS)
    f = f[keep & (f["val"] > 0) & (f["end"] <= f["filed"])]
    typical = f.groupby("cik")["val"].transform("median")
    f = f[f["val"].between(typical / SCALE_LIMIT, typical * SCALE_LIMIT)]
    return f.groupby(["cik", "rank", "accn", "start", "end", "filed"],
                     as_index=False)["val"].agg(_filing_total)


def visible_to(events: pd.DataFrame, versions: pd.DataFrame) -> pd.DataFrame:
    """Pair each event with the fact versions it may use: filed strictly before its release.

    `events` has event_id and release_date. Facts for periods ending more than three years
    before the release are skipped for speed (they can never be the latest quarter or its
    year-ago comparison). The cross join is small because it is done one company at a time.
    """
    x = events[["event_id", "release_date"]].merge(versions.drop(columns="cik"), how="cross")
    # `<`, not `<=`: the point-in-time rule (D.21), a filing on the release day is not visible.
    return x[(x["filed"] < x["release_date"]) & (x["end"] >= x["release_date"] - LOOKBACK)]


# ------------------------------------------------------------- quarterly features
def quarter_table(vis: pd.DataFrame) -> pd.DataFrame:
    """One 3-month value per (event, metric, quarter end), from what is visible at the release.

    * Restatements: of all visible versions of one period (same tag, start and end), the latest
      filed wins.
    * Tags: for each period (a quarter, a 9-month year-to-date, a fiscal year) the lowest `rank`
      (first tag in priority order) that has a visible value is used.
    * Fiscal Q4: the visible FY value minus the visible 9-month value, matched on fiscal-year
      start (within a week) and a Q3 end 80-125 days before the FY end (Q4_DAYS). Its `filed`
      is the later of the two filed dates. FY and 9M may come from different tags (a company can
      change tags between its 10-Q and 10-K); the derived value then takes the lower priority of
      the two. A derived revenue, cost or R&D value below zero is a sign that FY and 9M are on
      different bases (a restatement or reclassification reached only one of them): dropped.
    * If a quarter has both a reported and a derived value, the reported one wins: 10-K totals
      are often recast (discontinued operations, new segment definitions) while the 9-month
      figure from the 10-Q is not, which makes FY minus 9M wrong (measured on the real data:
      36 of 737 such quarters differ by more than 5%, and the reported one was right in nearly
      all of them). The exception is a goods-only or services-only revenue tag (`part`), which is
      used only when nothing else exists for that quarter. Ties go to the lower `rank`.
    Returns event_id, metric, rank, end, filed, val, derived.
    """
    cols = ["event_id", "metric", "rank", "end", "filed", "val", "derived"]
    vis = (vis.sort_values(["filed", "accn"])
              # one version per (tag, period): the latest filed, i.e. the restated value
              .drop_duplicates(["event_id", "metric", "rank", "kind", "start", "end"], keep="last")
              .sort_values("rank")
              # one tag per period: the highest-priority (lowest rank) tag that has a value
              .drop_duplicates(["event_id", "metric", "kind", "start", "end"], keep="first"))
    direct = vis[vis["kind"] == "Q"].assign(derived=0)
    # Every FY paired with every 9-month value of the same event and metric; the filters below
    # keep the pairs that start the same fiscal year and end 80-125 days apart (Q3 end to FY end).
    pairs = vis[vis["kind"] == "FY"].merge(vis[vis["kind"] == "YTD9"], on=["event_id", "metric"],
                                           suffixes=("_fy", "_ytd"))
    gap = (pairs["end_fy"] - pairs["end_ytd"]).dt.days
    d = pairs[((pairs["start_fy"] - pairs["start_ytd"]).abs() <= START_TOLERANCE)
              & gap.between(*Q4_DAYS)]
    derived = pd.DataFrame({
        "event_id": d["event_id"], "metric": d["metric"],
        # max rank number = the lower-priority of the two tags; the derived value is only as
        # good as its weaker input. "part" is carried over if either input was a part-revenue tag.
        "rank": d[["rank_fy", "rank_ytd"]].max(axis=1), "part": d["part_fy"] | d["part_ytd"],
        "end": d["end_fy"], "filed": d[["filed_fy", "filed_ytd"]].max(axis=1),
        "val": d["val_fy"] - d["val_ytd"], "derived": 1})
    derived = derived[~(derived["metric"].isin(["revenue", "cost", "rnd"]) & (derived["val"] < 0))]
    frames = [f[cols + ["part"]] for f in (direct, derived) if len(f)]
    if not frames:
        return pd.DataFrame(columns=cols)
    q = pd.concat(frames)
    q["preference"] = np.where(q["part"], 2, q["derived"])      # 0 reported, 1 derived, 2 part
    # `filed` is the only descending key: when everything else ties, the latest filing wins.
    q = q.sort_values(["event_id", "metric", "end", "preference", "rank", "derived", "filed"],
                      ascending=[True, True, True, True, True, True, False])
    return q.drop_duplicates(["event_id", "metric", "end"], keep="first")[cols]


def quarter_features(events: pd.DataFrame, versions: pd.DataFrame) -> pd.DataFrame:
    """The quarterly columns for the events of one company, indexed by event_id.

    Takes the latest visible quarter with revenue (none if it ended more than MAX_AGE_DAYS before
    the release), looks up the year-ago quarter and the other items for that same quarter end,
    and computes the ratios. `fund_asof_filed` is the newest filed date among the facts that
    feed a non-null output column.
    """
    qt = quarter_table(visible_to(events, versions))
    rev = qt[qt["metric"] == "revenue"]
    no_rows = pd.DataFrame(index=pd.Index([], name="event_id"))
    if rev.empty:
        return no_rows
    latest = rev.sort_values(["event_id", "end"]).drop_duplicates("event_id", keep="last")
    age = latest["event_id"].map(events.set_index("event_id")["release_date"]) - latest["end"]
    latest = latest[age.dt.days <= MAX_AGE_DAYS]                # an old quarter is not "latest"
    if latest.empty:
        return no_rows
    res = latest.set_index("event_id")[["end", "val", "filed"]].rename(
        columns={"end": "fund_period_end", "val": "revenue_q", "filed": "rev_filed"})

    # year-ago quarter: the visible revenue quarter ending closest to 365 days earlier
    cand = rev.merge(latest[["event_id", "end"]].rename(columns={"end": "latest_end"}),
                     on="event_id")
    cand["off"] = ((cand["latest_end"] - cand["end"]).dt.days - YOY_DAYS).abs()
    prior = (cand[cand["off"] <= YOY_TOLERANCE].sort_values(["event_id", "off"])
             .drop_duplicates("event_id").set_index("event_id"))
    res["rev_prior"], res["prior_filed"] = prior["val"], prior["filed"]

    # the other items, for the same quarter end as the revenue used
    for metric in ("cost", "gross_profit", "rnd", "net_income"):
        m = qt[qt["metric"] == metric].merge(latest[["event_id", "end"]], on=["event_id", "end"])
        m = m.set_index("event_id")
        res[metric], res[f"{metric}_filed"] = m["val"], m["filed"]

    rev_ok = res["revenue_q"].where(res["revenue_q"] > 0)       # a ratio needs revenue > 0
    prior_ok = res["rev_prior"].where(res["rev_prior"] > 0)
    gross = res["gross_profit"].fillna(res["revenue_q"] - res["cost"])
    res["revenue_yoy_growth"] = rev_ok / prior_ok - 1
    res["rnd_to_revenue"] = res["rnd"] / rev_ok
    res["gross_margin"] = gross / rev_ok
    # A missing net income stays NA: `NaN < 0` is False, which would silently label the company
    # "not a loss maker". Int8 is pandas' nullable integer, so the 0 / 1 flag can still hold NA.
    res["loss_maker"] = (res["net_income"] < 0).astype(float).where(
        res["net_income"].notna()).astype("Int8")

    # fund_asof_filed audit date: a filing counts only if its fact fed an output that is not NaN.
    # The gross-margin line takes the gross-profit filing when that value was used, else the
    # cost-of-revenue filing.
    used = pd.concat([
        res["rev_filed"],
        res["prior_filed"].where(res["revenue_yoy_growth"].notna()),
        res["rnd_filed"].where(res["rnd_to_revenue"].notna()),
        res["gross_profit_filed"].where(res["gross_profit"].notna(), res["cost_filed"])
        .where(res["gross_margin"].notna()),
        res["net_income_filed"].where(res["loss_maker"].notna()),
    ], axis=1)
    res["fund_asof_filed"] = used.max(axis=1)
    return res[["fund_asof_filed", "fund_period_end", "revenue_q", "revenue_yoy_growth",
                "rnd_to_revenue", "gross_margin", "loss_maker"]]


# ------------------------------------------------------------------------ shares
def share_features(events: pd.DataFrame, shares: pd.DataFrame) -> pd.DataFrame:
    """Share count visible at each release: first available source, then newest date.

    Order of preference per event: lowest `rank` (cover page, balance sheet, quarterly then
    yearly weighted average), then the newest `end`, then the latest filing (an amendment of the
    same date wins). A count dated more than MAX_AGE_DAYS before the release is ignored, so a
    company without a recent cover-page count falls back to its balance sheet or weighted
    average rather than to a years-old figure. Indexed by event_id.
    """
    x = events[["event_id", "release_date"]].merge(shares.drop(columns="cik"), how="cross")
    x = x[(x["filed"] < x["release_date"])
          & (x["end"] >= x["release_date"] - pd.Timedelta(days=MAX_AGE_DAYS))]
    x = x.sort_values(["event_id", "rank", "end", "filed", "accn"],
                      ascending=[True, True, False, False, False]).drop_duplicates("event_id")
    return x.set_index("event_id")[["val", "end", "filed"]].rename(
        columns={"val": "shares_outstanding", "end": "shares_end", "filed": "shares_filed"})


# ------------------------------------------------------------------------- driver
def build_pit(events: pd.DataFrame, facts: pd.DataFrame) -> pd.DataFrame:
    """One row per event with the COLUMNS above, built company by company (vectorised inside).

    `events` needs event_id, cik and release_date (see load_events); `facts` is the long table
    (see load_facts). Events of companies with no facts get NaN, never 0.
    """
    if events["event_id"].duplicated().any():
        raise ValueError("events has duplicate event_id values; fundamentals are keyed by event_id")
    # Facts split per company up front, so each company's events are cross-joined (visible_to,
    # share_features) with only that company's facts, not with the whole table.
    dur = {cik: g for cik, g in duration_versions(facts).groupby("cik")}
    shr = {cik: g for cik, g in share_versions(facts).groupby("cik")}
    parts = []
    for cik, ev in events.groupby("cik"):
        pieces = []
        if cik in dur:
            pieces.append(quarter_features(ev, dur[cik]))
        if cik in shr:
            pieces.append(share_features(ev, shr[cik]))
        pieces = [p for p in pieces if len(p)]
        if pieces:
            parts.append(pd.concat(pieces, axis=1))
    # Start from every event_id and left-merge, so an event with no facts keeps a row of NaN
    # (never 0); reindex fixes the column order and adds any column no company produced.
    out = events[["event_id"]]
    if parts:
        out = out.merge(pd.concat(parts).reset_index(), on="event_id", how="left")
    out = out.reindex(columns=COLUMNS)
    for col in DATE_COLUMNS:
        out[col] = pd.to_datetime(out[col])
    out["loss_maker"] = out["loss_maker"].astype("Int8")
    return out


def check_point_in_time(out: pd.DataFrame, events: pd.DataFrame) -> None:
    """Raise AssertionError if any fact behind a row was filed on or after its release date."""
    release = out["event_id"].map(events.set_index("event_id")["release_date"])
    for col in ("fund_asof_filed", "shares_filed"):
        bad = out[col].notna() & ~(out[col] < release)
        if bad.any():
            raise AssertionError(f"{int(bad.sum())} rows use {col} on/after the release date, "
                                 f"e.g. {out.loc[bad, 'event_id'].iloc[0]}")


def coverage(out: pd.DataFrame, events: pd.DataFrame) -> pd.DataFrame:
    """Share of events with a non-null value in each column, by release-year bucket."""
    year = out["event_id"].map(events.set_index("event_id")["release_date"]).dt.year
    # pd.cut bins are right-inclusive: (2008, 2011] is the years 2009-2011, matching the labels.
    bucket = pd.cut(year, [0, 2008, 2011, 2015, 2019, 2023, 9999],
                    labels=["<=2008", "2009-11", "2012-15", "2016-19", "2020-23", "2024-26"])
    bucket.name = "release_year"
    nonnull = out.drop(columns="event_id").notna().groupby(bucket, observed=True).mean()
    nonnull.insert(0, "events", out.groupby(bucket, observed=True).size())
    return nonnull


def print_summary(out: pd.DataFrame, events: pd.DataFrame) -> None:
    """Coverage by year bucket plus how stale the quarter used is at the release."""
    cov = coverage(out, events)
    pct = {c: (lambda v: f"{v:.0%}") for c in cov.columns if c != "events"}
    print("Share of events with a non-null value, by release-year bucket")
    print(cov.to_string(formatters=pct))
    overall = out.drop(columns="event_id").notna().mean()
    print("Overall:", ", ".join(f"{c} {v:.0%}" for c, v in overall.items()))
    release = out["event_id"].map(events.set_index("event_id")["release_date"])
    age = (release - out["fund_period_end"]).dt.days.dropna()
    if len(age):
        print(f"Days from the quarter end used to the release: median {age.median():.0f}, "
              f"90th percentile {age.quantile(0.9):.0f}, max {age.max():.0f}")


def main(argv: list[str] | None = None) -> None:
    """Read facts and events, build the point-in-time table, check it, write it and summarise it."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--facts", type=Path, default=FACTS_PATH, help="long facts table")
    parser.add_argument("--events", type=Path, default=EVENTS_PATH, help="events.csv")
    parser.add_argument("--out", type=Path, default=OUT_PATH, help="output CSV")
    args = parser.parse_args(argv)

    if not args.facts.exists():
        sys.exit(f"{args.facts} not found. It is built by `python -m collectors.xbrl`, which "
                 "needs SEC access (data.sec.gov is blocked on the college network): run the "
                 "sec-collect GitHub Actions workflow with modules=collectors.xbrl, pull the "
                 "committed data/raw/xbrl/facts_long.csv.gz, then rerun this module.")
    if not args.events.exists():
        sys.exit(f"{args.events} not found: run `python -m src.events` first.")

    events = load_events(args.events)
    out = build_pit(events, load_facts(args.facts))
    check_point_in_time(out, events)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    out.to_csv(args.out, index=False, date_format="%Y-%m-%d")
    print(f"wrote {len(out)} rows -> {args.out}")
    print_summary(out, events)


if __name__ == "__main__":
    main()
