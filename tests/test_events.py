"""EDGE_CASES A.1-A.6 and B.7-B.14 in src.events: which Item 2.02 filing becomes the event.

Every test builds a small synthetic world in a temp folder (universe, SEC filings, Alpha
Vantage files) and runs the real build_events on it; expected values are written out by hand.
Release stamps are UTC like the SEC's: 21:05Z in January is 16:05 EST (after the close),
14:00Z is 09:00 EST (pre-market).
"""
from __future__ import annotations

import json
from datetime import date

import pandas as pd
import pytest

from src import events

UNI_COLUMNS = ["ticker", "cik", "company", "sic", "in_ndx_2026_02_01", "member_2026_11_04",
               "in_ndxt_2026_05_01"]
FILING_COLUMNS = ["cik", "tickers", "company", "accession", "form", "filing_date", "report_date",
                  "acceptance_utc", "items", "primary_doc", "primary_doc_description", "size"]
UNIVERSE = [
    ("AAA", 1, "Aaa Corp", "3674", 1, 1, 1),
    ("BBB", 2, "Bbb Corp", "2834", 1, 1, 0),
    ("GOOG", 1652044, "Alphabet Inc.", "7370", 1, 1, 1),
    ("GOOGL", 1652044, "Alphabet Inc.", "7370", 1, 1, 1),
    ("FPI", 3, "Foreign Plc", "3674", 1, 1, 1),          # files 6-K: no 8-Ks at all
]
AFTER, BEFORE = "21:05:00", "14:00:00"                  # UTC in winter: 16:05 EST / 09:00 EST


def filing(cik: int, day: str, clock: str = AFTER, form: str = "8-K", n: int = 0,
           utc: str | None = None, items: str = "2.02,9.01") -> dict:
    """One row of item202_filings.csv; `utc` overrides the stamp (e.g. "" for an untimed one)."""
    stamp = f"{day}T{clock}Z" if utc is None else utc
    return {"cik": cik, "tickers": "X", "company": f"Co {cik}", "accession": f"{cik:010d}-{day}-{n}",
            "form": form, "filing_date": day, "report_date": day, "acceptance_utc": stamp,
            "items": items, "primary_doc": "x.htm", "primary_doc_description": form, "size": 1}


def quarter(reported: str, report_time: str = "post-market", fiscal_end: str = "2024-12-31") -> dict:
    """One Alpha Vantage quarterlyEarnings entry."""
    return {"fiscalDateEnding": fiscal_end, "reportedDate": reported, "reportTime": report_time,
            "reportedEPS": "1.00", "estimatedEPS": "0.90", "surprise": "0.10",
            "surprisePercentage": "11.1111"}


@pytest.fixture
def world(tmp_path, monkeypatch, cal):
    """build(filings, av=None) -> (events, dropped, summary) on files written under tmp_path."""
    config, av_dir = tmp_path / "config", tmp_path / "av"
    config.mkdir(), av_dir.mkdir()
    pd.DataFrame(UNIVERSE, columns=UNI_COLUMNS).to_csv(config / "universe.csv", index=False)
    monkeypatch.setattr(events, "CONFIG", config)
    monkeypatch.setattr(events, "AV_DIR", av_dir)
    monkeypatch.setattr(events, "SEC_FILINGS", tmp_path / "item202_filings.csv")

    def build(filings: list[dict], av: dict[str, list[dict]] | None = None):
        pd.DataFrame(filings, columns=FILING_COLUMNS).to_csv(tmp_path / "item202_filings.csv", index=False)
        for ticker, quarters in (av or {}).items():
            (av_dir / f"{ticker}.json").write_text(json.dumps({"quarterlyEarnings": quarters}))
        return events.build_events(cal)
    return build


# Four consecutive quarters (a Thursday after-close reporter) give Alpha Vantage coverage
# from 2024-10-24 to 2025-07-24.
AAA_AV = [quarter("2024-10-24"), quarter("2025-01-23"), quarter("2025-04-24"), quarter("2025-07-24")]


def reasons(dropped: pd.DataFrame) -> list[str]:
    return sorted(dropped["reason"])


# ------------------------------------------------------------ nothing is lost silently
def test_every_filing_is_an_event_or_a_logged_drop(world):
    filings = [filing(1, "2025-01-23"), filing(1, "2025-01-24", n=1), filing(1, "2025-01-23", form="8-K/A", n=2),
               filing(1, "2025-03-01", n=3), filing(1, "2025-04-24", utc="", n=4)]
    ev, dropped, summary = world(filings, {"AAA": AAA_AV})
    assert len(ev) + len(dropped) == len(filings) == summary["filings"]
    assert summary["events"] == len(ev) and summary["dropped_filings"] == len(dropped)
    assert set(ev["accession"]) | set(dropped["accession"]) == {f["accession"] for f in filings}
    assert not set(ev["accession"]) & set(dropped["accession"])


def test_one_filing_gives_one_event_and_an_empty_drop_log_does_not_crash(world):
    ev, dropped, summary = world([filing(2, "2025-02-05")])
    assert list(ev["event_id"]) == ["BBB_20250205"] and dropped.empty
    assert summary["dropped_by_reason"] == {} and summary["dedupe_method"] == {"gap_rule": 1}


# ------------------------------------------------------------ A.1-A.5 timing
def test_release_time_comes_from_the_utc_acceptance_stamp_not_the_filing_date(world):
    """21:05Z is 16:05 EST: after the close, reaction on the NEXT session (Monday Jan 13)."""
    ev, _, _ = world([filing(1, "2025-01-10", AFTER)])
    row = ev.iloc[0]
    assert row["release_ts_et"] == "2025-01-10T16:05:00-05:00" and row["session"] == "after_close"
    assert row["reaction_day"] == "2025-01-13" and row["pre_close_day"] == "2025-01-10"
    assert row["timing_source"] == "sec" and row["event_id"] == "AAA_20250110"


def test_pre_market_filing_reacts_the_same_day(world):
    row = world([filing(1, "2025-01-14", BEFORE)])[0].iloc[0]
    assert row["session"] == "pre_market" and row["reaction_day"] == "2025-01-14"
    assert row["pre_close_day"] == "2025-01-13" and row["intraday"] == 0


def test_event_id_uses_the_new_york_date_after_midnight_utc(world):
    """01:30Z on Jan 15 is 20:30 EST on Jan 14: same New York day as the release."""
    row = world([filing(1, "2025-01-15", utc="2025-01-15T01:30:00Z")])[0].iloc[0]
    assert row["event_id"] == "AAA_20250114" and row["release_date_et"] == "2025-01-14"
    assert row["reaction_day"] == "2025-01-15"


def test_intraday_release_is_flagged(world):
    row = world([filing(1, "2025-01-14", "17:30:00")])[0].iloc[0]       # 12:30 EST
    assert row["session"] == "intraday" and row["intraday"] == 1 and row["reaction_day"] == "2025-01-14"


def test_weekend_filing_is_flagged_and_reacts_on_monday(world):
    row = world([filing(1, "2025-01-11", "15:00:00")])[0].iloc[0]       # Saturday
    assert row["non_trading_day"] == 1 and row["session"] == "pre_market"
    assert row["reaction_day"] == "2025-01-13"


def test_holiday_weekend_reaction_skips_the_closed_monday(world):
    """Friday Jan 17 after the close, Monday Jan 20 2025 is MLK day: reaction Tuesday."""
    assert world([filing(1, "2025-01-17", AFTER)])[0].iloc[0]["reaction_day"] == "2025-01-21"


# ------------------------------------------------------------ B.7 Alpha Vantage +-1 session
@pytest.mark.parametrize("day, matched", [
    ("2025-04-24", True),        # the report date itself
    ("2025-04-25", True),        # one session later (8-K lag)
    ("2025-04-23", True),        # one session earlier
    ("2025-04-28", False),       # Monday: two sessions after Thursday
    ("2025-04-22", False),       # two sessions before
])
def test_alpha_vantage_match_window_is_one_session(world, day, matched):
    """A second 2.02 near the report date is the same quarter only inside +-1 session."""
    filings = [filing(1, "2025-04-24", n=0)]
    if day != "2025-04-24":
        filings.append(filing(1, day, n=1))
    ev, dropped, _ = world(filings, {"AAA": AAA_AV})
    pool = filings if matched else filings[:1]                         # only matched 2.02s compete
    first = min(pool, key=lambda f: f["acceptance_utc"])              # the earliest of them is the event
    assert list(ev["accession"]) == [first["accession"]] and ev.iloc[0]["dedupe_method"] == "av_match"
    if len(filings) == 2:
        want = ("later Item 2.02 in the same fiscal quarter" if matched
                else "no Alpha Vantage report date within +-1 session")
        assert dropped.iloc[0]["reason"].startswith(want)


def test_match_crosses_a_weekend_and_a_holiday_by_sessions_not_calendar_days(world):
    """AV says Friday 2025-01-17; an 8-K on Tuesday Jan 21 is only 1 session later (Monday is MLK day)."""
    av = [quarter("2024-10-17"), quarter("2025-01-17"), quarter("2025-04-17")]
    ev, dropped, _ = world([filing(1, "2025-01-17", n=0), filing(1, "2025-01-21", n=1)], {"AAA": av})
    assert len(ev) == 1 and dropped.iloc[0]["reason"].startswith("later Item 2.02")


def test_first_original_per_quarter_wins_and_carries_the_av_fields(world):
    first = filing(1, "2025-04-24", "20:10:00", n=0)
    second = filing(1, "2025-04-25", "13:00:00", n=1)               # a later 2.02 for the same quarter
    ev, dropped, _ = world([second, first], {"AAA": AAA_AV})         # file order must not matter
    row = ev.iloc[0]
    assert row["accession"] == first["accession"] and row["n_filings_in_quarter"] == 2
    assert row["av_reported_date"] == "2025-04-24" and row["eps_reported"] == 1.0
    assert row["surprise_pct"] == pytest.approx(11.1111) and row["fiscal_period_end"] == "2024-12-31"
    assert dropped.iloc[0]["accession"] == second["accession"]


def test_two_quarters_two_events(world):
    ev, dropped, _ = world([filing(1, "2025-01-23"), filing(1, "2025-04-24")], {"AAA": AAA_AV})
    assert list(ev["event_id"]) == ["AAA_20250123", "AAA_20250424"] and dropped.empty


# ------------------------------------------------------------ B.8 amendments
def test_amendment_of_a_kept_quarter_is_dropped(world):
    orig, amend = filing(1, "2025-04-24", n=0), filing(1, "2025-04-24", "22:30:00", form="8-K/A", n=1)
    ev, dropped, _ = world([amend, orig], {"AAA": AAA_AV})
    assert list(ev["accession"]) == [orig["accession"]] and ev.iloc[0]["form"] == "8-K"
    assert ev.iloc[0]["amended_only"] == 0 and ev.iloc[0]["n_filings_in_quarter"] == 2
    assert dropped.iloc[0]["reason"] == "8-K/A of an event already kept"


def test_amendment_is_kept_when_the_quarter_has_no_original(world):
    amend = filing(1, "2025-04-24", form="8-K/A")
    ev, dropped, _ = world([amend], {"AAA": AAA_AV})
    assert list(ev["form"]) == ["8-K/A"] and ev.iloc[0]["amended_only"] == 1 and dropped.empty


def test_amendment_without_av_follows_the_gap_rule_too(world):
    """No Alpha Vantage file: the original wins; a lone amendment is kept as amended_only."""
    orig, amend = filing(2, "2025-02-05", n=0), filing(2, "2025-02-20", form="8-K/A", n=1)
    ev, dropped, _ = world([amend, orig])
    assert list(ev["accession"]) == [orig["accession"]]
    assert dropped.iloc[0]["reason"] == "8-K/A of an event already kept"
    ev, dropped, _ = world([filing(2, "2025-02-05", form="8-K/A")])
    assert ev.iloc[0]["amended_only"] == 1 and ev.iloc[0]["dedupe_method"] == "gap_rule"


# ------------------------------------------------------------ gap rule (no Alpha Vantage data)
@pytest.mark.parametrize("days_later, kept", [(10, False), (44, False), (45, True), (90, True)])
def test_gap_rule_needs_45_days_between_events(world, days_later, kept):
    second = (date(2025, 2, 5) + pd.Timedelta(days=days_later)).isoformat()
    ev, dropped, summary = world([filing(2, "2025-02-05"), filing(2, second, n=1)])
    assert len(ev) == (2 if kept else 1)
    assert set(ev["dedupe_method"]) == {"gap_rule"} == set(summary["dedupe_method"])
    if not kept:
        assert dropped.iloc[0]["reason"] == "gap rule: within 45 days of an event kept on 2025-02-05"
        assert ev.iloc[0]["n_filings_in_quarter"] == 2           # the kept filing is flagged ambiguous


def test_gap_rule_measures_from_the_last_kept_event_not_the_last_filing(world):
    """Filings every 30 days: the 2nd is dropped (30 < 45) but the 3rd (60 days after the 1st) is kept."""
    days = ["2025-02-05", "2025-03-07", "2025-04-06"]
    ev, _, _ = world([filing(2, d, n=i) for i, d in enumerate(days)])
    assert list(ev["release_date_et"]) == ["2025-02-05", "2025-04-06"]


# ------------------------------------------------------------ gap_rescue and AV coverage at both ends
AV_SPARSE = [quarter("2025-01-10", "post-market"), quarter("2025-07-10", "post-market")]   # 181 days apart


def test_gap_rescue_keeps_an_unmatched_filing_a_quarter_away_from_kept_events(world):
    """AV lists no report on 2025-04-10 (90 days from both neighbours): it is rescued, not dropped."""
    filings = [filing(1, "2025-01-10", n=0), filing(1, "2025-04-10", n=1), filing(1, "2025-07-10", n=2)]
    ev, dropped, summary = world(filings, {"AAA": AV_SPARSE})
    assert list(ev["release_date_et"]) == ["2025-01-10", "2025-04-10", "2025-07-10"]
    assert list(ev["dedupe_method"]) == ["av_match", "gap_rescue", "av_match"]
    assert dropped.empty and summary["dedupe_method"] == {"av_match": 2, "gap_rescue": 1}
    assert pd.isna(ev.iloc[1]["av_reported_date"])


def test_unmatched_filing_closer_than_80_days_is_dropped_as_non_earnings(world):
    """2025-03-20 is 69 days after a kept event: a guidance update, not a quarter."""
    ev, dropped, _ = world([filing(1, "2025-01-10", n=0), filing(1, "2025-03-20", n=1),
                            filing(1, "2025-07-10", n=2)], {"AAA": AV_SPARSE})
    assert list(ev["release_date_et"]) == ["2025-01-10", "2025-07-10"]
    assert "no Alpha Vantage report date within +-1 session" in dropped.iloc[0]["reason"]


def test_rescue_boundary_is_80_days(world):
    """"At least 80 days from every kept event": 79 days is dropped, exactly 80 is rescued."""
    for day, kept in (("2025-03-30", False), ("2025-03-31", True)):    # 80 days after Jan 10 is Mar 31
        ev, _, _ = world([filing(1, "2025-01-10", n=0), filing(1, day, n=1)], {"AAA": AV_SPARSE})
        assert (len(ev) == 2) == kept, day


def test_filings_before_the_alpha_vantage_coverage_use_the_gap_rule(world):
    """Coverage starts 2024-10-24 (+-7 days slack); a June 2024 filing is outside it."""
    ev, _, _ = world([filing(1, "2024-06-12", n=0), filing(1, "2024-10-24", n=1)], {"AAA": AAA_AV})
    by_date = dict(zip(ev["release_date_et"], ev["dedupe_method"]))
    assert by_date == {"2024-06-12": "gap_rule", "2024-10-24": "av_match"}


def test_filings_after_the_alpha_vantage_coverage_use_the_gap_rule(world):
    """The newest report is 2025-07-24: a filing 7 days later is still covered, 8 days later is not."""
    ev, _, _ = world([filing(1, "2025-07-24", n=0), filing(1, "2025-11-06", n=1)], {"AAA": AAA_AV})
    assert dict(zip(ev["release_date_et"], ev["dedupe_method"])) == {
        "2025-07-24": "av_match", "2025-11-06": "gap_rule"}
    inside = world([filing(1, "2025-07-24", n=0), filing(1, "2025-07-31", n=1)], {"AAA": AAA_AV})[0]
    assert list(inside["dedupe_method"]) == ["av_match"]             # the 31st is covered but unmatched: dropped


# ------------------------------------------------------------ A.6 timing cross-check
def test_alpha_vantage_disagreement_is_flagged_but_sec_time_still_decides(world):
    """AV says pre-market on Apr 24 (reaction Apr 24); SEC accepted it at 16:10 EDT (reaction Apr 25)."""
    av = [quarter("2024-10-24"), quarter("2025-01-23"), quarter("2025-04-24", "pre-market")]
    ev, _, summary = world([filing(1, "2025-04-24", "20:10:00")], {"AAA": av})
    row = ev.iloc[0]
    assert row["reaction_day"] == "2025-04-25" == row["sec_reaction_day"]
    assert row["av_reaction_day"] == "2025-04-24" and row["timing_agree"] == 0 and row["timing_conflict"] == 1
    assert summary["timing_conflicts"] == 1 and summary["timing_agree_rate"] == 0.0


def test_alpha_vantage_agreement_and_missing_report_time(world):
    av = [quarter("2024-10-24"), quarter("2025-01-23", "post-market"), {**quarter("2025-04-24"), "reportTime": None}]
    ev, _, summary = world([filing(1, "2025-01-23"), filing(1, "2025-04-24")], {"AAA": av})
    first, second = ev.iloc[0], ev.iloc[1]
    assert first["timing_agree"] == 1 and first["timing_conflict"] == 0
    assert pd.isna(second["timing_agree"]) and second["timing_conflict"] == 0 and pd.isna(second["av_reaction_day"])
    assert summary["timing_checked"] == 1 and summary["timing_agree_rate"] == 1.0


# ------------------------------------------------------------ untimed filings
def test_untimed_filing_is_dropped_and_logged_not_placed_on_a_made_up_date(world):
    ev, dropped, summary = world([filing(2, "2025-02-05", n=0), filing(2, "2025-06-05", utc="", n=1)])
    assert list(ev["release_date_et"]) == ["2025-02-05"]
    row = dropped.iloc[0]
    assert row["reason"] == "no acceptance timestamp" and row["ticker"] == "BBB" and pd.isna(row["release_ts_et"])
    assert summary["filings"] == 2 and summary["dropped_filings"] == 1


def test_company_whose_only_filing_is_untimed_has_no_events_but_the_run_survives(world):
    ev, dropped, _ = world([filing(2, "2025-02-05", utc=""), filing(1, "2025-02-05")])
    assert list(ev["ticker"]) == ["AAA"] and list(dropped["accession"]) == ["0000000002-2025-02-05-0"]


# ------------------------------------------------------------ B.11 GOOG / GOOGL and B.10 foreign filers
def test_goog_and_googl_share_one_cik_and_one_event(world):
    """One filing, one event, priced with GOOGL; GOOG is never an event ticker nor a 'no 8-K' company."""
    ev, dropped, summary = world([filing(1652044, "2025-02-04")], {"GOOGL": [quarter("2024-11-01"), quarter("2025-02-04")]})
    assert list(ev["ticker"]) == ["GOOGL"] and list(ev["event_id"]) == ["GOOGL_20250204"] and dropped.empty
    assert "GOOG" not in summary["no_8k_companies"] and "GOOGL" not in summary["no_8k_companies"]


def test_goog_alpha_vantage_file_is_ignored_and_googl_one_used(world):
    """The collector never fetches GOOG; a stray GOOG file must not be what the cross-check reads."""
    ev, _, _ = world([filing(1652044, "2025-02-04")],
                     {"GOOG": [quarter("2025-02-04", "pre-market")], "GOOGL": [quarter("2025-02-04", "post-market")]})
    assert ev.iloc[0]["av_session"] == "after_close" and ev.iloc[0]["timing_agree"] == 1


def test_companies_without_8k_filings_are_listed(world):
    _, _, summary = world([filing(1, "2025-02-05")])
    # 6-K filers and the like (B.10); GOOG is excluded by design, GOOGL is listed when Alphabet has no filing
    assert summary["no_8k_companies"] == ["BBB", "FPI", "GOOGL"]


def test_price_ticker_picks_googl_for_alphabets_cik():
    assert events.price_ticker(1652044, ["GOOG", "GOOGL"]) == "GOOGL"
    assert events.price_ticker(1, ["ZZZ", "AAA"]) == "AAA"            # otherwise the first ticker alphabetically


# ------------------------------------------------------------ metadata and ids
def test_event_carries_group_flags_and_sic_as_text(world):
    tech, other = (world([filing(c, "2025-02-05")])[0].iloc[0] for c in (1, 2))
    assert tech["tech"] == 1 and other["tech"] == 0 and tech["sic"] == "3674"
    assert list(world([filing(1, "2025-02-05")])[0].columns) == events.EVENT_COLUMNS


def test_events_are_sorted_by_release_time_and_ids_are_unique(world):
    ev, _, _ = world([filing(2, "2025-03-06", n=0), filing(1, "2025-02-05", n=1), filing(2, "2025-01-09", n=2)])
    assert list(ev["event_id"]) == ["BBB_20250109", "AAA_20250205", "BBB_20250306"]
    assert ev["event_id"].is_unique


# ------------------------------------------------------------ Alpha Vantage only events (live baseline)
def test_build_av_events_for_a_company_without_8ks(world, cal):
    """FPI files no 8-K: its history comes from Alpha Vantage dates; unknown report time defaults to after close."""
    world([filing(1, "2025-02-05")], {"FPI": [quarter("2025-01-23", "post-market"), quarter("2025-04-24", "pre-market"),
                                             {**quarter("2025-07-24"), "reportTime": None}]})
    av = events.build_av_events(["FPI", "NOPE"], cal)               # NOPE has no file: skipped
    assert list(av["event_id"]) == ["FPI_20250123", "FPI_20250424", "FPI_20250724"]
    assert list(av["session"]) == ["after_close", "pre_market", "after_close"]
    assert list(av["reaction_day"]) == ["2025-01-24", "2025-04-24", "2025-07-25"]
    assert list(av["pre_close_day"]) == ["2025-01-23", "2025-04-23", "2025-07-24"]
    assert set(av["event_source"]) == {"av"} and set(av["cik"]) == {3}


def test_build_av_events_skips_quarters_outside_the_calendar(world, cal):
    """ASML's Alpha Vantage history starts in 1996, before the calendar's first session (2003-01-02):
    those quarters, and a report on the first session itself (no session before it), are skipped
    instead of crashing the live predictions (2026-11-04 regression). The rest are kept.
    """
    world([filing(1, "2025-02-05")], {"FPI": [quarter("1996-08-14", "pre-market"),
                                             quarter("2003-01-02", "pre-market"),
                                             quarter("2003-01-02", "post-market"),
                                             quarter("2027-12-31", "post-market"),   # no session after
                                             quarter("2025-01-23", "post-market")]})
    av = events.build_av_events(["FPI"], cal)
    assert list(av["event_id"]) == ["FPI_20030102", "FPI_20250123"]
    assert list(av["reaction_day"]) == ["2003-01-03", "2025-01-24"]
    assert list(av["pre_close_day"]) == ["2003-01-02", "2025-01-23"]


def test_load_av_quarters_handles_missing_and_empty_files(world, tmp_path):
    world([filing(1, "2025-02-05")], {"AAA": []})
    assert events.load_av_quarters("AAA") is None                    # no quarters
    assert events.load_av_quarters("ZZZ") is None                    # no file
    (tmp_path / "av" / "BBB.json").write_text(json.dumps({"quarterlyEarnings": [
        {"fiscalDateEnding": "2024-12-31", "reportedDate": "None"}, quarter("2025-02-05")]}))
    q = events.load_av_quarters("BBB")
    assert list(q["reportedDate"]) == [date(2025, 2, 5)]             # the "None" placeholder row is dropped


def test_alpha_vantage_file_that_covers_none_of_the_filings_falls_back_to_the_gap_rule(world):
    """Coverage 2024-10 to 2025-07 but the filings are from 2019: no crash, every filing goes through the gap rule."""
    filings = [filing(1, "2019-03-01", n=0), filing(1, "2019-03-20", n=1), filing(1, "2019-07-01", n=2)]
    ev, dropped, summary = world(filings, {"AAA": AAA_AV})
    assert list(ev["release_date_et"]) == ["2019-03-01", "2019-07-01"] and set(ev["dedupe_method"]) == {"gap_rule"}
    assert summary["dedupe_method"] == {"gap_rule": 2} and len(dropped) == 1


def test_match_to_av_on_no_filings_returns_an_integer_series(cal):
    empty = pd.DataFrame({"release_date_et": []})
    out = events.match_to_av(empty, pd.DataFrame({"reportedDate": [date(2025, 1, 23)]}), cal)
    assert out.empty and out.dtype == "int64"
