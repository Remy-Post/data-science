"""Tests for point-in-time fundamentals (EDGE_CASES D.21) and the XBRL collector's parsing.

Two hand-made companyfacts files in tests/fixtures/ drive most tests, with no network:
  companyfacts_testco.json      calendar fiscal year; restatements, a 10-Q/A, Q4 only via FY - 9M
  companyfacts_multiclass.json  three share classes on the cover page, fallback share counts
Smaller cases are built inline with `company_doc` (a retailer with 16-week fourth quarters, share
counts with unit errors, ...). The tests run the real collector parser on the documents, write
the long table with the collector's own CSV writer, read it back with the module under test, and
then check numbers worked out by hand (the arithmetic is in the comments).

The last block checks the committed real SEC pull (data/raw/xbrl/facts_long.csv.gz) against
numbers read off the filings by hand; it is skipped when that file is absent.
"""
from __future__ import annotations

import ast
import json
from pathlib import Path

import pandas as pd
import pytest

from collectors import xbrl
from collectors.common import HttpError, read_csv, write_csv
from src import fundamentals as fund

FIXTURES = Path(__file__).parent / "fixtures"
ROOT = Path(__file__).resolve().parents[1]
TESTCO, MULTI = 1000001, 1000002
D = pd.Timestamp


def facts_table(tmp_path: Path, *names: str, drop: tuple = (), docs: tuple = ()) -> pd.DataFrame:
    """Fixture JSON (+ inline documents) -> collector rows -> long CSV -> load_facts.

    `drop` lists (taxonomy, tag) pairs to delete first, to exercise the share-count fallbacks.
    `docs` are companyfacts documents built by `company_doc`.
    """
    rows = []
    for name in names:
        doc = json.loads((FIXTURES / f"companyfacts_{name}.json").read_text())
        for taxonomy, tag in drop:
            doc["facts"][taxonomy].pop(tag, None)
        rows += xbrl.extract_rows(doc["cik"], doc)
    for doc in docs:
        rows += xbrl.extract_rows(doc["cik"], doc)
    path = tmp_path / "facts_long.csv.gz"
    write_csv(path, rows, xbrl.FIELDS)
    return fund.load_facts(path)


def company_doc(cik: int, *facts: tuple) -> dict:
    """A minimal companyfacts document from (tag, start, end, val, filed[, form]) tuples.

    Tags starting with 'dei:' go to the dei taxonomy, all others to us-gaap. `start` is None for
    instants. A tag's unit is 'shares' for share counts and 'USD' otherwise. The accession
    number is made from the filing date, so facts filed on one day share a filing.
    """
    doc = {"cik": cik, "entityName": f"Fake {cik}", "facts": {}}
    for tag, start, end, val, filed, *form in facts:
        taxonomy, name = tag.split(":") if ":" in tag else ("us-gaap", tag)
        unit = "shares" if "Shares" in name else "USD"
        fact = {"end": end, "val": val, "accn": f"{cik}-{filed}", "fy": 0, "fp": "",
                "form": form[0] if form else "10-Q", "filed": filed}
        if start:
            fact["start"] = start
        units = doc["facts"].setdefault(taxonomy, {}).setdefault(name, {"units": {}})["units"]
        units.setdefault(unit, []).append(fact)
    return doc


def build_docs(tmp_path: Path, docs: tuple, *items: tuple) -> pd.DataFrame:
    """Like `build`, for inline documents only."""
    events = events_table(*items)
    out = fund.build_pit(events, facts_table(tmp_path, docs=docs))
    fund.check_point_in_time(out, events)
    return out.set_index("event_id")


def events_table(*items: tuple) -> pd.DataFrame:
    """(event_id, cik, 'YYYY-MM-DD') triples -> the events frame build_pit expects."""
    ev = pd.DataFrame(items, columns=["event_id", "cik", "release_date"])
    ev["release_date"] = pd.to_datetime(ev["release_date"])
    return ev


def build(tmp_path: Path, *items: tuple, names=("testco", "multiclass"), drop=()) -> pd.DataFrame:
    """Build fundamentals for the given events and return them indexed by event_id."""
    events = events_table(*items)
    out = fund.build_pit(events, facts_table(tmp_path, *names, drop=drop))
    fund.check_point_in_time(out, events)
    return out.set_index("event_id")


# ------------------------------------------------------------------ visibility rule
def test_same_day_filing_is_not_visible(tmp_path):
    """The Q2'23 10-Q was filed 2023-08-04: invisible to a release that day, visible the next."""
    r = build(tmp_path, ("same", TESTCO, "2023-08-04"), ("next", TESTCO, "2023-08-05"))
    same, nxt = r.loc["same"], r.loc["next"]
    assert same["fund_period_end"] == D("2023-03-31") and same["revenue_q"] == 100   # Q1'23
    assert same["shares_outstanding"] == 1_000_000 and same["shares_filed"] == D("2023-05-05")
    assert nxt["fund_period_end"] == D("2023-06-30") and nxt["revenue_q"] == 110     # Q2'23
    assert nxt["shares_outstanding"] == 1_010_000 and nxt["shares_filed"] == D("2023-08-04")
    assert nxt["fund_asof_filed"] == D("2023-08-04")


def test_every_release_day_sees_exactly_the_filings_before_it(tmp_path):
    """Sweep every calendar day: revenue_q must step exactly the day after each filing.

    Filing dates, the latest quarter then visible and the quarter's end:
      2021-11-05 Q3'21 70 (only SalesRevenueNet exists)   2022-05-06 Q1'22 80
      2022-08-05 Q2'22 88      2022-11-04 Q3'22 96
      2023-02-17 Q4'22 = FY 372 - 9M 264 = 108             2023-05-05 Q1'23 100
      2023-08-04 Q2'23 110     2023-11-03 Q3'23 120        2023-12-15 Q3'23 restated 121
      2024-02-20 Q4'23 = FY 460 - restated 9M 331 = 129    2024-05-03 Q1'24 125
      2024-08-02 Q2'24 135
    A release ON one of these dates still sees the previous value (filed < R, strictly). The
    company filed nothing for Q4'21, so Q3'21 (ended 2021-09-30) is stale after 200 days
    (MAX_AGE_DAYS): from 2022-04-19 on the answer is NaN until the Q1'22 10-Q is filed.
    """
    steps = [("2021-11-05", 70, "2021-09-30"), ("2022-05-06", 80, "2022-03-31"),
             ("2022-08-05", 88, "2022-06-30"), ("2022-11-04", 96, "2022-09-30"),
             ("2023-02-17", 108, "2022-12-31"), ("2023-05-05", 100, "2023-03-31"),
             ("2023-08-04", 110, "2023-06-30"), ("2023-11-03", 120, "2023-09-30"),
             ("2023-12-15", 121, "2023-09-30"), ("2024-02-20", 129, "2023-12-31"),
             ("2024-05-03", 125, "2024-03-31"), ("2024-08-02", 135, "2024-06-30")]
    days = pd.date_range("2021-11-01", "2024-10-01")
    items = [(f"d{i}", TESTCO, d.strftime("%Y-%m-%d")) for i, d in enumerate(days)]
    r = build(tmp_path, *items, names=("testco",))
    for i, day in enumerate(days):
        known = [(v, end) for filed, v, end in steps if pd.Timestamp(filed) < day]
        expected = float("nan")
        if known and (day - pd.Timestamp(known[-1][1])).days <= fund.MAX_AGE_DAYS:
            expected = known[-1][0]
        got = r.loc[f"d{i}", "revenue_q"]
        assert (pd.isna(got) and pd.isna(expected)) or got == expected, day
    assert pd.isna(r.loc[f"d{list(days).index(pd.Timestamp('2022-04-19'))}", "revenue_q"])
    assert r.loc[f"d{list(days).index(pd.Timestamp('2022-04-18'))}", "revenue_q"] == 70


# ----------------------------------------------------------------------- restatement
def test_restated_quarter_uses_version_known_at_release(tmp_path):
    """Q3'23 revenue was 120 until the 10-Q/A of 2023-12-15 changed it to 121."""
    r = build(tmp_path, ("before", TESTCO, "2023-12-01"), ("after", TESTCO, "2023-12-20"))
    assert r.loc["before", "revenue_q"] == 120
    assert r.loc["before", "revenue_yoy_growth"] == pytest.approx(120 / 96 - 1)
    assert r.loc["before", "fund_asof_filed"] == D("2023-11-03")
    assert r.loc["after", "revenue_q"] == 121
    assert r.loc["after", "revenue_yoy_growth"] == pytest.approx(121 / 96 - 1)
    assert r.loc["after", "fund_asof_filed"] == D("2023-12-15")


def test_year_ago_comparison_uses_restated_value_once_known(tmp_path):
    """Q1'23 was first 100, restated to 98 in the Q1'24 10-Q (filed 2024-05-03)."""
    r = build(tmp_path, ("old", TESTCO, "2023-08-04"), ("new", TESTCO, "2024-05-04"),
              ("new_q2", TESTCO, "2024-08-03"))
    assert r.loc["old", "revenue_yoy_growth"] == pytest.approx(100 / 80 - 1)     # 25.0%
    assert r.loc["new", "revenue_yoy_growth"] == pytest.approx(125 / 98 - 1)     # 27.6%, not 25%
    assert r.loc["new", "fund_asof_filed"] == D("2024-05-03")
    # Q2'24 135 against Q2'23 restated from 110 to 112
    assert r.loc["new_q2", "revenue_yoy_growth"] == pytest.approx(135 / 112 - 1)


# --------------------------------------------------------------------- Q4 derivation
def test_q4_is_full_year_minus_nine_months(tmp_path):
    """FY23 (filed 2024-02-20) minus the 9M figure (restated 331) is Q4'23 = 129."""
    r = build(tmp_path, ("same_day", TESTCO, "2024-02-20"), ("day_after", TESTCO, "2024-02-21"),
              ("q4_22", TESTCO, "2023-03-01"))
    # on the 10-K's filing day the 10-K is invisible: latest is the restated Q3'23
    assert r.loc["same_day", "fund_period_end"] == D("2023-09-30")
    assert r.loc["same_day", "revenue_q"] == 121
    row = r.loc["day_after"]
    assert row["fund_period_end"] == D("2023-12-31") and row["revenue_q"] == 129
    # visible from the later of the FY filing (2024-02-20) and the 9M filing (2023-12-15)
    assert row["fund_asof_filed"] == D("2024-02-20")
    # the year-ago Q4'22 is itself derived: 372 - 264 = 108
    assert row["revenue_yoy_growth"] == pytest.approx(129 / 108 - 1)
    # Q4'22 as the latest quarter: 372 - 264 = 108, visible after the FY22 10-K (2023-02-17)
    assert r.loc["q4_22", "revenue_q"] == 108 and r.loc["q4_22", "fund_period_end"] == D("2022-12-31")


def test_q4_needs_matching_fiscal_year_and_a_q3_end_one_quarter_earlier():
    """FY - 9M is only derived when the 9M figure starts with the fiscal year and ends 12-17 weeks early."""
    def vis(kind, start, end, val):
        return {"event_id": "e", "release_date": D("2025-01-01"), "metric": "revenue", "rank": 0,
                "part": False, "kind": kind, "start": D(start), "end": D(end),
                "filed": D("2024-02-20"), "accn": "a", "val": val}
    fy = vis("FY", "2023-01-01", "2023-12-31", 460)
    cases = {
        "matching 9M": (vis("YTD9", "2023-01-01", "2023-09-30", 331), 129),
        "start a day off (52/53-week filer)": (vis("YTD9", "2023-01-02", "2023-09-30", 331), 129),
        "9M of another fiscal year": (vis("YTD9", "2022-01-01", "2022-09-30", 264), None),
        "9M starting two months into the year": (vis("YTD9", "2023-03-01", "2023-09-30", 300), None),
        "16-week Q4: 9M ends 112 days before FY end": (vis("YTD9", "2023-01-01", "2023-09-10", 331), 129),
        "9M ends 130 days before FY end": (vis("YTD9", "2023-01-01", "2023-08-23", 331), None),
        "9M ends 70 days before FY end": (vis("YTD9", "2023-01-01", "2023-10-22", 331), None),
    }
    for name, (ytd, expected) in cases.items():
        q = fund.quarter_table(pd.DataFrame([fy, ytd]))
        got = q["val"].tolist()
        assert got == ([expected] if expected else []), name


def test_q4_can_mix_tags_between_the_10k_and_the_10q():
    """FY under the first revenue tag and 9M under a later one still give Q4; a reported Q4 beats it."""
    def vis(kind, start, end, val, rank, part=False):
        return {"event_id": "e", "release_date": D("2025-01-01"), "metric": "revenue", "rank": rank,
                "part": part, "kind": kind, "start": D(start), "end": D(end),
                "filed": D("2024-02-20"), "accn": "a", "val": val}
    fy = vis("FY", "2023-01-01", "2023-12-31", 460, rank=0)
    ytd = vis("YTD9", "2023-01-01", "2023-09-30", 331, rank=1)
    q = fund.quarter_table(pd.DataFrame([fy, ytd]))
    assert q["val"].tolist() == [129] and q["rank"].tolist() == [1] and q["derived"].tolist() == [1]
    reported_better = vis("Q", "2023-10-01", "2023-12-31", 130, rank=0)
    q = fund.quarter_table(pd.DataFrame([fy, ytd, reported_better]))
    assert q["val"].tolist() == [130] and q["derived"].tolist() == [0]
    # a reported Q4 under a worse tag still beats FY - 9M: the 10-K may be recast, the 9M figure is not
    reported_worse = vis("Q", "2023-10-01", "2023-12-31", 131, rank=2)
    q = fund.quarter_table(pd.DataFrame([fy, ytd, reported_worse]))
    assert q["val"].tolist() == [131] and q["derived"].tolist() == [0]
    # ... unless it is a goods-only / services-only tag: then the derived total wins
    reported_part = vis("Q", "2023-10-01", "2023-12-31", 60, rank=4, part=True)
    q = fund.quarter_table(pd.DataFrame([fy, ytd, reported_part]))
    assert q["val"].tolist() == [129] and q["derived"].tolist() == [1]
    # ... and a part tag is used when nothing else exists for the quarter
    q = fund.quarter_table(pd.DataFrame([reported_part]))
    assert q["val"].tolist() == [60]


def test_six_month_and_other_durations_are_ignored(tmp_path):
    """The 6-month YTD (168 for H1'22) must never be mistaken for a quarter."""
    r = build(tmp_path, ("e", TESTCO, "2022-09-01"))
    assert r.loc["e", "revenue_q"] == 88                                         # Q2'22, not 168


# ------------------------------------------------------------------------ tags
def test_revenue_tag_priority(tmp_path):
    """First tag in priority order wins; a lower-priority tag is used only if nothing better."""
    r = build(tmp_path, ("both", TESTCO, "2023-12-01"), ("old", TESTCO, "2022-02-01"))
    assert r.loc["both", "revenue_q"] == 120      # RevenueFromContract... (120) beats Revenues (999)
    assert r.loc["old", "revenue_q"] == 70        # only SalesRevenueNet exists in 2021
    assert r.loc["old", "fund_period_end"] == D("2021-09-30")


# ---------------------------------------------------------------------- ratios
def test_ratios_and_flags(tmp_path):
    r = build(tmp_path, ("q1", TESTCO, "2023-08-04"), ("q2", TESTCO, "2023-08-05"),
              ("q3", TESTCO, "2023-12-01"))
    q1, q2, q3 = r.loc["q1"], r.loc["q2"], r.loc["q3"]
    # Q1'23: no GrossProfit, so (100 - cost 65) / 100; profit 5 -> not a loss maker
    assert q1["gross_margin"] == pytest.approx(0.35) and q1["loss_maker"] == 0
    # Q2'23: GrossProfit 44 / 110; R&D 11 / 110; net income -3 -> loss maker
    assert q2["gross_margin"] == pytest.approx(0.4)
    assert q2["rnd_to_revenue"] == pytest.approx(0.1) and q2["loss_maker"] == 1
    assert q2["revenue_yoy_growth"] == pytest.approx(110 / 88 - 1)
    # Q3'23 carries revenue only: everything that needs other items is missing, never 0
    assert pd.isna(q3["gross_margin"]) and pd.isna(q3["rnd_to_revenue"]) and pd.isna(q3["loss_maker"])


def test_missing_rnd_is_nan_not_zero(tmp_path):
    """No R&D facts (Q1'23 of TestCo; the whole of MultiClass) -> NaN, not a 0% ratio."""
    r = build(tmp_path, ("t", TESTCO, "2023-08-04"), ("m", MULTI, "2024-02-10"))
    assert pd.isna(r.loc["t", "rnd_to_revenue"])
    assert r.loc["m", "revenue_q"] == 500 and pd.isna(r.loc["m", "rnd_to_revenue"])


def test_no_year_ago_quarter_gives_nan_growth(tmp_path):
    r = build(tmp_path, ("e", TESTCO, "2022-02-01"))                             # Q3'21, no Q3'20
    assert r.loc["e", "revenue_q"] == 70 and pd.isna(r.loc["e", "revenue_yoy_growth"])


def test_company_without_facts_gets_all_nan(tmp_path):
    r = build(tmp_path, ("ghost", 999, "2023-08-05"), ("t", TESTCO, "2023-08-05"))
    assert r.loc["ghost"].isna().all()
    assert not r.loc["t"].isna().all()


# ------------------------------------------------------------------------- shares
def test_multiclass_share_counts_are_summed(tmp_path):
    """Three classes with the same accession and date add up; newest date wins."""
    r = build(tmp_path, ("fy", MULTI, "2024-02-10"), ("q3", MULTI, "2024-01-15"),
              ("same_day", MULTI, "2023-11-02"))
    assert r.loc["fy", "shares_outstanding"] == 300_000 + 50_000 + 600_000
    assert r.loc["fy", "shares_end"] == D("2024-01-26") and r.loc["fy", "shares_filed"] == D("2024-02-02")
    assert r.loc["q3", "shares_outstanding"] == 299_000 + 49_000 + 598_000
    assert r.loc["q3", "shares_end"] == D("2023-10-27")
    assert pd.isna(r.loc["same_day", "shares_outstanding"])                      # filed on the release day


def test_share_count_fallbacks(tmp_path):
    """No cover page -> balance-sheet count; neither -> 3-month diluted weighted average."""
    event = ("e", MULTI, "2024-02-10")
    no_dei = build(tmp_path, event, drop=(("dei", "EntityCommonStockSharesOutstanding"),))
    assert no_dei.loc["e", "shares_outstanding"] == 948_000                      # 2023-12-31 balance sheet
    assert no_dei.loc["e", "shares_end"] == D("2023-12-31")
    neither = build(tmp_path, event, drop=(("dei", "EntityCommonStockSharesOutstanding"),
                                           ("us-gaap", "CommonStockSharesOutstanding")))
    assert neither.loc["e", "shares_outstanding"] == 930_000                     # 3-month, not 925,000 or the sum
    assert neither.loc["e", "shares_filed"] == D("2023-11-02")


# ------------------------------------------------- fiscal calendars, recast filings, tag choice
RETAILER, RFC = 1000005, "RevenueFromContractWithCustomerExcludingAssessedTax"


def retailer_doc() -> dict:
    """A Costco-like retailer: 12-12-12-16 week quarters, fiscal year ending in late August.

    Year-to-date at Q3 is 36 weeks (251 days, not the 260+ of a calendar company) and Q4 is 16
    weeks (112 days), and the 10-K never reports Q4 alone. Revenue by hand:
      FY24 240 - 9M 160 = Q4'24 80;   FY25 265 - 9M 175 = Q4'25 90;   Q3'24 57, Q3'25 60.
    """
    return company_doc(
        RETAILER,
        (RFC, "2024-02-19", "2024-05-12", 57, "2024-06-06"),
        (RFC, "2023-09-04", "2024-05-12", 160, "2024-06-06"),
        (RFC, "2023-09-04", "2024-09-01", 240, "2024-10-09", "10-K"),
        (RFC, "2024-09-02", "2024-11-24", 55, "2024-12-19"),
        (RFC, "2025-02-17", "2025-05-11", 60, "2025-06-05"),
        (RFC, "2024-09-02", "2025-05-11", 175, "2025-06-05"),
        (RFC, "2024-09-02", "2025-08-31", 265, "2025-10-08", "10-K"))


def test_sixteen_week_fourth_quarter_is_derived_from_a_36_week_year_to_date(tmp_path):
    """Regression: Costco's Q4 was missing because 251 days is no '9 months' and 112 days no 'quarter'."""
    r = build_docs(tmp_path, (retailer_doc(),), ("before_10k", RETAILER, "2025-09-25"),
                   ("same_day", RETAILER, "2025-10-08"), ("after_10k", RETAILER, "2025-12-11"))
    assert r.loc["before_10k", "revenue_q"] == 60                                # Q3'25
    assert r.loc["before_10k", "revenue_yoy_growth"] == pytest.approx(60 / 57 - 1)
    assert r.loc["same_day", "revenue_q"] == 60                                  # the 10-K is not visible yet
    q4 = r.loc["after_10k"]
    assert q4["revenue_q"] == 265 - 175 and q4["fund_period_end"] == D("2025-08-31")
    assert q4["fund_asof_filed"] == D("2025-10-08")
    assert q4["revenue_yoy_growth"] == pytest.approx(90 / 80 - 1)               # year-ago Q4'24 = 240 - 160


def test_reported_q4_beats_a_derived_q4_built_on_mixed_definitions(tmp_path):
    """MercadoLibre-like: the 10-K recasts FY under the first tag, the 9M figure is still the old one.

    FY 100 - 9M 98 = 2 would be nonsense; the 10-K also reports Q4 alone (40, under a later tag)
    and that value must win although its tag has a worse rank.
    """
    doc = company_doc(
        1000006,
        (RFC, "2023-07-01", "2023-09-30", 30, "2023-11-02"),
        (RFC, "2023-01-01", "2023-09-30", 98, "2023-11-02"),
        (RFC, "2023-01-01", "2023-12-31", 100, "2024-02-23", "10-K"),
        ("Revenues", "2023-10-01", "2023-12-31", 40, "2024-02-23", "10-K"))
    r = build_docs(tmp_path, (doc,), ("e", 1000006, "2024-03-01"))
    assert r.loc["e", "revenue_q"] == 40 and r.loc["e", "fund_period_end"] == D("2023-12-31")


def test_negative_derived_revenue_is_dropped_but_a_derived_loss_is_kept(tmp_path):
    """FY below 9M means FY and 9M are on different bases: no Q4 revenue. A Q4 net loss is legitimate."""
    recast = company_doc(
        1000007,
        (RFC, "2023-07-01", "2023-09-30", 30, "2023-11-02"),
        (RFC, "2023-01-01", "2023-09-30", 100, "2023-11-02"),
        (RFC, "2023-01-01", "2023-12-31", 90, "2024-02-23", "10-K"))
    r = build_docs(tmp_path, (recast,), ("e", 1000007, "2024-03-01"))
    assert r.loc["e", "revenue_q"] == 30 and r.loc["e", "fund_period_end"] == D("2023-09-30")  # not -10

    loss = company_doc(
        1000010,
        (RFC, "2023-10-01", "2023-12-31", 25, "2024-02-23", "10-K"),
        ("NetIncomeLoss", "2023-01-01", "2023-09-30", 10, "2023-11-02"),
        ("NetIncomeLoss", "2023-01-01", "2023-12-31", 4, "2024-02-23", "10-K"))
    r = build_docs(tmp_path, (loss,), ("e", 1000010, "2024-03-01"))
    assert r.loc["e", "revenue_q"] == 25 and r.loc["e", "loss_maker"] == 1     # Q4 net income 4 - 10 = -6


def test_goods_only_revenue_never_beats_a_total_but_is_better_than_nothing(tmp_path):
    """SalesRevenueGoodsNet is a component. Reported alone for Q4 it loses to the derived total."""
    doc = company_doc(
        1000008,
        ("SalesRevenueGoodsNet", "2023-07-01", "2023-09-30", 70, "2023-11-02"),
        ("Revenues", "2023-01-01", "2023-09-30", 300, "2023-11-02"),
        ("Revenues", "2023-01-01", "2023-12-31", 400, "2024-02-23", "10-K"),
        ("SalesRevenueGoodsNet", "2023-10-01", "2023-12-31", 60, "2024-02-23", "10-K"))
    r = build_docs(tmp_path, (doc,), ("q3", 1000008, "2023-12-01"), ("q4", 1000008, "2024-03-01"))
    assert r.loc["q3", "revenue_q"] == 70          # nothing else exists for Q3: the component is used
    assert r.loc["q4", "revenue_q"] == 100         # 400 - 300, not the 60 of goods alone


def test_net_income_falls_back_to_profit_loss(tmp_path):
    """BKNG/MNST-like companies have no NetIncomeLoss: ProfitLoss gives the sign. NetIncomeLoss wins when both exist."""
    doc = company_doc(
        1000011,
        (RFC, "2023-01-01", "2023-03-31", 100, "2023-05-05"),
        ("ProfitLoss", "2023-01-01", "2023-03-31", -5, "2023-05-05"),
        (RFC, "2023-04-01", "2023-06-30", 100, "2023-08-04"),
        ("ProfitLoss", "2023-04-01", "2023-06-30", -2, "2023-08-04"),
        ("NetIncomeLoss", "2023-04-01", "2023-06-30", 3, "2023-08-04"))
    r = build_docs(tmp_path, (doc,), ("q1", 1000011, "2023-06-01"), ("q2", 1000011, "2023-09-01"))
    assert r.loc["q1", "loss_maker"] == 1
    assert r.loc["q2", "loss_maker"] == 0


def test_facts_whose_period_ends_after_their_filing_are_ignored(tmp_path):
    doc = company_doc(
        1000012,
        (RFC, "2023-01-01", "2023-03-31", 100, "2023-05-05"),
        (RFC, "2023-04-01", "2023-06-30", 999, "2023-05-06"))     # a period that has not ended yet
    r = build_docs(tmp_path, (doc,), ("e", 1000012, "2023-06-01"))
    assert r.loc["e", "revenue_q"] == 100


def test_a_quarter_older_than_200_days_is_not_the_latest_quarter(tmp_path):
    """Regression: ALNY / XEL / INSM kept a 1-3 year old quarter as 'latest' after their tags stopped."""
    doc = company_doc(1000013, (RFC, "2023-01-01", "2023-03-31", 50, "2023-05-05"))
    r = build_docs(tmp_path, (doc,), ("age200", 1000013, "2023-10-17"), ("age201", 1000013, "2023-10-18"),
                   ("years_later", 1000013, "2026-03-01"))
    assert (pd.Timestamp("2023-10-17") - D("2023-03-31")).days == fund.MAX_AGE_DAYS == 200
    assert r.loc["age200", "revenue_q"] == 50
    assert pd.isna(r.loc["age201", "revenue_q"]) and pd.isna(r.loc["age201", "fund_asof_filed"])
    assert pd.isna(r.loc["years_later", "revenue_q"])


# ------------------------------------------------------------ share counts with errors
COVER, BALANCE, AVG = ("dei:EntityCommonStockSharesOutstanding", "CommonStockSharesOutstanding",
                       "WeightedAverageNumberOfDilutedSharesOutstanding")


def test_share_count_unit_errors_are_ignored_but_splits_are_kept(tmp_path):
    """Real cases: AMD 7e14 (x1e6), VRSK/ROP/CRWD 0, CSX 1, MPWR x1e-3. A 10:1 split is not an error."""
    doc = company_doc(
        1000014,
        (COVER, None, "2023-04-28", 1_000_000, "2023-05-05"),
        (COVER, None, "2023-07-28", 1_000_000_000_000, "2023-08-04"),        # x 1e6
        (COVER, None, "2023-10-27", 1_010_000, "2023-11-03"),
        (COVER, None, "2024-01-26", 0, "2024-02-02"),                       # zero
        (COVER, None, "2024-04-26", 1_020_000, "2024-05-03"),
        (COVER, None, "2024-07-26", 1, "2024-08-02"),                       # one
        (COVER, None, "2024-10-25", 1_030_000, "2024-11-01"),
        (COVER, None, "2025-01-31", 1_030, "2025-02-07"),                   # x 1e-3
        (COVER, None, "2025-04-25", 10_300_000, "2025-05-02"))              # 10:1 split
    r = build_docs(tmp_path, (doc,), ("a", 1000014, "2023-08-10"), ("b", 1000014, "2024-02-09"),
                   ("c", 1000014, "2024-08-09"), ("d", 1000014, "2025-02-14"),
                   ("split", 1000014, "2025-05-09"))
    assert r["shares_outstanding"].tolist() == [1_000_000, 1_010_000, 1_020_000, 1_030_000, 10_300_000]
    assert r.loc["a", "shares_end"] == D("2023-04-28")                           # the bad filing is skipped whole


def test_zero_counts_do_not_hide_the_real_count(tmp_path):
    """DDOG/CRWD-like: the undimensioned balance-sheet count is 0 (the shares sit in tagged classes)
    while the weighted average is real. Zeros are dropped before the median is taken, otherwise a
    median of 0 would keep the zeros and throw the real count away."""
    doc = company_doc(1000018, (BALANCE, None, "2023-03-31", 0, "2023-05-05"),
                      (BALANCE, None, "2023-06-30", 0, "2023-08-04"),
                      (AVG, "2023-04-01", "2023-06-30", 4_000, "2023-08-04"))
    r = build_docs(tmp_path, (doc,), ("e", 1000018, "2023-09-01"))
    assert r.loc["e", "shares_outstanding"] == 4_000


def test_share_count_dated_after_its_filing_is_ignored(tmp_path):
    """ADBE 2010: a cover page dated June 2010 inside a filing from January 2010."""
    doc = company_doc(1000015, (COVER, None, "2023-04-28", 1_000_000, "2023-05-05"),
                      (COVER, None, "2023-12-15", 1_100_000, "2023-07-28"))
    r = build_docs(tmp_path, (doc,), ("e", 1000015, "2023-08-10"))
    assert r.loc["e", "shares_outstanding"] == 1_000_000 and r.loc["e", "shares_end"] == D("2023-04-28")


def test_a_years_old_share_count_is_not_used(tmp_path):
    """Regression: CMCSA used a 2009 count in 2026 and REGN a 2012 count in 2026."""
    doc = company_doc(1000016, (BALANCE, None, "2009-12-31", 3_900, "2010-02-23"),
                      (AVG, "2023-04-01", "2023-06-30", 4_000, "2023-07-27"))
    r = build_docs(tmp_path, (doc,), ("2010", 1000016, "2010-06-01"), ("2023", 1000016, "2023-08-10"),
                   ("2026", 1000016, "2026-10-01"))
    assert r.loc["2010", "shares_outstanding"] == 3_900                         # fresh then
    assert r.loc["2023", "shares_outstanding"] == 4_000 and r.loc["2023", "shares_end"] == D("2023-06-30")
    assert pd.isna(r.loc["2026", "shares_outstanding"])                         # nothing recent: NaN


def test_yearly_weighted_average_covers_the_first_quarter_gap(tmp_path):
    """Meta-like: no outstanding count, and the 10-K has no 3-month average for Q4.

    Without the 12-month average every release between February and May would find only the
    Q3 average, 200+ days old. A 3-month average still beats a 12-month one while it is current.
    """
    doc = company_doc(1000017, (AVG, "2022-07-01", "2022-09-30", 2_700, "2022-10-27"),
                      (AVG, "2022-01-01", "2022-12-31", 2_702, "2023-02-02", "10-K"))
    r = build_docs(tmp_path, (doc,), ("before_10k", 1000017, "2023-01-25"),
                   ("after_10k", 1000017, "2023-02-10"), ("q1_release", 1000017, "2023-04-26"))
    assert r.loc["before_10k", "shares_outstanding"] == 2_700
    assert r.loc["after_10k", "shares_outstanding"] == 2_700                    # Q3 average is still current
    assert r.loc["q1_release", "shares_outstanding"] == 2_702                   # Q3 is 208 days old
    assert r.loc["q1_release", "shares_end"] == D("2022-12-31")


def test_a_total_reported_next_to_its_classes_is_not_counted_twice():
    """The companyfacts file has one undimensioned value per fact, so this is protection only."""
    total = fund._filing_total
    assert total(pd.Series([300, 50, 600])) == 950                              # three classes: added up
    assert total(pd.Series([300, 50, 600, 950])) == 950                         # classes plus their total
    assert total(pd.Series([500, 500])) == 1000                                 # two equal classes
    assert total(pd.Series([7])) == 7


def test_real_data_has_one_share_value_per_filing_and_date():
    """The premise behind the class sum: undimensioned companyfacts never repeat a (filing, date)."""
    if not xbrl.OUT.exists():
        pytest.skip("data/raw/xbrl/facts_long.csv.gz not present")
    f = fund.load_facts(xbrl.OUT)
    cover = f[f["tag"] == "EntityCommonStockSharesOutstanding"]
    assert cover.groupby(["cik", "accn", "end"]).size().max() == 1


# --------------------------------------------------------------------- output shape
def test_output_schema_one_row_per_event(tmp_path):
    items = [("a", TESTCO, "2023-08-05"), ("b", MULTI, "2024-02-10"), ("c", 999, "2024-02-10")]
    events = events_table(*items)
    out = fund.build_pit(events, facts_table(tmp_path, "testco", "multiclass"))
    assert list(out.columns) == [
        "event_id", "fund_asof_filed", "fund_period_end", "revenue_q", "revenue_yoy_growth",
        "rnd_to_revenue", "gross_margin", "loss_maker", "shares_outstanding", "shares_end",
        "shares_filed"]
    assert list(out["event_id"]) == ["a", "b", "c"]


def test_duplicate_event_ids_are_rejected(tmp_path):
    with pytest.raises(ValueError, match="duplicate event_id"):
        fund.build_pit(events_table(("a", TESTCO, "2023-08-05"), ("a", TESTCO, "2023-11-05")),
                       facts_table(tmp_path, "testco"))


def test_leakage_check_catches_a_future_fact(tmp_path):
    events = events_table(("a", TESTCO, "2023-08-05"))
    out = fund.build_pit(events, facts_table(tmp_path, "testco"))
    fund.check_point_in_time(out, events)                                        # fine as built
    out.loc[0, "fund_asof_filed"] = D("2023-08-05")                              # filed == release
    with pytest.raises(AssertionError):
        fund.check_point_in_time(out, events)


def test_coverage_table_counts_events_and_non_null_shares_per_release_year_bucket(tmp_path):
    events = events_table(("old", TESTCO, "2008-05-01"), ("b", TESTCO, "2023-08-05"),
                          ("c", MULTI, "2024-02-10"), ("d", TESTCO, "2024-08-03"))
    out = fund.build_pit(events, facts_table(tmp_path, "testco", "multiclass"))
    cov = fund.coverage(out, events)
    assert cov["events"].to_dict() == {"<=2008": 1, "2020-23": 1, "2024-26": 2}
    assert cov["revenue_q"].to_dict() == {"<=2008": 0.0, "2020-23": 1.0, "2024-26": 1.0}
    assert cov["rnd_to_revenue"].to_dict() == {"<=2008": 0.0, "2020-23": 1.0, "2024-26": 0.0}  # R&D only in Q2'23


def test_main_exits_clearly_without_events(tmp_path):
    facts = tmp_path / "facts_long.csv.gz"
    write_csv(facts, fixture_rows(), xbrl.FIELDS)
    with pytest.raises(SystemExit) as err:
        fund.main(["--facts", str(facts), "--events", str(tmp_path / "events.csv"),
                   "--out", str(tmp_path / "out.csv")])
    assert "src.events" in str(err.value) and not (tmp_path / "out.csv").exists()


def test_main_writes_csv_and_exits_clearly_without_facts(tmp_path, capsys):
    events_csv = tmp_path / "events.csv"
    pd.DataFrame({"event_id": ["a", "b"], "cik": [TESTCO, MULTI],
                  "release_date_et": ["2023-08-05", "2024-02-10"]}).to_csv(events_csv, index=False)
    out_csv = tmp_path / "fundamentals_pit.csv"
    with pytest.raises(SystemExit) as err:                                       # no facts file yet
        fund.main(["--facts", str(tmp_path / "missing.csv.gz"), "--events", str(events_csv),
                   "--out", str(out_csv)])
    assert "collectors.xbrl" in str(err.value) and not out_csv.exists()

    facts = tmp_path / "facts_long.csv.gz"
    rows = []
    for name in ("testco", "multiclass"):
        doc = json.loads((FIXTURES / f"companyfacts_{name}.json").read_text())
        rows += xbrl.extract_rows(doc["cik"], doc)
    write_csv(facts, rows, xbrl.FIELDS)
    fund.main(["--facts", str(facts), "--events", str(events_csv), "--out", str(out_csv)])
    written = pd.read_csv(out_csv)
    assert list(written["event_id"]) == ["a", "b"]
    assert written.loc[0, "revenue_q"] == 110 and written.loc[0, "fund_period_end"] == "2023-06-30"
    assert written.loc[0, "loss_maker"] == 1
    assert "Share of events with a non-null value" in capsys.readouterr().out


# ----------------------------------------------------------------- collector parsing
def fixture_rows(name: str = "testco") -> list[dict]:
    doc = json.loads((FIXTURES / f"companyfacts_{name}.json").read_text())
    return xbrl.extract_rows(doc["cik"], doc)


def test_collector_keeps_only_wanted_tags_forms_and_units():
    rows = fixture_rows()
    assert {r["tag"] for r in rows}.isdisjoint({"AccountsPayableCurrent", "EarningsPerShareDiluted"})
    assert {r["form"] for r in rows} <= xbrl.FORMS and "S-1" not in {r["form"] for r in rows}
    assert not any(r["val"] == 9999 for r in rows)                               # the S-1 fact is gone
    assert {r["unit"] for r in rows} == {"USD", "shares"}
    assert {(r["taxonomy"], r["tag"]) for r in rows} >= {
        ("dei", "EntityCommonStockSharesOutstanding"),
        ("us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"),
        ("us-gaap", "SalesRevenueNet"), ("us-gaap", "GrossProfit"), ("us-gaap", "NetIncomeLoss")}


def test_collector_row_layout():
    rows = fixture_rows()
    assert all(list(r) == xbrl.FIELDS for r in rows)
    assert all(r["cik"] == TESTCO for r in rows)
    q2 = [r for r in rows if r["tag"] == "RevenueFromContractWithCustomerExcludingAssessedTax"
          and r["end"] == "2023-06-30" and r["start"] == "2023-04-01"
          and r["form"] == "10-Q" and r["filed"] == "2023-08-04"]
    assert len(q2) == 1 and q2[0]["val"] == 110 and q2[0]["fy"] == 2023 and q2[0]["fp"] == "Q2"
    assert q2[0]["accn"] == "0001000001-23-000003" and q2[0]["frame"] == "CY2023Q2"
    shares = [r for r in rows if r["taxonomy"] == "dei"]
    assert len(shares) == 2 and all(r["start"] == "" and r["frame"] == "" for r in shares)


def test_collector_keeps_every_class_and_every_version():
    """Nothing is aggregated: three classes -> three rows; restated values stay as separate rows."""
    multi = [r for r in fixture_rows("multiclass") if r["taxonomy"] == "dei"]
    assert sorted(r["val"] for r in multi if r["end"] == "2024-01-26") == [50_000, 300_000, 600_000]
    q3_23 = [r["val"] for r in fixture_rows()
             if r["tag"] == "RevenueFromContractWithCustomerExcludingAssessedTax"
             and r["end"] == "2023-09-30" and r["start"] == "2023-07-01"]
    assert sorted(q3_23) == [120, 121]


def test_collector_skips_malformed_facts():
    doc = {"facts": {"us-gaap": {"NetIncomeLoss": {"units": {"USD": [
        {"start": "2023-01-01", "end": "2023-03-31", "val": 5, "accn": "a", "form": "10-Q"},  # no filed
        {"start": "2023-01-01", "val": 5, "accn": "a", "form": "10-Q", "filed": "2023-05-05"},  # no end
        {"start": "2023-01-01", "end": "2023-03-31", "accn": "a", "form": "10-Q", "filed": "2023-05-05"},  # no val
        {"start": "2023-01-01", "end": "2023-03-31", "val": 0, "accn": "a", "form": "10-Q",
         "filed": "2023-05-05"}]}}}}}
    rows = xbrl.extract_rows(7, doc)
    assert [r["val"] for r in rows] == [0]                                       # a genuine 0 is kept
    assert xbrl.extract_rows(7, {}) == []
    # JSON nulls become empty strings (never None), so the sort and the CSV writer stay happy
    doc["facts"]["us-gaap"]["NetIncomeLoss"]["units"]["USD"][-1].update(start=None, frame=None, fy=None)
    row = xbrl.extract_rows(7, doc)[0]
    assert (row["start"], row["frame"], row["fy"]) == ("", "", "")
    xbrl.sort_key(row)                                                           # does not raise


def test_collector_output_loads_in_fundamentals_with_start_dates_blank(tmp_path):
    facts = facts_table(tmp_path, "testco")
    dei = facts[facts["taxonomy"] == "dei"]
    assert dei["start"].isna().all() and pd.api.types.is_datetime64_any_dtype(facts["filed"])


def test_merge_keeps_previous_rows_of_failed_and_unrequested_ciks():
    old = [{"cik": "1", "taxonomy": "us-gaap", "tag": "t", "unit": "USD", "end": "2023-03-31",
            "start": "", "filed": "2023-05-01", "accn": "a", "val": "1"},
           {"cik": "2", "taxonomy": "us-gaap", "tag": "t", "unit": "USD", "end": "2023-03-31",
            "start": "", "filed": "2023-05-01", "accn": "b", "val": "2"},
           {"cik": "3", "taxonomy": "us-gaap", "tag": "t", "unit": "USD", "end": "2023-03-31",
            "start": "", "filed": "2023-05-01", "accn": "c", "val": "3"}]
    new = [dict(old[0], val=10, filed="2023-08-01", accn="d")]
    # CIK 1 refreshed; CIK 2 failed or was not requested (kept); CIK 3 left the universe (dropped)
    merged = xbrl.merge_with_previous(old, new, refreshed={1}, keep={1, 2})
    assert [(int(r["cik"]), r["val"]) for r in merged] == [(1, 10), (2, "2")]


@pytest.mark.parametrize("path", [ROOT / "collectors" / "xbrl.py", ROOT / "src" / "fundamentals.py"])
def test_module_and_every_function_has_a_docstring(path):
    """The course asks for methods to be explained: nothing in the two modules is left undocumented."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    assert ast.get_docstring(tree)
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.ClassDef)):
            assert ast.get_docstring(node), f"{path.name}: {node.name} has no docstring"


def test_tag_lists_do_not_overlap_and_part_tags_come_last():
    """fundamentals joins facts to tag ranks on the tag name, so a tag in two lists would duplicate rows."""
    lists = [xbrl.REVENUE_TAGS, xbrl.COST_TAGS, xbrl.GROSS_PROFIT_TAGS, xbrl.RND_TAGS,
             xbrl.NET_INCOME_TAGS]
    names = [tag for tags in lists for tag in tags]
    assert len(names) == len(set(names))
    assert xbrl.REVENUE_TAGS[-len(xbrl.REVENUE_PART_TAGS):] == xbrl.REVENUE_PART_TAGS
    wanted = {(taxonomy, tag) for taxonomy, tags in xbrl.TAGS.items() for tag in tags}
    assert set(xbrl.SHARE_TAGS) <= wanted and ("us-gaap", "ProfitLoss") in wanted


def test_coverage_gaps_names_companies_that_lack_a_core_item():
    def row(cik, tag, filed):
        return {"cik": cik, "tag": tag, "filed": filed}
    rows = [row(1, "Revenues", "2026-05-01"), row(1, "NetIncomeLoss", "2026-05-01"),
            row(1, "EntityCommonStockSharesOutstanding", "2026-05-01"),            # complete
            row(2, "Revenues", "2026-05-01"), row(2, "ProfitLoss", "2026-05-01"),
            row(2, "GrossProfit", "2026-05-01"),                                   # no shares tag
            row(3, "NetIncomeLoss", "2026-05-01"),
            row(3, "EntityCommonStockSharesOutstanding", "2026-05-01"),
            row(3, "Revenues", "2021-05-01"),                                      # revenue only years ago
            row(4, "Revenues", "2019-05-01")]                                      # stopped filing: not a gap
    assert xbrl.coverage_gaps(rows) == {2: ["shares"], 3: ["revenue"]}
    assert xbrl.coverage_gaps([]) == {}


def fake_sec(tmp_path, monkeypatch, fail_all=False):
    """Run collectors.xbrl against fixture bytes instead of the network, with all paths in tmp_path.

    Universe: two good CIKs (the fixtures), one that answers with HTML, one that answers 404.
    Returns the list that records which CIKs were actually requested.
    """
    from collectors import common
    monkeypatch.setattr(common, "ROOT", tmp_path)                       # log_provenance makes paths relative
    monkeypatch.setattr(common, "PROVENANCE", tmp_path / "_provenance.csv")
    monkeypatch.setattr(xbrl, "CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(xbrl, "OUT", tmp_path / "raw" / "facts_long.csv.gz")
    monkeypatch.setattr(xbrl, "universe_ciks",
                        lambda: {TESTCO: "TESTCO", MULTI: "MULTI", 1000003: "HTML", 1000004: "GONE"})
    bodies = {TESTCO: (FIXTURES / "companyfacts_testco.json").read_bytes(),
              MULTI: (FIXTURES / "companyfacts_multiclass.json").read_bytes(),
              1000003: b"<html>Request rate threshold exceeded</html>"}
    calls: list[int] = []

    def fake_get(url, **kwargs):
        cik = int(url.rsplit("CIK", 1)[1][:10])
        calls.append(cik)
        assert kwargs["user_agent"] == xbrl.SEC_USER_AGENT and kwargs["limiter"] is not None
        if fail_all or cik == 1000004:
            raise HttpError(404, url)
        return bodies[cik]

    monkeypatch.setattr(xbrl, "http_get", fake_get)
    return calls


def test_collector_main_skips_bad_ciks_logs_them_and_reuses_the_cache(tmp_path, monkeypatch):
    calls = fake_sec(tmp_path, monkeypatch)
    xbrl.main([])
    assert sorted(calls) == [1000001, 1000002, 1000003, 1000004]
    assert {int(r["cik"]) for r in read_csv(xbrl.OUT)} == {TESTCO, MULTI}       # HTML and 404 skipped
    assert not (xbrl.CACHE_DIR / "CIK0001000003.json").exists()                 # a bad body is never cached
    provenance = read_csv(tmp_path / "_provenance.csv")
    assert len(provenance) == 1 and provenance[0]["dataset"] == "sec_xbrl_facts"
    assert "2/4 CIKs refreshed" in provenance[0]["notes"] and "FAILED 2" in provenance[0]["notes"]

    calls.clear()                                                               # re-run: cheap and resumable
    xbrl.main([])
    assert sorted(calls) == [1000003, 1000004]                                  # only the failures are retried
    assert len(read_csv(tmp_path / "_provenance.csv")) == 2

    xbrl.main(["--ciks", str(MULTI)])                                           # partial run keeps the rest
    assert {int(r["cik"]) for r in read_csv(xbrl.OUT)} == {TESTCO, MULTI}
    assert len(read_csv(xbrl.OUT)) == len(fixture_rows()) + len(fixture_rows("multiclass"))


def test_collector_main_keeps_old_file_when_nothing_downloads(tmp_path, monkeypatch):
    fake_sec(tmp_path, monkeypatch)
    xbrl.main([])
    before = len(read_csv(xbrl.OUT))
    (xbrl.CACHE_DIR / "CIK0001000001.json").unlink()                            # force downloads...
    (xbrl.CACHE_DIR / "CIK0001000002.json").unlink()
    fake_sec(tmp_path, monkeypatch, fail_all=True)                              # ...which all fail
    with pytest.raises(SystemExit) as err:
        xbrl.main([])
    assert "no CIK could be fetched" in str(err.value)
    assert len(read_csv(xbrl.OUT)) == before                                    # previous table untouched


# ------------------------------------------------- the committed real pull, checked by hand
@pytest.fixture(scope="module")
def real_facts():
    if not xbrl.OUT.exists():
        pytest.skip("data/raw/xbrl/facts_long.csv.gz not present")
    return fund.load_facts(xbrl.OUT)


def real(real_facts: pd.DataFrame, *items: tuple) -> pd.DataFrame:
    """Fundamentals of the real SEC facts for (event_id, cik, date) items, indexed by event_id."""
    events = events_table(*items)
    facts = real_facts[real_facts["cik"].isin(events["cik"])]
    if facts.empty:
        pytest.skip("company not in the committed pull")
    out = fund.build_pit(events, facts)
    fund.check_point_in_time(out, events)
    return out.set_index("event_id")


def test_real_nvidia_apple_cisco_match_the_filings(real_facts):
    """Numbers read off the 10-Qs. NVDA Q1 FY26: revenue 44,062M vs 26,044M a year earlier, R&D 3,989M,
    gross profit 26,668M, net income 18,775M, 24.4bn shares on the cover. AAPL Q3 FY25: 94,036M vs
    85,777M. CSCO Q3 FY25: 14,149M vs 12,702M."""
    r = real(real_facts, ("nvda", 1045810, "2025-08-27"), ("aapl", 320193, "2025-10-30"),
             ("csco", 858877, "2025-08-13"))
    nvda = r.loc["nvda"]
    assert nvda["revenue_q"] == 44_062e6 and nvda["fund_period_end"] == D("2025-04-27")
    assert nvda["fund_asof_filed"] == D("2025-05-28")
    assert nvda["revenue_yoy_growth"] == pytest.approx(44_062 / 26_044 - 1)
    assert nvda["rnd_to_revenue"] == pytest.approx(3_989 / 44_062)
    assert nvda["gross_margin"] == pytest.approx(26_668 / 44_062) and nvda["loss_maker"] == 0
    assert nvda["shares_outstanding"] == 24.4e9 and nvda["shares_end"] == D("2025-05-23")
    aapl = r.loc["aapl"]
    assert aapl["revenue_q"] == 94_036e6 and aapl["fund_period_end"] == D("2025-06-28")
    assert aapl["revenue_yoy_growth"] == pytest.approx(94_036 / 85_777 - 1)
    assert aapl["shares_outstanding"] == 14_840_390_000
    csco = r.loc["csco"]
    assert csco["revenue_q"] == 14_149e6 and csco["revenue_yoy_growth"] == pytest.approx(14_149 / 12_702 - 1)


def test_real_fiscal_q4_is_fy_minus_nine_months_for_microsoft_and_costco(real_facts):
    """MSFT FY25 281,724M - 9M 205,283M = Q4 76,441M (year ago 245,122 - 180,395 = 64,727M).
    COST FY25 275,235M - 36-week YTD 189,079M = 16-week Q4 86,156M (year ago 254,453 - 174,756 = 79,697M)."""
    r = real(real_facts, ("msft", 789019, "2025-10-29"), ("cost", 909832, "2025-12-11"),
             ("cost_before_10k", 909832, "2025-09-25"))
    msft, cost = r.loc["msft"], r.loc["cost"]
    assert msft["revenue_q"] == 76_441e6 and msft["fund_period_end"] == D("2025-06-30")
    assert msft["revenue_yoy_growth"] == pytest.approx(76_441 / 64_727 - 1)
    assert cost["revenue_q"] == 86_156e6 and cost["fund_period_end"] == D("2025-08-31")
    assert cost["revenue_yoy_growth"] == pytest.approx(86_156 / 79_697 - 1)
    assert pd.isna(cost["rnd_to_revenue"])                                       # no R&D line at all
    assert r.loc["cost_before_10k", "fund_period_end"] == D("2025-05-11")        # the 10-K (2025-10-08) is not out yet


def test_real_alphabet_shares_are_the_total_of_all_classes(real_facts):
    """Alphabet tags no cover-page count in companyfacts; the balance sheet total (A+B+C) is 12.104bn."""
    g = real(real_facts, ("googl", 1652044, "2025-10-29")).loc["googl"]
    assert g["shares_outstanding"] == 12.104e9 and g["shares_end"] == D("2025-06-30")
    assert g["revenue_q"] == 96_428e6


def test_real_unit_error_in_amd_cover_page_is_ignored(real_facts):
    """AMD's 10-Q filed 2012-08-02 states 707,555,100,000,000 shares (x1e6); the May count is used."""
    amd = real(real_facts, ("amd", 2488, "2012-10-11")).loc["amd"]
    assert amd["shares_outstanding"] == 701_348_804 and amd["shares_filed"] == D("2012-05-09")


def test_real_filing_on_the_release_day_is_invisible(real_facts):
    """Linde filed its Q3 2026 10-Q on 2026-10-29. A release that day sees Q2; the next day sees Q3."""
    r = real(real_facts, ("same_day", 1707925, "2026-10-29"), ("next_day", 1707925, "2026-10-30"))
    assert r.loc["same_day", "fund_period_end"] == D("2026-06-30")
    assert r.loc["same_day", "fund_asof_filed"] == D("2026-07-31")
    assert r.loc["next_day", "fund_period_end"] == D("2026-09-30")
    assert r.loc["next_day", "fund_asof_filed"] == D("2026-10-29")


def test_real_table_has_no_absurd_values(real_facts):
    """Whole committed universe, one release per quarter: ratios and counts stay in a sane range."""
    ciks = sorted(real_facts["cik"].unique())
    dates = pd.date_range("2012-01-15", "2026-10-15", freq="QS-FEB")
    items = [(f"{c}_{d:%Y%m%d}", c, f"{d:%Y-%m-%d}") for c in ciks for d in dates]
    out = fund.build_pit(events_table(*items), real_facts)
    assert out["shares_outstanding"].dropna().between(5e6, 3e10).all()
    assert (out["revenue_q"].dropna() >= 0).all()
    assert out["gross_margin"].dropna().between(-5, 1).all()
    assert out["revenue_yoy_growth"].dropna().between(-1, 500).all()             # Moderna Q1 2021 is +24,100%
    assert set(out["loss_maker"].dropna().unique()) <= {0, 1}
    release = out["event_id"].str[-8:].pipe(pd.to_datetime, format="%Y%m%d")
    assert ((release - out["fund_period_end"]).dt.days.dropna() <= fund.MAX_AGE_DAYS).all()
    assert out["revenue_q"].notna().mean() > 0.8                                 # most of 2012+ is covered
