"""Tests for point-in-time fundamentals (EDGE_CASES D.21) and the XBRL collector's parsing.

Two hand-made companyfacts files in tests/fixtures/ drive everything, with no network:
  companyfacts_testco.json      calendar fiscal year; restatements, a 10-Q/A, Q4 only via FY - 9M
  companyfacts_multiclass.json  three share classes on the cover page, fallback share counts

The tests run the real collector parser on the fixtures, write the long table with the
collector's own CSV writer, read it back with the module under test, and then check numbers
worked out by hand (the arithmetic is in the comments).
"""
from __future__ import annotations

import json
from pathlib import Path

import pandas as pd
import pytest

from collectors import xbrl
from collectors.common import HttpError, read_csv, write_csv
from src import fundamentals as fund

FIXTURES = Path(__file__).parent / "fixtures"
TESTCO, MULTI = 1000001, 1000002
D = pd.Timestamp


def facts_table(tmp_path: Path, *names: str, drop: tuple = ()) -> pd.DataFrame:
    """Fixture JSON -> collector rows -> long CSV -> fundamentals.load_facts (full round trip).

    `drop` lists (taxonomy, tag) pairs to delete first, to exercise the share-count fallbacks.
    """
    rows = []
    for name in names:
        doc = json.loads((FIXTURES / f"companyfacts_{name}.json").read_text())
        for taxonomy, tag in drop:
            doc["facts"][taxonomy].pop(tag, None)
        rows += xbrl.extract_rows(doc["cik"], doc)
    path = tmp_path / "facts_long.csv.gz"
    write_csv(path, rows, xbrl.FIELDS)
    return fund.load_facts(path)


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

    Visible-from dates (filed + 1 day) and the latest quarter then visible:
      2021-11-05 Q3'21 70 (only SalesRevenueNet exists)   2022-05-06 Q1'22 80
      2022-08-05 Q2'22 88      2022-11-04 Q3'22 96
      2023-02-17 Q4'22 = FY 372 - 9M 264 = 108             2023-05-05 Q1'23 100
      2023-08-04 Q2'23 110     2023-11-03 Q3'23 120        2023-12-15 Q3'23 restated 121
      2024-02-20 Q4'23 = FY 460 - restated 9M 331 = 129    2024-05-03 Q1'24 125
      2024-08-02 Q2'24 135
    A release ON one of these dates still sees the previous value (filed < R, strictly).
    """
    steps = [("2021-11-05", 70), ("2022-05-06", 80), ("2022-08-05", 88), ("2022-11-04", 96),
             ("2023-02-17", 108), ("2023-05-05", 100), ("2023-08-04", 110), ("2023-11-03", 120),
             ("2023-12-15", 121), ("2024-02-20", 129), ("2024-05-03", 125), ("2024-08-02", 135)]
    days = pd.date_range("2021-11-01", "2024-10-01")
    items = [(f"d{i}", TESTCO, d.strftime("%Y-%m-%d")) for i, d in enumerate(days)]
    r = build(tmp_path, *items, names=("testco",))
    for i, day in enumerate(days):
        known = [v for filed, v in steps if pd.Timestamp(filed) < day]
        expected = known[-1] if known else float("nan")
        got = r.loc[f"d{i}", "revenue_q"]
        assert (pd.isna(got) and pd.isna(expected)) or got == expected, day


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
    """FY - 9M is only derived when the 9M figure starts with the fiscal year and ends ~a quarter early."""
    def vis(kind, start, end, val):
        return {"event_id": "e", "release_date": D("2025-01-01"), "metric": "revenue", "rank": 0,
                "kind": kind, "start": D(start), "end": D(end), "filed": D("2024-02-20"),
                "accn": "a", "val": val}
    fy = vis("FY", "2023-01-01", "2023-12-31", 460)
    cases = {
        "matching 9M": (vis("YTD9", "2023-01-01", "2023-09-30", 331), 129),
        "start a day off (52/53-week filer)": (vis("YTD9", "2023-01-02", "2023-09-30", 331), 129),
        "9M of another fiscal year": (vis("YTD9", "2022-01-01", "2022-09-30", 264), None),
        "9M starting two months into the year": (vis("YTD9", "2023-03-01", "2023-09-30", 300), None),
        "9M ends 104 days before FY end": (vis("YTD9", "2023-01-01", "2023-09-18", 331), None),
    }
    for name, (ytd, expected) in cases.items():
        q = fund.quarter_table(pd.DataFrame([fy, ytd]))
        got = q["val"].tolist()
        assert got == ([expected] if expected else []), name


def test_q4_can_mix_tags_between_the_10k_and_the_10q():
    """FY under the first revenue tag and 9M under a later one still give Q4; a reported Q4 of a better tag wins."""
    def vis(kind, start, end, val, rank):
        return {"event_id": "e", "release_date": D("2025-01-01"), "metric": "revenue", "rank": rank,
                "kind": kind, "start": D(start), "end": D(end), "filed": D("2024-02-20"),
                "accn": "a", "val": val}
    fy = vis("FY", "2023-01-01", "2023-12-31", 460, rank=0)
    ytd = vis("YTD9", "2023-01-01", "2023-09-30", 331, rank=1)
    q = fund.quarter_table(pd.DataFrame([fy, ytd]))
    assert q["val"].tolist() == [129] and q["rank"].tolist() == [1] and q["derived"].tolist() == [1]
    reported_better = vis("Q", "2023-10-01", "2023-12-31", 130, rank=0)
    q = fund.quarter_table(pd.DataFrame([fy, ytd, reported_better]))
    assert q["val"].tolist() == [130] and q["derived"].tolist() == [0]            # rank 0 beats derived rank 1
    reported_worse = vis("Q", "2023-10-01", "2023-12-31", 131, rank=2)
    q = fund.quarter_table(pd.DataFrame([fy, ytd, reported_worse]))
    assert q["val"].tolist() == [129]                                            # derived rank 1 beats reported rank 2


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
